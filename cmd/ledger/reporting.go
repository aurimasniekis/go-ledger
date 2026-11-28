package main

import (
	"context"
	"encoding/json"
	"log/slog"
	"sync/atomic"

	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	moneypkg "github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/reporting"
	"github.com/aurimasniekis/go-ledger/internal/settings"
)

// reportingLive is the reporting group in force (ADR-0066 point 16): the
// reporting zone and the reporting currency. Both change while the server
// runs, so consumers read them per operation.
type reportingLive struct {
	zone     *reporting.Service
	currency atomic.Pointer[moneypkg.Currency]
	// retarget is told when the currency changes (the rate refresh job's
	// Retarget); nil tells nobody.
	retarget atomic.Pointer[func()]
}

// onCurrencyChange registers fn to run after the reporting currency changes.
func (r *reportingLive) onCurrencyChange(fn func()) { r.retarget.Store(&fn) }

func newReportingLive(zone *reporting.Service, currency string) *reportingLive {
	r := &reportingLive{zone: zone}
	r.setCurrency(currency)
	return r
}

// setCurrency stores the reporting currency; an empty or invalid code (the
// settings service validates it first) means none.
func (r *reportingLive) setCurrency(code string) {
	var c moneypkg.Currency
	if code != "" {
		c, _ = moneypkg.ParseCurrency(code)
	}
	r.currency.Store(&c)
}

// Currency returns the reporting currency in force (zero: none).
func (r *reportingLive) Currency() moneypkg.Currency { return *r.currency.Load() }

// Zone returns the reporting zone in force.
func (r *reportingLive) Zone() calendar.Zone { return r.zone.Zone() }

// capturedLayer is the settings service's captured layer: the zone captured
// at the first start, shown with source "captured" while neither the
// configuration nor the API sets the zone (ADR-0066 point 6a).
func capturedLayer(zone *reporting.Service) map[string]json.RawMessage {
	c := zone.Captured()
	if c.IsZero() {
		return nil
	}
	b, err := json.Marshal(c.Name())
	if err != nil {
		return nil
	}
	return map[string]json.RawMessage{reporting.SettingKey: b}
}

// bindReporting makes the reporting group live: after a write commits, the
// zone in force becomes the snapshot's (the pin, else the API value, else the
// captured zone) and so does the reporting currency. The settings service has
// already required the explicit reclassification for a zone change and
// audited it. Work in flight keeps the zone it started with. The returned
// function removes the subscription.
func bindReporting(svc *settings.Service, r *reportingLive, log *slog.Logger) (cancel func()) {
	return svc.Subscribe(func(_ context.Context, snap *settings.Snapshot) error {
		cfg := snap.Config().Reporting
		before := r.zone.Name()
		changed, err := r.zone.Apply(cfg.Timezone)
		if err != nil {
			return err
		}
		prevCurrency := r.Currency()
		r.setCurrency(cfg.Currency)
		if r.Currency() != prevCurrency {
			log.Info("reporting currency applied", "currency", cfg.Currency)
			if fn := r.retarget.Load(); fn != nil {
				(*fn)()
			}
		}
		if changed {
			log.Warn("reporting time zone changed through the API; due dates and monthly views are reclassified",
				"event", "reporting_timezone_changed", "from", before, "to", r.zone.Name())
		}
		return nil
	}, "reporting")
}
