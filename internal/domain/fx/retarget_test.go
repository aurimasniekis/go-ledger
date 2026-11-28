package fx_test

import (
	"context"
	"errors"
	"sync/atomic"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/money"
)

// A reporting currency changed while the server runs reaches the job's next
// cycle without a restart (ADR-0066 point 16): Retarget runs it now, with the
// new target read at its start. While no currency is set the job is idle and
// fetches nothing.
func TestRetargetReachesTheNextCycle(t *testing.T) {
	e := newJobEnv(t, "USD", "GBP", "EUR")
	for _, c := range []string{"GBP", "EUR"} {
		e.prov.Publish(c, "USD", "1.2000", "2026-11-13", "ECB")
	}
	var target atomic.Pointer[money.Currency]
	set := func(code string) {
		var c money.Currency
		if code != "" {
			c = money.MustParseCurrency(code)
		}
		target.Store(&c)
	}
	set("EUR")
	e.job.Target = money.Currency{} // TargetFunc replaces it
	e.job.TargetFunc = func() money.Currency { return *target.Load() }
	waits := make(chan time.Duration, 8)
	e.job.After = func(d time.Duration) <-chan time.Time { waits <- d; return make(chan time.Time) } // never fires
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan error, 1)
	go func() { done <- e.job.Run(ctx) }()

	quotes := func(from int) []string {
		var out []string
		for _, c := range e.prov.Calls()[from:] {
			out = append(out, c.Base.Code()+">"+c.Quotes[0].Code())
		}
		return out
	}
	<-waits // first cycle done, to EUR
	if got := quotes(0); len(got) != 2 || got[0] != "USD>EUR" || got[1] != "GBP>EUR" {
		t.Fatalf("first cycle %v", got)
	}

	set("USD")
	e.job.Retarget()
	<-waits // the next cycle ran at once, to USD
	if got := quotes(2); len(got) != 2 || got[0] != "GBP>USD" || got[1] != "EUR>USD" {
		t.Fatalf("after the change %v", got)
	}
	if e.job.CurrentTarget().Code() != "USD" {
		t.Errorf("current target %s", e.job.CurrentTarget().Code())
	}

	// No currency: the job idles, fetching nothing.
	set("")
	e.job.Retarget()
	if d := <-waits; d != 24*time.Hour {
		t.Errorf("idle wait %v", d)
	}
	if n := len(e.prov.Calls()); n != 4 {
		t.Errorf("%d calls while idle, want 4 (none new)", n)
	}
	if _, err := e.job.Request(t.Context()); err == nil {
		t.Error("a manual refresh ran without a target")
	}
	set("EUR")
	e.job.Retarget()
	<-waits
	if n := len(e.prov.Calls()); n != 6 {
		t.Errorf("%d calls after a currency came back, want 6", n)
	}
	cancel()
	if err := <-done; !errors.Is(err, context.Canceled) {
		t.Errorf("Run = %v", err)
	}
}
