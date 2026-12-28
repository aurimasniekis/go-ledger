package main

import (
	"time"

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

// spendingDeps builds what the spending, budget, recurring-cost, contract and
// proposal routes need (ADR-0124), over the same database and audit log as the
// rest of the API.
func spendingDeps(db *store.DB, al store.AuditWriter, commitments *commitmentstore.Store, now func() time.Time) *httpapi.SpendingDeps {
	facts := cashflowstore.New(db, al, now)
	orgs := orgstore.New(db, al, now, nil)
	merchants := merchantstore.New(db, al, now)
	found := proposalstore.New(db, al, now, nil)
	return &httpapi.SpendingDeps{
		Query:     spending.Service{Facts: facts, Organisation: orgs, Merchants: merchants, Kinds: orgs},
		Budgets:   budgetstore.New(db, al, now, nil),
		Contracts: contractstore.New(db, al, now),
		Proposals: proposals.Service{Store: found, Facts: facts, Texts: found, Merchants: merchants, Commitments: commitments},
		Texts:     found,
	}
}
