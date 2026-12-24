package main

import (
	"encoding/json"
	"fmt"
	"net/url"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/banking/bankingtest"
)

type bankDataPage struct {
	Items      []json.RawMessage `json:"items"`
	NextCursor *string           `json:"next_cursor"`
}

type txView struct {
	ID               string  `json:"id"`
	AccountID        string  `json:"account_id"`
	ConnectionID     string  `json:"connection_id"`
	Source           string  `json:"source"`
	BookingStatus    string  `json:"booking_status"`
	Date             string  `json:"date"`
	Description      *string `json:"description"`
	Counterparty     *string `json:"counterparty"`
	BankTextRedacted bool    `json:"bank_text_redacted"`
	Countable        bool    `json:"countable"`
	MatchState       *string `json:"match_state"`
	MatchesRedacted  bool    `json:"matches_redacted"`
	Amount           struct {
		Amount   string `json:"amount"`
		Currency string `json:"currency"`
	} `json:"amount"`
	Provenance struct {
		Provider   string `json:"provider"`
		KeyKind    string `json:"key_kind"`
		ImportedAt string `json:"imported_at"`
	} `json:"provenance"`
	Freshness struct {
		State      string `json:"state"`
		LastSeenAt string `json:"last_seen_at"`
		Reported   bool   `json:"reported"`
	} `json:"freshness"`
	Matches []struct {
		ID    string `json:"id"`
		State string `json:"state"`
	} `json:"matches"`
	Links struct {
		Self           string `json:"self"`
		PaymentMatches string `json:"payment_matches"`
		Merchant       string `json:"merchant"`
	} `json:"links"`
}

func (f *apiFixture) bankPage(t *testing.T, path string, hdr map[string]string) (bankDataPage, int, string) {
	t.Helper()
	rec := f.do("GET", path, "", hdr)
	var p bankDataPage
	if rec.Code == 200 {
		if err := json.Unmarshal(rec.Body.Bytes(), &p); err != nil {
			t.Fatalf("%s: %v: %s", path, err, rec.Body.String())
		}
	}
	return p, rec.Code, rec.Body.String()
}

// walkBank follows next_cursor and returns every raw item.
func (f *apiFixture) walkBank(t *testing.T, path string, hdr map[string]string) []json.RawMessage {
	t.Helper()
	var all []json.RawMessage
	cursor := ""
	for range 100 {
		p, code, body := f.bankPage(t, path+cursor, hdr)
		if code != 200 {
			t.Fatalf("%s: %d %s", path+cursor, code, body)
		}
		all = append(all, p.Items...)
		if p.NextCursor == nil {
			return all
		}
		cursor = "&cursor=" + url.QueryEscape(*p.NextCursor)
	}
	t.Fatal("a walk did not end")
	return nil
}

func ids(t *testing.T, items []json.RawMessage) []string {
	t.Helper()
	out := make([]string, len(items))
	for i, raw := range items {
		var v struct {
			ID string `json:"id"`
		}
		if err := json.Unmarshal(raw, &v); err != nil {
			t.Fatal(err)
		}
		out[i] = v.ID
	}
	return out
}

func txs(t *testing.T, items []json.RawMessage) []txView {
	t.Helper()
	out := make([]txView, len(items))
	for i, raw := range items {
		if err := json.Unmarshal(raw, &out[i]); err != nil {
			t.Fatal(err)
		}
	}
	return out
}

// TestBankDataReadAPI covers the read endpoints of imported accounts, balance
// snapshots and transactions (ADR-0081): paging, filters, validation, bank-text
// redaction, the derived match state and that no provider secret is returned.
func TestBankDataReadAPI(t *testing.T) {
	f := newAPIFixture(t)
	f.now = time.Date(2026, 11, 21, 12, 0, 0, 0, time.UTC)
	admin := map[string]string{"X-Test-User": f.ids["alice"]}
	reader := map[string]string{"X-Test-User": f.ids["bob"]}
	token := func(grants string) map[string]string {
		return map[string]string{"X-Test-User": f.ids["alice"], "X-Test-Token-Grants": grants}
	}
	bank := importFakeBank(t, f)

	// An empty database lists nothing and a missing item is a structured 404.
	// (The fixture was imported above, so check the 404 here.)
	if rec := f.do("GET", "/api/v1/transactions/01JZ0000000000000000000999", "", admin); rec.Code != 404 {
		t.Errorf("unknown transaction: %d %s", rec.Code, rec.Body.String())
	}
	if rec := f.do("GET", "/api/v1/transactions/not-an-id", "", admin); rec.Code != 404 {
		t.Errorf("malformed transaction id: %d", rec.Code)
	}
	if rec := f.do("GET", "/api/v1/bank-accounts/01JZ0000000000000000000999", "", admin); rec.Code != 404 {
		t.Errorf("unknown account: %d", rec.Code)
	}
	if rec := f.do("GET", "/api/v1/bank-accounts/01JZ0000000000000000000999/balances", "", admin); rec.Code != 404 {
		t.Errorf("balances of an unknown account: %d", rec.Code)
	}

	// ---- accounts ----
	accounts := f.walkBank(t, "/api/v1/bank-accounts?limit=1", admin)
	if len(accounts) != 3 {
		t.Fatalf("accounts: %d, want 3", len(accounts))
	}
	accIDs := ids(t, accounts)
	if !slices.IsSorted(accIDs) {
		t.Errorf("accounts are not in ID order: %v", accIDs)
	}
	var withBalance string
	for _, raw := range accounts {
		var a struct {
			ID           string `json:"id"`
			ConnectionID string `json:"connection_id"`
			Provider     string `json:"provider"`
			Currency     string `json:"currency"`
			Institution  struct {
				Name string `json:"name"`
			} `json:"institution"`
			Freshness struct {
				State         string  `json:"state"`
				LastSuccessAt *string `json:"last_success_at"`
			} `json:"freshness"`
			Balances []struct {
				Type   string                            `json:"type"`
				Amount struct{ Amount, Currency string } `json:"amount"`
			} `json:"balances"`
			ConnectionStatus string `json:"connection_status"`
			AsOf             string `json:"as_of"`
		}
		if err := json.Unmarshal(raw, &a); err != nil {
			t.Fatal(err)
		}
		if a.ConnectionID != string(bank.conn.ID) || a.Provider == "" || a.Institution.Name == "" || a.Freshness.State == "" || a.Freshness.LastSuccessAt == nil || a.AsOf == "" {
			t.Errorf("account: %s", raw)
		}
		if len(a.Balances) > 0 {
			withBalance = a.ID
		} else if a.Currency != "XXX" {
			t.Errorf("an account without a balance must be the multi-currency one: %s", raw)
		}
	}
	if withBalance == "" {
		t.Fatal("no account with a balance")
	}
	if one := f.do("GET", "/api/v1/bank-accounts/"+withBalance, "", admin); one.Code != 200 || !strings.Contains(one.Body.String(), withBalance) {
		t.Errorf("get account: %d %s", one.Code, one.Body.String())
	}
	if n := len(f.walkBank(t, "/api/v1/bank-accounts?connection_id="+string(bank.conn.ID), admin)); n != 3 {
		t.Errorf("by connection: %d", n)
	}
	if n := len(f.walkBank(t, "/api/v1/bank-accounts?connection_id=01JZ0000000000000000000999", admin)); n != 0 {
		t.Errorf("by another connection: %d", n)
	}
	if n := len(f.walkBank(t, "/api/v1/bank-accounts?currency=XXX", admin)); n != 1 {
		t.Errorf("by currency: %d", n)
	}
	if n := len(f.walkBank(t, "/api/v1/bank-accounts?no_longer_reported=true", admin)); n != 0 {
		t.Errorf("no longer reported: %d", n)
	}
	for _, q := range []string{"currency=eur", "no_longer_reported=maybe", "bogus=1", "connection_id=x", "limit=0"} {
		if _, code, body := f.bankPage(t, "/api/v1/bank-accounts?"+q, admin); code != 400 || !strings.Contains(body, "validation_failed") {
			t.Errorf("accounts?%s: %d %s", q, code, body)
		}
	}

	// ---- balance snapshots ----
	bank.now = bank.now.Add(48 * time.Hour)
	bank.refresh(t)
	snaps := f.walkBank(t, "/api/v1/bank-accounts/"+withBalance+"/balances?limit=2", admin)
	if len(snaps) < 2 {
		t.Fatalf("snapshots: %d", len(snaps))
	}
	var first, last struct {
		ObtainedAt string                            `json:"obtained_at"`
		Type       string                            `json:"type"`
		Amount     struct{ Amount, Currency string } `json:"amount"`
		AccountID  string                            `json:"account_id"`
	}
	_ = json.Unmarshal(snaps[0], &first)
	_ = json.Unmarshal(snaps[len(snaps)-1], &last)
	if first.ObtainedAt <= last.ObtainedAt || first.AccountID != withBalance || first.Amount.Currency == "" {
		t.Errorf("newest first: %s .. %s", first.ObtainedAt, last.ObtainedAt)
	}
	oldest := f.walkBank(t, "/api/v1/bank-accounts/"+withBalance+"/balances?order=oldest&limit=3", admin)
	rev := slices.Clone(ids(t, snaps))
	slices.Reverse(rev)
	if !slices.Equal(rev, ids(t, oldest)) {
		t.Errorf("oldest is not the reverse of newest")
	}
	window := "/api/v1/bank-accounts/" + withBalance + "/balances?obtained_at[gte]=" + url.QueryEscape(last.ObtainedAt) + "&obtained_at[lt]=" + url.QueryEscape(first.ObtainedAt)
	if n := len(f.walkBank(t, window, admin)); n == 0 || n >= len(snaps) {
		t.Errorf("window: %d of %d", n, len(snaps))
	}
	if n := len(f.walkBank(t, "/api/v1/bank-accounts/"+withBalance+"/balances?type="+first.Type, admin)); n != len(snaps) {
		t.Errorf("type filter on %s: %d of %d", first.Type, n, len(snaps))
	}
	other := "available"
	if first.Type == other {
		other = "booked"
	}
	if n := len(f.walkBank(t, "/api/v1/bank-accounts/"+withBalance+"/balances?type="+other, admin)); n != 0 {
		t.Errorf("type filter on %s: %d, want 0", other, n)
	}
	for _, q := range []string{"type=x", "obtained_at[gte]=yesterday", "order=sideways", "obtained_at[gt]=2026-01-01T00:00:00Z"} {
		if _, code, _ := f.bankPage(t, "/api/v1/bank-accounts/"+withBalance+"/balances?"+q, admin); code != 400 {
			t.Errorf("balances?%s: %d", q, code)
		}
	}
	if p, _, _ := f.bankPage(t, "/api/v1/bank-accounts/"+withBalance+"/balances?limit=1&order=oldest", admin); p.NextCursor == nil {
		t.Fatal("no cursor")
	} else if _, code, _ := f.bankPage(t, "/api/v1/bank-accounts/"+withBalance+"/balances?limit=1&cursor="+url.QueryEscape(*p.NextCursor), admin); code != 400 {
		t.Errorf("a cursor of another order: %d", code)
	}
	// A cursor belongs to the account whose balances produced it.
	if p, _, _ := f.bankPage(t, "/api/v1/bank-accounts/"+withBalance+"/balances?limit=1", admin); p.NextCursor == nil {
		t.Fatal("no cursor")
	} else {
		if _, code, _ := f.bankPage(t, "/api/v1/bank-accounts/01JZ0000000000000000000998/balances?limit=1&cursor="+url.QueryEscape(*p.NextCursor), admin); code != 400 {
			t.Errorf("a cursor of another account: %d", code)
		}
		if _, code, _ := f.bankPage(t, "/api/v1/bank-accounts/"+withBalance+"/balances?limit=1&cursor="+url.QueryEscape(*p.NextCursor), admin); code != 200 {
			t.Errorf("a cursor of its own account: %d", code)
		}
	}

	// ---- transactions ----
	all := txs(t, f.walkBank(t, "/api/v1/transactions?limit=2", admin))
	full := txs(t, f.walkBank(t, "/api/v1/transactions?limit=200", admin))
	if len(all) < 4 || len(all) != len(full) {
		t.Fatalf("transactions: %d paged, %d full", len(all), len(full))
	}
	for i := range all {
		if all[i].ID != full[i].ID {
			t.Fatalf("page size changed the order at %d", i)
		}
		if i > 0 && all[i-1].Date < all[i].Date {
			t.Errorf("not newest first at %d: %s < %s", i, all[i-1].Date, all[i].Date)
		}
		x := all[i]
		if x.Source != "bank" || x.ConnectionID != string(bank.conn.ID) || x.Provenance.Provider == "" || x.Provenance.ImportedAt == "" || x.Provenance.KeyKind == "" ||
			x.Freshness.State == "" || x.Freshness.LastSeenAt == "" || !x.Freshness.Reported || x.Amount.Currency == "" || x.Amount.Amount == "" ||
			x.Links.Self != "/api/v1/transactions/"+x.ID || x.Links.Merchant != x.Links.Self+"/merchant" || x.Links.PaymentMatches != "/api/v1/payment-matches?transaction_id="+x.ID ||
			x.MatchState == nil || *x.MatchState != "unmatched" || len(x.Matches) != 0 || x.BankTextRedacted || x.Description == nil {
			t.Errorf("transaction: %+v", x)
		}
	}
	oldestFirst := txs(t, f.walkBank(t, "/api/v1/transactions?order=oldest&limit=3", admin))
	if oldestFirst[0].Date != all[len(all)-1].Date {
		t.Errorf("order=oldest starts at %s, want %s", oldestFirst[0].Date, all[len(all)-1].Date)
	}
	one := f.do("GET", "/api/v1/transactions/"+all[0].ID, "", admin)
	var oneTx txView
	if err := json.Unmarshal(one.Body.Bytes(), &oneTx); err != nil || one.Code != 200 || oneTx.ID != all[0].ID {
		t.Errorf("get transaction: %d %s", one.Code, one.Body.String())
	}

	// Filters.
	rent, hold := bank.tx(t, "RENT 2026-10"), bank.tx(t, "HOTEL HOLD")
	byAccount := txs(t, f.walkBank(t, "/api/v1/transactions?account_id="+string(rent.AccountID), admin))
	for _, x := range byAccount {
		if x.AccountID != string(rent.AccountID) {
			t.Errorf("account filter: %s", x.AccountID)
		}
	}
	if len(byAccount) == 0 || len(byAccount) > len(all) {
		t.Errorf("account filter: %d of %d", len(byAccount), len(all))
	}
	day := rent.Date().String()
	for _, x := range txs(t, f.walkBank(t, "/api/v1/transactions?date[gte]="+day+"&date[lte]="+day, admin)) {
		if x.Date != day {
			t.Errorf("date range: %s", x.Date)
		}
	}
	pending := txs(t, f.walkBank(t, "/api/v1/transactions?status=pending", admin))
	if len(pending) == 0 {
		t.Fatal("no pending transaction")
	}
	for _, x := range pending {
		if x.BookingStatus != "pending" || x.Countable {
			t.Errorf("pending: %+v", x)
		}
	}
	if n := len(f.walkBank(t, "/api/v1/transactions?reported=false", admin)); n != 0 {
		t.Errorf("no-longer-reported: %d", n)
	}
	if n := len(txs(t, f.walkBank(t, "/api/v1/transactions?reported=true", admin))); n != len(all) {
		t.Errorf("reported: %d", n)
	}
	for _, q := range []string{"date[gte]=2026-13-01", "date[lte]=x", "date=2026-10-01", "status=void", "reported=1", "match_state=paid", "account_id=x", "order=id", "date[gte]=2026-10-02&date[lte]=2026-10-01", "reported=true&reported=false", "provider=x"} {
		if _, code, body := f.bankPage(t, "/api/v1/transactions?"+q, admin); code != 400 || !strings.Contains(body, "validation_failed") {
			t.Errorf("transactions?%s: %d %s", q, code, body)
		}
	}
	if p, _, _ := f.bankPage(t, "/api/v1/transactions?limit=1&status=booked", admin); p.NextCursor == nil {
		t.Fatal("no cursor")
	} else if _, code, _ := f.bankPage(t, "/api/v1/transactions?limit=1&cursor="+url.QueryEscape(*p.NextCursor), admin); code != 400 {
		t.Errorf("a cursor with other filters: %d", code)
	}

	// A confirmed match shows on the bank fact without changing it.
	rentID := f.createCommitmentAt(t, earlier, `{"name":"Rent","kind":"service","amount":{"amount":"800.00","currency":"EUR"},"schedule":{"version":1,"frequency":"monthly","interval":1,"day":2},"start_date":"2026-01-01"}`)
	oct := f.occurrences(t, "month=2026-10&commitment_id="+rentID, "alice").Items[0].ID
	rec := f.do("POST", "/api/v1/payment-matches", fmt.Sprintf(`{"transaction_id":%q,"occurrence_id":%q,"amount":{"amount":"800.00","currency":"EUR"}}`, rent.ID, oct), admin)
	if rec.Code != 201 {
		t.Fatalf("match: %d %s", rec.Code, rec.Body.String())
	}
	matched := txs(t, f.walkBank(t, "/api/v1/transactions?match_state=confirmed", admin))
	if len(matched) != 1 || matched[0].ID != string(rent.ID) || len(matched[0].Matches) != 1 || matched[0].Matches[0].State != "confirmed" || matched[0].Amount.Amount != "-800.00" {
		t.Fatalf("matched: %+v", matched)
	}
	if n := len(f.walkBank(t, "/api/v1/transactions?match_state=unmatched", admin)); n != len(all)-1 {
		t.Errorf("unmatched: %d, want %d", n, len(all)-1)
	}
	if n := len(f.walkBank(t, "/api/v1/transactions?match_state=confirmed&match_state=unmatched", admin)); n != len(all) {
		t.Errorf("confirmed or unmatched: %d", n)
	}
	if n := len(f.walkBank(t, "/api/v1/transactions?match_state=suggested", admin)); n != 0 {
		t.Errorf("suggested: %d", n)
	}
	_ = hold

	// A read-only user lacks connections:read, like for the connection cards.
	if rec := f.do("GET", "/api/v1/transactions", "", reader); rec.Code != 403 {
		t.Errorf("read-only user: %d", rec.Code)
	}
	// Grants: connections:read opens the lists; bank text needs banking:read too.
	for name, c := range map[string]struct {
		hdr      map[string]string
		redacted bool
		noMatch  bool
	}{
		"administrator":                {admin, false, false},
		"connections:read token":       {token("connections:read"), true, true},
		"connections and banking:read": {token("connections:read,banking:read"), false, true},
		"connections and commitments":  {token("connections:read,commitments:read"), true, false},
	} {
		for _, path := range []string{"/api/v1/transactions?limit=200", "/api/v1/transactions/" + string(rent.ID)} {
			rec := f.do("GET", path, "", c.hdr)
			if rec.Code != 200 {
				t.Fatalf("%s %s: %d %s", name, path, rec.Code, rec.Body.String())
			}
			var v txView
			if strings.Contains(path, "?") {
				v = txs(t, mustPage(t, rec.Body.Bytes()))[0]
			} else if err := json.Unmarshal(rec.Body.Bytes(), &v); err != nil {
				t.Fatal(err)
			}
			if v.BankTextRedacted != c.redacted || (v.Description == nil) != c.redacted || (v.Counterparty == nil) != c.redacted {
				t.Errorf("%s %s: %+v", name, path, v)
			}
			if c.redacted {
				if found := bankTextIn(t, rec.Body.Bytes(), "RENT 2026-10", "HOTEL HOLD", "Example Landlord"); len(found) != 0 {
					t.Errorf("%s %s leaks bank text: %v", name, path, found)
				}
			}
			// Match decisions need commitments:read.
			if v.MatchesRedacted != c.noMatch || (v.MatchState == nil) != c.noMatch || (v.Matches == nil) != c.noMatch {
				t.Errorf("%s %s match redaction: %+v", name, path, v)
			}
			if c.noMatch && strings.Contains(rec.Body.String(), "occurrence_id") {
				t.Errorf("%s %s leaks a match", name, path)
			}
			if code := f.do("GET", "/api/v1/transactions?match_state=confirmed", "", c.hdr).Code; (code == 403) != c.noMatch {
				t.Errorf("%s match_state filter: %d", name, code)
			}
			// The amount stays visible without banking:read.
			if v.Amount.Amount == "" || v.Provenance.Provider == "" {
				t.Errorf("%s %s lost its bank facts: %+v", name, path, v)
			}
		}
	}
	for _, path := range []string{"/api/v1/transactions", "/api/v1/transactions/" + string(rent.ID), "/api/v1/bank-accounts", "/api/v1/bank-accounts/" + withBalance, "/api/v1/bank-accounts/" + withBalance + "/balances"} {
		if rec := f.do("GET", path, "", token("commitments:read,banking:read")); rec.Code != 403 {
			t.Errorf("without connections:read %s: %d", path, rec.Code)
		}
	}

	// No provider secret or full account number in any response.
	for _, path := range []string{"/api/v1/transactions?limit=200", "/api/v1/bank-accounts", "/api/v1/bank-accounts/" + withBalance + "/balances?limit=200"} {
		body := f.do("GET", path, "", admin).Body.String()
		for _, secret := range []string{bankingtest.SyntheticIBANEUR, "fake-session", "fake-hash", "fake-code", "dedupe", "provider_handle", "raw_payload"} {
			if strings.Contains(body, secret) {
				t.Errorf("%s contains %q", path, secret)
			}
		}
	}
}

func mustPage(t *testing.T, body []byte) []json.RawMessage {
	t.Helper()
	var p bankDataPage
	if err := json.Unmarshal(body, &p); err != nil || len(p.Items) == 0 {
		t.Fatalf("page: %v %s", err, body)
	}
	return p.Items
}
