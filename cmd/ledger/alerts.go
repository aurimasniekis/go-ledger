package main

import (
	"context"
	"database/sql"
	"log/slog"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/config"
	"github.com/aurimasniekis/go-ledger/internal/domain/alerts"
	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	domjobs "github.com/aurimasniekis/go-ledger/internal/domain/jobs"
	dommoney "github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/monthview"
	"github.com/aurimasniekis/go-ledger/internal/logging"
	"github.com/aurimasniekis/go-ledger/internal/outbox"
	"github.com/aurimasniekis/go-ledger/internal/settings"
	"github.com/aurimasniekis/go-ledger/internal/store"
	alertstore "github.com/aurimasniekis/go-ledger/internal/store/alerts"
	"github.com/aurimasniekis/go-ledger/internal/store/bankfacts"
	cashflowstore "github.com/aurimasniekis/go-ledger/internal/store/cashflow"
)

// alertJobName is the "job" log field and metric label of the alert detectors.
const alertJobName = "alert-detectors"

// alertRaisedEvent is the Pulse event for a newly raised alert (task L6,
// ADR-0065): the kind and the object it is about, never the message, an amount
// or any bank text. It is recorded only while events.pulse.enabled and the
// kind's pulse setting (or alerts.channels) asks for it.
var alertRaisedEvent = outbox.Definition{
	Entity: "alert", Action: "raised", Key: outbox.KeyULID,
	Trigger: "an alert is newly raised and its kind is sent to Pulse (alerts.kinds.<kind>.pulse, by default when alerts.channels lists pulse; a dismissed alert is never sent again)",
	Fields: []outbox.Field{
		{Name: "kind", Kind: outbox.KindString, Required: true, Doc: "one of the alert kinds, as GET /api/v1/alert-kinds lists them"},
		{Name: "object_type", Kind: outbox.KindString, Required: true, Doc: "bank_connection, bank_account, commitment, occurrence, commitment_proposal, budget, merchant, transaction, job or expected_income"},
		{Name: "object_id", Kind: outbox.KindString, Required: true, Doc: "id of that object; a job is named by its name, with the connection for one bank"},
	},
}

// pulseAlertChannel records alert.raised in the outbox in its own write
// transaction (a channel runs after the alert is stored; a failure is
// reported and never loses the alert) for the kinds that send to Pulse. With
// publishing off the outbox records nothing.
func pulseAlertChannel(db *store.DB, ob *outbox.Outbox, sends func(alerts.Kind) bool) alerts.Channel {
	return alerts.Channel{Name: config.AlertChannelPulse, Notify: func(ctx context.Context, a alerts.Alert) error {
		if !sends(a.Kind) {
			return nil
		}
		return db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
			_, err := ob.Enqueue(ctx, tx, outbox.Event{Entity: "alert", Action: "raised", Key: strings.ToLower(a.ID),
				Payload: map[string]any{"kind": string(a.Kind), "object_type": string(a.ObjectType), "object_id": a.ObjectID}})
			return err
		})
	}}
}

// alertSettings turns the configuration into each kind's settings, with the
// older keys alerts.channels and alerts.consent_horizon_days as the defaults
// of the newer ones.
func alertSettings(cfg config.Alerts) alerts.Settings {
	out := alerts.Defaults()
	byDefault := slices.Contains(cfg.AlertChannels(), config.AlertChannelPulse)
	k := cfg.Kinds
	set := func(kind alerts.Kind, enabled bool, pulse string, value int) {
		s := out[kind]
		s.Enabled = enabled
		s.Pulse = pulse == config.AlertPulseOn || pulse != config.AlertPulseOff && byDefault
		if value > 0 {
			s.Value = value
		}
		out[kind] = s
	}
	// A configuration built without the loader has no kinds: keep the defaults.
	if k != (config.AlertKinds{}) {
		set(alerts.KindConsentExpiring, k.ConsentExpiring.Enabled, k.ConsentExpiring.Pulse, k.ConsentExpiring.Days)
		set(alerts.KindAmountChanged, k.AmountChanged.Enabled, k.AmountChanged.Pulse, 0)
		set(alerts.KindUnmatchedOverdue, k.UnmatchedOverdue.Enabled, k.UnmatchedOverdue.Pulse, k.UnmatchedOverdue.Days)
		set(alerts.KindDueSoon, k.DueSoon.Enabled, k.DueSoon.Pulse, k.DueSoon.Days)
		set(alerts.KindBankRefreshFailing, k.BankRefreshFailing.Enabled, k.BankRefreshFailing.Pulse, k.BankRefreshFailing.Hours)
		set(alerts.KindBudgetNear, k.BudgetNear.Enabled, k.BudgetNear.Pulse, k.BudgetNear.Percent)
		set(alerts.KindBudgetOver, k.BudgetOver.Enabled, k.BudgetOver.Pulse, 0)
		set(alerts.KindUnusualPayment, k.UnusualPayment.Enabled, k.UnusualPayment.Pulse, k.UnusualPayment.Times)
		set(alerts.KindRecurringFound, k.RecurringFound.Enabled, k.RecurringFound.Pulse, 0)
		set(alerts.KindContractEnding, k.ContractEnding.Enabled, k.ContractEnding.Pulse, k.ContractEnding.Days)
		set(alerts.KindAssistantStopped, k.AssistantStopped.Enabled, k.AssistantStopped.Pulse, 0)
		set(alerts.KindLowBalance, k.LowBalance.Enabled, k.LowBalance.Pulse, 0)
		set(alerts.KindChargedTwice, k.ChargedTwice.Enabled, k.ChargedTwice.Pulse, k.ChargedTwice.Days)
		set(alerts.KindJobFailing, k.JobFailing.Enabled, k.JobFailing.Pulse, k.JobFailing.Times)
		set(alerts.KindIncomeLate, k.IncomeLate.Enabled, k.IncomeLate.Pulse, k.IncomeLate.Days)
		set(alerts.KindIncomeDifferent, k.IncomeDifferent.Enabled, k.IncomeDifferent.Pulse, k.IncomeDifferent.Percent)
		low := out[alerts.KindLowBalance]
		if m, err := dommoney.Parse(k.LowBalance.Amount, k.LowBalance.Currency); err == nil {
			low.Amount = m
		}
		out[alerts.KindLowBalance] = low
	}
	consent := out[alerts.KindConsentExpiring]
	if k.ConsentExpiring.Days == 0 && cfg.ConsentHorizonDays > 0 {
		consent.Value = cfg.ConsentHorizonDays
	}
	out[alerts.KindConsentExpiring] = consent
	return out
}

// alertRunner runs the detectors; passes never overlap.
type alertRunner struct {
	det *alerts.Detector
	// config is the alerts configuration in force; a settings write stores a
	// new one, which the next pass uses.
	config atomic.Pointer[config.Alerts]
	// zone is the reporting zone in force; each pass reads it once and keeps
	// it (ADR-0066 point 6a).
	zone calendar.ZoneFunc
	now  func() time.Time
	log  *slog.Logger
	mu   sync.Mutex
	// onPass is told of each scheduled pass of [alertRunner.Loop].
	onPass func()
	// runner records each pass.
	runner domjobs.Runner
	// done is told how a pass ended; nil discards.
	done func(ok bool, took time.Duration)
}

// newAlertRunner wires the detectors to the stores (ADR-0065). Payment state
// is derived exactly as the monthly view derives it.
func newAlertRunner(cfg config.Alerts, db *store.DB, aw store.AuditWriter, ob *outbox.Outbox, parts apiParts, facts *bankfacts.Store, zone calendar.ZoneFunc, now func() time.Time, log *slog.Logger) *alertRunner {
	if now == nil {
		now = time.Now
	}
	st := alertstore.New(db, aw, now, nil)
	view := monthview.Service{Occurrences: parts.commitments.Occurrences(), Payments: parts.payments.WithZoneFunc(zone), Grace: parts.commitments.Grace(),
		Commitments: parts.commitments, Deferrals: deferralsDep(parts.deferrals.WithZoneFunc(zone))}
	if log == nil {
		log = slog.New(slog.DiscardHandler)
	}
	r := &alertRunner{zone: zone, now: now, log: log, runner: domjobs.NewDirect(log)}
	r.config.Store(&cfg)
	settings := func() alerts.Settings { return alertSettings(*r.config.Load()) }
	channels := []alerts.Channel{pulseAlertChannel(db, ob, func(k alerts.Kind) bool { return settings()[k].Pulse })}
	spent := spendingDeps(db, aw, parts.commitments, now)
	r.det = &alerts.Detector{
		Alerts: alerts.New(st, nil, channels...), Store: st,
		Connections: facts, Commitments: parts.commitments, Months: view,
		Refreshes: alertRefreshes{facts}, Balances: alertBalances{facts: facts, zone: zone},
		Payments:  alertPayments{facts: cashflowstore.New(db, aw, now), merchants: parts.merchants},
		Proposals: alertProposals{found: proposalService(db, aw, parts.commitments, now), zone: zone, now: now}, Contracts: alertContracts{st},
		Budgets: alertBudgets{budgets: spent.Budgets, query: spent.Query},
		Incomes: alertIncomes{incomeService(db, aw, facts, zone, now)},
		Now:     now, Settings: settings,
	}
	return r
}

// Run does one pass on the schedule.
func (r *alertRunner) Run(ctx context.Context) {
	_ = r.RunAs(ctx, domjobs.TriggerSchedule, audit.System)
}

// AfterRefresh does one pass after a bank refresh.
func (r *alertRunner) AfterRefresh(ctx context.Context) {
	_ = r.RunAs(ctx, domjobs.TriggerRefresh, audit.System)
}

// RunAs does one pass as a run of the alerts job; it logs and never panics the
// caller. Passes wait for each other. The pass uses the reporting zone in force
// when it starts, for every date it derives.
func (r *alertRunner) RunAs(ctx context.Context, trigger domjobs.Trigger, by audit.Actor) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	z := r.zone.In(ctx)
	ctx = calendar.WithZone(ctx, z)
	r.det.Zone = z
	r.det.Today = func() (calendar.Date, error) { return z.Today(r.now()) }
	start := time.Now()
	jl, _ := logging.Job(r.log, alertJobName)
	return r.runner.Run(ctx, domjobs.Alerts, "", trigger, by, func(ctx context.Context, run *domjobs.Run) error {
		rep, err := r.det.Run(ctx)
		if err != nil && ctx.Err() == nil {
			jl.Warn("alert detection failed", "error", err.Error())
			run.Log().ErrorContext(ctx, "some alerts could not be checked")
		}
		for _, e := range rep.Delivery {
			jl.Warn("an alert was raised but its wording or channel failed; the alert stands", "error", e.Error())
			run.Log().WarnContext(ctx, "an alert was raised but could not be sent on; the alert stands")
		}
		run.Count("raised", rep.Raised)
		run.Count("resolved", rep.Resolved)
		switch {
		case rep.Raised > 0 || rep.Resolved > 0 || trigger == domjobs.TriggerPerson:
			run.Log().InfoContext(ctx, "alerts checked", "raised", rep.Raised, "resolved", rep.Resolved)
		case err == nil && len(rep.Delivery) == 0:
			run.Idle()
		}
		if r.done != nil {
			r.done(err == nil, time.Since(start))
		}
		return err
	})
}

// Loop runs a pass at once and then every interval until ctx ends.
func (r *alertRunner) Loop(ctx context.Context, every time.Duration) {
	t := time.NewTimer(0)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
		if r.onPass != nil {
			r.onPass()
		}
		r.Run(ctx)
		t.Reset(every)
	}
}

// bindAlerts makes each kind's settings live: a write applies from the next
// check, so a kind switched off has its alerts resolved then.
func bindAlerts(svc *settings.Service, r *alertRunner) (cancel func()) {
	var groups []string
	for _, k := range alerts.Kinds() {
		groups = append(groups, "alert_kinds."+string(k))
	}
	return svc.Subscribe(func(_ context.Context, snap *settings.Snapshot) error {
		c := snap.Config().Alerts
		r.config.Store(&c)
		return nil
	}, groups...)
}
