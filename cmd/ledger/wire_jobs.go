package main

// The stored job runner (task D, ADR-0125) around the work the server already
// does. The lines written here are the whole log a person sees of a run: counts,
// codes and Ledger ids only.

import (
	"context"
	"errors"
	"sync"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/authz"
	"github.com/aurimasniekis/go-ledger/internal/domain/automatch"
	"github.com/aurimasniekis/go-ledger/internal/domain/bankimport"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/fx"
	domjobs "github.com/aurimasniekis/go-ledger/internal/domain/jobs"
	"github.com/aurimasniekis/go-ledger/internal/jobs"
	"github.com/aurimasniekis/go-ledger/internal/outbox"
)

// keptPerJob is how many runs of each job and subject are kept whatever their
// age.
const keptPerJob = 20

// actorOf is who asked for the work in ctx; the server itself when nobody did.
func actorOf(ctx context.Context) (audit.Actor, domjobs.Trigger) {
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
		return recordRefresh(ctx, run, res, rerr)
	})
	if errors.Is(err, domjobs.ErrRunning) {
		return bankimport.Result{}, bankimport.ErrRefreshInProgress
	}
	return res, rerr
}

func recordRefresh(ctx context.Context, run *domjobs.Run, res bankimport.Result, err error) error {
	if res.Run.ID == "" {
		// Nothing started: there is no run to keep.
		if errors.Is(err, bankimport.ErrRefreshInProgress) || errors.Is(err, bankimport.ErrNotRefreshable) {
			run.Idle()
			return nil
		}
		return err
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
