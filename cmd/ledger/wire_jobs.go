package main

// The stored job runner (task D, ADR-0125) around the work the server already
// does. The lines written here are the whole log a person sees of a run: counts,
// codes and Ledger ids only.

import (
	"context"
	"errors"
	"log/slog"
	"sync"
	"sync/atomic"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/assistant"
	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/authz"
	"github.com/aurimasniekis/go-ledger/internal/domain/automatch"
	"github.com/aurimasniekis/go-ledger/internal/domain/bankconnect"
	"github.com/aurimasniekis/go-ledger/internal/domain/bankimport"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/fx"
	domjobs "github.com/aurimasniekis/go-ledger/internal/domain/jobs"
	"github.com/aurimasniekis/go-ledger/internal/domain/sorting"
	"github.com/aurimasniekis/go-ledger/internal/jobs"
	"github.com/aurimasniekis/go-ledger/internal/outbox"
	"github.com/aurimasniekis/go-ledger/internal/sorter"
)

// keptPerJob is how many runs of each job and subject are kept whatever their
// age.
const keptPerJob = 20

// cleanUpEvery is how often old events and old job history are removed.
const cleanUpEvery = time.Hour

type actorKey struct{}

// startedBy marks ctx as the work a person asked for by starting a job.
func startedBy(ctx context.Context, by audit.Actor) context.Context {
	return context.WithValue(ctx, actorKey{}, by)
}

// actorOf is who asked for the work in ctx; the server itself when nobody did.
func actorOf(ctx context.Context) (audit.Actor, domjobs.Trigger) {
	if by, ok := ctx.Value(actorKey{}).(audit.Actor); ok {
		return by, domjobs.TriggerPerson
	}
	if p, ok := authz.FromContext(ctx); ok {
		return audit.ActorOf(p), domjobs.TriggerPerson
	}
	return audit.System, domjobs.TriggerSchedule
}

// recordedEngine makes every bank refresh, scheduled or asked for, a run of the
// bank refresh job about its connection.
type recordedEngine struct {
	*bankimport.Engine
	runner domjobs.Runner
}

// Refresh refreshes through the runner; a connection already being refreshed
// is refused as the engine refuses it.
func (e recordedEngine) Refresh(ctx context.Context, id banking.ConnectionID, p banking.Provider) (res bankimport.Result, rerr error) {
	by, trigger := actorOf(ctx)
	err := e.runner.Run(ctx, domjobs.BankRefresh, string(id), trigger, by, func(ctx context.Context, run *domjobs.Run) error {
		res, rerr = e.Engine.Refresh(ctx, id, p)
		return recordRefresh(ctx, run, trigger, res, rerr)
	})
	if errors.Is(err, domjobs.ErrRunning) {
		return bankimport.Result{}, bankimport.ErrRefreshInProgress
	}
	return res, rerr
}

func recordRefresh(ctx context.Context, run *domjobs.Run, trigger domjobs.Trigger, res bankimport.Result, err error) error {
	if res.Run.ID == "" {
		// Nothing started. A person who asked is told why; the schedule has no
		// run to keep.
		var code string
		switch {
		case errors.Is(err, bankimport.ErrRefreshInProgress):
			code = "refresh_in_progress"
		case errors.Is(err, bankimport.ErrNotRefreshable):
			code = "not_refreshable"
		default:
			return err
		}
		if trigger == domjobs.TriggerPerson {
			run.Log().WarnContext(ctx, "the bank was not asked", "code", code)
			return jobs.Fail(code, err)
		}
		run.Idle()
		return nil
	}
	c := res.Run.RefreshCounts
	run.Count("accounts", c.AccountsSucceeded)
	run.Count("accounts_failed", c.AccountsFailed)
	run.Count("balances", c.BalancesAdded)
	run.Count("new", c.TransactionsInserted)
	run.Count("updated", c.TransactionsUpdated)
	for _, a := range res.Accounts {
		if a.Err != nil {
			run.Log().WarnContext(ctx, "an account could not be refreshed", "account_id", string(a.ID))
			continue
		}
		run.Log().InfoContext(ctx, "account refreshed", "account_id", string(a.ID), "new", a.Counts.TransactionsInserted, "updated", a.Counts.TransactionsUpdated)
	}
	code := res.Run.ErrorCode
	if code == "" {
		code = string(res.Run.ErrorKind)
	}
	switch res.Run.Outcome {
	case banking.RefreshSucceeded:
		run.Log().InfoContext(ctx, "bank refresh finished", "new", c.TransactionsInserted, "updated", c.TransactionsUpdated)
		return err
	case banking.RefreshPartial:
		run.Log().WarnContext(ctx, "bank refresh finished in part", "code", code, "accounts_failed", c.AccountsFailed)
		return jobs.Partial(code, err)
	case banking.RefreshInterrupted:
		return context.Canceled
	default:
		run.Log().ErrorContext(ctx, "bank refresh failed", "code", code)
		return jobs.Fail(code, err)
	}
}

// recordedMatching runs payment matching as a job. Runs wait for each other,
// as they did before they were jobs.
type recordedMatching struct {
	engine *automatch.Engine
	runner domjobs.Runner
	mu     *sync.Mutex
	// income links arrivals to expected income after the payments (ADR-0126).
	income func(context.Context) (int, error)
}

func (m recordedMatching) run(ctx context.Context, trigger domjobs.Trigger, by audit.Actor, do func(context.Context) (automatch.Result, error)) (res automatch.Result, err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	rerr := m.runner.Run(ctx, domjobs.PaymentMatching, "", trigger, by, func(ctx context.Context, run *domjobs.Run) error {
		res, err = do(ctx)
		if err != nil {
			run.Log().ErrorContext(ctx, "payment matching failed")
			return err
		}
		run.Count("confirmed", res.Confirmed)
		run.Count("suggested", res.Suggested)
		run.Log().InfoContext(ctx, "payment matching finished", "candidates", res.Candidates, "confirmed", res.Confirmed,
			"suggested", res.Suggested, "dropped", res.Dropped, "skipped", res.Skipped)
		if m.income == nil {
			return nil
		}
		n, ierr := m.income(ctx)
		if ierr != nil {
			run.Log().ErrorContext(ctx, "linking expected income failed")
			return jobs.Partial("income_links_failed", ierr)
		}
		run.Log().InfoContext(ctx, "expected income linked", "links", n)
		return nil
	})
	if errors.Is(rerr, domjobs.ErrRunning) {
		return res, rerr
	}
	return res, err
}

// Run is the run after a bank refresh.
func (m recordedMatching) Run(ctx context.Context) (automatch.Result, error) {
	return m.run(ctx, domjobs.TriggerRefresh, audit.System, m.engine.Run)
}

// Request implements httpapi.MatchingRunner.
func (m recordedMatching) Request(ctx context.Context, actor audit.Actor) (automatch.Result, error) {
	return m.run(ctx, domjobs.TriggerPerson, actor, func(ctx context.Context) (automatch.Result, error) { return m.engine.Request(ctx, actor) })
}

// Latest implements httpapi.MatchingRunner.
func (m recordedMatching) Latest() automatch.LastRun { return m.engine.Latest() }

// recordRates makes each exchange-rate cycle a run.
func recordRates(runner domjobs.Runner) func(context.Context, string, func(context.Context) fx.RunStatus) {
	return func(ctx context.Context, trigger string, cycle func(context.Context) fx.RunStatus) {
		by, t := actorOf(ctx)
		if trigger == fx.TriggerManual {
			t = domjobs.TriggerPerson
		}
		called := false
		err := runner.Run(ctx, domjobs.ExchangeRates, "", t, by, func(ctx context.Context, run *domjobs.Run) error {
			called = true
			st := cycle(ctx)
			run.Count("rates", st.Refreshed)
			switch st.Outcome {
			case fx.RunSucceeded:
				run.Log().InfoContext(ctx, "exchange rates refreshed", "rates", st.Refreshed)
				return nil
			case fx.RunPartial:
				run.Log().WarnContext(ctx, "some exchange rates could not be refreshed", "rates", st.Refreshed, "code", st.ErrorCode)
				return jobs.Partial(st.ErrorCode, nil)
			default:
				if errors.Is(ctx.Err(), context.Canceled) {
					return context.Canceled
				}
				run.Log().ErrorContext(ctx, "the exchange rates could not be refreshed", "code", st.ErrorCode)
				return jobs.Fail(st.ErrorCode, nil)
			}
		})
		// The rates job runs one cycle at a time itself; the refresh must
		// happen even when the runner refuses.
		if !called && err != nil {
			cycle(ctx)
		}
	}
}

// cleanUp removes old events and old job history, once.
func cleanUp(ctx context.Context, runner domjobs.Runner, events *outbox.Retention, history jobs.Store, keep func() time.Duration, now func() time.Time) {
	_ = runner.Run(ctx, domjobs.CleanUp, "", domjobs.TriggerSchedule, audit.System, func(ctx context.Context, run *domjobs.Run) error {
		res := events.Pass(ctx)
		removed, err := history.Prune(ctx, now().Add(-keep()), keptPerJob)
		if err != nil {
			run.Log().ErrorContext(ctx, "old job history could not be removed")
		}
		run.Count("events_expired", res.Expired)
		run.Count("events_removed", res.Published+res.Failed)
		run.Count("runs_removed", removed)
		switch {
		case err != nil || !res.OK:
			return jobs.Fail("store_failed", err)
		case res.Expired+res.Published+res.Failed+removed == 0:
			run.Idle()
		default:
			run.Log().InfoContext(ctx, "old records removed", "events_expired", res.Expired, "events_removed", res.Published+res.Failed, "runs_removed", removed)
		}
		return nil
	})
}

// cleanUpLoop cleans up at once and then every hour until ctx ends.
func cleanUpLoop(ctx context.Context, every time.Duration, pass func(context.Context)) {
	t := time.NewTimer(0)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
		pass(ctx)
		t.Reset(every)
	}
}

// passTimes remembers when a loop last made a pass, to say when the next one
// is due.
type passTimes struct {
	last  atomic.Int64
	every func() time.Duration
}

func (p *passTimes) passed() { p.last.Store(time.Now().UnixNano()) }

func (p *passTimes) next() (time.Time, bool) {
	at, every := p.last.Load(), p.every()
	if at == 0 || every <= 0 {
		return time.Time{}, false
	}
	return time.Unix(0, at).Add(every), true
}

// jobControls is what a person may start, and when each job runs next.
type jobControls struct {
	runner   *jobs.Runner
	banks    *bankconnect.Service
	sched    *bankimport.Scheduler
	matching recordedMatching
	alerts   *alertRunner
	rates    *ratesLive
	enrich   *enrichLive
	sorter   *sorter.Service
	logos    *logosLive
	log      *slog.Logger
	pulseOn  func() bool
	// alertPass and cleanPass are the loops the server runs itself.
	alertPass, cleanPass *passTimes
}

func (c jobControls) register() {
	c.runner.Register(domjobs.BankRefresh, jobs.Control{
		Start: c.refreshBanks,
		Check: c.banksRefreshable,
		On:    c.sched.Enabled,
		Next: func() (at time.Time, ok bool) {
			for _, s := range c.sched.Status() {
				if !s.NextAttemptAt.IsZero() && (!ok || s.NextAttemptAt.Before(at)) {
					at, ok = s.NextAttemptAt, true
				}
			}
			return at, ok
		},
	})
	c.runner.Register(domjobs.SortingRules, jobs.Control{Check: c.sortable(sorting.RunRules), Start: c.sort(sorting.RunRules)})
	c.runner.Register(domjobs.Assistant, jobs.Control{Check: c.sortable(sorting.RunAssistant), Start: c.sort(sorting.RunAssistant)})
	c.runner.Register(domjobs.Logos, jobs.Control{
		Start: func(ctx context.Context, by audit.Actor, _ string, _ int) {
			if err := c.runner.Run(ctx, domjobs.Logos, "", domjobs.TriggerPerson, by, c.logos.Run); err != nil {
				c.log.Warn("the logo lookup started by hand failed", "error", err.Error())
			}
		},
		On:      func() bool { return c.logos.State().Enabled },
		NeedsOn: true,
		Check: func(context.Context, string) error {
			if !c.logos.State().Enabled {
				return jobs.ErrUnavailable
			}
			return nil
		},
	})
	c.runner.Register(domjobs.PaymentMatching, jobs.Control{Start: func(ctx context.Context, by audit.Actor, _ string, _ int) {
		if _, err := c.matching.Request(ctx, by); err != nil {
			c.log.Warn("payment matching started by hand failed", "error", err.Error())
		}
	}})
	c.runner.Register(domjobs.Alerts, jobs.Control{Next: c.alertPass.next, Start: func(ctx context.Context, by audit.Actor, _ string, _ int) {
		_ = c.alerts.RunAs(ctx, domjobs.TriggerPerson, by)
	}})
	c.runner.Register(domjobs.ExchangeRates, jobs.Control{
		Start: func(ctx context.Context, by audit.Actor, _ string, _ int) {
			if j := c.rates.Job(); j != nil {
				if _, err := j.Request(startedBy(ctx, by)); err != nil {
					c.log.Warn("the exchange-rate refresh started by hand did not run", "error", err.Error())
				}
			}
		},
		Check: func(context.Context, string) error {
			j := c.rates.Job()
			if j == nil {
				return jobs.ErrUnavailable
			}
			return j.Ready()
		},
		// Without a reporting currency there is nothing to fetch rates to.
		On: func() bool {
			j := c.rates.Job()
			return j != nil && !j.CurrentTarget().IsZero()
		},
		NeedsOn: true,
		Next: func() (time.Time, bool) {
			j := c.rates.Job()
			if j == nil {
				return time.Time{}, false
			}
			last := j.LastSuccess()
			return last.Add(c.rates.Interval()), !last.IsZero()
		},
	})
	c.runner.Register(domjobs.MerchantLookup, jobs.Control{Start: func(ctx context.Context, by audit.Actor, _ string, _ int) {
		if err := enrichAs(ctx, c.runner, domjobs.TriggerPerson, by, c.enrich.Service(), c.log); err != nil {
			c.log.Warn("the merchant lookup started by hand failed", "error", err.Error())
		}
	}})
	c.runner.Register(domjobs.EventPublishing, jobs.Control{On: c.pulseOn})
	c.runner.Register(domjobs.CleanUp, jobs.Control{Next: c.cleanPass.next})
}

// sortable says whether a run of sorting can be started now: there is
// something to sort and, for the assistant, nothing a person has to do first.
func (c jobControls) sortable(kind sorting.RunKind) func(context.Context, string) error {
	return func(ctx context.Context, _ string) error {
		if kind == sorting.RunAssistant {
			st, err := c.sorter.State(ctx)
			if err != nil {
				return err
			}
			switch assistant.Code(st.Reason) {
			case assistant.Code(sorting.ReasonReady), assistant.CodeRateLimited, assistant.CodeUnavailable,
				assistant.CodeBilling, assistant.CodeProgramMissing, assistant.CodeProgramFailed:
			default:
				return jobs.ErrUnavailable
			}
		}
		n, err := c.sorter.Count(ctx, kind, sorting.Scope{})
		if err != nil {
			return err
		}
		if n.Transactions == 0 {
			return jobs.ErrUnavailable
		}
		return nil
	}
}

// sort starts a run over at most the number of transactions the person
// accepted.
func (c jobControls) sort(kind sorting.RunKind) func(context.Context, audit.Actor, string, int) {
	return func(ctx context.Context, by audit.Actor, _ string, count int) {
		if _, err := c.sorter.Start(ctx, by, kind, sorting.Scope{}, count); err != nil {
			c.log.Info("sorting started by hand did not run", "kind", string(kind), "error", err.Error())
		}
	}
}

// refreshBanks refreshes one connection, or every active one, for a person.
func (c jobControls) refreshBanks(ctx context.Context, by audit.Actor, subject string, _ int) {
	ctx = startedBy(ctx, by)
	ids := []banking.ConnectionID{banking.ConnectionID(subject)}
	if subject == "" {
		ids = nil
		views, err := c.banks.Snapshot(ctx)
		if err != nil {
			c.log.Warn("the bank connections could not be read", "error", err.Error())
			return
		}
		for _, v := range views {
			if v.Connection.Status == banking.ConnectionActive {
				ids = append(ids, v.Connection.ID)
			}
		}
	}
	for _, id := range ids {
		// A connection in its cool-down is left out; the run says the rest.
		if _, err := c.banks.Refresh(ctx, by, id); err != nil {
			c.log.Info("a bank refresh started by hand did not run", "connection_id", string(id), "error", err.Error())
		}
	}
}

// banksRefreshable refuses a start when no asked-for connection could be
// refreshed now.
func (c jobControls) banksRefreshable(ctx context.Context, subject string) error {
	if subject != "" {
		return c.banks.Refreshable(ctx, banking.ConnectionID(subject))
	}
	views, err := c.banks.Snapshot(ctx)
	if err != nil {
		return err
	}
	refused := jobs.ErrUnavailable
	for _, v := range views {
		if v.Connection.Status != banking.ConnectionActive {
			continue
		}
		if refused = c.banks.Refreshable(ctx, v.Connection.ID); refused == nil {
			return nil
		}
	}
	return refused
}
