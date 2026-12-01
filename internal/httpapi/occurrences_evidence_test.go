package httpapi

import (
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/payments"
)

// TestEvidenceBankTextRedactedMatchesDescription: bank_text_redacted is true
// exactly when description is null (ADR-0096 point 3), so it is never false
// while no bank text is shown: without banking:read, for a purged transaction,
// and when no bank facts were loaded.
func TestEvidenceBankTextRedactedMatchesDescription(t *testing.T) {
	amt, err := money.Parse("800.00", "EUR")
	if err != nil {
		t.Fatal(err)
	}
	booking := calendar.MustDate(2026, time.October, 2)
	purged := time.Date(2026, time.November, 2, 9, 0, 0, 0, time.UTC)
	known := &payments.BankFacts{TransactionID: "tx1", BookingDate: booking, Description: "RENT 2026-10", DescriptionKnown: true}
	purgedFacts := &payments.BankFacts{BookingDate: booking}
	cases := []struct {
		name     string
		bank     *payments.BankFacts
		purgedAt time.Time
		bankText bool
		hasText  bool
	}{
		{"granted, text known", known, time.Time{}, true, true},
		{"without banking:read", known, time.Time{}, false, false},
		{"purged, granted", purgedFacts, purged, true, false},
		{"no bank facts, granted", nil, time.Time{}, true, false},
		{"no bank facts, without banking:read", nil, time.Time{}, false, false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			e := payments.Evidence{Kind: payments.EvidenceBankTransaction, ID: "m1", OccurrenceID: "o1", Amount: amt, Date: booking, PurgedAt: c.purgedAt, Bank: c.bank}
			got := toPaymentEvidenceJSON(e, amt.Currency(), c.bankText).Bank
			if got == nil {
				t.Fatal("a bank match has a bank member")
			}
			if (got.Description != nil) != c.hasText || (got.Description != nil && *got.Description != "RENT 2026-10") {
				t.Errorf("description: %v", got.Description)
			}
			if got.BankTextRedacted == c.hasText {
				t.Errorf("bank_text_redacted %v with bank text shown %v", got.BankTextRedacted, c.hasText)
			}
		})
	}
}
