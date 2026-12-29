package main

// What the budget and recurring alerts read (ADR-0124, ADR-0125): the same
// spending query and proposals as the pages use.

import (
	"context"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/alerts"
	"github.com/aurimasniekis/go-ledger/internal/domain/budgets"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/proposals"
	"github.com/aurimasniekis/go-ledger/internal/domain/spending"
)

type alertBudgets struct {
	budgets budgets.Store
	query   spending.Service
}

// Use implements [alerts.Budgets]: the budgets that are to be told about and
// apply in the month, with what was used of each.
func (a alertBudgets) Use(ctx context.Context, month calendar.YearMonth, today calendar.Date) ([]alerts.BudgetUse, error) {
	all, err := a.budgets.List(ctx)
	if err != nil {
		return nil, err
	}
	var out []alerts.BudgetUse
	results := map[spending.GroupBy]spending.Result{}
	for _, b := range all {
		limit, ok := b.In(month)
		if !b.Notify || !ok {
			continue
		}
		group, key := spending.ByCategory, b.CategoryID
		if b.LabelID != "" {
			group, key = spending.ByLabel, b.LabelID
		}
		res, read := results[group]
		if !read {
			if res, err = a.query.Spending(ctx, spending.Query{From: month, To: month, GroupBy: group}, today); err != nil {
				return nil, err
			}
			results[group] = res
		}
		for _, c := range res.Currencies {
			if c.Currency != b.Currency {
				continue
			}
			for _, l := range c.Lines {
				if l.Key != key {
					continue
				}
				for _, m := range l.Months {
					if m.Month == month {
						out = append(out, alerts.BudgetUse{ID: b.ID, Used: m.Net(), Limit: limit})
					}
				}
			}
		}
	}
	return out, nil
}

// alertProposals looks for series before it reads them, so that one is told
// about without anybody opening the page that lists them.
type alertProposals struct {
	found proposals.Service
	zone  calendar.ZoneFunc
	now   func() time.Time
}

// Open implements [alerts.Proposals].
func (a alertProposals) Open(ctx context.Context) ([]alerts.Proposal, error) {
	today, err := a.zone.In(ctx).Today(a.now())
	if err != nil {
		return nil, err
	}
	all, err := a.found.Refresh(ctx, today)
	if err != nil {
		return nil, err
	}
	var out []alerts.Proposal
	for _, p := range all {
		if p.State == proposals.StateOpen {
			out = append(out, alerts.Proposal{ID: p.ID, MerchantID: p.MerchantID, Amount: p.Amount})
		}
	}
	return out, nil
}
