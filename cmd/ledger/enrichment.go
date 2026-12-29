package main

import (
	"context"
	"errors"
	"log/slog"
	"sync"
	"sync/atomic"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/config"
	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	domjobs "github.com/aurimasniekis/go-ledger/internal/domain/jobs"
	"github.com/aurimasniekis/go-ledger/internal/enrichment"
	"github.com/aurimasniekis/go-ledger/internal/httpapi"
	"github.com/aurimasniekis/go-ledger/internal/redact"
	"github.com/aurimasniekis/go-ledger/internal/settings"
	merchantstore "github.com/aurimasniekis/go-ledger/internal/store/merchants"
)

// enrichmentBudget bounds one enrichment pass after a bank refresh, so a slow
// remote source can never hold up the refresh that triggered it (task E2).
const enrichmentBudget = time.Minute

// buildEnrichment builds the merchant enrichment service (ADR-0054) and the
// description of its sources for the API. The local sources are always on; the
// remote source only when the operator enabled it (decision D15: off by default,
// none approved). It returns the API key it read so the caller can register it
// with the redactor.
func buildEnrichment(cfg config.MerchantRemote, st *merchantstore.Store, log *slog.Logger) (*enrichment.Service, []httpapi.MerchantSourceInfo, string, error) {
	svc := &enrichment.Service{Store: st, Curated: enrichment.NewCurated(enrichment.DefaultCurated()), Learned: enrichment.NewLearned(), Log: log}
	// Remote answers a disabled source cached earlier are still purged at the
	// configured retention (0 keeps them until replaced, as documented).
	svc.RemoteRetention = cfg.Retention
	infos := []httpapi.MerchantSourceInfo{
		{Name: enrichment.SourceCurated, Kind: "local", Enabled: true, Description: "A small built-in list of well-known merchants matched against the counterparty or description, offline."},
		{Name: enrichment.SourceLearned, Kind: "local", Enabled: true, Description: "Your confirmed and corrected merchant names, reused as suggestions for similar transactions; never confirmed automatically."},
	}
	remote := httpapi.MerchantSourceInfo{Name: enrichment.SourceRemote, Kind: "remote", Enabled: cfg.Enabled, Description: "An optional remote merchant-identification service. Off unless the operator enables it."}
	if !cfg.Enabled {
		return svc, append(infos, remote), "", nil
	}
	// The key is the effective one: the environment, the key file (read by
	// the configuration loader) or the value written through the settings
	// API (ADR-0066 point 13).
	key := cfg.APIKey
	lic := enrichment.Licence{Attribution: cfg.Attribution, StoreLogoRef: cfg.StoreLogoRef, Retention: cfg.Retention}
	r, err := enrichment.NewRemote(enrichment.RemoteOptions{URL: cfg.URL, APIKey: key, Country: cfg.Country, Timeout: cfg.Timeout, Licence: lic})
	if err != nil {
		return nil, nil, "", err
	}
	svc.Remote = r
	remote.SendsOffMachine = []string{"merchant string (the counterparty name only, never the description, without digits, IBAN or account-like tokens; sent only when it starts or ends with an unambiguous company form such as UAB, MB, SIA, Ltd, LLC, GmbH, Inc or plc next to another word; the short forms as, co, sa, ab, ag, sp, oy, nv and bv never count; nothing for transfers, people or anything without that marker)"}
	if cfg.Country != "" {
		remote.SendsOffMachine = append(remote.SendsOffMachine, "country code")
	}
	remote.StoresLogoRef = cfg.StoreLogoRef
	if cfg.Attribution != "" {
		a := cfg.Attribution
		remote.Attribution = &a
	}
	if cfg.Retention > 0 {
		h := int(cfg.Retention / time.Hour)
		remote.RetentionHours = &h
	}
	return svc, append(infos, remote), key, nil
}

// enrichInBackground starts one bounded enrichment pass in its own goroutine,
// so a refresh is never held up by it. Passes do not overlap: a pass requested
// while one runs is skipped (the running one, or the next refresh, covers the
// rows). The pass uses base, the application's context, not the refresh's.
// after is called when the pass has ended, since what comes next works better
// with the merchants known; it is called at once when no pass starts.
func enrichInBackground(base context.Context, runner domjobs.Runner, trigger domjobs.Trigger, svc *enrichment.Service, log *slog.Logger, running *atomic.Bool, wg *sync.WaitGroup, after func()) {
	// Once base is done (the shutdown began) no pass starts: it would only
	// race the database closing.
	if svc == nil || base.Err() != nil || !running.CompareAndSwap(false, true) {
		after()
		return
	}
	wg.Add(1)
	go func() {
		defer wg.Done()
		defer after()
		defer running.Store(false)
		_ = enrichAs(base, runner, trigger, audit.System, svc, log)
	}()
}

// enrichAs runs one bounded enrichment pass as a run of the merchant lookup.
func enrichAs(ctx context.Context, runner domjobs.Runner, trigger domjobs.Trigger, by audit.Actor, svc *enrichment.Service, log *slog.Logger) error {
	if svc == nil {
		return nil
	}
	return runner.Run(ctx, domjobs.MerchantLookup, "", trigger, by, func(ctx context.Context, run *domjobs.Run) error {
		rep, err := enrichAfterRefresh(ctx, svc, log)
		if err != nil {
			run.Log().ErrorContext(ctx, "merchant lookup failed")
			return err
		}
		if rep.Looked == 0 && rep.Expired == 0 && trigger != domjobs.TriggerPerson {
			run.Idle()
			return nil
		}
		run.Count("looked_up", rep.Looked)
		run.Count("identified", rep.Identified)
		run.Count("failed", rep.Failed)
		run.Log().InfoContext(ctx, "merchant lookup finished", "looked_up", rep.Looked, "identified", rep.Identified,
			"ambiguous", rep.Ambiguous, "none", rep.None, "failed", rep.Failed, "expired", rep.Expired)
		return nil
	})
}

// enrichAfterRefresh runs one bounded enrichment pass. It never panics out: a
// failing source is logged and the import it follows is unaffected.
func enrichAfterRefresh(ctx context.Context, svc *enrichment.Service, log *slog.Logger) (rep enrichment.Report, err error) {
	if svc == nil {
		return rep, nil
	}
	defer func() {
		if p := recover(); p != nil {
			log.Warn("merchant enrichment panicked; ignored")
			err = errors.New("merchant enrichment panicked")
		}
	}()
	ctx, cancel := context.WithTimeout(ctx, enrichmentBudget)
	defer cancel()
	rep, err = svc.Run(ctx)
	if err != nil {
		if ctx.Err() == nil {
			log.Warn("merchant enrichment after a bank refresh failed", "error", err.Error())
		}
		return rep, err
	}
	if rep.Looked > 0 || rep.Expired > 0 {
		log.Info("merchant enrichment", "looked_up", rep.Looked, "identified", rep.Identified, "ambiguous", rep.Ambiguous, "none", rep.None, "failed", rep.Failed, "expired", rep.Expired)
	}
	return rep, nil
}

// enrichmentKey is the settings secret of the remote merchant source.
const enrichmentKey = "merchants.enrichment.remote.api_key"

// enrichLive is the merchant enrichment in force (ADR-0066 point 16). The
// service is replaced whole when the merchant_enrichment group changes: a pass
// in flight finishes with the one it started with, the next pass and the
// sources route use the new one. The local sources (the curated list and what
// the person confirmed) are carried over, so only the remote source is rebuilt.
type enrichLive struct {
	svc     atomic.Pointer[enrichment.Service]
	sources atomic.Pointer[[]httpapi.MerchantSourceInfo]
	store   *merchantstore.Store
	log     *slog.Logger
}

func newEnrichLive(svc *enrichment.Service, infos []httpapi.MerchantSourceInfo, st *merchantstore.Store, log *slog.Logger) *enrichLive {
	e := &enrichLive{store: st, log: log}
	e.svc.Store(svc)
	e.sources.Store(&infos)
	return e
}

// Service returns the enrichment service in force; nil in tests that build none.
func (e *enrichLive) Service() *enrichment.Service { return e.svc.Load() }

// Sources describes the merchant sources in force.
func (e *enrichLive) Sources() []httpapi.MerchantSourceInfo {
	if p := e.sources.Load(); p != nil {
		return *p
	}
	return nil
}

// enrichmentConfig returns the remote source's effective configuration from a
// snapshot. A stored key that does not open is an error naming the key only:
// the source is never started without the key the person set.
func enrichmentConfig(snap *settings.Snapshot) (config.MerchantRemote, error) {
	cfg := snap.Config().Merchants.Enrichment.Remote
	if cfg.Enabled {
		if _, err := snap.Secret(enrichmentKey); err != nil {
			return cfg, err
		}
	}
	return cfg, nil
}

// apply builds the service for cfg and puts it in force. On an error nothing
// changes.
func (e *enrichLive) apply(cfg config.MerchantRemote) error {
	svc, infos, key, err := buildEnrichment(cfg, e.store, e.log)
	if err != nil {
		return err
	}
	if old := e.svc.Load(); old != nil {
		svc.Curated, svc.Learned = old.Curated, old.Learned
	}
	redact.Default().Add(key)
	e.svc.Store(svc)
	e.sources.Store(&infos)
	return nil
}

// bindEnrichment makes the merchant_enrichment group live: a write rebuilds the
// remote source from the new settings. A failure (an unreadable stored key, an
// invalid URL) leaves the service in force running and shows the group as
// failed. The returned function removes the subscription.
func bindEnrichment(svc *settings.Service, e *enrichLive, log *slog.Logger) (cancel func()) {
	return svc.Subscribe(func(_ context.Context, snap *settings.Snapshot) error {
		cfg, err := enrichmentConfig(snap)
		if err != nil {
			return err
		}
		if err := e.apply(cfg); err != nil {
			return err
		}
		log.Info("merchant enrichment settings applied", "remote_enabled", cfg.Enabled)
		return nil
	}, "merchant_enrichment")
}
