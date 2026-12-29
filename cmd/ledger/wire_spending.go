package main

import (
	"context"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/assistant"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"

	"github.com/aurimasniekis/go-ledger/internal/domain/proposals"
	"github.com/aurimasniekis/go-ledger/internal/domain/spending"
	"github.com/aurimasniekis/go-ledger/internal/httpapi"
	"github.com/aurimasniekis/go-ledger/internal/store"
	budgetstore "github.com/aurimasniekis/go-ledger/internal/store/budgets"
	cashflowstore "github.com/aurimasniekis/go-ledger/internal/store/cashflow"
	commitmentstore "github.com/aurimasniekis/go-ledger/internal/store/commitments"
	contractstore "github.com/aurimasniekis/go-ledger/internal/store/contracts"
	merchantstore "github.com/aurimasniekis/go-ledger/internal/store/merchants"
	orgstore "github.com/aurimasniekis/go-ledger/internal/store/organisation"
	proposalstore "github.com/aurimasniekis/go-ledger/internal/store/proposals"
)

// proposeCommitment keeps a series the assistant found as an open proposal
// (ADR-0124), under the same rules as the series Ledger finds itself: payments
// that are no running series, are already recorded or were dismissed are
// refused. Nothing is created until a person accepts it.
func proposeCommitment(found proposals.Service, zone calendar.ZoneFunc, now func() time.Time) func(context.Context, assistant.Proposal) error {
	return func(ctx context.Context, p assistant.Proposal) error {
		today, err := zone.In(ctx).Today(now())
		if err != nil {
			return err
		}
		ids := make([]banking.TransactionID, len(p.TransactionIDs))
		for i, id := range p.TransactionIDs {
			ids[i] = banking.TransactionID(id)
		}
		_, err = found.Propose(ctx, proposals.Suggestion{TransactionIDs: ids, Name: p.Name, Looks: proposals.Looks(p.LooksLike)}, today)
		return err
	}
}

// proposalService finds and keeps proposed commitments.
func proposalService(db *store.DB, al store.AuditWriter, commitments *commitmentstore.Store, now func() time.Time) proposals.Service {
	found := proposalstore.New(db, al, now, nil)
	return proposals.Service{Store: found, Facts: cashflowstore.New(db, al, now), Texts: found, Merchants: merchantstore.New(db, al, now), Commitments: commitments}
}

// spendingDeps builds what the spending, budget, recurring-cost, contract and
// proposal routes need (ADR-0124), over the same database and audit log as the
// rest of the API.
func spendingDeps(db *store.DB, al store.AuditWriter, commitments *commitmentstore.Store, now func() time.Time) *httpapi.SpendingDeps {
	facts := cashflowstore.New(db, al, now)
	orgs := orgstore.New(db, al, now, nil)
	merchants := merchantstore.New(db, al, now)
	series := proposalService(db, al, commitments, now)
	found := proposalstore.New(db, al, now, nil)
	return &httpapi.SpendingDeps{
		Query:     spending.Service{Facts: facts, Organisation: orgs, Merchants: merchants, Kinds: orgs},
		Budgets:   budgetstore.New(db, al, now, nil),
		Contracts: contractstore.New(db, al, now),
		Proposals: series,
		Texts:     found,
	}
}
