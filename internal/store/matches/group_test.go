package matches_test

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"math/rand/v2"
	"reflect"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking/bankingtest"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/matches"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/occurrences"
	"github.com/aurimasniekis/go-ledger/internal/domain/payments"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
	matchstore "github.com/aurimasniekis/go-ledger/internal/store/matches"
	"github.com/aurimasniekis/go-ledger/internal/store/storetest"
)

// suggestFor makes the engine's suggestion that the transaction pays o.
func (f *fixture) suggestFor(o occurrences.Occurrence, description, amount string) matches.Match {
	f.t.Helper()
	ch, err := f.ms.Create(f.ctx, audit.System, matches.New{TransactionID: f.tx(description).ID, OccurrenceID: o.ID, Amount: money.MustParse(amount, "EUR"),
		Origin: matches.OriginAutoRule, State: matches.StateSuggested, Reason: reason("suggested: " + description)})
	if err != nil {
		f.t.Fatal(err)
	}
	return ch.Match
}

// pair is one occurrence with two suggestions, A and B.
func (f *fixture) pair() (occurrences.Occurrence, matches.Match, matches.Match) {
	f.t.Helper()
	a, o := f.suggestion()
	return o, a, f.suggestFor(o, "COFFEE KIOSK", "3.50")
}

func refsOf(ms ...matches.Match) []matches.Ref {
	out := make([]matches.Ref, len(ms))
	for i, m := range ms {
		out[i] = matches.Ref{ID: m.ID, Version: m.Version}
	}
	return out
}

func (f *fixture) rejectGroup(a audit.Actor, ms ...matches.Match) []matches.Match {
	f.t.Helper()
	ch, err := f.ms.RejectGroup(f.ctx, a, refsOf(ms...), reason("neither is the bill"))
	if err != nil {
		f.t.Fatal(err)
	}
	return ch.Matches
}

func (f *fixture) get(id string) matches.Match {
	f.t.Helper()
	m, err := f.ms.Get(f.ctx, id)
	if err != nil {
		f.t.Fatal(err)
	}
	return m
}

func (f *fixture) occurrenceVersion(id string) int64 {
	f.t.Helper()
	o, err := f.cs.Occurrences().Get(f.ctx, id)
	if err != nil {
		f.t.Fatal(err)
	}
	return o.Version
}

// TestRejectGroupIsUndoneTogether (ADR-0045 second amendment): A and B of one
// occurrence rejected as one decision and taken back as one: both are the
// suggestions they were, the occurrence's version moves once per decision and
// its payment state never does, and each match has its own history and audit
// entries.
func TestRejectGroupIsUndoneTogether(t *testing.T) {
	f := newFixture(t)
	o, a, b := f.pair()
	before, v := f.state(o), f.occurrenceVersion(o.ID)

	rej, err := f.ms.RejectGroup(f.ctx, aliceSession, refsOf(b, a), reason("neither is the bill"))
	if err != nil {
		t.Fatal(err)
	}
	if rej.Result.Occurrence.Version != v+1 || len(rej.Matches) != 2 || rej.Matches[0].ID != b.ID || rej.Matches[1].ID != a.ID {
		t.Fatalf("reject group: occurrence version %d (was %d), matches %+v", rej.Result.Occurrence.Version, v, rej.Matches)
	}
	group := refsOf(rej.Matches[1], rej.Matches[0]) // by ID: a was made first
	for _, m := range rej.Matches {
		if m.State != matches.StateRejected || m.DecidedBy == nil || m.DecidedBy.UserID != alice.UserID || *m.Reason != "neither is the bill" {
			t.Errorf("rejected: %+v", m)
		}
		if u := m.UndoFor(aliceMCP); u.Kind != matches.UndoUnrejectGroup || !slices.Equal(u.Matches, group) {
			t.Errorf("undo of %s: %+v, want the group %+v", m.ID, u, group)
		}
		if u := m.UndoFor(bob); u.Kind != matches.UndoNone || u.Matches != nil {
			t.Errorf("undo for another person: %+v", u)
		}
	}
	// One of them alone is refused: the decision is taken back whole.
	if _, err := f.ms.Unreject(f.ctx, alice, a.ID, a.Version+1, nil); !errors.Is(err, matches.ErrUnrejectGroup) {
		t.Fatalf("unreject of one member: %v", err)
	}

	back, err := f.ms.UnrejectGroup(f.ctx, aliceMCP, refsOf(rej.Matches...), reason("one of them is"))
	if err != nil {
		t.Fatal(err)
	}
	if back.Result.Occurrence.Version != v+2 {
		t.Errorf("occurrence version after the undo: %d, want %d", back.Result.Occurrence.Version, v+2)
	}
	for _, was := range []matches.Match{a, b} {
		m := f.get(was.ID)
		if m.State != matches.StateSuggested || m.DecidedBy != nil || m.DecidedAt != nil || m.Reason == nil || *m.Reason != *was.Reason || m.Version != was.Version+2 || m.Undo != nil {
			t.Errorf("after the undo: %+v", m)
		}
		if n := len(m.History); n != 3 || m.History[1].Action != matches.ActionRejected || m.History[2].Action != matches.ActionUnrejected || m.History[2].By.Via != audit.ViaMCP {
			t.Errorf("history: %+v", m.History)
		}
	}
	if after := f.state(o); !sameState(before, after) {
		t.Errorf("payment state moved: %+v, was %+v", after, before)
	}
	want := []string{"payment_match.rejected from=suggested", "payment_match.rejected from=suggested", "payment_match.unrejected from=rejected", "payment_match.unrejected from=rejected"}
	if got := f.rec.actions("payment_match.")[2:]; !slices.Equal(got, want) {
		t.Errorf("audit: %v", got)
	}
	// The audit entries of each decision carry the occurrence version it left.
	var versions []string
	for _, e := range f.rec.events {
		if v, ok := e.Details["occurrence_version"]; ok {
			versions = append(versions, string(e.Action)+" "+v)
		}
	}
	rejected, unrejected := fmt.Sprintf("payment_match.rejected %d", v+1), fmt.Sprintf("payment_match.unrejected %d", v+2)
	if want := []string{rejected, rejected, unrejected, unrejected}; !slices.Equal(versions, want) {
		t.Errorf("audited occurrence versions: %v, want %v", versions, want)
	}
	// The same request again is refused and changes nothing.
	if _, err := f.ms.UnrejectGroup(f.ctx, aliceMCP, refsOf(rej.Matches...), nil); !errors.As(err, new(*resource.VersionConflictError)) {
		t.Errorf("repeated undo: %v", err)
	}
}

// TestMatchGroupLimit: a group is at most 20 matches, for reject and for
// un-reject: 20 work, 21 are refused and change nothing.
func TestMatchGroupLimit(t *testing.T) {
	const limit = 20
	name := func(i int) string { return fmt.Sprintf("SPLIT %02d", i) }
	day := calendar.MustDate(2026, time.October, 20)
	f := newFixtureWith(t, func(ds *bankingtest.Dataset) {
		for i := range ds.Accounts {
			if ds.Accounts[i].Account.ExternalID != bankingtest.AccountMulti {
				continue
			}
			for n := range limit + 1 {
				ds.Accounts[i].Transactions = append(ds.Accounts[i].Transactions,
					banking.Transaction{EntryReference: fmt.Sprintf("fake-ref-split-%02d", n), Status: banking.StatusBooked, ProviderStatus: "BOOK",
						Amount: money.MustParse("-1.00", "EUR"), BookingDate: day, ValueDate: day, Description: name(n), Counterparty: "Example Shop Inc"})
			}
		}
	})
	o := f.occurrence(f.commitment("800.00", "EUR", 2).ID, "2026-10")
	ms := make([]matches.Match, limit+1)
	for i := range ms {
		ms[i] = f.suggestFor(o, name(i), "1.00")
	}
	tooMany := func(what string, err error) {
		t.Helper()
		var ve *commitments.ValidationError
		if !errors.As(err, &ve) || len(ve.Errors) != 1 || ve.Errors[0].Message != "matches lists 2 to 20 matches" {
			t.Errorf("%s of %d: %v", what, limit+1, err)
		}
	}
	version := f.occurrenceVersion(o.ID)
	_, err := f.ms.RejectGroup(f.ctx, alice, refsOf(ms...), nil)
	tooMany("reject", err)
	if got := f.occurrenceVersion(o.ID); got != version {
		t.Errorf("a refused reject moved the occurrence: %d, was %d", got, version)
	}
	rej := f.rejectGroup(alice, ms[:limit]...)
	_, err = f.ms.UnrejectGroup(f.ctx, alice, refsOf(append(slices.Clone(rej), ms[limit])...), nil)
	tooMany("un-reject", err)
	back, err := f.ms.UnrejectGroup(f.ctx, alice, refsOf(rej...), nil)
	if err != nil || len(rej) != limit || len(back.Matches) != limit {
		t.Fatalf("a group of %d: rejected %d, taken back %d: %v", limit, len(rej), len(back.Matches), err)
	}
}

// TestSingleRejectsAreNotAGroup: matches rejected one by one stay separate
// decisions, as before: only the latest can be taken back.
func TestSingleRejectsAreNotAGroup(t *testing.T) {
	f := newFixture(t)
	_, a, b := f.pair()
	ra := f.rejectAs(alice, a)
	rb := f.rejectAs(alice, b)
	if k := f.get(ra.ID).UndoFor(alice).Kind; k != matches.UndoNone {
		t.Errorf("undo of the first: %s", k)
	}
	if k := f.get(rb.ID).UndoFor(alice).Kind; k != matches.UndoUnreject {
		t.Errorf("undo of the second: %s", k)
	}
	if _, err := f.ms.UnrejectGroup(f.ctx, alice, refsOf(ra, rb), nil); !errors.Is(err, matches.ErrUnrejectWindow) {
		t.Errorf("as a group: %v", err)
	}
	if _, err := f.ms.Unreject(f.ctx, alice, rb.ID, rb.Version, nil); err != nil {
		t.Errorf("the second alone: %v", err)
	}
}

// TestGroupRefusals: whatever is wrong with one match refuses the group, names
// that match and changes nothing.
func TestGroupRefusals(t *testing.T) {
	f := newFixture(t)
	o, a, b := f.pair()
	c := f.suggestFor(o, "CARD PURCHASE LONDON", "5.00")
	other := f.suggestFor(f.occurrence(f.commitment("800.00", "EUR", 2).ID, "2026-10"), "RENT 2026-10", "800.00")
	stale := b
	stale.Version++
	missing := matches.Match{ID: "01JD3Y4C8V9M2Q7W5R6T0XZBNT", Version: 1}
	snapshot := func() []matches.Match {
		ms, err := f.ms.List(f.ctx, matches.ListFilter{})
		if err != nil {
			t.Fatal(err)
		}
		return ms
	}
	refused := func(name string, before []matches.Match, err, want error, index int) {
		t.Helper()
		var ge *matches.GroupError
		if !errors.Is(err, want) || (index >= 0) != errors.As(err, &ge) || (ge != nil && ge.Index != index) {
			t.Errorf("%s: %v, want %v about match %d", name, err, want, index)
		}
		if after := snapshot(); !reflect.DeepEqual(before, after) {
			t.Errorf("%s: something changed", name)
		}
	}

	before := snapshot()
	reject := func(actor audit.Actor, ms ...matches.Match) error {
		_, err := f.ms.RejectGroup(f.ctx, actor, refsOf(ms...), nil)
		return err
	}
	if err := reject(alice, a, stale); !errors.As(err, new(*resource.VersionConflictError)) {
		t.Errorf("stale: %v", err)
	}
	refused("unknown match", before, reject(alice, a, missing), resource.ErrNotFound, 1)
	refused("another occurrence", before, reject(alice, a, b, other), matches.ErrGroupOccurrence, 2)
	for name, ms := range map[string][]matches.Match{"one match": {a}, "a match twice": {a, a}, "none": nil} {
		var ve *commitments.ValidationError
		if err := reject(alice, ms...); !errors.As(err, &ve) {
			t.Errorf("%s: %v", name, err)
		}
	}

	rej := f.rejectGroup(alice, a, b, c)
	ra, rb, rc := rej[0], rej[1], rej[2]
	before = snapshot()
	unreject := func(actor audit.Actor, ms ...matches.Match) error {
		_, err := f.ms.UnrejectGroup(f.ctx, actor, refsOf(ms...), nil)
		return err
	}
	refused("already rejected", before, reject(alice, ra, rb), matches.ErrTransition, 0)
	refused("a part of the group", before, unreject(alice, ra, rb), matches.ErrGroupIncomplete, -1)
	refused("a suggestion too", before, unreject(alice, ra, rb, rc, other), matches.ErrTransition, 3)
	refused("another person", before, unreject(bobToken, ra, rb, rc), matches.ErrUnrejectNotDecider, 0)
	refused("automation", before, unreject(audit.System, ra, rb, rc), matches.ErrActorUndo, -1)
	stale = rc
	stale.Version--
	if err := unreject(alice, ra, rb, stale); !errors.As(err, new(*resource.VersionConflictError)) {
		t.Errorf("stale undo: %v", err)
	}
	if !reflect.DeepEqual(before, snapshot()) {
		t.Error("a refused undo changed something")
	}
	if err := unreject(alice, rc, ra, rb); err != nil {
		t.Errorf("the whole group: %v", err)
	}
	// Automation may not reject a suggestion a person touched, in a group too.
	if err := reject(audit.System, f.get(a.ID), f.get(b.ID)); !errors.Is(err, matches.ErrActorUndo) {
		t.Errorf("automation rejecting what a person touched: %v", err)
	}
}

// TestUnrejectGroupWindow: what closes the window of one match closes it for
// the whole group, for the actions and for the undo a read reports; a change
// elsewhere by somebody else leaves it open.
func TestUnrejectGroupWindow(t *testing.T) {
	rent := func(t *testing.T, f *fixture, by audit.Actor) {
		t.Helper()
		o := f.occurrence(f.commitment("800.00", "EUR", 2).ID, "2026-10")
		if _, err := f.ms.Create(f.ctx, by, matches.New{TransactionID: f.tx("RENT 2026-10").ID, OccurrenceID: o.ID, Amount: money.MustParse("800.00", "EUR"),
			Origin: matches.OriginUser, State: matches.StateConfirmed}); err != nil {
			t.Fatal(err)
		}
	}
	manual := func(t *testing.T, f *fixture, o occurrences.Occurrence) {
		t.Helper()
		if _, _, err := f.ps.RecordManual(f.ctx, bob, o.ID, payments.NewManual{Amount: money.MustParse("0.50", "EUR"), PaidOn: d("2026-10-06")}, d("2026-11-01")); err != nil {
			t.Fatal(err)
		}
	}
	for name, tc := range map[string]struct {
		open bool
		then func(t *testing.T, f *fixture, o occurrences.Occurrence, a, b matches.Match)
	}{
		"nothing":                     {true, func(*testing.T, *fixture, occurrences.Occurrence, matches.Match, matches.Match) {}},
		"another person elsewhere":    {true, func(t *testing.T, f *fixture, _ occurrences.Occurrence, _, _ matches.Match) { rent(t, f, bob) }},
		"the person's later decision": {false, func(t *testing.T, f *fixture, _ occurrences.Occurrence, _, _ matches.Match) { rent(t, f, aliceMCP) }},
		"the person's later decision, clock stepped back": {false, func(t *testing.T, f *fixture, _ occurrences.Occurrence, _, _ matches.Match) {
			f.clock.set(t0.Add(-time.Hour))
			rent(t, f, alice)
		}},
		"a manual payment": {false, func(t *testing.T, f *fixture, o occurrences.Occurrence, _, _ matches.Match) { manual(t, f, o) }},
		"the pair of one match matched again": {false, func(t *testing.T, f *fixture, o occurrences.Occurrence, _, b matches.Match) {
			if _, err := f.ms.Create(f.ctx, bob, matches.New{TransactionID: b.TransactionID, OccurrenceID: o.ID, Amount: b.Amount, Origin: matches.OriginUser, State: matches.StateConfirmed}); err != nil {
				t.Fatal(err)
			}
		}},
		// The purge of one bank's evidence does not touch the occurrence.
		"the bank evidence of one match purged": {false, func(_ *testing.T, f *fixture, _ occurrences.Occurrence, _, b matches.Match) {
			f.mustExec("UPDATE payment_matches SET transaction_id = NULL, evidence_purged_at = ?, evidence_amount = '-3.50', evidence_currency = 'EUR', evidence_booking_date = '2026-10-07',"+
				" evidence_provider = 'fake', evidence_counted = 1 WHERE id = ?", goneAt, b.ID)
		}},
		// It also closes other suggestions as the system, recording the
		// occurrence's version as it is: that is not a part of the group.
		"another suggestion closed by a purge": {true, func(_ *testing.T, f *fixture, o occurrences.Occurrence, _, _ matches.Match) {
			id := "01JD3Y4C8V9M2Q7W5R6T0XZBNE"
			f.mustExec("INSERT INTO payment_matches (id, transaction_id, occurrence_id, amount, currency, origin, state, created_by_kind, created_at, updated_at, created_by_via)"+
				" VALUES (?, ?, ?, '1.00', 'EUR', 'auto_rule', 'suggested', 'system', ?, ?, 'system')", id, string(f.tx("RENT 2026-10").ID), o.ID, goneAt, goneAt)
			f.mustExec("UPDATE payment_matches SET state = 'rejected', decided_by_kind = 'system', decided_by_via = 'system', decided_at = ?, version = version + 1 WHERE id = ?", goneAt, id)
			f.mustExec("INSERT INTO payment_match_events (id, match_id, action, state, amount, currency, actor_kind, at, actor_via, occurrence_version)"+
				" VALUES ('01JD3Y4C8V9M2Q7W5R6T0XZBNF', ?, 'rejected', 'rejected', '1.00', 'EUR', 'system', ?, 'system', ?)", id, goneAt, f.occurrenceVersion(o.ID))
		}},
	} {
		t.Run(name, func(t *testing.T) {
			f := newFixture(t)
			o, a, b := f.pair()
			rej := f.rejectGroup(alice, a, b)
			tc.then(t, f, o, rej[0], rej[1])
			want := matches.UndoNone
			if tc.open {
				want = matches.UndoUnrejectGroup
			}
			for _, m := range rej {
				got := f.get(m.ID)
				if k := got.UndoFor(alice).Kind; k != want {
					t.Errorf("undo reported for %s: %s, want %s", m.ID, k, want)
				}
				if got.Purged != nil {
					continue
				}
				wantErr := matches.ErrUnrejectWindow
				if tc.open {
					wantErr = matches.ErrUnrejectGroup
				}
				if _, err := f.ms.Unreject(f.ctx, alice, m.ID, got.Version, nil); !errors.Is(err, wantErr) {
					t.Errorf("unreject of %s alone: %v, want %v", m.ID, err, wantErr)
				}
			}
			_, err := f.ms.UnrejectGroup(f.ctx, alice, refsOf(f.get(a.ID), f.get(b.ID)), nil)
			state := matches.StateRejected
			if tc.open {
				state = matches.StateSuggested
			}
			if (err == nil) != tc.open || (err != nil && !errors.Is(err, matches.ErrUnrejectWindow) && !errors.Is(err, matches.ErrEvidencePurged)) {
				t.Errorf("unreject group: %v", err)
			}
			if ga, gb := f.get(a.ID), f.get(b.ID); ga.State != state || gb.State != state {
				t.Errorf("states %s and %s, want both %s", ga.State, gb.State, state)
			}
		})
	}
}

// race runs both at once; exactly one may win and the other must get a version
// conflict.
func race(t *testing.T, fs ...func() error) {
	t.Helper()
	errs := make([]error, len(fs))
	var wg sync.WaitGroup
	for i, run := range fs {
		wg.Go(func() { errs[i] = run() })
	}
	wg.Wait()
	won := 0
	for _, err := range errs {
		if err == nil {
			won++
		} else if !errors.As(err, new(*resource.VersionConflictError)) {
			t.Errorf("the loser: %v, want a version conflict", err)
		}
	}
	if won != 1 {
		t.Errorf("%d won: %v", won, errs)
	}
}

// TestConcurrentGroupDecisions: two undos of one group race, as do two
// rejections and a rejection of the group against a confirmation of a member:
// one wins whole, the other changes nothing.
func TestConcurrentGroupDecisions(t *testing.T) {
	f := newFixture(t)
	_, a, b := f.pair()
	rejectBoth := func() error {
		_, err := f.ms.RejectGroup(f.ctx, alice, refsOf(a, b), nil)
		return err
	}
	race(t, rejectBoth, rejectBoth)
	refs := refsOf(f.get(a.ID), f.get(b.ID))
	undo := func() error {
		_, err := f.ms.UnrejectGroup(f.ctx, alice, refs, nil)
		return err
	}
	race(t, undo, undo)
	a, b = f.get(a.ID), f.get(b.ID)
	if a.State != matches.StateSuggested || b.State != matches.StateSuggested || len(a.History) != 3 || len(b.History) != 3 {
		t.Fatalf("after the undos: %+v %+v", a, b)
	}
	race(t, rejectBoth, func() error {
		_, err := f.ms.Confirm(f.ctx, bob, b.ID, b.Version, false, nil)
		return err
	})
	if ga, gb := f.get(a.ID), f.get(b.ID); (ga.State == matches.StateRejected) != (gb.State == matches.StateRejected) {
		t.Errorf("half a group rejected: %s %s", ga.State, gb.State)
	}
}

var errAccepted = errors.New("accepted")

// refuseAudit fails every audit write, the last step of a match change: an
// action through a store that has it is rolled back, and errAccepted says that
// every check and constraint before it passed.
type refuseAudit struct{}

func (refuseAudit) WriteAudit(context.Context, *sql.Tx, audit.Event) error { return errAccepted }

// TestUndoFieldAgreesWithTheActions walks random histories (decisions one by
// one and in groups by two people and the engine, undos, corrections, manual
// payments, clock steps, at the end a purge) and after every step tries every
// undo on every match as each person: the store accepts exactly the undo that
// List reported.
func TestUndoFieldAgreesWithTheActions(t *testing.T) {
	seeds, steps := 6, 60
	if testing.Short() {
		seeds, steps = 2, 30
	}
	seen := map[matches.UndoKind]int{}
	for seed := range seeds {
		t.Run(fmt.Sprint(seed), func(t *testing.T) {
			f := newFixture(t)
			probe := matchstore.New(f.db, refuseAudit{}, f.clock.Now, nil)
			r := rand.New(rand.NewPCG(uint64(seed), 45)) //nolint:gosec // a reproducible walk, not a secret
			o1, _, _ := f.pair()
			f.suggestFor(o1, "CARD PURCHASE LONDON", "5.00")
			o2 := f.occurrence(f.commitment("800.00", "EUR", 2).ID, "2026-10")
			f.suggestFor(o2, "RENT 2026-10", "400.00")
			f.suggestFor(o2, "CARD PURCHASE LONDON", "6.00")
			people := []audit.Actor{aliceSession, aliceMCP, bob, bobToken}
			list := func() []matches.Match {
				ms, err := f.ms.List(f.ctx, matches.ListFilter{})
				if err != nil {
					t.Fatal(err)
				}
				return ms
			}
			accepted := func(what string, err error) bool {
				if err == nil {
					t.Fatalf("%s: the probe was not rolled back", what)
				}
				return errors.Is(err, errAccepted)
			}
			for step := range steps {
				ms := list()
				m, who := ms[r.IntN(len(ms))], people[r.IntN(len(people))]
				var did string
				var err error
				switch n := r.IntN(12); {
				case step == steps-3:
					did = "purge"
					_, err = storetest.PurgeConnection(f.ctx, f.db, f.conn.ID, purgeAt)
					if err != nil {
						t.Fatal(err)
					}
				case n < 3: // reject every suggestion of the occurrence together
					did = "reject group"
					var g []matches.Match
					for _, x := range ms {
						if x.OccurrenceID == m.OccurrenceID && x.State == matches.StateSuggested {
							g = append(g, x)
						}
					}
					_, err = f.ms.RejectGroup(f.ctx, who, refsOf(g...), nil)
				case n < 6: // whatever undo is open to the person
					for _, x := range ms {
						switch u := x.UndoFor(who); u.Kind {
						case matches.UndoUnconfirm:
							_, err = f.ms.Unconfirm(f.ctx, who, x.ID, x.Version, nil)
						case matches.UndoUnreject:
							_, err = f.ms.Unreject(f.ctx, who, x.ID, x.Version, nil)
						case matches.UndoUnrejectGroup:
							_, err = f.ms.UnrejectGroup(f.ctx, who, u.Matches, nil)
						default:
							continue
						}
						did = "undo"
						if err != nil {
							t.Fatalf("step %d: the reported undo was refused: %v", step, err)
						}
						break
					}
				case n == 6:
					did = "reject"
					_, err = f.ms.Reject(f.ctx, who, m.ID, m.Version, nil)
				case n == 7:
					did = "confirm"
					_, err = f.ms.Confirm(f.ctx, who, m.ID, m.Version, true, nil)
				case n == 8:
					did = "unmatch"
					_, err = f.ms.Unmatch(f.ctx, who, m.ID, m.Version, nil)
				case n == 9:
					did = "correct"
					_, err = f.ms.Correct(f.ctx, who, m.ID, m.Version, money.MustParse("1.00", "EUR"), true, nil)
				case n == 10:
					did = "manual payment or system reject"
					if r.IntN(2) == 0 {
						_, err = f.ms.Reject(f.ctx, audit.System, m.ID, m.Version, nil)
					} else {
						_, _, err = f.ps.RecordManual(f.ctx, who, m.OccurrenceID, payments.NewManual{Amount: money.MustParse("0.10", "EUR"), PaidOn: d("2026-10-06")}, d("2026-11-01"))
					}
				default:
					did = "clock and a new match"
					f.clock.set(t0.Add(time.Duration(r.IntN(240)-120) * time.Minute))
					if m.Purged == nil {
						_, err = f.ms.Create(f.ctx, who, matches.New{TransactionID: m.TransactionID, OccurrenceID: m.OccurrenceID, Amount: money.MustParse("1.00", "EUR"),
							Origin: matches.OriginUser, State: matches.StateConfirmed, AllowOverpayment: true})
					}
				}
				at := fmt.Sprintf("step %d (%s: %v)", step, did, err)

				ms = list()
				for i, m := range ms {
					if !reflect.DeepEqual(m, f.get(m.ID)) {
						t.Fatalf("%s: List and Get differ on %s", at, m.ID)
					}
					for _, who := range []audit.Actor{aliceMCP, bob, audit.System} {
						u := m.UndoFor(who)
						seen[u.Kind]++
						_, err := probe.Unconfirm(f.ctx, who, m.ID, m.Version, nil)
						if got := accepted("unconfirm", err); got != (u.Kind == matches.UndoUnconfirm) {
							t.Fatalf("%s: %s as %s: undo %s, unconfirm answered %v", at, m.ID, who.UserID, u.Kind, err)
						}
						_, err = probe.Unreject(f.ctx, who, m.ID, m.Version, nil)
						if got := accepted("unreject", err); got != (u.Kind == matches.UndoUnreject) {
							t.Fatalf("%s: %s as %s: undo %s, unreject answered %v", at, m.ID, who.UserID, u.Kind, err)
						}
						if u.Kind == matches.UndoUnrejectGroup {
							if _, err = probe.UnrejectGroup(f.ctx, who, u.Matches, nil); !accepted("unreject group", err) {
								t.Fatalf("%s: %s as %s: the reported group was refused: %v", at, m.ID, who.UserID, err)
							}
						}
						// Any other pair is refused.
						other := ms[(i+1)%len(ms)]
						pair := refsOf(m, other)
						slices.SortFunc(pair, func(a, b matches.Ref) int { return cmpID(a.ID, b.ID) })
						if other.ID != m.ID && !slices.Equal(pair, u.Matches) {
							if _, err = probe.UnrejectGroup(f.ctx, who, pair, nil); accepted("unreject pair", err) {
								t.Fatalf("%s: %s as %s: undo %+v, yet the pair %+v was accepted", at, m.ID, who.UserID, u, pair)
							}
						}
					}
				}
			}
		})
	}
	for _, k := range matches.UndoKinds() {
		if seen[k] == 0 {
			t.Errorf("the walks never met undo %s: %v", k, seen)
		}
	}
}

func cmpID(a, b string) int {
	switch {
	case a < b:
		return -1
	case a > b:
		return 1
	}
	return 0
}
