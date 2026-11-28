package bankimport

import (
	"context"
	"sync/atomic"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
)

// The banking group's intervals apply from the next pass (ADR-0066 point 16):
// the wait after a success and the failure backoff cap follow Configure.
func TestConfigureChangesIntervalAndBackoffLive(t *testing.T) {
	now := time.Date(2026, time.November, 21, 9, 0, 0, 0, time.UTC)
	s := NewScheduler(fakeSchedule{}, refuses{}, nil, SchedulerOptions{Interval: 6 * time.Hour, MaxBackoff: 6 * time.Hour, FailureBackoff: 15 * time.Minute})
	ok := []banking.RefreshRun{{Outcome: banking.RefreshSucceeded, FinishedAt: now}}
	if p := s.derive(ok, now); p.state != ScheduleWaiting || !p.at.Equal(now.Add(6*time.Hour)) {
		t.Fatalf("before: %+v", p)
	}
	s.Configure(Live{Interval: 2 * time.Hour, MaxBackoff: 30 * time.Minute, StaleAfter: 48 * time.Hour})
	if p := s.derive(ok, now); !p.at.Equal(now.Add(2 * time.Hour)) {
		t.Errorf("after the interval changed: %+v", p)
	}
	failed := []banking.RefreshRun{{Outcome: banking.RefreshFailed, FinishedAt: now}, {Outcome: banking.RefreshFailed, FinishedAt: now.Add(-time.Hour)}, {Outcome: banking.RefreshFailed, FinishedAt: now.Add(-2 * time.Hour)}}
	// Three failures: 15m, 30m, 60m, capped at the new 30m.
	if p := s.derive(failed, now); p.state != ScheduleBackoff || !p.at.Equal(now.Add(30*time.Minute)) {
		t.Errorf("backoff under the new cap: %+v", p)
	}
	if got := s.Live(); got.StaleAfter != 48*time.Hour || got.Interval != 2*time.Hour {
		t.Errorf("Live: %+v", got)
	}
	// Zero values fall back to the defaults, as at construction.
	s.Configure(Live{})
	if got := s.Live(); got.Interval != DefaultInterval || got.MaxBackoff != DefaultMaxBackoff || got.StaleAfter != banking.DefaultStaleAfter {
		t.Errorf("defaults: %+v", got)
	}
}

// countingSchedule counts the passes (a pass lists the connections first).
type countingSchedule struct {
	fakeSchedule
	n atomic.Int32
}

func (c *countingSchedule) Connections(ctx context.Context) ([]banking.Connection, error) {
	c.n.Add(1)
	return c.fakeSchedule.Connections(ctx)
}

// While banking.refresh.enabled is false, Run makes no pass and Status is
// empty; switching it on starts passing at the next poll.
func TestRunMakesNoPassWhileDisabled(t *testing.T) {
	st := &countingSchedule{fakeSchedule: fakeSchedule{conns: []banking.Connection{{ID: "conn-1", Application: "app", Status: banking.ConnectionActive}}}}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	waits := 0
	var s *Scheduler
	s = NewScheduler(st, refuses{}, map[string]banking.Provider{"app": stubProvider{}}, SchedulerOptions{
		Wait: func(ctx context.Context, d time.Duration) error {
			waits++
			switch waits {
			case 3:
				if n := st.n.Load(); n != 0 {
					t.Errorf("%d passes while disabled", n)
				}
				if len(s.Status()) != 0 {
					t.Errorf("status while disabled: %v", s.Status())
				}
				s.SetEnabled(true)
			case 5:
				cancel()
			}
			return ctx.Err()
		},
	})
	s.SetEnabled(false)
	s.Run(ctx)
	if n := st.n.Load(); n == 0 {
		t.Error("no pass after it was switched on")
	}
	if !s.Enabled() {
		t.Error("not enabled")
	}
	s.SetEnabled(false)
	if s.Enabled() || len(s.Status()) != 0 {
		t.Errorf("after switching off: %v %v", s.Enabled(), s.Status())
	}
}

// recordingRefresher records the provider each refresh used.
type recordingRefresher struct{ got []banking.Provider }

func (r *recordingRefresher) Refresh(_ context.Context, _ banking.ConnectionID, p banking.Provider) (Result, error) {
	r.got = append(r.got, p)
	return Result{}, nil
}

type namedStub struct {
	banking.Provider
	name string
}

func (n namedStub) Capabilities() banking.Capabilities {
	return banking.Capabilities{Application: "app"}
}

// A rebuilt adapter set (a new base URL) is used by the next pass.
func TestSetProvidersReachesTheNextPass(t *testing.T) {
	now := time.Date(2026, time.November, 21, 9, 0, 0, 0, time.UTC)
	st := fakeSchedule{conns: []banking.Connection{{ID: "conn-1", Application: "app", Status: banking.ConnectionActive}}}
	rr := &recordingRefresher{}
	first, second := namedStub{name: "first"}, namedStub{name: "second"}
	s := NewScheduler(st, rr, map[string]banking.Provider{"app": first}, SchedulerOptions{Now: func() time.Time { return now }})
	s.Pass(context.Background())
	s.SetProviders(map[string]banking.Provider{"app": second})
	s.next = map[banking.ConnectionID]time.Time{} // forget the in-memory floor between passes
	s.Pass(context.Background())
	if len(rr.got) < 2 || rr.got[0].(namedStub).name != "first" || rr.got[len(rr.got)-1].(namedStub).name != "second" {
		t.Fatalf("providers used: %+v", rr.got)
	}
}

// hookSchedule runs a hook inside Connections, that is during a pass.
type hookSchedule struct {
	fakeSchedule
	hook func()
}

func (h *hookSchedule) Connections(ctx context.Context) ([]banking.Connection, error) {
	if h.hook != nil {
		h.hook()
	}
	return h.fakeSchedule.Connections(ctx)
}

// Refreshing switched off during a pass must not leave a schedule behind: the
// pass finishing afterwards does not store its status.
func TestPassDoesNotStoreStatusWhenDisabledMidPass(t *testing.T) {
	st := &hookSchedule{fakeSchedule: fakeSchedule{conns: []banking.Connection{{ID: "conn-1", Application: "app", Status: banking.ConnectionActive}}}}
	s := NewScheduler(st, refuses{}, map[string]banking.Provider{"app": stubProvider{}}, SchedulerOptions{})
	st.hook = func() { s.SetEnabled(false) }
	s.Pass(context.Background())
	if got := s.Status(); len(got) != 0 {
		t.Fatalf("stale schedule after a mid-pass switch off: %v", got)
	}
	// A pass while enabled still stores it.
	st.hook = nil
	s.SetEnabled(true)
	s.Pass(context.Background())
	if len(s.Status()) != 1 {
		t.Errorf("no status while enabled: %v", s.Status())
	}
}
