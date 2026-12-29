package proposals_test

import (
	"testing"

	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/proposals"
)

func TestReconcileKeepsADismissedSeriesAway(t *testing.T) {
	found := proposals.Detect(payments("tram", "28.00", "2026-10-02", "2026-11-02", "2026-12-02"), today)
	first := proposals.Reconcile(nil, found)
	if len(first.Create) != 1 || len(first.Update) != 0 {
		t.Fatalf("%+v", first)
	}
	p := first.Create[0]
	p.ID, p.State = "p1", proposals.StateDismissed
	// The same payments, and later ones at a slightly changed price.
	later := append(payments("tram", "28.00", "2026-10-02", "2026-11-02", "2026-12-02"), payments("tram", "29.00", "2026-12-27")...)
	later[3].ID = "new"
	got := proposals.Reconcile([]proposals.Proposal{p}, proposals.Detect(later, today))
	if len(got.Create)+len(got.Update) != 0 {
		t.Errorf("came back: %+v", got)
	}
	// Its payments were purged: payee, currency and amount still know it.
	p.TransactionIDs = nil
	if got := proposals.Reconcile([]proposals.Proposal{p}, found); len(got.Create) != 0 {
		t.Errorf("came back without payments: %+v", got)
	}
	// Another amount of the same payee is a series of its own.
	p.Amount = money.MustParse("80.00", "EUR")
	if got := proposals.Reconcile([]proposals.Proposal{p}, found); len(got.Create) != 1 {
		t.Errorf("not proposed: %+v", got)
	}
}

func TestReconcileUpdatesAnOpenOne(t *testing.T) {
	found := proposals.Detect(payments("tram", "28.00", "2026-10-02", "2026-11-02", "2026-12-02"), today)
	p := proposals.Reconcile(nil, found).Create[0]
	p.ID = "p1"
	p.TransactionIDs = p.TransactionIDs[:2]
	got := proposals.Reconcile([]proposals.Proposal{p}, found)
	if len(got.Create) != 0 || len(got.Update) != 1 || len(got.Update[0].TransactionIDs) != 3 {
		t.Errorf("%+v", got)
	}
}
