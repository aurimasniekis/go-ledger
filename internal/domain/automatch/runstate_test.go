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
	"github.com/aurimasniekis/go-ledger/internal/domain/matches"
	"github.com/aurimasniekis/go-ledger/internal/domain/rules"
)

// ruleList is a RuleSource with fixed rules and a skipped count.
type ruleList struct {
	rs      []rules.Compiled
	skipped int
}

func (r ruleList) Active(context.Context) ([]rules.Compiled, []rules.Ref, error) {
	return r.rs, skippedRefs(r.skipped), nil
}

// skippedRefs names n rules that no longer compile.
func skippedRefs(n int) []rules.Ref {
	var out []rules.Ref
	for i := range n {
		out = append(out, rules.Ref{ID: fmt.Sprintf("skipped%d", i), Version: 1})
	}
	return out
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

// recordingRules is a RuleSource that also records the rules' outcomes.
type recordingRules struct {
	ruleList
	runs [][]rules.RunRecord
	err  error
}

func (r *recordingRules) RecordRuns(_ context.Context, runs []rules.RunRecord) error {
	r.runs = append(r.runs, runs)
	return r.err
}

func (r *recordingRules) last(t *testing.T) map[string]rules.LastRun {
	t.Helper()
	if len(r.runs) == 0 {
		t.Fatal("nothing recorded")
	}
	out := map[string]rules.LastRun{}
	for _, rec := range r.runs[len(r.runs)-1] {
		out[rec.RuleID] = rec.LastRun
	}
	return out
}

func counts(e, m, errs int) *rules.RunCounts {
	return &rules.RunCounts{Evaluated: e, Matched: m, Errors: errs}
}

func sameRun(got, want rules.LastRun) bool {
	if (got.Counts == nil) != (want.Counts == nil) || (got.Counts != nil && *got.Counts != *want.Counts) {
		return false
	}
	return got.At.Equal(want.At) && got.RuleVersion == want.RuleVersion && got.Outcome == want.Outcome && slices.Equal(got.Reasons, want.Reasons) && got.Reasons != nil
}

// ADR-0106: every run that loaded its rules records each active rule's
// outcome: what it was evaluated on and matched, incomplete with a reason, or
// failed (not compiled, or the run failed) without counts.
func TestRunRecordsEachRulesOutcome(t *testing.T) {
	now := time.Date(2026, 10, 28, 9, 0, 0, 0, time.UTC)
	clock := func() time.Time { return now }
	matching := rule(t, "r1", "tx.currency == 'EUR'", false, 1)
	matching.Version = 3
	never := rule(t, "r2", "tx.currency == 'USD'", false, 2)
	failing := rule(t, "r3", "decimal_cmp(tx.description, '1') == 0", false, 3)
	never.Version, failing.Version = 1, 1
	snap := Snapshot{
		Transactions: []Transaction{booked("t1", "-800.00", "2026-10-02", ""), booked("t2", "-12.00", "2026-10-05", "")},
		Occurrences:  []Occurrence{occ("o1", "Rent", "800.00", "2026-10-01")},
	}

	// Success: counts per rule; a failing evaluation makes its rule incomplete.
	src := &recordingRules{ruleList: ruleList{rs: []rules.Compiled{matching, never, failing}, skipped: 1}}
	if _, err := runEngine(t, &fakeStore{snap: snap}, src, nil, clock).Run(context.Background()); err != nil {
		t.Fatal(err)
	}
	got := src.last(t)
	for id, want := range map[string]rules.LastRun{
		"r1":       {At: now, RuleVersion: 3, Outcome: rules.RunComplete, Counts: counts(2, 2, 0), Reasons: []string{}},
		"r2":       {At: now, RuleVersion: 1, Outcome: rules.RunComplete, Counts: counts(2, 0, 0), Reasons: []string{}},
		"r3":       {At: now, RuleVersion: 1, Outcome: rules.RunIncomplete, Counts: counts(2, 0, 2), Reasons: []string{ReasonEvaluationErrors}},
		"skipped0": {At: now, RuleVersion: 1, Outcome: rules.RunFailed, Reasons: []string{rules.ReasonNotCompiled}},
	} {
		if !sameRun(got[id], want) {
			t.Errorf("%s: %+v, want %+v", id, got[id], want)
		}
	}
	if len(got) != 4 {
		t.Errorf("recorded %d rules, want 4", len(got))
	}

	// Failure before planning: every loaded rule failed, without counts.
	now = now.Add(time.Hour)
	src.runs = nil
	if _, err := runEngine(t, &failingSnapshotStore{err: errors.New("disk I/O error")}, src, nil, clock).Run(context.Background()); err == nil {
		t.Fatal("no error")
	}
	got = src.last(t)
	for id, want := range map[string]rules.LastRun{
		"r1":       {At: now, RuleVersion: 3, Outcome: rules.RunFailed, Reasons: []string{rules.ReasonRunFailed}},
		"r3":       {At: now, RuleVersion: 1, Outcome: rules.RunFailed, Reasons: []string{rules.ReasonRunFailed}},
		"skipped0": {At: now, RuleVersion: 1, Outcome: rules.RunFailed, Reasons: []string{rules.ReasonNotCompiled}},
	} {
		if !sameRun(got[id], want) {
			t.Errorf("snapshot failure %s: %+v, want %+v", id, got[id], want)
		}
	}

	// Failure while applying the plan: the rules were evaluated, but nothing
	// the run decided holds, so they failed too.
	now = now.Add(time.Hour)
	src = &recordingRules{ruleList: ruleList{rs: []rules.Compiled{matching}}}
	st := &fakeStore{snap: rentSnapshot(), refuse: map[string]error{"create-confirmed:t1>o1": errors.New("disk I/O error")}}
	if _, err := runEngine(t, st, src, nil, clock).Run(context.Background()); err == nil {
		t.Fatal("no error")
	}
	if got := src.last(t)["r1"]; !sameRun(got, rules.LastRun{At: now, RuleVersion: 3, Outcome: rules.RunFailed, Reasons: []string{rules.ReasonRunFailed}}) {
		t.Errorf("apply failure: %+v", got)
	}

	// A recording error is logged; the run's result stands.
	src = &recordingRules{ruleList: ruleList{rs: []rules.Compiled{matching}}, err: errors.New("disk full")}
	if _, err := runEngine(t, &fakeStore{snap: snap}, src, nil, clock).Run(context.Background()); err != nil {
		t.Errorf("a recording error failed the run: %v", err)
	}

	// No rules loaded (rules unreadable): nothing recorded.
	src = &recordingRules{}
	e := New(&fakeStore{snap: snap}, Options{Today: func(context.Context) (calendar.Date, error) { return date("2026-10-28"), nil }, Rules: unreadableRules{src}, Now: clock})
	if _, err := e.Run(context.Background()); err == nil {
		t.Fatal("no error")
	}
	if len(src.runs) != 0 {
		t.Errorf("recorded without rules: %+v", src.runs)
	}
}

type unreadableRules struct{ *recordingRules }

func (unreadableRules) Active(context.Context) ([]rules.Compiled, []rules.Ref, error) {
	return nil, nil, errors.New("rules unreadable")
}

// A run that stops early marks the rules it did not reach on some pair
// incomplete with the stop reason; a rule evaluated on every pair before the
// stop stays complete.
func TestRunRecordsStoppedRulesIncomplete(t *testing.T) {
	big := Snapshot{}
	for i := range 320 {
		big.Transactions = append(big.Transactions, booked(fmt.Sprintf("t%04d", i), "-50.00", "2026-10-01", ""))
		big.Occurrences = append(big.Occurrences, occ(fmt.Sprintf("o%04d", i), "Streaming", "12.99", "2026-10-01"))
	}
	src := &recordingRules{ruleList: ruleList{rs: []rules.Compiled{rule(t, "r1", "false", false, 1), rule(t, "r2", "false", false, 2)}}}
	res, err := runEngine(t, &fakeStore{snap: big}, src, nil, nil, outlastingTheRun).Run(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(res.RulesIncompleteReasons, []string{ReasonEvaluationBudget}) {
		t.Fatalf("run: %+v", res)
	}
	for _, id := range []string{"r1", "r2"} {
		lr := src.last(t)[id]
		if lr.Outcome != rules.RunIncomplete || !slices.Equal(lr.Reasons, []string{ReasonEvaluationBudget}) || lr.Counts == nil || lr.Counts.Evaluated != RuleBudget/2 || lr.Counts.Matched != 0 {
			t.Errorf("%s: %+v (%+v)", id, lr, lr.Counts)
		}
	}
}

// saturatedSnapshot has more candidate pairs than the evaluation budget covers,
// so a run over it stops at the budget.
func saturatedSnapshot() Snapshot {
	big := Snapshot{}
	for i := range 320 {
		big.Transactions = append(big.Transactions, booked(fmt.Sprintf("t%04d", i), "-50.00", "2026-10-01", ""))
		big.Occurrences = append(big.Occurrences, occ(fmt.Sprintf("o%04d", i), "Streaming", "12.99", "2026-10-01"))
	}
	return big
}

// ctxStore is a fakeStore whose writes end with their context, as the store's
// write transactions do.
type ctxStore struct{ *fakeStore }

func (c ctxStore) Create(ctx context.Context, actor audit.Actor, n matches.New) (matches.Change, error) {
	if err := ctx.Err(); err != nil {
		return matches.Change{}, err
	}
	return c.fakeStore.Create(ctx, actor, n)
}

func (c ctxStore) ConfirmAuto(ctx context.Context, id string, expected int64, reason *string) (matches.Change, error) {
	if err := ctx.Err(); err != nil {
		return matches.Change{}, err
	}
	return c.fakeStore.ConfirmAuto(ctx, id, expected, reason)
}

func (c ctxStore) Reject(ctx context.Context, actor audit.Actor, id string, expected int64, reason *string) (matches.Change, error) {
	if err := ctx.Err(); err != nil {
		return matches.Change{}, err
	}
	return c.fakeStore.Reject(ctx, actor, id, expected, reason)
}

// A run whose engine deadline ended before it reached a rule records that rule
// as incomplete with time_limit, and counts nothing for it.
func TestRunRecordsTimeLimitPerRule(t *testing.T) {
	src := &recordingRules{ruleList: ruleList{rs: []rules.Compiled{rule(t, "r1", "false", false, 1)}}}
	expired := func(o *Options) { o.ruleDeadline = -time.Second }
	if _, err := runEngine(t, &fakeStore{snap: rentSnapshot()}, src, nil, nil, expired).Run(context.Background()); err != nil {
		t.Fatal(err)
	}
	got := src.last(t)["r1"]
	if got.Outcome != rules.RunIncomplete || !slices.Equal(got.Reasons, []string{ReasonTimeLimit}) || got.Counts == nil || got.Counts.Evaluated != 0 {
		t.Errorf("r1: %+v (%+v)", got, got.Counts)
	}
}

// A run whose context ends while it plans, with nothing left to write, records
// each rule as incomplete with cancelled.
func TestRunRecordsCancelledPerRule(t *testing.T) {
	snap := Snapshot{Transactions: []Transaction{booked("t1", "-19.90", "2026-10-13", "")}, Occurrences: []Occurrence{occ("o1", "Streaming", "12.99", "2026-10-01")}}
	src := &recordingRules{ruleList: ruleList{rs: []rules.Compiled{rule(t, "r1", "false", false, 1)}}}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	res, err := runEngine(t, &fakeStore{snap: snap}, src, nil, nil).Run(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(res.RulesIncompleteReasons, []string{ReasonCancelled}) {
		t.Fatalf("run: %+v", res)
	}
	got := src.last(t)["r1"]
	if got.Outcome != rules.RunIncomplete || !slices.Equal(got.Reasons, []string{ReasonCancelled}) || got.Counts == nil || got.Counts.Evaluated != 0 {
		t.Errorf("r1: %+v (%+v)", got, got.Counts)
	}
}

// A run cancelled while its plan still has writes fails in apply: its writes
// end with the context, so the run is failed and its rules record run_failed.
// This is why cancelled is per rule only when the run had nothing to write.
func TestRunRecordsCancelledWithWritesAsFailed(t *testing.T) {
	now := time.Date(2026, 10, 28, 9, 0, 0, 0, time.UTC)
	r1 := rule(t, "r1", "true", false, 1)
	r1.Version = 1
	src := &recordingRules{ruleList: ruleList{rs: []rules.Compiled{r1}}}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := runEngine(t, ctxStore{&fakeStore{snap: rentSnapshot()}}, src, nil, func() time.Time { return now }).Run(ctx); err == nil {
		t.Fatal("a cancelled run with writes to apply did not fail")
	}
	if got := src.last(t)["r1"]; !sameRun(got, rules.LastRun{At: now, RuleVersion: 1, Outcome: rules.RunFailed, Reasons: []string{rules.ReasonRunFailed}}) {
		t.Errorf("r1: %+v", got)
	}
}

// Per rule, the run's stop reason comes before evaluation_errors: the order of
// the run's own reasons.
func TestRunRecordsStopReasonBeforeErrorsPerRule(t *testing.T) {
	src := &recordingRules{ruleList: ruleList{rs: []rules.Compiled{rule(t, "r1", "decimal_cmp(tx.description, '1') == 0", false, 1)}}}
	if _, err := runEngine(t, &fakeStore{snap: saturatedSnapshot()}, src, nil, nil, outlastingTheRun).Run(context.Background()); err != nil {
		t.Fatal(err)
	}
	got := src.last(t)["r1"]
	want := []string{ReasonEvaluationBudget, ReasonEvaluationErrors}
	if got.Outcome != rules.RunIncomplete || !slices.Equal(got.Reasons, want) || got.Counts == nil || got.Counts.Errors == 0 || got.Counts.Matched != 0 {
		t.Errorf("r1: %+v (%+v), want reasons %v", got, got.Counts, want)
	}
}
