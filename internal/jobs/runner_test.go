package jobs_test

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	domjobs "github.com/aurimasniekis/go-ledger/internal/domain/jobs"
	"github.com/aurimasniekis/go-ledger/internal/jobs"
	"github.com/aurimasniekis/go-ledger/internal/store"
	jobstore "github.com/aurimasniekis/go-ledger/internal/store/jobs"
)

const bankA, bankB = "01JD3Y4C8V9M2Q7W5R6T0XZA01", "01JD3Y4C8V9M2Q7W5R6T0XZB02"

type clock struct{ t time.Time }

func (c *clock) now() time.Time { c.t = c.t.Add(time.Second); return c.t }

func setup(t *testing.T) (*jobs.Runner, *jobstore.Store, *store.DB, *clock) {
	t.Helper()
	db, err := store.Open(context.Background(), filepath.Join(t.TempDir(), "l.db"), store.Options{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	c := &clock{time.Date(2026, 3, 1, 8, 0, 0, 0, time.UTC)}
	st := jobstore.New(db)
	return jobs.New(context.Background(), st, slog.New(slog.DiscardHandler), c.now), st, db, c
}

func run(r *jobs.Runner, job domjobs.Name, subject string, do func(context.Context, *domjobs.Run) error) error {
	if do == nil {
		do = func(context.Context, *domjobs.Run) error { return nil }
	}
	return r.Run(context.Background(), job, subject, domjobs.TriggerSchedule, audit.System, do)
}

func list(t *testing.T, st *jobstore.Store, f jobs.Filter) []jobs.Record {
	t.Helper()
	out, err := st.List(context.Background(), f)
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func TestRunIsStoredWithItsCountsAndLines(t *testing.T) {
	r, st, _, _ := setup(t)
	err := run(r, domjobs.BankRefresh, bankA, func(ctx context.Context, run *domjobs.Run) error {
		run.Count("new", 4)
		run.Log().InfoContext(ctx, "account refreshed", "new", 4, "account_id", bankB, "code", "ok")
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	got := list(t, st, jobs.Filter{Job: domjobs.BankRefresh})
	if len(got) != 1 || got[0].State != jobs.StateSucceeded || got[0].Subject != bankA || got[0].Counts["new"] != 4 || got[0].EndedAt == nil || got[0].By.Kind != audit.ActorSystem {
		t.Fatalf("stored %+v", got)
	}
	lines, err := r.Lines(context.Background(), got[0].ID, 0, 0)
	if err != nil || len(lines) != 1 {
		t.Fatalf("lines %v %v", lines, err)
	}
	if l := lines[0]; l.Message != "account refreshed" || l.Attrs["new"] != float64(4) || l.Attrs["account_id"] != bankB || l.Attrs["code"] != "ok" {
		t.Errorf("line %+v", l)
	}
}

// Marked data must not reach the stored history, whatever the work hands to
// its logger (the plan's section 9).
func TestLinesKeepNoBankTextNameAmountOrSecret(t *testing.T) {
	r, st, _, _ := setup(t)
	const marked = "ZZMARKED"
	err := run(r, domjobs.Alerts, "", func(ctx context.Context, run *domjobs.Run) error {
		log := run.Log().With("merchant", marked, "description", marked)
		log.WarnContext(ctx, "something went wrong", "error", errors.New(marked), "name", marked, "amount", 731999, "balance_minor", 731999,
			"token", marked, "code", marked+" text", "account_id", marked, "kind", marked, slog.Group("bank", slog.String("text", marked)), "any", struct{ A string }{marked})
		return errors.New(marked)
	})
	if err == nil {
		t.Fatal("the work's error was lost")
	}
	got := list(t, st, jobs.Filter{})
	lines, err := r.Lines(context.Background(), got[0].ID, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	all := got[0].ErrorCode
	for _, l := range lines {
		all += l.Message
		for k, v := range l.Attrs {
			all += " " + k + "=" + strings.TrimSpace(toString(v))
		}
	}
	if strings.Contains(all, marked) || strings.Contains(all, "731999") {
		t.Errorf("the history holds marked data: %q", all)
	}
	if got[0].State != jobs.StateFailed || got[0].ErrorCode != "failed" {
		t.Errorf("state %s code %s", got[0].State, got[0].ErrorCode)
	}
}

func toString(v any) string { return fmt.Sprint(v) }

func TestOverlapIsRefusedPerSubject(t *testing.T) {
	r, _, _, _ := setup(t)
	err := run(r, domjobs.BankRefresh, bankA, func(context.Context, *domjobs.Run) error {
		if err := run(r, domjobs.BankRefresh, bankA, nil); !errors.Is(err, domjobs.ErrRunning) {
			t.Errorf("the same bank again: %v", err)
		}
		if !r.Running(domjobs.BankRefresh, "") || !r.Running(domjobs.BankRefresh, bankA) || r.Running(domjobs.BankRefresh, bankB) {
			t.Error("Running is wrong")
		}
		return run(r, domjobs.BankRefresh, bankB, nil)
	})
	if err != nil {
		t.Fatal(err)
	}
}

func TestOutcomes(t *testing.T) {
	r, st, _, _ := setup(t)
	for _, c := range []struct {
		err   error
		state jobs.State
		code  string
	}{
		{jobs.Fail("consent_expired", errors.New("x")), jobs.StateFailed, "consent_expired"},
		{jobs.Partial("some_failed", nil), jobs.StatePartial, "some_failed"},
		{context.Canceled, jobs.StateStopped, "cancelled"},
		{context.DeadlineExceeded, jobs.StateFailed, "timeout"},
		{jobs.Fail("Not A Code", nil), jobs.StateFailed, "failed"},
	} {
		_ = run(r, domjobs.Alerts, "", func(context.Context, *domjobs.Run) error { return c.err })
		got := list(t, st, jobs.Filter{Limit: 1})[0]
		if got.State != c.state || got.ErrorCode != c.code {
			t.Errorf("%v: %s %s, want %s %s", c.err, got.State, got.ErrorCode, c.state, c.code)
		}
	}
	func() {
		defer func() { _ = recover() }()
		_ = run(r, domjobs.Alerts, "", func(context.Context, *domjobs.Run) error { panic("x") })
	}()
	if got := list(t, st, jobs.Filter{Limit: 1})[0]; got.State != jobs.StateFailed || got.ErrorCode != "panic" {
		t.Errorf("a panic: %+v", got)
	}
	if r.Running(domjobs.Alerts, "") {
		t.Error("still running after a panic")
	}
}

func TestAnIdleCheckIsNotKept(t *testing.T) {
	r, st, _, _ := setup(t)
	if err := run(r, domjobs.Alerts, "", func(_ context.Context, run *domjobs.Run) error { run.Idle(); return nil }); err != nil {
		t.Fatal(err)
	}
	if got := list(t, st, jobs.Filter{}); len(got) != 0 {
		t.Fatalf("kept %+v", got)
	}
	s, err := r.Status(context.Background(), domjobs.Alerts)
	if err != nil || s.LastLooked.IsZero() || s.LastRun != nil {
		t.Errorf("status %+v %v", s, err)
	}
}

func TestARunLeftOpenIsInterruptedAtStart(t *testing.T) {
	r, st, _, _ := setup(t)
	open := jobs.Record{ID: "01JD3Y4C8V9M2Q7W5R6T0XZC03", Job: domjobs.ExchangeRates, Trigger: domjobs.TriggerStartup, By: audit.System, StartedAt: time.Date(2026, 2, 28, 0, 0, 0, 0, time.UTC)}
	if err := st.Start(context.Background(), open); err != nil {
		t.Fatal(err)
	}
	r.Recover(context.Background())
	got, err := r.Get(context.Background(), open.ID)
	if err != nil || got.State != jobs.StateInterrupted || got.EndedAt == nil {
		t.Fatalf("%+v %v", got, err)
	}
}

func TestFailureToStoreNeverStopsTheWork(t *testing.T) {
	r, _, db, _ := setup(t)
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	ran := false
	if err := run(r, domjobs.Alerts, "", func(context.Context, *domjobs.Run) error { ran = true; return nil }); err != nil || !ran {
		t.Fatalf("ran %v, err %v", ran, err)
	}
}

func TestLinesAreCapped(t *testing.T) {
	r, st, _, _ := setup(t)
	_ = run(r, domjobs.Alerts, "", func(ctx context.Context, run *domjobs.Run) error {
		for range 620 {
			run.Log().InfoContext(ctx, strings.Repeat("é", 600))
		}
		return nil
	})
	lines, err := r.Lines(context.Background(), list(t, st, jobs.Filter{})[0].ID, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(lines) != 500 || lines[499].Level != "warn" || lines[499].Attrs["dropped"] != float64(121) || len([]rune(lines[0].Message)) != 500 {
		t.Errorf("%d lines, last %+v", len(lines), lines[len(lines)-1])
	}
}

func TestCleanUpKeepsTheNewestOfEachJobAndSubject(t *testing.T) {
	r, st, _, c := setup(t)
	for range 4 {
		_ = run(r, domjobs.BankRefresh, bankA, nil)
		_ = run(r, domjobs.BankRefresh, bankB, nil)
		_ = run(r, domjobs.Alerts, "", nil)
	}
	n, err := st.Prune(context.Background(), c.now(), 3)
	if err != nil || n != 3 {
		t.Fatalf("pruned %d, %v; want 3", n, err)
	}
	// Nothing older than the cut-off goes.
	n, err = st.Prune(context.Background(), time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC), 0)
	if err != nil || n != 0 {
		t.Fatalf("pruned %d, %v; want none", n, err)
	}
	subjects, err := st.Subjects(context.Background(), domjobs.BankRefresh)
	if err != nil || len(subjects) != 2 {
		t.Errorf("subjects %v %v", subjects, err)
	}
	if got := list(t, st, jobs.Filter{Job: domjobs.BankRefresh, Subject: bankA}); len(got) != 3 {
		t.Errorf("%d runs of bank A", len(got))
	}
}

func TestStartByHand(t *testing.T) {
	r, st, _, _ := setup(t)
	ctx := context.Background()
	by := audit.Actor{Kind: audit.ActorUser, UserID: bankA}
	for job, want := range map[domjobs.Name]error{"nothing": jobs.ErrUnknownJob, domjobs.EventPublishing: jobs.ErrNotStartable, domjobs.Alerts: jobs.ErrUnavailable} {
		if err := r.Start(ctx, job, "", 0, by); !errors.Is(err, want) {
			t.Errorf("%s: %v, want %v", job, err, want)
		}
	}
	release, entered := make(chan struct{}), make(chan struct{})
	r.Register(domjobs.Assistant, jobs.Control{Start: func(ctx context.Context, by audit.Actor, subject string, count int) {
		_ = r.Run(ctx, domjobs.Assistant, subject, domjobs.TriggerPerson, by, func(_ context.Context, run *domjobs.Run) error {
			run.Count("items", count)
			close(entered)
			<-release
			return nil
		})
	}})
	if err := r.Start(ctx, domjobs.Assistant, "", 0, by); !errors.Is(err, jobs.ErrNeedsCount) {
		t.Errorf("without a count: %v", err)
	}
	if err := r.Start(ctx, domjobs.Assistant, "", 7, by); err != nil {
		t.Fatal(err)
	}
	if err := r.Start(ctx, domjobs.Assistant, "", 7, by); !errors.Is(err, domjobs.ErrRunning) {
		t.Errorf("a second start: %v", err)
	}
	<-entered
	close(release)
	r.Wait()
	got := list(t, st, jobs.Filter{})
	if len(got) != 1 || got[0].Trigger != domjobs.TriggerPerson || got[0].By.UserID != bankA || got[0].Counts["items"] != 7 {
		t.Errorf("%+v", got)
	}
}

// Two banks refresh at the same time: each run names its bank, and one bank
// failing again and again is reported while the other succeeds.
func TestOneBankFailsWhileAnotherSucceeds(t *testing.T) {
	r, st, _, _ := setup(t)
	for range 3 {
		bStarted := make(chan struct{})
		release := make(chan struct{})
		done := make(chan error, 1)
		go func() {
			done <- run(r, domjobs.BankRefresh, bankB, func(context.Context, *domjobs.Run) error {
				close(bStarted)
				<-release
				return nil
			})
		}()
		<-bStarted
		_ = run(r, domjobs.BankRefresh, bankA, func(context.Context, *domjobs.Run) error {
			return jobs.Fail("unavailable", errors.New("x"))
		})
		close(release)
		if err := <-done; err != nil {
			t.Fatal(err)
		}
	}
	for _, c := range []struct {
		bank  string
		state jobs.State
	}{{bankA, jobs.StateFailed}, {bankB, jobs.StateSucceeded}} {
		n := 0
		for _, rec := range list(t, st, jobs.Filter{Job: domjobs.BankRefresh}) {
			if rec.Subject == c.bank && rec.State == c.state {
				n++
			}
		}
		if n != 3 {
			t.Errorf("bank %s: %d runs %s, want 3", c.bank, n, c.state)
		}
	}
	failing, err := r.Failing(context.Background(), 3)
	if err != nil || len(failing) != 1 || failing[0].Subject != bankA || failing[0].Times != 3 {
		t.Fatalf("failing %+v %v", failing, err)
	}
}
