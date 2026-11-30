package enablebanking

import (
	"strings"
	"testing"

	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
)

// TestMapAccountPurpose covers the cash_account_type default purpose (task
// B8a). CACC and SVGS are verified against the fixtures; CARD and LOAN are kept
// but unverified; every other code, and an absent one, is other, and the raw code
// is kept as the bank reported it.
func TestMapAccountPurpose(t *testing.T) {
	for _, c := range []struct {
		name     string
		wire     string
		wantCode string
		want     banking.AccountPurpose
	}{
		{"current account", "CACC", "CACC", banking.PurposeDayToDay},
		{"savings account", "SVGS", "SVGS", banking.PurposeSavings},
		{"case and space are normalised", " svgs ", "SVGS", banking.PurposeSavings},
		// Not verifiable against any documentation in the repository: other,
		// with the code kept so a later mapping needs no new import.
		{"card code (kept, not verified)", "CARD", "CARD", banking.PurposeCreditCard},
		{"loan code (kept, not verified)", "LOAN", "LOAN", banking.PurposeLoan},
		{"transacting code is not verified", "TRAN", "TRAN", banking.PurposeOther},
		{"settlement is never savings", "SACC", "SACC", banking.PurposeOther},
		{"unknown code", "ZZZZ", "ZZZZ", banking.PurposeOther},
		{"absent", "", "", banking.PurposeDayToDay},
		{"blank", "  ", "", banking.PurposeDayToDay},
		// A code that is not 1 to 35 of A-Z and 0-9 is dropped, never an error.
		{"hyphenated", "CUR-ACC", "", banking.PurposeDayToDay},
		{"with a space", "CURRENT ACCOUNT", "", banking.PurposeDayToDay},
		{"non-ASCII letter", "ÄBC", "", banking.PurposeDayToDay},
		{"dotless i is not an I", "cacc\xc4\xb1", "", banking.PurposeDayToDay},
		{"35 characters fit", strings.Repeat("A", 35), strings.Repeat("A", 35), banking.PurposeOther},
		{"40 characters", strings.Repeat("A", 40), "", banking.PurposeDayToDay},
	} {
		t.Run(c.name, func(t *testing.T) {
			acc := mapAccount(wireAccountResource{IdentificationHash: "h", UID: "u", Currency: "EUR", CashAccountType: c.wire}, "")
			if acc.TypeCode != c.wantCode || acc.Purpose != c.want {
				t.Fatalf("code %q mapped to %q / %q, want %q / %q", c.wire, acc.TypeCode, acc.Purpose, c.wantCode, c.want)
			}
			if err := acc.Validate(); err != nil {
				t.Fatal(err)
			}
		})
	}
}
