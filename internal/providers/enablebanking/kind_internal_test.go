package enablebanking

import (
	"testing"

	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
)

// TestMapAccountKind covers the cash_account_type mapping (task B8a). Only the
// codes the fixtures carry are mapped; every other code, and an absent one,
// is other, and the raw code is kept as the bank reported it.
func TestMapAccountKind(t *testing.T) {
	for _, c := range []struct {
		name     string
		wire     string
		wantCode string
		want     banking.AccountKind
	}{
		{"current account", "CACC", "CACC", banking.KindCurrent},
		{"savings account", "SVGS", "SVGS", banking.KindSavings},
		{"case and space are normalised", " svgs ", "SVGS", banking.KindSavings},
		// Not verifiable against any documentation in the repository: other,
		// with the code kept so a later mapping needs no new import.
		{"card code is not verified", "CARD", "CARD", banking.KindOther},
		{"loan code is not verified", "LOAN", "LOAN", banking.KindOther},
		{"transacting code is not verified", "TRAN", "TRAN", banking.KindOther},
		{"settlement is never savings", "SACC", "SACC", banking.KindOther},
		{"unknown code", "ZZZZ", "ZZZZ", banking.KindOther},
		{"absent", "", "", banking.KindOther},
		{"blank", "  ", "", banking.KindOther},
	} {
		t.Run(c.name, func(t *testing.T) {
			acc := mapAccount(wireAccountResource{IdentificationHash: "h", UID: "u", Currency: "EUR", CashAccountType: c.wire}, "")
			if acc.TypeCode != c.wantCode || acc.Kind != c.want {
				t.Fatalf("code %q mapped to %q / %q, want %q / %q", c.wire, acc.TypeCode, acc.Kind, c.wantCode, c.want)
			}
			if err := acc.Validate(); err != nil {
				t.Fatal(err)
			}
		})
	}
}
