package matches_test

import (
	"errors"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/matches"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/payments"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
	"github.com/aurimasniekis/go-ledger/internal/store/storetest"
)

func (f *fixture) rejectAs(a audit.Actor, m matches.Match) matches.Match {
	f.t.Helper()
	ch, err := f.ms.Reject(f.ctx, a, m.ID, m.Version, reason("not the streaming bill"))
	if err != nil {
		f.t.Fatal(err)
	}
	return ch.Match
}

// TestUnrejectRestoresTheSuggestion (decision D-REJECT-UNDO): the person who
// rejected a suggestion takes it back, here through MCP with their token. The
// match is the suggestion it was (no decision, the engine's reason), a live
// suggestion of its pair again; the occurrence's payment state never moved;
// the history and audit keep every step with how it came.
func TestUnrejectRestoresTheSuggestion(t *testing.T) {
	f := newFixture(t)
	s, o := f.suggestion()
	before := f.state(o)
	r := f.rejectAs(aliceSession, s)
	if r.State != matches.StateRejected || r.DecidedBy == nil || r.DecidedBy.Via != audit.ViaSession {
		t.Fatalf("rejected: %+v", r)
	}

	// A stale version is refused and changes nothing.
	if _, err := f.ms.Unreject(f.ctx, aliceMCP, r.ID, r.Version-1, nil); !errors.As(err, new(*resource.VersionConflictError)) {
		t.Fatalf("stale unreject: %v", err)
	}
	ch, err := f.ms.Unreject(f.ctx, aliceMCP, r.ID, r.Version, reason("rejected the wrong one"))
	if err != nil {
		t.Fatal(err)
	}
	u := ch.Match
	if u.State != matches.StateSuggested || u.DecidedBy != nil || u.DecidedAt != nil || u.Reason == nil || *u.Reason != *s.Reason || u.Version != r.Version+1 ||
		u.Amount.String() != s.Amount.String() || u.CountsAsEvidence() || !u.State.Open() {
		t.Fatalf("unrejected: %+v", u)
	}
	if amt, cur := f.tolerance(u.ID); amt != nil || cur != nil {
		t.Errorf("tolerance on a suggestion: %v %v", amt, cur)
	}
	if after := f.state(o); !sameState(before, after) {
		t.Errorf("state moved: before %+v after %+v", before, after)
	}
	if ch.Result.Occurrence.Version <= o.Version {
		t.Errorf("occurrence version did not move: %d", ch.Result.Occurrence.Version)
	}
	want := []struct {
		a   matches.Action
		st  matches.State
		via audit.Via
	}{{matches.ActionSuggested, matches.StateSuggested, audit.ViaSystem}, {matches.ActionRejected, matches.StateRejected, audit.ViaSession},
		{matches.ActionUnrejected, matches.StateSuggested, audit.ViaMCP}}
	if len(u.History) != len(want) {
		t.Fatalf("history: %+v", u.History)
	}
	for i, w := range want {
		if e := u.History[i]; e.Action != w.a || e.State != w.st || e.By.Via != w.via {
			t.Errorf("history[%d] = %s %s via %q, want %s %s via %q", i, e.Action, e.State, e.By.Via, w.a, w.st, w.via)
		}
	}
	if r := u.History[2].Reason; r == nil || *r != "rejected the wrong one" {
		t.Errorf("unreject reason in the history: %v", r)
	}
	f.rec.mu.Lock()
	last := f.rec.events[len(f.rec.events)-1]
	f.rec.mu.Unlock()
	if last.Action != audit.PaymentMatchUnrejected || last.Details["from"] != "rejected" || last.Details["via"] != "mcp" || last.Actor.TokenID != aliceMCP.TokenID {
		t.Errorf("audit: %+v", last)
	}
	// It is a suggestion again: the person may confirm it, and a confirmation
	// right after is undone to the suggestion's reason, not the undo texts.
	c := f.confirmAs(aliceAPI, u)
	if c.State != matches.StateConfirmed || c.DecidedBy.Via != audit.ViaToken {
		t.Fatalf("confirmed after unreject: %+v", c)
	}
	back, err := f.ms.Unconfirm(f.ctx, alice, c.ID, c.Version, reason("not yet"))
	if err != nil {
		t.Fatal(err)
	}
	if back.Match.Reason == nil || *back.Match.Reason != *s.Reason {
		t.Errorf("reason after reject, unreject, confirm, unconfirm: %v, want %q", back.Match.Reason, *s.Reason)
	}
}

// TestUnrejectedPairIsLiveForTheEngine (ADR-0035 point 5 as amended): a pair
// a person rejected is never suggested again, but after the rejection is
// taken back the match is the pair's live suggestion. The engine neither
// creates a second one nor drops it (a person is in its history).
func TestUnrejectedPairIsLiveForTheEngine(t *testing.T) {
	f := newFixture(t)
	books := f.occurrence(f.named("Books", "45.00", 29, "").ID, "2026-10")
	e := f.matcher()
	f.run(e)
	s := f.matchesOf(books)[0]
	r := f.rejectAs(alice, s)
	if res := f.run(e); res.Changed() {
		t.Fatalf("after the rejection: %+v", res)
	}
	ch, err := f.ms.Unreject(f.ctx, alice, r.ID, r.Version, nil)
	if err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if res := f.run(e); res.Changed() {
			t.Fatalf("after the unreject: %+v", res)
		}
	}
	all := f.matchesOf(books)
	if states(all) != "auto_rule/suggested" || all[0].ID != ch.Match.ID {
		t.Errorf("matches of the occurrence after unreject and runs: %s", states(all))
	}
}

// TestUnrejectOnlyByTheDecider: another person, their token, automation, a
// rejection automation made, an unmatched confirmation and a match that is not
// rejected are refused.
func TestUnrejectOnlyByTheDecider(t *testing.T) {
	f := newFixture(t)
	s, _ := f.suggestion()
	r := f.rejectAs(aliceAPI, s)
	for name, a := range map[string]audit.Actor{"another user": bob, "another user's token": bobToken} {
		if _, err := f.ms.Unreject(f.ctx, a, r.ID, r.Version, nil); !errors.Is(err, matches.ErrUnrejectNotDecider) {
			t.Errorf("%s: %v", name, err)
		}
	}
	if _, err := f.ms.Unreject(f.ctx, audit.System, r.ID, r.Version, nil); !errors.Is(err, matches.ErrActorUndo) {
		t.Errorf("automation: %v", err)
	}
	// The rejecting token's owner, by session, counts as the decider.
	if _, err := f.ms.Unreject(f.ctx, aliceSession, r.ID, r.Version, nil); err != nil {
		t.Errorf("the decider by session: %v", err)
	}

	// The engine's own rejection is not a person's: nobody may unreject it.
	g := newFixture(t)
	gs, _ := g.suggestion()
	gr, err := g.ms.Reject(g.ctx, audit.System, gs.ID, gs.Version, nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := g.ms.Unreject(g.ctx, aliceSession, gr.Match.ID, gr.Match.Version, nil); !errors.Is(err, matches.ErrUnrejectNotDecider) {
		t.Errorf("automatic rejection: %v", err)
	}

	// An unmatched confirmation is stored as rejected but stays final.
	o := f.occurrence(f.commitment("800.00", "EUR", 2).ID, "2026-10")
	m := f.mustMatch(f.tx("RENT 2026-10"), o, "800.00")
	um, err := f.ms.Unmatch(f.ctx, alice, m.ID, m.Version, nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.ms.Unreject(f.ctx, alice, um.Match.ID, um.Match.Version, nil); !errors.Is(err, matches.ErrNotUnrejectable) || !errors.Is(err, matches.ErrTransition) {
		t.Errorf("unmatched: %v", err)
	}
	// The database refuses it too: its newest history entry is the unmatch,
	// not a rejection (migration 0043).
	revive := "UPDATE payment_matches SET state = 'suggested', decided_by_kind = NULL, decided_by_user = NULL, decided_by_via = NULL, decided_at = NULL," +
		" tolerance_amount = NULL, tolerance_currency = NULL, version = version + 1 WHERE id = ?"
	if err := f.exec(revive, um.Match.ID); err == nil || !strings.Contains(err.Error(), "payment match state change not allowed") {
		t.Errorf("an unmatched confirmation revived directly in the database: %v", err)
	}
	if got, _ := f.ms.Get(f.ctx, um.Match.ID); got.State != matches.StateRejected {
		t.Errorf("unmatched match after a refused revival: %s", got.State)
	}
	// The same statement on a rejected suggestion is allowed (as Unreject
	// writes it, before its history entry).
	h0 := newFixture(t)
	hs, _ := h0.suggestion()
	hr := h0.rejectAs(alice, hs)
	if err := h0.exec(revive, hr.ID); err != nil {
		t.Errorf("a rejected suggestion revived directly in the database: %v", err)
	}
	// Only a rejected match can be unrejected.
	h := newFixture(t)
	s2, _ := h.suggestion()
	if _, err := h.ms.Unreject(h.ctx, alice, s2.ID, s2.Version, nil); !errors.Is(err, matches.ErrTransition) || errors.Is(err, matches.ErrNotUnrejectable) {
		t.Errorf("suggested: %v", err)
	}
}

// TestUnrejectWindow: the window closes when the person makes another match
// decision, when anything else changes the occurrence (including a new match
// of the same pair), or for a rejection recorded without an occurrence
// version; another person's change elsewhere leaves it open.
func TestUnrejectWindow(t *testing.T) {
	closed := func(t *testing.T, f *fixture, m matches.Match) {
		t.Helper()
		cur, err := f.ms.Get(f.ctx, m.ID)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := f.ms.Unreject(f.ctx, alice, cur.ID, cur.Version, nil); !errors.Is(err, matches.ErrUnrejectWindow) {
			t.Errorf("unreject: %v, want the window closed", err)
		}
		if got, _ := f.ms.Get(f.ctx, m.ID); got.State != matches.StateRejected {
			t.Errorf("state after a refused unreject: %s", got.State)
		}
	}
	t.Run("the person decided another match since", func(t *testing.T) {
		f := newFixture(t)
		s, _ := f.suggestion()
		r := f.rejectAs(alice, s)
		rent := f.occurrence(f.commitment("800.00", "EUR", 2).ID, "2026-10")
		if _, err := f.ms.Create(f.ctx, aliceMCP, matches.New{TransactionID: f.tx("RENT 2026-10").ID, OccurrenceID: rent.ID, Amount: money.MustParse("800.00", "EUR"),
			Origin: matches.OriginUser, State: matches.StateConfirmed}); err != nil {
			t.Fatal(err)
		}
		closed(t, f, r)
	})
	t.Run("the same pair was matched since", func(t *testing.T) {
		f := newFixture(t)
		s, o := f.suggestion()
		r := f.rejectAs(alice, s)
		if _, err := f.ms.Create(f.ctx, bob, matches.New{TransactionID: s.Transaction.ID, OccurrenceID: o.ID, Amount: money.MustParse("12.99", "EUR"),
			Origin: matches.OriginUser, State: matches.StateConfirmed}); err != nil {
			t.Fatal(err)
		}
		closed(t, f, r)
	})
	t.Run("a manual payment touched the occurrence", func(t *testing.T) {
		f := newFixture(t)
		s, o := f.suggestion()
		r := f.rejectAs(alice, s)
		if _, _, err := f.ps.RecordManual(f.ctx, bob, o.ID, payments.NewManual{Amount: money.MustParse("0.50", "EUR"), PaidOn: d("2026-10-06")}, d("2026-11-01")); err != nil {
			t.Fatal(err)
		}
		closed(t, f, r)
	})
	t.Run("another person's change elsewhere leaves it open", func(t *testing.T) {
		f := newFixture(t)
		s, _ := f.suggestion()
		r := f.rejectAs(alice, s)
		rent := f.occurrence(f.commitment("800.00", "EUR", 2).ID, "2026-10")
		if _, err := f.ms.Create(f.ctx, bob, matches.New{TransactionID: f.tx("RENT 2026-10").ID, OccurrenceID: rent.ID, Amount: money.MustParse("800.00", "EUR"),
			Origin: matches.OriginUser, State: matches.StateConfirmed}); err != nil {
			t.Fatal(err)
		}
		if _, err := f.ms.Unreject(f.ctx, alice, r.ID, r.Version, nil); err != nil {
			t.Fatalf("unreject: %v", err)
		}
	})
	t.Run("a clock stepped back does not hide a later decision", func(t *testing.T) {
		f := newFixture(t)
		s, _ := f.suggestion()
		f.clock.set(t0.Add(time.Hour))
		r := f.rejectAs(alice, s)
		f.clock.set(t0)
		rent := f.occurrence(f.commitment("800.00", "EUR", 2).ID, "2026-10")
		b, err := f.ms.Create(f.ctx, audit.System, matches.New{TransactionID: f.tx("RENT 2026-10").ID, OccurrenceID: rent.ID, Amount: money.MustParse("800.00", "EUR"),
			Origin: matches.OriginAutoRule, State: matches.StateSuggested, Reason: reason("rent suggestion")})
		if err != nil {
			t.Fatal(err)
		}
		f.confirmAs(alice, b.Match)
		closed(t, f, r)
	})
	t.Run("rejected before provenance was recorded", func(t *testing.T) {
		f := newFixture(t)
		s, _ := f.suggestion()
		r := f.rejectAs(alice, s)
		f.mustExec("DROP TRIGGER payment_match_events_append_only")
		f.mustExec("UPDATE payment_match_events SET occurrence_version = NULL WHERE match_id = ?", r.ID)
		closed(t, f, r)
	})
}

// TestConcurrentUnreject: two unrejects of the same version race
// (two tabs); exactly one wins and the other gets a version conflict.
func TestConcurrentUnreject(t *testing.T) {
	f := newFixture(t)
	s, _ := f.suggestion()
	r := f.rejectAs(alice, s)
	var wg sync.WaitGroup
	errs := make([]error, 2)
	wg.Add(2)
	for i := range errs {
		go func() {
			defer wg.Done()
			_, errs[i] = f.ms.Unreject(f.ctx, alice, r.ID, r.Version, nil)
		}()
	}
	wg.Wait()
	conflicts, ok := 0, 0
	for _, err := range errs {
		switch {
		case err == nil:
			ok++
		case errors.As(err, new(*resource.VersionConflictError)):
			conflicts++
		default:
			t.Errorf("unexpected: %v", err)
		}
	}
	if ok != 1 || conflicts != 1 {
		t.Fatalf("results %v: want one success and one version conflict", errs)
	}
	got, err := f.ms.Get(f.ctx, r.ID)
	if err != nil {
		t.Fatal(err)
	}
	n := 0
	for _, e := range got.History {
		if e.Action == matches.ActionUnrejected {
			n++
		}
	}
	if got.State != matches.StateSuggested || n != 1 {
		t.Errorf("after the race: %s with %d unrejected entries", got.State, n)
	}
}

// TestUnrejectPurgedEvidence: a rejected match whose bank evidence was purged
// (ADR-0082) is kept as history only; un-rejecting it is refused with
// ErrEvidencePurged and changes nothing.
func TestUnrejectPurgedEvidence(t *testing.T) {
	f := newFixture(t)
	s, _ := f.suggestion()
	r := f.rejectAs(alice, s)
	if _, err := storetest.PurgeConnection(f.ctx, f.db, f.conn.ID, purgeAt); err != nil {
		t.Fatalf("purge: %v", err)
	}
	p, err := f.ms.Get(f.ctx, r.ID)
	if err != nil {
		t.Fatalf("the rejected match after the purge: %v", err)
	}
	if p.Purged == nil || p.State != matches.StateRejected {
		t.Fatalf("after the purge: %+v", p)
	}
	if _, err := f.ms.Unreject(f.ctx, alice, p.ID, p.Version, nil); !errors.Is(err, matches.ErrEvidencePurged) || !errors.Is(err, matches.ErrTransition) {
		t.Errorf("unreject of a purged match: %v", err)
	}
	got, err := f.ms.Get(f.ctx, p.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.State != matches.StateRejected || got.Version != p.Version || len(got.History) != len(p.History) {
		t.Errorf("after a refused unreject: %+v", got)
	}
	// Nor can the database revive it: a purged match has no transaction.
	if err := f.exec("UPDATE payment_matches SET state = 'suggested', decided_by_kind = NULL, decided_by_user = NULL, decided_by_via = NULL, decided_at = NULL WHERE id = ?", p.ID); err == nil {
		t.Error("a purged rejected match revived directly in the database")
	}
}
