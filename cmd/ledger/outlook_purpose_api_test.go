package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking/bankingtest"
)

// outlookByPurpose is the purpose part of an outlook response (ADR-0093).
type outlookByPurpose struct {
	Currencies []struct {
		Currency     string        `json:"currency"`
		Balance      *outlookMoney `json:"balance"`
		Less         *outlookMoney `json:"balance_less_still_due"`
		Overdue      outlookMoney  `json:"overdue"`
		OverdueCount int           `json:"overdue_count"`
		AccountCount int           `json:"account_count"`
		ByPurpose    []struct {
			Purpose      string       `json:"purpose"`
			Counts       bool         `json:"counts_toward_balance"`
			Owed         bool         `json:"owed"`
			Total        outlookMoney `json:"total"`
			AccountCount int          `json:"account_count"`
			StaleCount   int          `json:"stale_account_count"`
			BalanceAsOf  string       `json:"balance_as_of"`
			ObtainedAt   string       `json:"oldest_balance_obtained_at"`
		} `json:"by_purpose"`
	} `json:"currencies"`
	Balances struct {
		CountedPurposes []string `json:"counted_purposes"`
	} `json:"balances"`
	Accounts []struct {
		Name          string  `json:"name"`
		Purpose       string  `json:"purpose"`
		PurposeSource string  `json:"purpose_source"`
		TypeCode      *string `json:"provider_account_type"`
		Counted       bool    `json:"counted"`
		Reason        *string `json:"not_counted_reason"`
	} `json:"accounts"`
}

// render gives each currency's balance and purpose groups as one line.
func (o outlookByPurpose) render() string {
	var b strings.Builder
	for _, l := range o.Currencies {
		b.WriteString(l.Currency + " balance " + l.Balance.String() + " less " + l.Less.String() + ":")
		for _, g := range l.ByPurpose {
			b.WriteString(" " + g.Purpose + "=" + g.Total.String())
			if g.Counts {
				b.WriteString(" (counts)")
			}
			if g.Owed {
				b.WriteString(" (owed)")
			}
		}
		b.WriteString("\n")
	}
	return b.String()
}

func (o outlookByPurpose) typeCode(t *testing.T, name string) *string {
	t.Helper()
	for _, a := range o.Accounts {
		if a.Name == name {
			return a.TypeCode
		}
	}
	t.Fatalf("no account %s", name)
	return nil
}

func (o outlookByPurpose) account(t *testing.T, name string) (purpose, source string, counted bool, reason string) {
	t.Helper()
	for _, a := range o.Accounts {
		if a.Name == name {
			if a.Reason != nil {
				reason = *a.Reason
			}
			return a.Purpose, a.PurposeSource, a.Counted, reason
		}
	}
	t.Fatalf("no account %s", name)
	return
}

// TestOutlookByPurposeAPI walks the purpose-aware outlook (task B8b,
// ADR-0093) through the API with bank facts imported by the real engine: the
// default counts only day_to_day, a person's purpose and a counting setting
// move a balance between Balance and its group, a credit card is never in
// Balance and cannot be set to count, an account whose type is not read yet
// counts as day_to_day, two currencies stay apart, stale bank dates show on
// the groups, an account without a balance is in no group, and /attention's
// overdue stays equal to the outlook's.
func TestOutlookByPurposeAPI(t *testing.T) {
	f := newAPIFixture(t)
	admin := map[string]string{"X-Test-User": f.ids["alice"]}
	ifMatch := func(v string) map[string]string {
		return map[string]string{"X-Test-User": f.ids["alice"], "If-Match": v}
	}
	f.now = time.Date(2026, 10, 1, 8, 0, 0, 0, time.UTC)
	f.createCommitment(t, `{"name":"Rent","kind":"subscription","amount":{"amount":"100.00","currency":"EUR"},"schedule":{"version":1,"frequency":"monthly","interval":1,"day":5},"start_date":"2026-10-01"}`)
	f.createCommitment(t, `{"name":"Phone","kind":"subscription","amount":{"amount":"25.00","currency":"GBP"},"schedule":{"version":1,"frequency":"monthly","interval":1,"day":20},"start_date":"2026-11-01"}`)
	bank := importFakeBank(t, f) // Everyday 1250.40 EUR, Savings 300.00 GBP, a wallet with no balance
	f.now = time.Date(2026, 11, 1, 12, 0, 0, 0, time.UTC)

	read := func() outlookByPurpose {
		t.Helper()
		_, body := f.outlook(t, "", admin)
		var o outlookByPurpose
		if err := json.Unmarshal([]byte(body), &o); err != nil {
			t.Fatal(err)
		}
		return o
	}
	accountID := map[string]string{}
	for _, raw := range f.walkBank(t, "/api/v1/bank-accounts", admin) {
		var a struct{ ID, Name string }
		if err := json.Unmarshal(raw, &a); err != nil {
			t.Fatal(err)
		}
		accountID[a.Name] = a.ID
	}
	setPurpose := func(name, purpose, version string) {
		t.Helper()
		body := `{"purpose":"` + purpose + `"`
		if version != "" {
			body += `,"version":` + version
		}
		if rec := f.do("PUT", "/api/v1/bank-accounts/"+accountID[name]+"/purpose", body+"}", admin); rec.Code != 200 {
			t.Fatalf("set %s to %s: %d %s", name, purpose, rec.Code, rec.Body.String())
		}
	}

	// The fake bank reports no account type: both accounts default to
	// day_to_day and count, so no money drops out of Balance (ADR-0093 point
	// 10), with no setting changed. provider_account_type is null.
	o := read()
	if got, want := o.render(), "EUR balance 1250.40 EUR less 1050.40 EUR: day_to_day=1250.40 EUR (counts)\nGBP balance 300.00 GBP less 275.00 GBP: day_to_day=300.00 GBP (counts)\n"; got != want {
		t.Errorf("defaults:\n%s\nwant:\n%s", got, want)
	}
	if len(o.Balances.CountedPurposes) != 1 || o.Balances.CountedPurposes[0] != "day_to_day" {
		t.Errorf("counted purposes %v", o.Balances.CountedPurposes)
	}
	if p, s, c, r := o.account(t, "Everyday"); p != "day_to_day" || s != "provider" || !c || r != "" {
		t.Errorf("Everyday: %s %s %v %s", p, s, c, r)
	}
	if o.typeCode(t, "Everyday") != nil || o.typeCode(t, "Savings") != nil {
		t.Errorf("an untyped account has provider_account_type %v / %v, want null", o.typeCode(t, "Everyday"), o.typeCode(t, "Savings"))
	}

	// A present code that is valid but not mapped (TRAN) is "other", which
	// does not count by default; the code shows on the account. A mapped one
	// (SVGS) is savings. Then the bank reports no type again.
	setBankType := func(code string, purpose banking.AccountPurpose) {
		t.Helper()
		bank.p.Mutate(func(d *bankingtest.Dataset) {
			for i := range d.Accounts {
				if d.Accounts[i].Account.Name == "Savings" {
					d.Accounts[i].Account.TypeCode, d.Accounts[i].Account.Purpose = code, purpose
				}
			}
		})
		bank.refresh(t)
	}
	setBankType("TRAN", banking.PurposeOther)
	o = read()
	if p, s, c, r := o.account(t, "Savings"); p != "other" || s != "provider" || c || r != "purpose_not_counted" {
		t.Errorf("Savings with TRAN: %s %s %v %s", p, s, c, r)
	}
	if tc := o.typeCode(t, "Savings"); tc == nil || *tc != "TRAN" {
		t.Errorf("Savings provider_account_type %v, want TRAN", tc)
	}
	if got, want := o.render(), "EUR balance 1250.40 EUR less 1050.40 EUR: day_to_day=1250.40 EUR (counts)\nGBP balance <nil> less <nil>: other=300.00 GBP\n"; got != want {
		t.Errorf("with TRAN:\n%s\nwant:\n%s", got, want)
	}
	setBankType("", "")
	o = read()
	if p, _, c, _ := o.account(t, "Savings"); p != "day_to_day" || !c || o.typeCode(t, "Savings") != nil {
		t.Errorf("Savings with no type again: %s %v", p, c)
	}
	// (the rest of the walk starts from the standard, untyped bank again, and
	// the person marks the accounts)
	setPurpose("Everyday", "other", "")
	if got, want := read().render(), "EUR balance <nil> less <nil>: other=1250.40 EUR\nGBP balance 300.00 GBP less 275.00 GBP: day_to_day=300.00 GBP (counts)\n"; got != want {
		t.Errorf("a person's other:\n%s\nwant:\n%s", got, want)
	}
	if rec := f.do("DELETE", "/api/v1/bank-accounts/"+accountID["Everyday"]+"/purpose", "", ifMatch(`"1"`)); rec.Code != 200 {
		t.Fatalf("reset Everyday: %d %s", rec.Code, rec.Body.String())
	}
	o = read()
	// An account with no balance is in no group, whatever its purpose.
	if _, _, c, r := o.account(t, "Multi-currency wallet"); c || r != "no_balance" {
		t.Errorf("wallet: %v %s", c, r)
	}

	// The person marks Everyday as day to day and Savings as savings.
	setPurpose("Everyday", "day_to_day", "")
	setPurpose("Savings", "savings", "")
	o = read()
	if got, want := o.render(), "EUR balance 1250.40 EUR less 1050.40 EUR: day_to_day=1250.40 EUR (counts)\nGBP balance <nil> less <nil>: savings=300.00 GBP\n"; got != want {
		t.Errorf("after setting purposes:\n%s\nwant:\n%s", got, want)
	}
	if p, s, c, r := o.account(t, "Savings"); p != "savings" || s != "user" || c || r != "purpose_not_counted" {
		t.Errorf("Savings: %s %s %v %s", p, s, c, r)
	}
	g := o.Currencies[1].ByPurpose[0]
	if g.AccountCount != 1 || g.StaleCount != 0 || g.BalanceAsOf != "2026-10-31" || g.ObtainedAt != "2026-11-01T09:00:00Z" {
		t.Errorf("savings group %+v", g)
	}

	// Savings is made to count, then returned to its default.
	rec := f.do("PUT", "/api/v1/bank-account-purposes/savings", `{"counts_toward_balance":true}`, admin)
	if rec.Code != 200 {
		t.Fatalf("count savings: %d %s", rec.Code, rec.Body.String())
	}
	o = read()
	if got, want := o.render(), "EUR balance 1250.40 EUR less 1050.40 EUR: day_to_day=1250.40 EUR (counts)\nGBP balance 300.00 GBP less 275.00 GBP: savings=300.00 GBP (counts)\n"; got != want {
		t.Errorf("savings counting:\n%s\nwant:\n%s", got, want)
	}
	if len(o.Balances.CountedPurposes) != 2 || o.Balances.CountedPurposes[1] != "savings" {
		t.Errorf("counted purposes %v", o.Balances.CountedPurposes)
	}
	if rec := f.do("DELETE", "/api/v1/bank-account-purposes/savings", "", ifMatch(`"1"`)); rec.Code != 200 {
		t.Fatalf("reset savings: %d %s", rec.Code, rec.Body.String())
	}
	if o = read(); o.Currencies[1].Balance != nil {
		t.Errorf("savings still counted after the reset: %s", o.render())
	}

	// A credit card is owed: never in Balance, and its counting setting
	// cannot be turned on. The total keeps the bank's sign.
	setPurpose("Savings", "credit_card", "1")
	if rec := f.do("PUT", "/api/v1/bank-account-purposes/credit_card", `{"counts_toward_balance":true}`, admin); rec.Code != 400 || !strings.Contains(rec.Body.String(), "counts_toward_balance") {
		t.Errorf("count credit cards: %d %s", rec.Code, rec.Body.String())
	}
	if rec := f.do("PUT", "/api/v1/bank-account-purposes/loan", `{"counts_toward_balance":true}`, admin); rec.Code != 400 {
		t.Errorf("count loans: %d %s", rec.Code, rec.Body.String())
	}
	o = read()
	if got, want := o.render(), "EUR balance 1250.40 EUR less 1050.40 EUR: day_to_day=1250.40 EUR (counts)\nGBP balance <nil> less <nil>: credit_card=300.00 GBP (owed)\n"; got != want {
		t.Errorf("credit card:\n%s\nwant:\n%s", got, want)
	}
	if _, _, c, r := o.account(t, "Savings"); c || r != "owed" {
		t.Errorf("card account: %v %s", c, r)
	}
	list := f.do("GET", "/api/v1/bank-account-purposes", "", admin)
	if !strings.Contains(list.Body.String(), `{"purpose":"credit_card","counts_toward_balance":false,"owed":true`) || !strings.Contains(list.Body.String(), `{"purpose":"savings","counts_toward_balance":false,"owed":false`) {
		t.Errorf("settings list %s", list.Body.String())
	}

	// /attention's overdue is the outlook's, per currency.
	att := f.do("GET", "/api/v1/attention", "", admin)
	var a struct {
		Overdue []struct {
			Currency string       `json:"currency"`
			Count    int          `json:"count"`
			Amount   outlookMoney `json:"amount"`
		} `json:"overdue"`
	}
	if att.Code != 200 || json.Unmarshal(att.Body.Bytes(), &a) != nil {
		t.Fatalf("attention: %d %s", att.Code, att.Body.String())
	}
	// By currency code, not by position or length: /attention builds without
	// balances, so a currency that exists only for its balance or purpose
	// groups has an outlook line and no overdue entry there.
	overdue := map[string]int{}
	for _, l := range a.Overdue {
		overdue[l.Currency]++
		var line *struct {
			Currency string
			Overdue  outlookMoney
			Count    int
		}
		for _, c := range o.Currencies {
			if c.Currency == l.Currency {
				line = &struct {
					Currency string
					Overdue  outlookMoney
					Count    int
				}{c.Currency, c.Overdue, c.OverdueCount}
			}
		}
		if line == nil || l.Amount != line.Overdue || l.Count != line.Count {
			t.Errorf("attention %+v has no equal outlook line in %s", l, o.render())
		}
	}
	for _, c := range o.Currencies {
		if c.OverdueCount > 0 && overdue[c.Currency] != 1 {
			t.Errorf("outlook overdue %s (%d) is not in attention %+v", c.Currency, c.OverdueCount, a.Overdue)
		}
	}
	if len(a.Overdue) == 0 || a.Overdue[0].Amount.String() != "100.00 EUR" {
		t.Errorf("EUR overdue %+v", a.Overdue)
	}

	// Accounts whose bank type was never read (as after migration 0041) are
	// day_to_day and count, as they did before account purposes.
	if err := f.db.WriteTx(context.Background(), func(ctx context.Context, tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, "DELETE FROM bank_account_purposes"); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, "UPDATE bank_accounts SET provider_account_type = NULL, default_purpose = NULL")
		return err
	}); err != nil {
		t.Fatal(err)
	}
	o = read()
	if got, want := o.render(), "EUR balance 1250.40 EUR less 1050.40 EUR: day_to_day=1250.40 EUR (counts)\nGBP balance 300.00 GBP less 275.00 GBP: day_to_day=300.00 GBP (counts)\n"; got != want {
		t.Errorf("not read:\n%s\nwant:\n%s", got, want)
	}
	if p, s, c, _ := o.account(t, "Savings"); p != "day_to_day" || s != "not_read" || !c {
		t.Errorf("not read Savings: %s %s %v", p, s, c)
	}

	// Two days on, the bank data is stale: the groups say so and keep their
	// bank date.
	f.now = f.now.Add(48 * time.Hour)
	o = read()
	for _, l := range o.Currencies {
		if len(l.ByPurpose) != 1 || l.ByPurpose[0].StaleCount != 1 || l.ByPurpose[0].BalanceAsOf != "2026-10-31" {
			t.Errorf("%s stale groups %+v", l.Currency, l.ByPurpose)
		}
	}
}

// TestPurposeWritesWithoutAVersion covers the #266 review notes: a counting
// PUT of the default value with no version stores nothing, and a DELETE
// without If-Match of something that does not exist is a 404, not a 428.
func TestPurposeWritesWithoutAVersion(t *testing.T) {
	f := newAPIFixture(t)
	admin := map[string]string{"X-Test-User": f.ids["alice"]}
	importFakeBank(t, f)
	for _, c := range []struct{ purpose, body string }{
		{"savings", `{"counts_toward_balance":false}`},
		{"day_to_day", `{"counts_toward_balance":true}`},
		{"credit_card", `{"counts_toward_balance":false}`},
	} {
		rec := f.do("PUT", "/api/v1/bank-account-purposes/"+c.purpose, c.body, admin)
		if rec.Code != 200 || !strings.Contains(rec.Body.String(), `"default":true`) || rec.Header().Get("ETag") != "" {
			t.Errorf("default value for %s: %d %s etag %q", c.purpose, rec.Code, rec.Body.String(), rec.Header().Get("ETag"))
		}
	}
	if n := countAudit(t, f, "account_purpose.counting_set"); n != 0 {
		t.Errorf("%d audit rows for writes of the default value", n)
	}
	if rec := f.do("DELETE", "/api/v1/bank-account-purposes/savings", "", admin); rec.Code != 404 {
		t.Errorf("counting reset without If-Match and no setting: %d %s", rec.Code, rec.Body.String())
	}
	id := ids(t, f.walkBank(t, "/api/v1/bank-accounts", admin))[0]
	if rec := f.do("DELETE", "/api/v1/bank-accounts/"+id+"/purpose", "", admin); rec.Code != 404 {
		t.Errorf("purpose reset without If-Match and no choice: %d %s", rec.Code, rec.Body.String())
	}
	// With something to reset, a DELETE without If-Match is still a 428.
	if rec := f.do("PUT", "/api/v1/bank-account-purposes/savings", `{"counts_toward_balance":true}`, admin); rec.Code != 200 {
		t.Fatalf("set: %d", rec.Code)
	}
	if rec := f.do("DELETE", "/api/v1/bank-account-purposes/savings", "", admin); rec.Code != 428 {
		t.Errorf("counting reset without If-Match: %d", rec.Code)
	}
	if rec := f.do("PUT", "/api/v1/bank-accounts/"+id+"/purpose", `{"purpose":"savings"}`, admin); rec.Code != 200 {
		t.Fatalf("set purpose: %d", rec.Code)
	}
	if rec := f.do("DELETE", "/api/v1/bank-accounts/"+id+"/purpose", "", admin); rec.Code != 428 {
		t.Errorf("purpose reset without If-Match: %d", rec.Code)
	}
}
