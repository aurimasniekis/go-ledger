package automatch

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/rules"
)

// ruleList is a RuleSource with fixed rules and a skipped count.
type ruleList struct {
	rs      []rules.Compiled
	skipped int
}

func (r ruleList) Active(context.Context) ([]rules.Compiled, int, error) {
	return r.rs, r.skipped, nil
}

func runEngine(t *testing.T, st Store, src RuleSource, rec Recorder, now func() time.Time, opts ...func(*Options)) *Engine {
	t.Helper()
	o := Options{Today: func(context.Context) (calendar.Date, error) { return date("2026-10-28"), nil }, Rules: src, Recorder: rec, Now: now}
	for _, f := range opts {
		f(&o)
	}
	return New(st, o)
}

// outlastingTheRun is an engine rule deadline no test run reaches: the
// evaluation budget alone decides when a run stops, whatever the machine's load.
func outlastingTheRun(o *Options) { o.ruleDeadline = time.Hour }

func rentSnapshot() Snapshot {
	return Snapshot{
		Transactions: []Transaction{booked("t1", "-800.00", "2026-10-02", "")},
		Occurrences:  []Occurrence{occ("o1", "Rent", "800.00", "2026-10-01")},
	}
}

// A rule whose Program errors on a pair makes the run incomplete with the
// reason evaluation_errors, and the reasons keep one fixed order when several
// combine: the stop reason, evaluation_errors, rules_skipped.
func TestEngineRunReportsEvaluationErrors(t *testing.T) {
	failing := rule(t, "r1", "decimal_cmp(tx.description, '1') == 0", false, 1)
	res, err := runEngine(t, &fakeStore{snap: rentSnapshot()}, ruleList{rs: []rules.Compiled{failing}}, nil, nil).Run(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if !res.RulesIncomplete || !slices.Equal(res.RulesIncompleteReasons, []string{ReasonEvaluationErrors}) {
		t.Fatalf("evaluation error alone: %+v", res)
	}
	if res.Confirmed != 0 || res.Suggested != 1 {
		t.Errorf("the pair the rule could not judge is only suggested: %+v", res)
	}

	res, err = runEngine(t, &fakeStore{snap: rentSnapshot()}, ruleList{rs: []rules.Compiled{failing}, skipped: 1}, nil, nil).Run(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if want := []string{ReasonEvaluationErrors, ReasonRulesSkipped}; !slices.Equal(res.RulesIncompleteReasons, want) {
		t.Errorf("errors + skipped: %v, want %v", res.RulesIncompleteReasons, want)
	}

	// All three: the budget is reached (every evaluation fails), a rule was skipped.
	big := Snapshot{}
	for i := range 320 {
		big.Transactions = append(big.Transactions, booked(fmt.Sprintf("t%04d", i), "-50.00", "2026-10-01", ""))
		big.Occurrences = append(big.Occurrences, occ(fmt.Sprintf("o%04d", i), "Streaming", "12.99", "2026-10-01"))
	}
	res, err = runEngine(t, &fakeStore{snap: big}, ruleList{rs: []rules.Compiled{failing}, skipped: 1}, nil, nil, outlastingTheRun).Run(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if want := []string{ReasonEvaluationBudget, ReasonEvaluationErrors, ReasonRulesSkipped}; !slices.Equal(res.RulesIncompleteReasons, want) {
		t.Errorf("budget + errors + skipped: %v, want %v", res.RulesIncompleteReasons, want)
	}
}

// The engine's own rule deadline is reported as time_limit, alone and with the
// other reasons, through the same ordering.
func TestEngineRunReportsTimeLimit(t *testing.T) {
	failing := rule(t, "r1", "decimal_cmp(tx.description, '1') == 0", false, 1)
	expired := func(o *Options) { o.ruleDeadline = -time.Second }
	res, err := runEngine(t, &fakeStore{snap: rentSnapshot()}, ruleList{rs: []rules.Compiled{failing}}, nil, nil, expired).Run(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if !res.RulesIncomplete || !slices.Equal(res.RulesIncompleteReasons, []string{ReasonTimeLimit}) {
		t.Errorf("engine deadline: %+v", res)
	}
}

// A caller's deadline is a cancellation; only the engine's own deadline is time_limit.
func TestCallerDeadlineReportsCancelled(t *testing.T) {
	snap := Snapshot{Transactions: []Transaction{booked("t1", "-19.90", "2026-10-13", "")}, Occurrences: []Occurrence{occ("o1", "Streaming", "12.99", "2026-10-01")},
		Rules: []rules.Compiled{rule(t, "r1", "true", false, 1)}}
	past, cancel := context.WithDeadline(context.Background(), time.Now().Add(-time.Second))
	defer cancel()
	if r := planWithDeadline(past, snap, time.Minute); r.ruleStop != ReasonCancelled {
		t.Errorf("caller deadline: stop reason %q, want %q", r.ruleStop, ReasonCancelled)
	}
	if r := planWithDeadline(context.Background(), snap, -time.Second); r.ruleStop != ReasonTimeLimit {
		t.Errorf("engine deadline: stop reason %q, want %q", r.ruleStop, ReasonTimeLimit)
	}
	// Both ended: the caller's context wins.
	if r := planWithDeadline(past, snap, -time.Second); r.ruleStop != ReasonCancelled {
		t.Errorf("both ended: stop reason %q, want %q", r.ruleStop, ReasonCancelled)
	}
}

type failingSnapshotStore struct {
	fakeStore
	err error
}

func (f *failingSnapshotStore) Snapshot(context.Context, calendar.YearMonth) (Snapshot, error) {
	return Snapshot{}, f.err
}

// A run that fails before or during apply is recorded as failed, at the time it failed;
// a later successful run clears the flag.
func TestLatestRunRecordsFailures(t *testing.T) {
	boom := errors.New("disk I/O error")
	now := time.Date(2026, 10, 28, 9, 0, 0, 0, time.UTC)
	clock := func() time.Time { return now }

	// Before planning.
	e := runEngine(t, &failingSnapshotStore{err: boom}, nil, nil, clock)
	if _, err := e.Run(context.Background()); !errors.Is(err, boom) {
		t.Fatalf("err %v", err)
	}
	if l := e.Latest(); !l.Ran || !l.Failed || !l.At.Equal(now) || l.Result.RulesIncompleteReasons == nil {
		t.Errorf("snapshot failure: %+v", l)
	}

	// During apply.
	st := &fakeStore{snap: rentSnapshot(), refuse: map[string]error{"create-confirmed:t1>o1": boom}}
	e = runEngine(t, st, nil, nil, clock)
	now = now.Add(time.Hour)
	if _, err := e.Run(context.Background()); !errors.Is(err, boom) {
		t.Fatalf("err %v", err)
	}
	if l := e.Latest(); !l.Failed || !l.At.Equal(now) {
		t.Errorf("apply failure: %+v", l)
	}

	// Recovery.
	st.refuse = nil
	now = now.Add(time.Hour)
	if _, err := e.Run(context.Background()); err != nil {
		t.Fatal(err)
	}
	if l := e.Latest(); l.Failed || !l.At.Equal(now) {
		t.Errorf("after a successful run: %+v", l)
	}
}

type captureRecorder struct{ events []audit.Event }

func (c *captureRecorder) Record(_ context.Context, e audit.Event) error {
	c.events = append(c.events, e)
	return nil
}

// payment_matching.run carries rules_incomplete, counts only.
func TestRequestAuditsRulesIncomplete(t *testing.T) {
	for _, skipped := range []int{0, 1} {
		rec := &captureRecorder{}
		e := runEngine(t, &fakeStore{snap: rentSnapshot()}, ruleList{skipped: skipped}, rec, nil)
		if _, err := e.Request(context.Background(), audit.System); err != nil {
			t.Fatal(err)
		}
		want := fmt.Sprint(skipped > 0)
		if len(rec.events) != 1 || rec.events[0].Details["rules_incomplete"] != want {
			t.Errorf("skipped=%d: %+v", skipped, rec.events)
		}
		if len(rec.events[0].Details) != 5 {
			t.Errorf("details should be counts only: %v", rec.events[0].Details)
		}
	}
}
