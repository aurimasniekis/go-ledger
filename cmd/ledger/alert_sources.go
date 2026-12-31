package main

import (
	"context"
	"slices"
	"strings"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/alerts"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/cashflow"
	"github.com/aurimasniekis/go-ledger/internal/domain/income"
	"github.com/aurimasniekis/go-ledger/internal/domain/outlook"
	"github.com/aurimasniekis/go-ledger/internal/jobs"
	alertstore "github.com/aurimasniekis/go-ledger/internal/store/alerts"
	"github.com/aurimasniekis/go-ledger/internal/store/bankfacts"
	cashflowstore "github.com/aurimasniekis/go-ledger/internal/store/cashflow"
	merchantstore "github.com/aurimasniekis/go-ledger/internal/store/merchants"
)

// The adapters that give the alert detectors their reads (ADR-0125).

type alertRefreshes struct{ facts *bankfacts.Store }

func (a alertRefreshes) LastSuccess(ctx context.Context, id banking.ConnectionID) (time.Time, error) {
	return a.facts.LastFetchedRunAt(ctx, id)
}

// alertBalances reads the counted balance of each fetch of every everyday
// account, choosing it as the outlook does.
type alertBalances struct {
	facts *bankfacts.Store
	// zone places the time a balance was obtained on a date.
	zone calendar.ZoneFunc
}

func (a alertBalances) Everyday(ctx context.Context) ([]alerts.EverydayAccount, error) {
	conns, err := a.facts.Connections(ctx)
	if err != nil {
		return nil, err
	}
	z := a.zone.In(ctx)
	var out []alerts.EverydayAccount
	for _, c := range conns {
		if c.Status == banking.ConnectionDisconnected {
			continue
		}
		accounts, err := a.facts.Accounts(ctx, c.ID)
		if err != nil {
			return nil, err
		}
		for _, acc := range accounts {
			if acc.EffectivePurpose() != banking.PurposeDayToDay || !acc.NoLongerReportedAt.IsZero() {
				continue
			}
			all, err := a.facts.Balances(ctx, acc.ID)
			if err != nil {
				return nil, err
			}
			slices.SortStableFunc(all, func(x, y banking.StoredBalance) int { return x.ObtainedAt.Compare(y.ObtainedAt) })
			account := alerts.EverydayAccount{ID: string(acc.ID)}
			for i := 0; i < len(all); {
				j := i + 1
				for j < len(all) && all[j].ObtainedAt.Equal(all[i].ObtainedAt) {
					j++
				}
				date, err := z.DateOf(all[i].ObtainedAt)
				if err != nil {
					return nil, err
				}
				for _, b := range outlook.Latest(all[i:j]) {
					account.Balances = append(account.Balances, alerts.BalancePoint{Date: date, Amount: b.Amount})
				}
				i = j
			}
			out = append(out, account)
		}
	}
	return out, nil
}

// alertPayments reads booked payments out to a known merchant, without own
// transfers, as the cash flow view tells them apart.
type alertPayments struct {
	facts     *cashflowstore.Store
	merchants *merchantstore.Store
}

func (a alertPayments) Since(ctx context.Context, from calendar.Date) ([]alerts.Payment, error) {
	to, err := from.AddDays(1000)
	if err != nil {
		return nil, err
	}
	span, err := cashflow.PairSpan(cashflow.Span{From: from, To: to})
	if err != nil {
		return nil, err
	}
	facts, err := a.facts.Facts(ctx, span.From, span.To)
	if err != nil {
		return nil, err
	}
	shops, err := a.merchants.AllResolved(ctx)
	if err != nil {
		return nil, err
	}
	transfers := cashflow.FindTransfers(facts.Rows)
	var out []alerts.Payment
	for _, r := range facts.Rows {
		shop := shops[r.ID]
		// A payment that may be an own transfer makes no alert either.
		if shop == "" || r.Date.Before(from) || !transfers.Counts(r) || transfers.Check[r.ID] || r.Amount.Sign() >= 0 {
			continue
		}
		out = append(out, alerts.Payment{TransactionID: string(r.ID), MerchantID: shop, Date: r.Date, Amount: r.Amount.Neg()})
	}
	slices.SortFunc(out, func(x, y alerts.Payment) int { return strings.Compare(x.TransactionID, y.TransactionID) })
	return out, nil
}

// alertIncomes reads the days of expected income as the estimate sees them,
// with the certain links of the moment. It stores nothing.
type alertIncomes struct{ svc *income.Service }

func (a alertIncomes) Days(ctx context.Context, from, today calendar.Date) ([]alerts.IncomeDay, error) {
	run := *a.svc
	run.Today = func() (calendar.Date, error) { return today, nil }
	snap, err := run.Snapshot(ctx, from, today)
	if err != nil {
		return nil, err
	}
	out := make([]alerts.IncomeDay, 0, len(snap.Days))
	for _, d := range snap.Days {
		of := snap.Incomes[d.IncomeID]
		end := of.End
		out = append(out, alerts.IncomeDay{IncomeID: d.IncomeID, Scheduled: d.Scheduled, Expected: d.Expected, Amount: d.Amount, Now: of.Amount,
			Arrived: d.Arrived(), Missing: d.Remaining(), Done: d.Done(), Skipped: d.Decision == income.Skipped,
			Question: slices.ContainsFunc(d.Questions, func(q income.Question) bool { return !q.Pending }),
			Checked:  snap.Checked(d.AccountID), Ended: !end.IsZero() && end.Before(today)})
	}
	return out, nil
}

type alertContracts struct{ st *alertstore.Store }

func (a alertContracts) Ending(ctx context.Context) ([]alerts.Contract, error) {
	return a.st.Contracts(ctx)
}

type alertJobs struct{ runner *jobs.Runner }

func (a alertJobs) Failing(ctx context.Context, times int) ([]alerts.FailingJob, error) {
	list, err := a.runner.Failing(ctx, times)
	if err != nil {
		return nil, err
	}
	out := make([]alerts.FailingJob, len(list))
	for i, f := range list {
		out[i] = alerts.FailingJob{Job: string(f.Job), Title: f.Title, Subject: f.Subject, Times: f.Times, Since: f.Since}
	}
	return out, nil
}
