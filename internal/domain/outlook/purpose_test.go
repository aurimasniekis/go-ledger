package outlook_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/outlook"
)

// settings is a fixed set of per-purpose counting settings.
type settings []banking.PurposeSetting

func (s settings) PurposeSettings(context.Context) ([]banking.PurposeSetting, error) { return s, nil }

// failingSettings cannot be read.
type failingSettings struct{}

func (failingSettings) PurposeSettings(context.Context) ([]banking.PurposeSetting, error) {
	return nil, errors.New("settings unavailable")
}

// banksWithSettings is a bank-facts store that also holds the settings, as
// the real store does.
type banksWithSettings struct {
	*banks
	settings
}

func counts(p banking.AccountPurpose, on bool) banking.PurposeSetting {
	return banking.PurposeSetting{Purpose: p, CountsTowardBalance: on, Version: 1}
}

// withPurposes adds accounts of several purposes to the reference data set
// (newEnv, whose own accounts have no bank type yet: not_read, day_to_day).
//
//	a6 Rainy day   EUR savings (bank default)      5000.00  bank date 11-14, fresh
//	a9 Holiday     EUR savings (bank default)       250.25  bank date 11-12, stale
//	a7 Card        EUR credit_card (bank default)  -412.37  fresh
//	a8 Emergency   EUR emergency_fund (the person's choice over day_to_day) 800.00
//	b1 Loan        EUR loan (bank default)        -9000.00  fresh
//	s1 Kronor      SEK savings                      1000.00  (no commitment in SEK)
//	s2 Empty jar   EUR savings with no balance at all
func withPurposes(t *testing.T, e *env) {
	t.Helper()
	ok := banking.AccountSync{LastSuccessAt: t0.Add(-time.Hour), LastAttemptAt: t0.Add(-time.Hour)}
	old := banking.AccountSync{LastSuccessAt: t0.Add(-96 * time.Hour), LastAttemptAt: t0.Add(-96 * time.Hour)}
	eur, sek := money.MustParseCurrency("EUR"), money.MustParseCurrency("SEK")
	acct := func(id, name string, cur money.Currency, def banking.AccountPurpose) banking.StoredAccount {
		return banking.StoredAccount{ID: banking.AccountID(id), Account: banking.Account{Name: name, Currency: cur, TypeCode: "X", Purpose: def}}
	}
	emergency := acct("a8", "Emergency", eur, banking.PurposeDayToDay)
	emergency.PurposeOverride = &banking.AccountPurposeOverride{Purpose: banking.PurposeEmergencyFund, Version: 1}
	e.banks.accounts["c1"] = append(e.banks.accounts["c1"],
		acct("a6", "Rainy day", eur, banking.PurposeSavings),
		acct("a7", "Card", eur, banking.PurposeCreditCard),
		emergency,
		acct("a9", "Holiday", eur, banking.PurposeSavings),
		acct("b1", "Loan", eur, banking.PurposeLoan),
		acct("s1", "Kronor", sek, banking.PurposeSavings),
		acct("s2", "Empty jar", eur, banking.PurposeSavings),
	)
	dated := func(b banking.StoredBalance, day string) banking.StoredBalance {
		b.ReferenceDate = d(t, day)
		return b
	}
	e.banks.balances["a6"] = []banking.StoredBalance{dated(bal(t, "p6", banking.BalanceBooked, "5000.00", "EUR", t0.Add(-time.Hour)), "2026-11-14")}
	e.banks.balances["a9"] = []banking.StoredBalance{dated(bal(t, "p9", banking.BalanceBooked, "250.25", "EUR", t0.Add(-96*time.Hour)), "2026-11-12")}
	e.banks.balances["a7"] = []banking.StoredBalance{bal(t, "p7", banking.BalanceBooked, "-412.37", "EUR", t0.Add(-time.Hour))}
	e.banks.balances["a8"] = []banking.StoredBalance{bal(t, "p8", banking.BalanceBooked, "800.00", "EUR", t0.Add(-time.Hour))}
	e.banks.balances["b1"] = []banking.StoredBalance{bal(t, "q1", banking.BalanceBooked, "-9000.00", "EUR", t0.Add(-time.Hour))}
	e.banks.balances["s1"] = []banking.StoredBalance{bal(t, "r1", banking.BalanceBooked, "1000.00", "SEK", t0.Add(-time.Hour))}
	for _, id := range []banking.AccountID{"a6", "a7", "a8", "b1", "s1", "s2"} {
		e.banks.sync[id] = ok
	}
	e.banks.sync["a9"] = old
}

// group is one purpose group rendered for comparison.
func groupsOf(l outlook.CurrencyLine) map[banking.AccountPurpose]outlook.PurposeGroup {
	out := map[banking.AccountPurpose]outlook.PurposeGroup{}
	for _, g := range l.ByPurpose {
		out[g.Purpose] = g
	}
	return out
}

// checkGroupsAddUp requires the counting groups of every line to add up to its
// Balance exactly, and Balance to be nil when none counts.
func checkGroupsAddUp(t *testing.T, o outlook.Outlook) {
	t.Helper()
	for _, l := range o.Currencies {
		var sum *money.Money
		n := 0
		for _, g := range l.ByPurpose {
			if g.Owed && g.CountsTowardBalance {
				t.Errorf("%s: owed group %s counts toward the balance", l.Currency, g.Purpose)
			}
			if !g.CountsTowardBalance {
				continue
			}
			n += g.Accounts
			if sum == nil {
				v := g.Total
				sum = &v
			} else {
				v, err := sum.Add(g.Total)
				if err != nil {
					t.Fatal(err)
				}
				sum = &v
			}
		}
		if str(sum) != str(l.Balance) || n != l.Accounts {
			t.Errorf("%s: counting groups add up to %s over %d accounts, Balance %s over %d", l.Currency, str(sum), n, str(l.Balance), l.Accounts)
		}
	}
}

func TestByDefaultOnlyDayToDayCountsAndNotReadCountsAsDayToDay(t *testing.T) {
	e := newEnv(t)
	withPurposes(t, e)
	// No settings source at all: the defaults apply.
	o, err := e.service(t, false).Build(context.Background(), outlook.Request{Balances: true})
	if err != nil {
		t.Fatal(err)
	}
	if len(o.CountedPurposes) != 1 || o.CountedPurposes[0] != banking.PurposeDayToDay {
		t.Errorf("counted purposes %v", o.CountedPurposes)
	}
	eur := lineOf(t, o, "EUR")
	// Only a1 (type not read yet, so day_to_day) is in the balance.
	if str(eur.Balance) != "1200.50 EUR" || str(eur.BalanceLessStillDue) != "940.50 EUR" || eur.Accounts != 1 || eur.StaleAccounts != 0 {
		t.Errorf("EUR balance %s less %s accounts %d stale %d", str(eur.Balance), str(eur.BalanceLessStillDue), eur.Accounts, eur.StaleAccounts)
	}
	if eur.BalanceAsOf != d(t, "2026-11-16") {
		t.Errorf("EUR balance as of %s: an uncounted balance's older date leaked in", eur.BalanceAsOf)
	}
	g := groupsOf(eur)
	var order []banking.AccountPurpose
	for _, x := range eur.ByPurpose {
		order = append(order, x.Purpose)
	}
	if len(order) != 5 || order[0] != banking.PurposeDayToDay || order[1] != banking.PurposeSavings || order[2] != banking.PurposeEmergencyFund || order[3] != banking.PurposeCreditCard || order[4] != banking.PurposeLoan {
		t.Errorf("EUR groups in order %v", order)
	}
	if x := g[banking.PurposeDayToDay]; x.Total.String() != "1200.50 EUR" || !x.CountsTowardBalance || x.Owed || x.Accounts != 1 {
		t.Errorf("day to day %+v", x)
	}
	// Savings: two accounts, one stale; the oldest bank date; never in Balance.
	if x := g[banking.PurposeSavings]; x.Total.String() != "5250.25 EUR" || x.CountsTowardBalance || x.Owed || x.Accounts != 2 || x.StaleAccounts != 1 ||
		x.BalanceAsOf != d(t, "2026-11-12") || !x.OldestBalanceAt.Equal(t0.Add(-96*time.Hour)) {
		t.Errorf("savings %+v", x)
	}
	if x := g[banking.PurposeEmergencyFund]; x.Total.String() != "800.00 EUR" || x.CountsTowardBalance || x.Accounts != 1 {
		t.Errorf("emergency fund (the person's choice) %+v", x)
	}
	// Owed keeps the bank's sign.
	if x := g[banking.PurposeCreditCard]; x.Total.String() != "-412.37 EUR" || x.CountsTowardBalance || !x.Owed || x.Accounts != 1 {
		t.Errorf("credit card %+v", x)
	}
	if x := g[banking.PurposeLoan]; x.Total.String() != "-9000.00 EUR" || x.CountsTowardBalance || !x.Owed {
		t.Errorf("loan %+v", x)
	}
	// An uncounted currency still has its line, with no balance and its group.
	sek := lineOf(t, o, "SEK")
	if sek.Balance != nil || sek.BalanceLessStillDue != nil || sek.StillDue.Sign() != 0 || len(sek.ByPurpose) != 1 || sek.ByPurpose[0].Total.String() != "1000.00 SEK" || sek.ByPurpose[0].CountsTowardBalance {
		t.Errorf("SEK line %+v", sek)
	}
	// Each account says whether it counted and why not.
	want := map[banking.AccountID]struct {
		nc     outlook.NotCounted
		p      banking.AccountPurpose
		source banking.PurposeSource
	}{
		"a1": {"", banking.PurposeDayToDay, banking.PurposeSourceNotRead},
		"a2": {"", banking.PurposeDayToDay, banking.PurposeSourceNotRead},
		"a3": {outlook.NotCountedNoLongerReported, banking.PurposeDayToDay, banking.PurposeSourceNotRead},
		"a4": {outlook.NotCountedNoBalance, banking.PurposeDayToDay, banking.PurposeSourceNotRead},
		"a6": {outlook.NotCountedPurpose, banking.PurposeSavings, banking.PurposeSourceProvider},
		"a7": {outlook.NotCountedOwed, banking.PurposeCreditCard, banking.PurposeSourceProvider},
		"a8": {outlook.NotCountedPurpose, banking.PurposeEmergencyFund, banking.PurposeSourceUser},
		"b1": {outlook.NotCountedOwed, banking.PurposeLoan, banking.PurposeSourceProvider},
		"s2": {outlook.NotCountedNoBalance, banking.PurposeSavings, banking.PurposeSourceProvider},
	}
	for _, a := range o.Accounts {
		w, ok := want[a.ID]
		if !ok {
			continue
		}
		if a.NotCounted != w.nc || a.Purpose != w.p || a.PurposeSource != w.source {
			t.Errorf("%s: not counted %q purpose %s (%s), want %q %s (%s)", a.ID, a.NotCounted, a.Purpose, a.PurposeSource, w.nc, w.p, w.source)
		}
	}
	checkGroupsAddUp(t, o)
}

func TestFlippingTheCountingSettingsMovesBalanceBetweenGroups(t *testing.T) {
	e := newEnv(t)
	withPurposes(t, e)
	s := e.service(t, false)
	// Savings now counts and day to day does not.
	s.Purposes = settings{counts(banking.PurposeDayToDay, false), counts(banking.PurposeSavings, true)}
	o, err := s.Build(context.Background(), outlook.Request{Balances: true})
	if err != nil {
		t.Fatal(err)
	}
	if len(o.CountedPurposes) != 1 || o.CountedPurposes[0] != banking.PurposeSavings {
		t.Errorf("counted purposes %v", o.CountedPurposes)
	}
	eur := lineOf(t, o, "EUR")
	if str(eur.Balance) != "5250.25 EUR" || str(eur.BalanceLessStillDue) != "4990.25 EUR" || eur.Accounts != 2 || eur.StaleAccounts != 1 || eur.BalanceAsOf != d(t, "2026-11-12") {
		t.Errorf("EUR balance %s less %s accounts %d stale %d as of %s", str(eur.Balance), str(eur.BalanceLessStillDue), eur.Accounts, eur.StaleAccounts, eur.BalanceAsOf)
	}
	// The USD account (not read, day_to_day) no longer counts: no USD balance.
	if usd := lineOf(t, o, "USD"); usd.Balance != nil || usd.BalanceLessStillDue != nil || usd.PaymentsAfterBalance != nil || len(usd.ByPurpose) != 1 {
		t.Errorf("USD line %+v", usd)
	}
	if sek := lineOf(t, o, "SEK"); str(sek.Balance) != "1000.00 SEK" || str(sek.BalanceLessStillDue) != "1000.00 SEK" {
		t.Errorf("SEK line %+v", sek)
	}
	for _, a := range o.Accounts {
		if a.ID == "a1" && a.NotCounted != outlook.NotCountedPurpose {
			t.Errorf("a1 not counted %q", a.NotCounted)
		}
	}
	checkGroupsAddUp(t, o)

	// With no source set the settings are not read from Banks, even when it
	// holds them: the defaults apply and the person's settings are not hidden
	// by accident but visibly absent (the server sets Purposes, ADR-0093).
	s.Purposes = nil
	s.Banks = banksWithSettings{banks: e.banks, settings: settings{counts(banking.PurposeDayToDay, false), counts(banking.PurposeSavings, true)}}
	o2, err := s.Build(context.Background(), outlook.Request{Balances: true})
	if err != nil {
		t.Fatal(err)
	}
	if got := lineOf(t, o2, "EUR"); str(got.Balance) == "5250.25 EUR" {
		t.Errorf("settings were read from Banks without Purposes: EUR balance %s", str(got.Balance))
	}
}

func TestOwedNeverCountsWhateverItsSetting(t *testing.T) {
	e := newEnv(t)
	withPurposes(t, e)
	s := e.service(t, false)
	s.Purposes = settings{counts(banking.PurposeCreditCard, true), counts(banking.PurposeLoan, true)}
	o, err := s.Build(context.Background(), outlook.Request{Balances: true})
	if err != nil {
		t.Fatal(err)
	}
	for _, p := range o.CountedPurposes {
		if p.Owed() {
			t.Errorf("owed purpose %s listed as counted", p)
		}
	}
	eur := lineOf(t, o, "EUR")
	if str(eur.Balance) != "1200.50 EUR" {
		t.Errorf("EUR balance %s: a card or a loan was added in", str(eur.Balance))
	}
	g := groupsOf(eur)
	if !g[banking.PurposeCreditCard].Owed || g[banking.PurposeCreditCard].CountsTowardBalance || g[banking.PurposeLoan].CountsTowardBalance {
		t.Errorf("owed groups %+v %+v", g[banking.PurposeCreditCard], g[banking.PurposeLoan])
	}
	checkGroupsAddUp(t, o)
}

func TestAPurposeOnlyCurrencyNeedsNoRateAndKeepsTheAggregateComplete(t *testing.T) {
	e := newEnv(t)
	withPurposes(t, e)
	e.seedRate(t, "USD/EUR", "0.9200", "2026-11-13", t0.Add(-2*time.Hour))
	e.seedRate(t, "GBP/EUR", "1.1500", "2026-11-13", t0.Add(-2*time.Hour))
	// No SEK rate: SEK holds only an uncounted savings balance.
	o, err := e.service(t, true).Build(context.Background(), outlook.Request{Balances: true, Currency: money.MustParseCurrency("EUR")})
	if err != nil {
		t.Fatal(err)
	}
	c := o.Converted
	if c == nil || !c.Complete() {
		t.Fatalf("converted %+v", c)
	}
	for _, u := range c.Included {
		if u.Currency.Code() == "SEK" {
			t.Errorf("SEK converted although nothing in it counts: %+v", u)
		}
	}
	// EUR 1200.50 + USD 10.00 * 0.92 = 9.20.
	if str(c.Balance) != "1209.70 EUR" || c.BalanceAccounts != 2 {
		t.Errorf("converted balance %s over %d accounts", str(c.Balance), c.BalanceAccounts)
	}
}

func TestPurposeSettingsReadFailureFailsTheBuild(t *testing.T) {
	e := newEnv(t)
	s := e.service(t, false)
	s.Purposes = failingSettings{}
	if _, err := s.Build(context.Background(), outlook.Request{Balances: true}); err == nil {
		t.Fatal("a build without its counting settings succeeded")
	}
	// Without balances the settings are not needed.
	if _, err := s.Build(context.Background(), outlook.Request{}); err != nil {
		t.Fatalf("without balances: %v", err)
	}
}
