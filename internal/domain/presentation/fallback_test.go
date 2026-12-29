package presentation

import (
	"strings"
	"testing"

	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
)

func TestFallback(t *testing.T) {
	for _, tc := range []struct{ name, description, counterparty, want string }{
		{"card", "CARD-000111 Card transaction of 12.34 EUR issued by Uab Fresh Market Lietuva Vilnius", "", "Uab Fresh Market Lietuva Vilnius"},
		{"card, grouped amount", "CARD-000112 Card transaction of 1,234.50 EUR issued by Example Hotel Riga", "", "Example Hotel Riga"},
		{"card, other words", "POS purchase at CORNER CAFE 4,50 EUR", "", "CORNER CAFE"},
		{"fee", "Example Bank Charges for: FEE-CARD-000111", "", "Example Bank Charges"},
		{"transfer", "Sent money to Ona Example", "", "Sent money to Ona Example"},
		{"transfer with reference", "TRANSFER-000222 Sent money to Ona Example", "", "Sent money to Ona Example"},
		{"counterparty", "INVOICE 42 PAID", "Example Energy", "Example Energy"},
		{"plain", "MONTHLY ACCOUNT FEE", "", "MONTHLY ACCOUNT FEE"},
		{"numbers that are not amounts", "Bus ticket line 88 zone 2", "", "Bus ticket line 88 zone 2"},
		{"currency first", "Refund EUR 20.00 Example Shop", "", "Refund Example Shop"},
		{"symbol", "Tip €3.50 Example Bar", "", "Tip Example Bar"},
		{"a shop whose name starts like card words", "Cardiff Books", "", "Cardiff Books"},
		{"payment to a person stays", "Payment to Ona Example", "", "Payment to Ona Example"},
		{"only a reference", "CARD-000333", "", "CARD-000333"},
		{"no text", "", "", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got := Fallback(banking.Transaction{Description: tc.description, Counterparty: tc.counterparty})
			if got != tc.want {
				t.Errorf("got %q, want %q", got, tc.want)
			}
		})
	}
	if got := Fallback(banking.Transaction{Description: strings.Repeat("ž", 300)}); len([]rune(got)) != MaxValue {
		t.Errorf("a long text gives %d characters", len([]rune(got)))
	}
}
