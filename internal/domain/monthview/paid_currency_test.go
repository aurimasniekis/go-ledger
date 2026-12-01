package monthview_test

import (
	"testing"

	"github.com/aurimasniekis/go-ledger/internal/domain/monthview"
	"github.com/aurimasniekis/go-ledger/internal/domain/occurrences"
	"github.com/aurimasniekis/go-ledger/internal/domain/payments"
)

// TestPaidTakesLatestEvidenceInItemCurrency covers decision C-UI-S3-2 (control
// decision, 2026-12-01; ADR-0096 point 4): paid takes the latest evidence in
// the item's currency. A EUR item paid by EUR evidence is dated by that
// evidence even when newer USD evidence exists; the USD piece is not the paid
// date (it stays listed as evidence elsewhere).
func TestPaidTakesLatestEvidenceInItemCurrency(t *testing.T) {
	o := occurrences.Occurrence{ID: "o1", CommitmentID: "c1", Amount: mustMoney(t, "800.00", "EUR")}
	st := payments.State{Status: payments.StatusPaid, Derived: payments.StatusPaid}
	eur := payments.Evidence{Kind: payments.EvidenceManual, ID: "p-eur", OccurrenceID: "o1", Amount: mustMoney(t, "800.00", "EUR"), Date: date(t, "2026-11-02")}
	usd := payments.Evidence{Kind: payments.EvidenceManual, ID: "p-usd", OccurrenceID: "o1", Amount: mustMoney(t, "50.00", "USD"), Date: date(t, "2026-11-09")}
	p := monthview.PaidOf(o, st, []payments.Evidence{eur, usd})
	if p == nil || p.Evidence.ID != "p-eur" || p.Date != date(t, "2026-11-02") || p.ByOverride {
		t.Fatalf("paid: %+v", p)
	}
}
