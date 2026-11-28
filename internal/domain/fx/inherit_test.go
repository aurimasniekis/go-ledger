package fx_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/fx"
)

// A job that replaces another after a settings change inherits its run
// history (visible freshness, the manual gap) and, after a success, waits out
// the rest of its interval instead of fetching from the provider at once.
func TestInheritCarriesRunHistoryAndDefersTheFirstCycle(t *testing.T) {
	e := newJobEnv(t, "USD", "GBP")
	old := e.job
	old.Now = func() time.Time { return *e.clock }
	st, err := old.Request(t.Context())
	if err != nil || st.Outcome != fx.RunSucceeded {
		t.Fatalf("manual run: %+v %v", st, err)
	}
	calls := len(e.prov.Calls())
	*e.clock = e.clock.Add(30 * time.Second)

	next := &fx.RefreshJob{Service: old.Service, Target: old.Target, Currencies: old.Currencies, Interval: 24 * time.Hour,
		Now: old.Now}
	next.Inherit(old)
	if got, ok := next.Last(); !ok || got != st {
		t.Errorf("last run not inherited: %+v %v", got, ok)
	}
	if !next.LastSuccess().Equal(old.LastSuccess()) || next.LastSuccess().IsZero() {
		t.Errorf("last success %v, want %v", next.LastSuccess(), old.LastSuccess())
	}
	// The manual gap still holds on the new job.
	var tooSoon *fx.TooSoonError
	if _, err := next.Request(t.Context()); !errors.As(err, &tooSoon) {
		t.Fatalf("manual request after a rebuild: %v, want too soon", err)
	}

	waits := make(chan time.Duration, 4)
	next.After = func(d time.Duration) <-chan time.Time { waits <- d; return make(chan time.Time) }
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan error, 1)
	go func() { done <- next.Run(ctx) }()
	if w := <-waits; w != 24*time.Hour-30*time.Second {
		t.Errorf("first wait %v, want what is left of the interval", w)
	}
	cancel()
	if err := <-done; !errors.Is(err, context.Canceled) {
		t.Errorf("run ended with %v", err)
	}
	if n := len(e.prov.Calls()); n != calls {
		t.Errorf("the rebuilt job fetched at once: %d calls, want %d", n, calls)
	}
}

// After a failed last run nothing is deferred: the new job tries at once.
func TestInheritAfterAFailureRunsAtOnce(t *testing.T) {
	e := newJobEnv(t, "USD")
	old := e.job
	old.Now = func() time.Time { return *e.clock }
	e.prov.SetDown(errors.New("down"))
	if st, _ := old.Request(t.Context()); st.Outcome == fx.RunSucceeded {
		t.Fatalf("setup: %+v", st)
	}
	next := &fx.RefreshJob{Service: old.Service, Target: old.Target, Currencies: old.Currencies, Interval: time.Hour, Now: old.Now}
	next.Inherit(old)
	waits := make(chan time.Duration, 4)
	next.After = func(d time.Duration) <-chan time.Time { waits <- d; return make(chan time.Time) }
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan error, 1)
	go func() { done <- next.Run(ctx) }()
	<-waits // the first (scheduled) cycle ran and now waits
	cancel()
	if err := <-done; !errors.Is(err, context.Canceled) {
		t.Errorf("run ended with %v", err)
	}
	if got, _ := next.Last(); got.Trigger != fx.TriggerScheduled {
		t.Errorf("no scheduled run happened: %+v", got)
	}
}
