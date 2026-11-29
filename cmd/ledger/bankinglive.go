package main

import (
	"context"
	"log/slog"
	"sync"
	"sync/atomic"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/bankapps"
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
	// noted is set once the first registry build of the process has been
	// through the stored applications: only that build writes the
	// connections log line.
	noted bool
	// apps lists the enabled stored bank applications with their opened keys
	// (task S7); nil means there are none. sched is told about every new
	// adapter set. status is the apply state of each stored application by
	// name; an application not in it is applied.
	apps   func(context.Context) ([]bankapps.Runtime, error)
	sched  *bankimport.Scheduler
	status map[string]bankapps.ApplyState
	// log is where Reload logs; the default logger when nil.
	log *slog.Logger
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
	// The scheduler is attached now, not at the first banking write: a change
	// to a stored bank application reaches it through Reload at any time.
	b.SetScheduler(sched)
	return svc.Subscribe(func(ctx context.Context, snap *settings.Snapshot) error {
		next := snap.Config().Banking
		sched.Configure(bankimport.Live{Interval: next.Refresh.Interval, MaxBackoff: next.Refresh.MaxBackoff, StaleAfter: next.StaleAfter})
		sched.SetEnabled(next.Refresh.Enabled)
		var rebuildErr error
		b.mu.Lock()
		defer b.mu.Unlock()
		// A failed rebuild stays failed: the next write retries, whatever it
		// changed, until the adapters are built (ADR-0066 point 17). The
		// shared base_url reaches every application without an address of its
		// own, so a change of it rebuilds them all.
		if b.failed || next.EnableBanking.BaseURL != b.builtURL {
			rebuildErr = b.rebuildLocked(ctx, next.EnableBanking, log)
		}
		b.cfg.Store(&next)
		log.Info("banking settings applied", "refresh_enabled", next.Refresh.Enabled, "refresh_interval", next.Refresh.Interval.String(),
			"max_backoff", next.Refresh.MaxBackoff.String(), "request_cooldown", next.Refresh.RequestCooldown.String(),
			"consent_ttl", next.ConsentTTL.String(), "stale_after", next.StaleAfter.String())
		return rebuildErr
	}, "banking")
}

// SetScheduler attaches the scheduler every rebuilt adapter set is handed to,
// and gives it the adapters in force now.
func (b *bankingLive) SetScheduler(s *bankimport.Scheduler) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.sched = s
	if s != nil {
		s.SetProviders(*b.provs.Load())
	}
}

// SetApps connects the stored bank applications (task S7): the adapters are
// built for them too, and Reload rebuilds after one of them changes.
func (b *bankingLive) SetApps(apps func(context.Context) ([]bankapps.Runtime, error)) {
	b.mu.Lock()
	b.apps = apps
	b.mu.Unlock()
}

// Reload rebuilds the adapters from the configuration in force and the stored
// applications. It is the bank-application service's applier: called after a
// write to an application commits, and once at start. A failure is returned
// and shown as the application's apply state; the failed state stays sticky,
// so the next banking or application write retries.
func (b *bankingLive) Reload(ctx context.Context) error {
	log := b.log
	if log == nil {
		log = slog.Default()
	}
	return b.reload(ctx, log)
}

func (b *bankingLive) reload(ctx context.Context, log *slog.Logger) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.rebuildLocked(ctx, b.cfg.Load().EnableBanking, log)
}

// Status is the apply state of the stored application named name.
func (b *bankingLive) Status(name string) bankapps.ApplyState {
	b.mu.Lock()
	defer b.mu.Unlock()
	if st, ok := b.status[name]; ok {
		return st
	}
	return bankapps.ApplyState{State: bankapps.StateApplied}
}

// rebuildLocked builds the configured and the stored applications' adapters
// and publishes them; b.mu is held. It returns a rebuildError only when the
// whole set could not be built (the configured applications, or reading the
// stored ones): the previous adapters are then not kept (point 17). One stored
// application that fails (its key does not open, its address is refused, its
// name is a configured one's) is left out and shown failed with a code, and
// the others still work. Nothing here names a value: the log carries the
// application's name and the code.
func (b *bankingLive) rebuildLocked(ctx context.Context, eb config.EnableBanking, log *slog.Logger) error {
	now := time.Now().UTC()
	status := map[string]bankapps.ApplyState{}
	var rts []bankapps.Runtime
	var appsErr error
	if b.apps != nil {
		rts, appsErr = b.apps(ctx)
	}
	fail := func(code string) error {
		empty := map[string]banking.Provider{}
		b.provs.Store(&empty)
		if b.sched != nil {
			b.sched.SetProviders(empty)
		}
		for _, rt := range rts {
			status[rt.Name] = bankapps.ApplyState{State: bankapps.StateFailed, Code: code, At: now}
		}
		b.status, b.failed = status, true
		return rebuildError{}
	}
	if appsErr != nil {
		log.Error("reading the stored bank applications failed", "code", bankapps.CodeRebuildFailed)
		return fail(bankapps.CodeRebuildFailed)
	}
	ps, err := b.build(eb)
	if err != nil {
		log.Error("rebuilding the Enable Banking applications failed", "key", "banking.enable_banking.base_url")
		return fail(bankapps.CodeRebuildFailed)
	}
	m := providerMap(ps)
	for _, rt := range rts {
		st := bankapps.ApplyState{State: bankapps.StateApplied, At: now}
		code := rt.Code
		if _, taken := m[rt.Name]; code == "" && taken {
			code = bankapps.CodeNameConflict
		}
		if code == "" && rt.Refused {
			// Connections record this name with another mode or environment:
			// the application must not take them over (C-S7c-shadow).
			code = bankapps.CodeAdoptionRefused
		}
		if code == "" {
			p, err := storedProvider(rt, eb.BaseURL)
			if err != nil {
				code = bankapps.CodeRebuildFailed
			} else {
				m[rt.Name] = p
				if !b.noted && rt.Connections > 0 {
					// First build only, neutral: the count includes the application's own connections, and
					// nothing here can tell a takeover from a restart.
					log.Info("stored bank application serves connections recording its name", "application", rt.Name, "connections", rt.Connections)
				}
			}
		}
		if code != "" {
			st = bankapps.ApplyState{State: bankapps.StateFailed, Code: code, At: now}
			log.Error("a stored bank application is not in force", "application", rt.Name, "code", code)
		}
		status[rt.Name] = st
	}
	b.status, b.failed, b.builtURL = status, false, eb.BaseURL
	b.noted = true
	b.provs.Store(&m)
	if b.sched != nil {
		b.sched.SetProviders(m)
	}
	log.Info("Enable Banking applications rebuilt", "key", "banking.enable_banking.base_url", "applications", len(m))
	return nil
}
