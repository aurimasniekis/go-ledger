package automatch

import (
	"context"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/matches"
)

type fakeAssist struct {
	mu    sync.Mutex
	pick  func(context.Context, Question) (Pick, Outcome)
	asked []Question
}

func (f *fakeAssist) Choose(ctx context.Context, q Question) (Pick, Outcome) {
	f.mu.Lock()
	f.asked = append(f.asked, q)
	f.mu.Unlock()
	return f.pick(ctx, q)
}

func (f *fakeAssist) count() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.asked)
}

func answer(p Pick, o Outcome) func(context.Context, Question) (Pick, Outcome) {
	return func(context.Context, Question) (Pick, Outcome) { return p, o }
}

// assistStore records what a run and the background pass write, with the
// identifiers and versions a real store returns.
type assistStore struct {
	mu        sync.Mutex
	snap      Snapshot
	calls     []string
	created   []matches.New
	rejected  []string
	failModel error // makes the creation of a model suggestion fail
	live      map[string]Existing
	settled   map[banking.TransactionID]bool // a person confirmed another match meanwhile
}

func (s *assistStore) TransactionMatches(_ context.Context, tx banking.TransactionID) ([]Existing, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []Existing
	for _, m := range s.live {
		if m.TransactionID == tx {
			out = append(out, m)
		}
	}
	if s.settled[tx] {
		out = append(out, Existing{ID: "person-" + string(tx), TransactionID: tx, State: matches.StateConfirmed, Origin: matches.OriginUser, Version: 2, ByPerson: true})
	}
	return out, nil
}

func (s *assistStore) Snapshot(context.Context, calendar.YearMonth) (Snapshot, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.snap, nil
}

func (s *assistStore) Create(_ context.Context, actor audit.Actor, n matches.New) (matches.Change, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if actor != audit.System {
		return matches.Change{}, errors.New("not the system")
	}
	if n.Origin == matches.OriginModel && n.State != matches.StateSuggested {
		return matches.Change{}, errors.New("a model suggestion is never confirmed")
	}
	if n.Origin == matches.OriginModel && s.failModel != nil {
		return matches.Change{}, s.failModel
	}
	s.calls = append(s.calls, "create-"+string(n.State)+":"+string(n.TransactionID)+">"+n.OccurrenceID)
	s.created = append(s.created, n)
	if s.live == nil {
		s.live = map[string]Existing{}
	}
	id := "m-" + string(n.TransactionID) + "-" + n.OccurrenceID
	s.live[id] = Existing{ID: id, TransactionID: n.TransactionID, OccurrenceID: n.OccurrenceID, State: n.State, Origin: n.Origin, Version: 1, BySystem: true}
	return matches.Change{Match: matches.Match{ID: "m-" + string(n.TransactionID) + "-" + n.OccurrenceID, Version: 1}}, nil
}

func (s *assistStore) ConfirmAuto(_ context.Context, id string, _ int64, _ *string) (matches.Change, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.calls = append(s.calls, "confirm:"+id)
	return matches.Change{}, nil
}

func (s *assistStore) Reject(_ context.Context, _ audit.Actor, id string, _ int64, _ *string) (matches.Change, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.rejected = append(s.rejected, id)
	if m, ok := s.live[id]; ok {
		m.State = matches.StateRejected
		s.live[id] = m
	}
	return matches.Change{}, nil
}

func (s *assistStore) origin(tx, occ string) matches.Origin {
	s.mu.Lock()
	defer s.mu.Unlock()
	var o matches.Origin
	for _, n := range s.created {
		if string(n.TransactionID) == tx && n.OccurrenceID == occ {
			o = n.Origin // the latest one is what stands, after a re-origin
		}
	}
	return o
}

func (s *assistStore) callsText() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return strings.Join(s.calls, " ")
}

func newAssistEngine(st *assistStore, a Assist, opts ...func(*Options)) *Engine {
	o := Options{Assist: a, Today: func(context.Context) (calendar.Date, error) { return date("2026-10-28"), nil }}
	for _, f := range opts {
		f(&o)
	}
	return New(st, o)
}

func ambiguousSnap() Snapshot {
	tx := booked("t1", "-50.00", "2026-10-03", "ACME TELECOM")
	tx.Description, tx.Counterparty = "ACME TELECOM", "SENTINEL-COUNTERPARTY"
	return Snapshot{
		Transactions: []Transaction{tx, booked("t2", "-800.00", "2026-10-02", "")},
		Occurrences:  []Occurrence{occ("o1", "Mobile", "50.00", "2026-10-03"), occ("o2", "Broadband", "50.00", "2026-10-04"), occ("o3", "Rent", "800.00", "2026-10-01")},
	}
}

func runAssist(t *testing.T, st *assistStore, a Assist, opts ...func(*Options)) (*Engine, Result) {
	t.Helper()
	e := newAssistEngine(st, a, opts...)
	res, err := e.Run(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	e.WaitAssist()
	return e, res
}

func TestAssistPickReoriginsThePendingSuggestionOnly(t *testing.T) {
	a := &fakeAssist{pick: answer(Pick{OccurrenceID: "o2", Provider: "typesafe", Model: "jev-1.14.0", Confidence: "0.82"}, OutcomePicked)}
	st := &assistStore{snap: ambiguousSnap()}
	_, res := runAssist(t, st, a)
	if st.origin("t1", "o2") != matches.OriginModel || st.origin("t1", "o1") != matches.OriginAutoRule {
		t.Errorf("created %+v", st.created)
	}
	// The pending rule suggestion of the picked pair was closed first; nothing else was.
	if len(st.rejected) != 1 || st.rejected[0] != "m-t1-o2" {
		t.Errorf("rejected %v", st.rejected)
	}
	// The exact, unambiguous payment is still the engine's own confirmation, never asked about.
	if a.count() != 1 || !strings.Contains(st.callsText(), "create-confirmed:t2>o3") {
		t.Errorf("asked %d, calls %s", a.count(), st.callsText())
	}
	if strings.Contains(st.callsText(), "create-confirmed:t1") {
		t.Errorf("an ambiguous payment was confirmed: %s", st.callsText())
	}
	// The run's own result counts only what it wrote itself.
	if res.Confirmed != 1 || res.Suggested != 2 {
		t.Errorf("result %+v", res)
	}
	q := a.asked[0]
	if q.Description != "ACME TELECOM" || len(q.Candidates) != 2 || q.Candidates[0].Name != "Mobile" {
		t.Errorf("question %+v", q)
	}
	if strings.Contains(strings.Join([]string{q.Description, q.Candidates[0].Name, q.Candidates[1].Name}, " "), "SENTINEL") {
		t.Error("counterparty reached the assist")
	}
}

// The model's pick keeps the engine's reason whole (D9 codes, similarity hint)
// and the rule link; the model part is separate.
func TestAssistPickKeepsEngineReasonAndRule(t *testing.T) {
	a := &fakeAssist{pick: answer(Pick{OccurrenceID: "o2", Provider: "typesafe", Model: "m", Confidence: "0.5"}, OutcomePicked)}
	st := &assistStore{snap: ambiguousSnap()}
	runAssist(t, st, a)
	var orig, model matches.New
	for _, n := range st.created {
		if n.OccurrenceID == "o2" && n.Origin == matches.OriginAutoRule {
			orig = n
		}
		if n.OccurrenceID == "o2" && n.Origin == matches.OriginModel {
			model = n
		}
	}
	if orig.Reason == nil || model.Reason == nil {
		t.Fatalf("created %+v", st.created)
	}
	if !strings.HasPrefix(*model.Reason, *orig.Reason+" ") || !strings.Contains(*orig.Reason, "several_occurrences") {
		t.Errorf("engine reason lost: %q vs %q", *model.Reason, *orig.Reason)
	}
	if !strings.HasSuffix(*model.Reason, "["+ModelMarker[1:]+": typesafe, m, confidence 0.5]") {
		t.Errorf("model part %q", *model.Reason)
	}
	if model.RuleID != orig.RuleID {
		t.Errorf("rule %q became %q", orig.RuleID, model.RuleID)
	}
}

func TestModelReasonTruncatesOnlyTheModelPart(t *testing.T) {
	base := "automatic match not confirmed: several_occurrences (2 candidate occurrences for this transaction); description similarity 40/100 (a hint only)"
	long := Pick{Provider: "p[x]", Model: strings.Repeat("é", 400), Confidence: "0.9"}
	got := modelReason(base, long)
	if len(got) > matches.MaxReason || !strings.HasPrefix(got, base+" [model suggestion: p") || !strings.HasSuffix(got, "]") || strings.Contains(got[len(base):], "[x]") {
		t.Errorf("got %d bytes: %q", len(got), got)
	}
	// With almost no room only the bare marker, or nothing, is added; the base is never cut.
	tight := strings.Repeat("a", matches.MaxReason-5)
	if got := modelReason(tight, long); got != tight {
		t.Errorf("tight base changed: %d bytes", len(got))
	}
	room := strings.Repeat("a", matches.MaxReason-len(ModelMarker)-2)
	if got := modelReason(room, long); got != room+" "+ModelMarker+"]" {
		t.Errorf("got %q", got[len(room):])
	}
}

func TestAssistNoAnswerLeavesRuleSuggestions(t *testing.T) {
	for name, pick := range map[string]func(context.Context, Question) (Pick, Outcome){
		"none of these": answer(Pick{}, OutcomeNoPick),
		"unknown pick":  answer(Pick{OccurrenceID: "elsewhere"}, OutcomePicked),
		"outage":        answer(Pick{}, OutcomeUnavailable),
		"no consent":    answer(Pick{}, OutcomeNoConsent),
	} {
		t.Run(name, func(t *testing.T) {
			st := &assistStore{snap: ambiguousSnap()}
			_, res := runAssist(t, st, &fakeAssist{pick: pick})
			if st.origin("t1", "o1") != matches.OriginAutoRule || st.origin("t1", "o2") != matches.OriginAutoRule || len(st.rejected) != 0 || len(st.created) != 3 {
				t.Errorf("created %+v rejected %v", st.created, st.rejected)
			}
			if res.Suggested != 2 || res.Confirmed != 1 {
				t.Errorf("result %+v", res)
			}
		})
	}
}

// A slow assist never delays the run's writes: the confirmation and the rule
// suggestions are stored, and Run has returned, while the question is open.
func TestSlowAssistDoesNotDelayTheRun(t *testing.T) {
	release := make(chan struct{})
	entered := make(chan struct{}, 1)
	a := &fakeAssist{pick: func(ctx context.Context, _ Question) (Pick, Outcome) {
		entered <- struct{}{}
		select {
		case <-release:
		case <-ctx.Done():
		}
		return Pick{OccurrenceID: "o2", Provider: "p", Model: "m"}, OutcomePicked
	}}
	st := &assistStore{snap: ambiguousSnap()}
	e := newAssistEngine(st, a)
	done := make(chan Result)
	go func() { res, _ := e.Run(context.Background()); done <- res }()
	var res Result
	select {
	case res = <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("Run waited for the model question")
	}
	<-entered
	if res.Confirmed != 1 || res.Suggested != 2 || !strings.Contains(st.callsText(), "create-confirmed:t2>o3") {
		t.Errorf("result %+v, calls %s", res, st.callsText())
	}
	// Another run is not queued behind the open question either.
	if _, err := e.Run(context.Background()); err != nil {
		t.Fatal(err)
	}
	close(release)
	e.WaitAssist()
	if st.origin("t1", "o2") != matches.OriginModel {
		t.Errorf("created %+v", st.created)
	}
}

func manyAmbiguous(n int) Snapshot {
	var snap Snapshot
	for i := range n {
		id := string(rune('a'+i%26)) + string(rune('a'+i/26))
		snap.Transactions = append(snap.Transactions, booked("t"+id, "-50.00", "2026-10-03", ""))
	}
	snap.Occurrences = []Occurrence{occ("o1", "Mobile", "50.00", "2026-10-03"), occ("o2", "Broadband", "50.00", "2026-10-04")}
	return snap
}

func TestAssistIsBoundedAndTheRestWaitsForTheNextPass(t *testing.T) {
	a := &fakeAssist{pick: answer(Pick{}, OutcomeNoPick)}
	st := &assistStore{snap: manyAmbiguous(MaxAssistQuestions + 5)}
	e, _ := runAssist(t, st, a)
	if a.count() != MaxAssistQuestions {
		t.Fatalf("asked %d, want %d", a.count(), MaxAssistQuestions)
	}
	// The next run has nothing new; the five that were not reached are asked now.
	st.snap = Snapshot{}
	if _, err := e.Run(context.Background()); err != nil {
		t.Fatal(err)
	}
	e.WaitAssist()
	if a.count() != MaxAssistQuestions+5 {
		t.Errorf("asked %d after the second pass", a.count())
	}
}

func TestAssistStopsAfterTheFirstOutageAndRetriesLater(t *testing.T) {
	outage := true
	var mu sync.Mutex
	a := &fakeAssist{pick: func(context.Context, Question) (Pick, Outcome) {
		mu.Lock()
		defer mu.Unlock()
		if outage {
			return Pick{}, OutcomeTimeout
		}
		return Pick{}, OutcomeNoPick
	}}
	st := &assistStore{snap: manyAmbiguous(6)}
	e, _ := runAssist(t, st, a)
	if a.count() != 1 {
		t.Fatalf("asked %d after an outage, want 1", a.count())
	}
	mu.Lock()
	outage = false
	mu.Unlock()
	st.snap = Snapshot{}
	if _, err := e.Run(context.Background()); err != nil {
		t.Fatal(err)
	}
	e.WaitAssist()
	if a.count() != 1+6 {
		t.Errorf("asked %d, want the whole queue (6) after the outage ended", a.count()-1)
	}
}

func TestAssistGivesUpAfterRepeatedOutagesAndOnNoConsent(t *testing.T) {
	for _, tc := range []struct {
		out  Outcome
		want int
	}{{OutcomeTimeout, MaxAssistAttempts}, {OutcomeNoConsent, 1}, {OutcomeDisabled, 1}, {OutcomeBudget, 1}} {
		a := &fakeAssist{pick: answer(Pick{}, tc.out)}
		st := &assistStore{snap: manyAmbiguous(1)}
		e, _ := runAssist(t, st, a)
		st.snap = Snapshot{}
		for range 6 {
			if _, err := e.Run(context.Background()); err != nil {
				t.Fatal(err)
			}
			e.WaitAssist()
		}
		if a.count() != tc.want {
			t.Errorf("%s: asked %d, want %d", tc.out, a.count(), tc.want)
		}
	}
}

func TestAssistPassHasOneOverallDeadline(t *testing.T) {
	a := &fakeAssist{pick: func(ctx context.Context, _ Question) (Pick, Outcome) {
		<-ctx.Done()
		return Pick{}, OutcomeTimeout
	}}
	st := &assistStore{snap: manyAmbiguous(5)}
	start := time.Now()
	runAssist(t, st, a, func(o *Options) { o.AssistDeadline = 50 * time.Millisecond })
	if time.Since(start) > 5*time.Second || a.count() != 1 {
		t.Errorf("took %s, asked %d", time.Since(start), a.count())
	}
}

func TestAssistShutdownEndsThePassWithoutWrites(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	a := &fakeAssist{pick: func(c context.Context, _ Question) (Pick, Outcome) {
		cancel()
		return Pick{OccurrenceID: "o2", Provider: "p", Model: "m"}, OutcomePicked
	}}
	st := &assistStore{snap: ambiguousSnap()}
	runAssist(t, st, a, func(o *Options) { o.AssistContext = ctx })
	if len(st.rejected) != 0 {
		t.Errorf("rejected %v during shutdown", st.rejected)
	}
}

func TestAssistRestoresTheRuleSuggestionWhenTheModelOneIsNotStored(t *testing.T) {
	a := &fakeAssist{pick: answer(Pick{OccurrenceID: "o2", Provider: "p", Model: "m"}, OutcomePicked)}
	st := &assistStore{snap: ambiguousSnap(), failModel: errors.New("boom")}
	runAssist(t, st, a)
	if st.origin("t1", "o2") != matches.OriginAutoRule || len(st.created) != 4 {
		t.Errorf("created %+v", st.created)
	}
}

func TestNoAssistIsUnchanged(t *testing.T) {
	st := &assistStore{snap: ambiguousSnap()}
	runAssist(t, st, nil)
	for _, n := range st.created {
		if n.Origin != matches.OriginAutoRule {
			t.Errorf("%s has origin %s", n.OccurrenceID, n.Origin)
		}
	}
}

// N runs during an open pass add no goroutine and ask nothing; when the open
// pass ends in an outage the queue waits for a later run: one question in all.
func TestRunsDuringAnOpenPassAreCoalescedAndAnOutageAsksOnce(t *testing.T) {
	release := make(chan struct{})
	entered := make(chan struct{}, 8)
	a := &fakeAssist{pick: func(context.Context, Question) (Pick, Outcome) {
		entered <- struct{}{}
		<-release
		return Pick{}, OutcomeTimeout
	}}
	st := &assistStore{snap: manyAmbiguous(1)}
	e := newAssistEngine(st, a)
	if _, err := e.Run(context.Background()); err != nil {
		t.Fatal(err)
	}
	<-entered
	const n = 5
	for i := range n {
		st.mu.Lock()
		st.snap = manyAmbiguous(1)
		st.snap.Transactions[0].ID = banking.TransactionID("x" + string(rune('a'+i)))
		st.mu.Unlock()
		if _, err := e.Run(context.Background()); err != nil {
			t.Fatal(err)
		}
	}
	e.retryMu.Lock()
	queued := len(e.retry)
	e.retryMu.Unlock()
	if queued != n {
		t.Errorf("%d groups queued, want %d", queued, n)
	}
	close(release)
	e.WaitAssist()
	if a.count() != 1 {
		t.Fatalf("asked %d, want exactly 1", a.count())
	}
	// A later run, after the pass ended, starts the next pass.
	st.mu.Lock()
	st.snap = Snapshot{}
	st.mu.Unlock()
	if _, err := e.Run(context.Background()); err != nil {
		t.Fatal(err)
	}
	e.WaitAssist()
	if a.count() != 2 {
		t.Errorf("asked %d after the later run, want 2 (it stops at its first outage too)", a.count())
	}
}

// Without groups no pass starts.
func TestNoGroupsStartNoPass(t *testing.T) {
	a := &fakeAssist{pick: answer(Pick{}, OutcomeNoPick)}
	st := &assistStore{snap: Snapshot{}}
	e, _ := runAssist(t, st, a)
	e.retryMu.Lock()
	open := e.assistOpen
	e.retryMu.Unlock()
	if open || a.count() != 0 {
		t.Errorf("open %v asked %d", open, a.count())
	}
}

// A provider refusal (a revoked key) stops the pass and is not retried.
func TestAssistRefusalStopsAndIsNotQueued(t *testing.T) {
	a := &fakeAssist{pick: answer(Pick{}, OutcomeRejected)}
	st := &assistStore{snap: manyAmbiguous(4)}
	e, _ := runAssist(t, st, a)
	st.snap = Snapshot{}
	for range 3 {
		if _, err := e.Run(context.Background()); err != nil {
			t.Fatal(err)
		}
		e.WaitAssist()
	}
	if a.count() != 1 {
		t.Errorf("asked %d, want 1", a.count())
	}
}

// A transaction a person confirmed while it waited is never sent to the assist.
func TestAssistSkipsATransactionSettledMeanwhile(t *testing.T) {
	a := &fakeAssist{pick: answer(Pick{}, OutcomeTimeout)}
	st := &assistStore{snap: manyAmbiguous(1)}
	e, _ := runAssist(t, st, a) // queued after the outage
	st.mu.Lock()
	st.settled = map[banking.TransactionID]bool{st.snap.Transactions[0].ID: true}
	st.snap = Snapshot{}
	st.mu.Unlock()
	if _, err := e.Run(context.Background()); err != nil {
		t.Fatal(err)
	}
	e.WaitAssist()
	if a.count() != 1 {
		t.Errorf("asked %d, want 1: the settled transaction was sent again", a.count())
	}
}
