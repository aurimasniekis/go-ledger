package spending

import (
	"context"
	"fmt"

	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/cashflow"
	"github.com/aurimasniekis/go-ledger/internal/domain/organisation"
)

// The reads the spending query is composed of. The stores implement them.
type (
	// FactReader reads the facts the cash flow counts.
	FactReader interface {
		Facts(ctx context.Context, from, to calendar.Date) (cashflow.Facts, error)
	}
	// OrganisationReader reads categories and labels.
	OrganisationReader interface {
		AllTransactions(ctx context.Context) (map[string]organisation.Effective, error)
		ListDefinitions(ctx context.Context, k organisation.Kind, f organisation.ListFilter) ([]organisation.Definition, error)
	}
	// MerchantReader reads the resolved merchants.
	MerchantReader interface {
		AllResolved(ctx context.Context) (map[banking.TransactionID]string, error)
	}
	// KindReader reads the kind of payment of each transaction that has one.
	KindReader interface {
		AllKinds(ctx context.Context) (map[banking.TransactionID]string, error)
	}
)

// Service is the one spending query: the page, budgets, alerts, Home and MCP
// all read through it, so they can never disagree (ADR-0124).
type Service struct {
	Facts        FactReader
	Organisation OrganisationReader
	Merchants    MerchantReader
	// Kinds is optional: without it no payment has a kind.
	Kinds KindReader
}

// definitionPage is how many definitions one read asks for.
const definitionPage = 200

// Parents maps each category that has a parent to it.
func (s Service) Parents(ctx context.Context) (map[string]string, error) {
	out, after := map[string]string{}, ""
	for {
		ds, err := s.Organisation.ListDefinitions(ctx, organisation.KindCategory, organisation.ListFilter{After: after, Limit: definitionPage})
		if err != nil {
			return nil, err
		}
		more := len(ds) > definitionPage
		if more {
			ds = ds[:definitionPage]
		}
		for _, d := range ds {
			if d.ParentID != nil {
				out[d.ID] = *d.ParentID
			}
		}
		if !more {
			return out, nil
		}
		after = ds[len(ds)-1].ID
	}
}

// Info reads what Ledger knows about every transaction.
func (s Service) Info(ctx context.Context) (map[banking.TransactionID]Info, error) {
	assigned, err := s.Organisation.AllTransactions(ctx)
	if err != nil {
		return nil, fmt.Errorf("spending: categories and labels: %w", err)
	}
	merchants, err := s.Merchants.AllResolved(ctx)
	if err != nil {
		return nil, fmt.Errorf("spending: merchants: %w", err)
	}
	out := map[banking.TransactionID]Info{}
	for id, e := range assigned {
		out[banking.TransactionID(id)] = Info{CategoryID: e.CategoryID, LabelIDs: e.LabelIDs}
	}
	for id, m := range merchants {
		i := out[id]
		i.MerchantID = m
		out[id] = i
	}
	if s.Kinds != nil {
		kinds, err := s.Kinds.AllKinds(ctx)
		if err != nil {
			return nil, fmt.Errorf("spending: kinds of payment: %w", err)
		}
		for id, k := range kinds {
			i := out[id]
			i.Kind = k
			out[id] = i
		}
	}
	return out, nil
}

// Spending computes the query as of today.
func (s Service) Spending(ctx context.Context, q Query, today calendar.Date) (Result, error) {
	if err := q.Check(today); err != nil {
		return Result{}, err
	}
	win, err := q.Window(today)
	if err != nil {
		return Result{}, err
	}
	facts, err := s.Facts.Facts(ctx, win.From, win.To)
	if err != nil {
		return Result{}, err
	}
	info, err := s.Info(ctx)
	if err != nil {
		return Result{}, err
	}
	parents, err := s.Parents(ctx)
	if err != nil {
		return Result{}, err
	}
	return Compute(Input{Query: q, Today: today, Facts: facts, Info: info, Parents: parents})
}
