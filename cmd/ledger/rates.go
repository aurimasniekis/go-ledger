package main

import (
	"context"
	"database/sql"
	"fmt"
	"log/slog"
	"net/http"
	"sync"
	"sync/atomic"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/config"
	"github.com/aurimasniekis/go-ledger/internal/domain/fx"
	moneypkg "github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/httpapi"
	"github.com/aurimasniekis/go-ledger/internal/providers/frankfurter"
	"github.com/aurimasniekis/go-ledger/internal/settings"
	"github.com/aurimasniekis/go-ledger/internal/store"
	"github.com/aurimasniekis/go-ledger/internal/store/fxrates"
)

// buildRates builds the exchange-rate service (FX2, ADR-0046) and, when
// rates.enabled, the daily refresh job. reporting returns the reporting
// currency in force: the job reads it at every cycle and stays idle, fetching
// nothing, while it is unset (ADR-0066 point 16: the currency is a runtime
// setting).
//
// The service is always built: it reads the cache, so rates retrieved while
// the provider was enabled stay usable (and visibly aged) after it is turned
// off, and with an empty cache every conversion says no_provider. Only
// rates.enabled gives it a provider. Nothing contacts Frankfurter at startup:
// the first request or the job's first cycle does.
func buildRates(cfg config.Rates, reporting func() moneypkg.Currency, db *store.DB, now func() time.Time, log *slog.Logger) (*fx.Service, *fx.RefreshJob, error) {
	opts := fx.Options{
		Freshness: fx.Freshness{RefreshAfter: cfg.RefreshInterval, StaleAfter: cfg.StaleAfter},
		Now:       now, Log: log,
		ProviderName: frankfurter.Name, Source: frankfurter.NormalizeSource(cfg.Source),
	}
	var provider fx.Provider
	if cfg.Enabled {
		c, err := frankfurter.New(frankfurter.Options{
			BaseURL: cfg.BaseURL, Source: cfg.Source, Timeout: cfg.Timeout, Now: now,
			// Never follow a redirect: a base URL that redirects would send
			// the request somewhere the operator did not configure.
			HTTPClient: &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }},
		})
		if err != nil {
			return nil, nil, fmt.Errorf("exchange rates: %w", err)
		}
		provider = c
	}
	svc, err := fx.NewService(fxrates.New(db), provider, opts)
	if err != nil {
		return nil, nil, fmt.Errorf("exchange rates: %w", err)
	}
	if provider == nil {
		return svc, nil, nil
	}
	return svc, &fx.RefreshJob{
		Service: svc, TargetFunc: reporting, Interval: cfg.RefreshInterval, Log: log,
		Currencies: func(ctx context.Context) ([]moneypkg.Currency, error) { return currenciesInUse(ctx, db) },
	}, nil
}

// currenciesInUse lists the distinct currencies of bank accounts, balances
// and commitments: the ones a converted total may need a rate for.
func currenciesInUse(ctx context.Context, db *store.DB) ([]moneypkg.Currency, error) {
	var out []moneypkg.Currency
	err := db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		out = out[:0]
		rows, err := tx.QueryContext(ctx, `SELECT currency FROM bank_accounts UNION SELECT currency FROM bank_balance_snapshots UNION SELECT currency FROM commitments ORDER BY 1`)
		if err != nil {
			return err
		}
		defer func() { _ = rows.Close() }()
		for rows.Next() {
			var code string
			if err := rows.Scan(&code); err != nil {
				return err
			}
			c, err := moneypkg.ParseCurrency(code)
			if err != nil {
				return err
			}
			out = append(out, c)
		}
		return rows.Err()
	})
	if err != nil {
		return nil, fmt.Errorf("listing currencies in use: %w", err)
	}
	return out, nil
}

// ratesState is one build of the rate service and its refresh job.
type ratesState struct {
	svc      *fx.Service
	job      *fx.RefreshJob // nil unless rates.enabled
	interval time.Duration
	// endpoint identifies what the job's run history belongs to: provider,
	// source and base URL. A rebuild with the same endpoint inherits it.
	endpoint string
}

func ratesEndpoint(cfg config.Rates) string {
	if !cfg.Enabled {
		return ""
	}
	return frankfurter.Name + "|" + frankfurter.NormalizeSource(cfg.Source) + "|" + cfg.BaseURL
}

// ratesLive is the rates group in force (ADR-0066 point 16). The service and
// the refresh job are rebuilt whole when the group changes: the old job is
// stopped and waited for, a conversion in flight finishes with the service it
// started with, and everything that asks afterwards (the outlook, the rates
// routes, the metrics gauge) gets the new one. It implements the conversion
// and policy interfaces by forwarding to the current service.
type ratesLive struct {
	cur   atomic.Pointer[ratesState]
	build func(config.Rates) (*fx.Service, *fx.RefreshJob, error)
	// onBuilt is told of every new service (the provider-configured gauge).
	onBuilt func(*fx.Service)
	log     *slog.Logger

	mu     sync.Mutex // guards the job goroutine below
	ctx    context.Context
	cancel context.CancelFunc
	done   chan struct{}
}

func newRatesLive(cfg config.Rates, build func(config.Rates) (*fx.Service, *fx.RefreshJob, error), onBuilt func(*fx.Service), log *slog.Logger) (*ratesLive, error) {
	svc, job, err := build(cfg)
	if err != nil {
		return nil, err
	}
	r := &ratesLive{build: build, onBuilt: onBuilt, log: log}
	r.cur.Store(&ratesState{svc: svc, job: job, interval: cfg.RefreshInterval, endpoint: ratesEndpoint(cfg)})
	if onBuilt != nil {
		onBuilt(svc)
	}
	return r, nil
}

func (r *ratesLive) state() *ratesState { return r.cur.Load() }

// Service returns the rate service in force.
func (r *ratesLive) Service() *fx.Service { return r.state().svc }

// Job returns the refresh job in force; nil while rates are disabled.
func (r *ratesLive) Job() *fx.RefreshJob { return r.state().job }

// Interval is rates.refresh_interval in force.
func (r *ratesLive) Interval() time.Duration { return r.state().interval }

// Refresher is the job in force for the routes: nil, not a typed nil, when
// there is none.
func (r *ratesLive) Refresher() httpapi.RatesRefresher {
	if j := r.state().job; j != nil {
		return j
	}
	return nil
}

// Retarget wakes the job in force after the reporting currency changed.
func (r *ratesLive) Retarget() {
	if j := r.state().job; j != nil {
		j.Retarget()
	}
}

func (r *ratesLive) Convert(ctx context.Context, from moneypkg.Money, to moneypkg.Currency) (fx.Conversion, error) {
	return r.state().svc.Convert(ctx, from, to)
}

func (r *ratesLive) ConvertCached(ctx context.Context, from moneypkg.Money, to moneypkg.Currency) (fx.Conversion, error) {
	return r.state().svc.ConvertCached(ctx, from, to)
}

func (r *ratesLive) StaleReason(rate fx.Rate) fx.Reason { return r.state().svc.StaleReason(rate) }
func (r *ratesLive) Freshness() fx.Freshness            { return r.state().svc.Freshness() }
func (r *ratesLive) HasProvider() bool                  { return r.state().svc.HasProvider() }
func (r *ratesLive) ProviderName() string               { return r.state().svc.ProviderName() }
func (r *ratesLive) Source() string                     { return r.state().svc.Source() }

// Start runs the job in force until ctx ends, and runs each job built later.
func (r *ratesLive) Start(ctx context.Context) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.ctx = ctx
	r.startLocked()
}

func (r *ratesLive) startLocked() {
	job := r.state().job
	if job == nil || r.ctx == nil || r.ctx.Err() != nil {
		return
	}
	ctx, cancel := context.WithCancel(r.ctx)
	done := make(chan struct{})
	r.cancel, r.done = cancel, done
	go func() { defer close(done); _ = job.Run(ctx) }()
}

func (r *ratesLive) stopLocked() {
	if r.cancel != nil {
		r.cancel()
		<-r.done
		r.cancel, r.done = nil, nil
	}
}

// Wait returns once the job goroutine has ended; the caller cancelled the
// context given to Start first.
func (r *ratesLive) Wait() {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.done != nil {
		<-r.done
	}
}

// Apply rebuilds the service and the job from cfg. A build error changes
// nothing: the service in force keeps running.
//
// Apply holds r.mu (and, as a settings subscriber, the settings write lock)
// while it waits for the old job goroutine. That wait is bounded: the job's
// context is cancelled first and every provider call honours it, so the wait
// ends within the in-flight HTTP call's cancellation, never a full refresh. A
// manual refresh runs on the request's goroutine, not the job's, so it is not
// waited for: a job cycle queued behind it leaves the run semaphore as soon as
// its context ends, and the manual run finishes with the old job.
func (r *ratesLive) Apply(cfg config.Rates) error {
	svc, job, err := r.build(cfg)
	if err != nil {
		return err
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	r.stopLocked()
	// The run history (last run, last success, last manual request) follows
	// the job while provider, source and base URL are unchanged, so a write
	// that only tunes a limit neither blanks the status, nor opens the manual
	// gap, nor makes the next cycle fetch at once.
	endpoint := ratesEndpoint(cfg)
	if old := r.state(); job != nil && old.job != nil && old.endpoint == endpoint {
		job.Inherit(old.job)
	}
	r.cur.Store(&ratesState{svc: svc, job: job, interval: cfg.RefreshInterval, endpoint: endpoint})
	if r.onBuilt != nil {
		r.onBuilt(svc)
	}
	r.startLocked()
	return nil
}

// bindRates makes the rates group live: a write rebuilds the rate service and
// the refresh job from the new settings (provider, source, freshness limits,
// timeout, base URL, on or off). The removal of the subscription is returned.
func bindRates(svc *settings.Service, r *ratesLive, log *slog.Logger) (cancel func()) {
	return svc.Subscribe(func(_ context.Context, snap *settings.Snapshot) error {
		cfg := snap.Config().Rates
		if err := r.Apply(cfg); err != nil {
			return err
		}
		log.Info("exchange-rate settings applied", "enabled", cfg.Enabled, "source", r.Source(), "refresh_interval", cfg.RefreshInterval.String())
		return nil
	}, "rates")
}
