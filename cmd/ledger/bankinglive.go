package main

import (
	"context"
	"log/slog"
	"sync"
	"sync/atomic"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/config"
	"github.com/aurimasniekis/go-ledger/internal/domain/bankconnect"
	"github.com/aurimasniekis/go-ledger/internal/domain/bankimport"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/providers/enablebanking"
	"github.com/aurimasniekis/go-ledger/internal/settings"
)

// bankingLive holds the banking group's values that change at runtime
// (ADR-0066 point 16) for the components that read them per operation: the
// connection service, the outlook and the month summary. The scheduler is
// told directly (bindBanking).
type bankingLive struct {
	cfg   atomic.Pointer[config.Banking]
	provs atomic.Pointer[map[string]banking.Provider]

	// build makes the Enable Banking adapters; a seam for tests.
	build func(config.EnableBanking) ([]*enablebanking.Provider, error)
	// mu guards builtURL and failed, which decide whether a write rebuilds.
	mu sync.Mutex
	// builtURL is the base_url the current adapters were built for; failed
	// is set when the last rebuild failed and no adapters are in force, so
	// the next banking write retries instead of trusting the stored value.
	builtURL string
	failed   bool
}

// rebuildError is the error a failed rebuild reports: the stable code
// adapter_rebuild_failed and nothing else (the cause names the address).
type rebuildError struct{}

func (rebuildError) Error() string     { return "rebuilding the Enable Banking applications failed" }
func (rebuildError) ApplyCode() string { return "adapter_rebuild_failed" }

func newBankingLive(c config.Banking, providers map[string]banking.Provider) *bankingLive {
	b := &bankingLive{}
	b.cfg.Store(&c)
	b.provs.Store(&providers)
	b.build = bankingProviders
	b.builtURL = c.EnableBanking.BaseURL
	return b
}

// Connect returns the connection service's settings in force now.
func (b *bankingLive) Connect() bankconnect.Settings {
	c := b.cfg.Load()
	return bankconnect.Settings{RedirectURL: c.RedirectURL, ConsentTTL: c.ConsentTTL, StaleAfter: c.StaleAfter, RefreshCooldown: c.Refresh.RequestCooldown}
}

// StaleAfter is banking.stale_after in force now.
func (b *bankingLive) StaleAfter() time.Duration { return b.cfg.Load().StaleAfter }

// Providers returns the adapters in force now.
func (b *bankingLive) Providers() map[string]banking.Provider { return *b.provs.Load() }

// bindBanking makes the banking group live. After a write commits: the
// intervals, backoff and staleness reach the scheduler's next pass, the
// refresh switch its next poll, and the consent time to live, cooldown,
// staleness and redirect address the next operation of the connection
// service. A new shared base_url rebuilds the Enable Banking adapters; when
// that fails the previous adapters are not kept (ADR-0066 point 17), so the
// failure is visible as apply_state failed and connections show no provider
// until it is fixed. Nothing here logs a value: the base URL and the redirect
// address are sensitive, so the log names only the keys that changed. The
// returned function removes the subscription.
func bindBanking(svc *settings.Service, b *bankingLive, sched *bankimport.Scheduler, log *slog.Logger) (cancel func()) {
	return svc.Subscribe(func(_ context.Context, snap *settings.Snapshot) error {
		next := snap.Config().Banking
		sched.Configure(bankimport.Live{Interval: next.Refresh.Interval, MaxBackoff: next.Refresh.MaxBackoff, StaleAfter: next.StaleAfter})
		sched.SetEnabled(next.Refresh.Enabled)
		var rebuildErr error
		b.mu.Lock()
		defer b.mu.Unlock()
		// A failed rebuild stays failed: the next write retries, whatever it
		// changed, until the adapters are built (ADR-0066 point 17).
		if b.failed || next.EnableBanking.BaseURL != b.builtURL {
			ps, err := b.build(next.EnableBanking)
			if err != nil {
				empty := map[string]banking.Provider{}
				b.provs.Store(&empty)
				sched.SetProviders(empty)
				b.failed = true
				rebuildErr = rebuildError{}
				log.Error("rebuilding the Enable Banking applications failed", "key", "banking.enable_banking.base_url")
			} else {
				m := providerMap(ps)
				b.failed, b.builtURL = false, next.EnableBanking.BaseURL
				b.provs.Store(&m)
				sched.SetProviders(m)
				log.Info("Enable Banking applications rebuilt", "key", "banking.enable_banking.base_url", "applications", len(ps))
			}
		}
		b.cfg.Store(&next)
		log.Info("banking settings applied", "refresh_enabled", next.Refresh.Enabled, "refresh_interval", next.Refresh.Interval.String(),
			"max_backoff", next.Refresh.MaxBackoff.String(), "request_cooldown", next.Refresh.RequestCooldown.String(),
			"consent_ttl", next.ConsentTTL.String(), "stale_after", next.StaleAfter.String())
		return rebuildErr
	}, "banking")
}
