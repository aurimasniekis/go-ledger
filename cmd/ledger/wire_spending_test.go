package main

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/assistant"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/cashflow"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/merchants"
	moneyv "github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/proposals"
)

// proposalFakes holds two monthly payments and keeps what is proposed.
type proposalFakes struct {
	proposals.Store
	rows    []cashflow.Row
	applied []proposals.Change
	stored  []proposals.Proposal
}

func (f *proposalFakes) Facts(context.Context, calendar.Date, calendar.Date) (cashflow.Facts, error) {
	return cashflow.Facts{Rows: f.rows}, nil
}

func (f *proposalFakes) Texts(context.Context) (map[banking.TransactionID]proposals.Text, error) {
	out := map[banking.TransactionID]proposals.Text{}
	for _, r := range f.rows {
		out[r.ID] = proposals.Text{Counterparty: "Cinelo"}
	}
	return out, nil
}

func (f *proposalFakes) AllResolved(context.Context) (map[banking.TransactionID]string, error) {
	return map[banking.TransactionID]string{}, nil
}

func (f *proposalFakes) GetEntity(context.Context, string) (merchants.Entity, error) {
	return merchants.Entity{}, nil
}

func (f *proposalFakes) List(context.Context) ([]proposals.Proposal, error) { return f.stored, nil }

func (f *proposalFakes) Apply(_ context.Context, c proposals.Change) error {
	f.applied = append(f.applied, c)
	for _, p := range c.Create {
		p.State = proposals.StateOpen
		f.stored = append(f.stored, p)
	}
	return nil
}

type noCommitments struct{}

func (noCommitments) List(context.Context, commitments.ListFilter) ([]commitments.Commitment, error) {
	return nil, nil
}

func TestProposeCommitmentKeepsAnAssistantSeries(t *testing.T) {
	f := &proposalFakes{}
	amount, err := moneyv.Parse("-12.99", "EUR")
	if err != nil {
		t.Fatal(err)
	}
	for i, day := range []string{"2026-11-08", "2026-12-08"} {
		d, err := calendar.ParseDate(day)
		if err != nil {
			t.Fatal(err)
		}
		f.rows = append(f.rows, cashflow.Row{ID: banking.TransactionID([]string{"a", "b"}[i]), Date: d, Amount: amount, Status: banking.StatusBooked})
	}
	zone, err := calendar.LoadZone("UTC")
	if err != nil {
		t.Fatal(err)
	}
	now := func() time.Time { return time.Date(2026, 12, 20, 12, 0, 0, 0, time.UTC) }
	propose := proposeCommitment(proposals.Service{Store: f, Facts: f, Texts: f, Merchants: f, Commitments: noCommitments{}}, calendar.FixedZone(zone), now)

	if err := propose(context.Background(), assistant.Proposal{TransactionIDs: []string{"a", "b"}, Name: "Cinelo", LooksLike: "subscription"}); err != nil {
		t.Fatal(err)
	}
	if len(f.stored) != 1 || f.stored[0].Origin != proposals.OriginModel || len(f.stored[0].TransactionIDs) != 2 {
		t.Fatalf("stored %+v, want one open proposal of the assistant", f.stored)
	}
	err = propose(context.Background(), assistant.Proposal{TransactionIDs: []string{"a", "unknown"}, Name: "Cinelo", LooksLike: "subscription"})
	if !errors.Is(err, proposals.ErrNotASeries) {
		t.Errorf("a payment that does not count: %v, want ErrNotASeries", err)
	}
}
