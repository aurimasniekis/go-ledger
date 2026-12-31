package main

import (
	"context"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/income"
	"github.com/aurimasniekis/go-ledger/internal/domain/outlook"
	"github.com/aurimasniekis/go-ledger/internal/store"
	cashflowstore "github.com/aurimasniekis/go-ledger/internal/store/cashflow"
	incomestore "github.com/aurimasniekis/go-ledger/internal/store/income"
	merchantstore "github.com/aurimasniekis/go-ledger/internal/store/merchants"
	proposalstore "github.com/aurimasniekis/go-ledger/internal/store/proposals"
)

// incomeService builds expected income (ADR-0126) over the same database and
// audit log as the rest of the API.
func incomeService(db *store.DB, al store.AuditWriter, banks outlook.Banks, zone calendar.ZoneFunc, now func() time.Time) *income.Service {
	if now == nil {
		now = time.Now
	}
	return &income.Service{
		Store: incomestore.New(db, al, zone, now, nil), Facts: cashflowstore.New(db, al, now), Texts: proposalstore.New(db, al, now, nil), Merchants: merchantstore.New(db, al, now),
		Accounts: func(ctx context.Context) (map[banking.AccountID]income.AccountInfo, error) {
			return incomeAccounts(ctx, banks)
		},
		Zone:  zone,
		Today: func() (calendar.Date, error) { return zone.In(context.Background()).Today(now()) },
	}
}

// incomeAccounts reads every bank account's name and when it was last read.
func incomeAccounts(ctx context.Context, banks outlook.Banks) (map[banking.AccountID]income.AccountInfo, error) {
	conns, err := banks.Connections(ctx)
	if err != nil {
		return nil, err
	}
	out := map[banking.AccountID]income.AccountInfo{}
	for _, c := range conns {
		accounts, err := banks.Accounts(ctx, c.ID)
		if err != nil {
			return nil, err
		}
		for _, a := range accounts {
			sync, err := banks.AccountSync(ctx, a.ID)
			if err != nil {
				return nil, err
			}
			out[a.ID] = income.AccountInfo{Name: a.Name, Institution: c.Institution.Name, CheckedAt: sync.LastSuccessAt}
		}
	}
	return out, nil
}

// linkIncome links the payments that are certainly an expected income, for one
// run with the zone pinned in its context.
func linkIncome(svc *income.Service, zone calendar.ZoneFunc, now func() time.Time) func(context.Context) (int, error) {
	return func(ctx context.Context) (int, error) {
		run := *svc
		run.Today = func() (calendar.Date, error) { return zone.In(ctx).Today(now()) }
		return run.Run(ctx)
	}
}
