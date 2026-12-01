package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/url"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking/bankingtest"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	moneypkg "github.com/aurimasniekis/go-ledger/internal/domain/money"
)

// txListView is the part of a listed transaction ADR-0099 adds.
type txListView struct {
	ID            string  `json:"id"`
	BookingStatus string  `json:"booking_status"`
	MatchState    *string `json:"match_state"`
	Amount        struct {
		Amount   string `json:"amount"`
		Currency string `json:"currency"`
	} `json:"amount"`
	TransferMark *struct {
		Mark    string `json:"mark"`
		Version int64  `json:"version"`
		By      struct {
			Kind   string  `json:"kind"`
			UserID *string `json:"user_id"`
		} `json:"by"`
		DecidedAt string `json:"decided_at"`
	} `json:"transfer_mark"`
	PossibleOwnTransfer bool `json:"possible_own_transfer"`
	Category            *struct {
		ID   string `json:"id"`
		Name string `json:"name"`
	} `json:"category"`
	CategoryRedacted bool `json:"category_redacted"`
	Matches          []struct {
		CommitmentID   string `json:"commitment_id"`
		CommitmentName string `json:"commitment_name"`
		DueDate        string `json:"due_date"`
	} `json:"matches"`
}

func listViews(t *testing.T, items []json.RawMessage) []txListView {
	t.Helper()
	out := make([]txListView, len(items))
	for i, raw := range items {
		if err := json.Unmarshal(raw, &out[i]); err != nil {
			t.Fatal(err)
		}
	}
	return out
}

type countsView struct {
	Total               int  `json:"total"`
	Pending             int  `json:"pending"`
	Suggested           *int `json:"suggested"`
	Unmatched           *int `json:"unmatched"`
	MatchesRedacted     bool `json:"matches_redacted"`
	OwnTransfer         int  `json:"own_transfer"`
	PossibleOwnTransfer int  `json:"possible_own_transfer"`
}

// TestTransactionsListS5API covers ADR-0099: the transfer mark, possible
// transfer flag, category and match commitment on list items; the transfer,
// category_id and q filters with their grants; the counts, equal to the list
// for the same filters; and the amount orders, which never compare
// currencies. The search text is never logged nor repeated in an error.
func TestTransactionsListS5API(t *testing.T) {
	f := newAPIFixture(t)
	f.now = time.Date(2026, 11, 21, 12, 0, 0, 0, time.UTC)
	admin := map[string]string{"X-Test-User": f.ids["alice"]}
	token := func(grants string) map[string]string {
		return map[string]string{"X-Test-User": f.ids["alice"], "X-Test-Token-Grants": grants}
	}
	bank := importFakeBank(t, f)
	// A possible own transfer: an outgoing and an incoming EUR transaction of
	// the same amount on two accounts, two days apart, each the other's only
	// candidate (ADR-0099 point 6). The standard data has none.
	transfer := func(desc, amount string, d int) banking.Transaction {
		day := calendar.MustDate(2026, time.October, d)
		return banking.Transaction{Status: banking.StatusBooked, ProviderStatus: "BOOK", Amount: moneypkg.MustParse(amount, "EUR"),
			BookingDate: day, ValueDate: day, Description: desc}
	}
	bank.p.Mutate(func(d *bankingtest.Dataset) {
		for i := range d.Accounts {
			switch d.Accounts[i].Account.ExternalID {
			case bankingtest.AccountEUR:
				d.Accounts[i].Transactions = append(d.Accounts[i].Transactions, transfer("TRANSFER TO CARD", "-42.00", 9))
			case bankingtest.AccountMulti:
				d.Accounts[i].Transactions = append(d.Accounts[i].Transactions, transfer("TRANSFER FROM CARD", "42.00", 7))
			}
		}
	})
	// The import is incremental: rewind the sync so the new rows are read.
	if err := f.db.WriteTx(context.Background(), func(ctx context.Context, tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "UPDATE bank_account_sync SET transactions_through = '2026-09-30'")
		return err
	}); err != nil {
		t.Fatal(err)
	}
	bank.refresh(t)
	possOut, possIn := string(bank.tx(t, "TRANSFER TO CARD").ID), string(bank.tx(t, "TRANSFER FROM CARD").ID)
	rent, streaming := string(bank.tx(t, "RENT 2026-10").ID), string(bank.tx(t, "STREAMING SERVICE").ID)
	var coffees []string
	for _, x := range txs(t, f.walkBank(t, "/api/v1/transactions?limit=200", admin)) {
		if x.Description != nil && *x.Description == "COFFEE KIOSK" {
			coffees = append(coffees, x.ID)
		}
	}
	if len(coffees) != 2 {
		t.Fatalf("coffees: %v", coffees)
	}
	slices.Sort(coffees)

	// The person's decisions: marks, a category with a parent, a match.
	for id, mark := range map[string]string{streaming: "own_transfer", coffees[0]: "not_own_transfer"} {
		if rec := f.do("PUT", "/api/v1/transactions/"+id+"/transfer-mark", `{"mark":"`+mark+`"}`, admin); rec.Code != 200 && rec.Code != 201 {
			t.Fatalf("mark %s: %d %s", id, rec.Code, rec.Body.String())
		}
	}
	create := func(body string) string {
		rec := f.do("POST", "/api/v1/categories", body, admin)
		var v struct {
			ID string `json:"id"`
		}
		if rec.Code != 201 || json.Unmarshal(rec.Body.Bytes(), &v) != nil {
			t.Fatalf("category: %d %s", rec.Code, rec.Body.String())
		}
		return v.ID
	}
	food := create(`{"name":"Food"}`)
	coffeeCat := create(`{"name":"Coffee","parent_id":"` + food + `"}`)
	if rec := f.do("PUT", "/api/v1/organisation/transaction/"+coffees[1]+"/category", `{"category_id":"`+coffeeCat+`"}`, admin); rec.Code != 200 {
		t.Fatalf("assign: %d %s", rec.Code, rec.Body.String())
	}
	rentID := f.createCommitmentAt(t, earlier, `{"name":"Rent","kind":"service","amount":{"amount":"800.00","currency":"EUR"},"schedule":{"version":1,"frequency":"monthly","interval":1,"day":2},"start_date":"2026-01-01"}`)
	occ := f.occurrences(t, "month=2026-10&commitment_id="+rentID, "alice").Items[0].ID
	if rec := f.do("POST", "/api/v1/payment-matches", fmt.Sprintf(`{"transaction_id":%q,"occurrence_id":%q,"amount":{"amount":"800.00","currency":"EUR"}}`, rent, occ), admin); rec.Code != 201 {
		t.Fatalf("match: %d %s", rec.Code, rec.Body.String())
	}

	all := listViews(t, f.walkBank(t, "/api/v1/transactions?limit=3", admin))
	byID := map[string]txListView{}
	for _, v := range all {
		byID[v.ID] = v
	}
	if m := byID[streaming].TransferMark; m == nil || m.Mark != "own_transfer" || m.Version != 1 || m.By.Kind != "user" || m.DecidedAt == "" {
		t.Errorf("streaming mark: %+v", m)
	}
	if m := byID[coffees[0]].TransferMark; m == nil || m.Mark != "not_own_transfer" {
		t.Errorf("coffee mark: %+v", m)
	}
	if byID[rent].TransferMark != nil || byID[rent].PossibleOwnTransfer {
		t.Errorf("rent: %+v", byID[rent])
	}
	if c := byID[coffees[1]].Category; c == nil || c.ID != coffeeCat || c.Name != "Coffee" || byID[coffees[1]].CategoryRedacted {
		t.Errorf("coffee category: %+v", byID[coffees[1]])
	}
	if ms := byID[rent].Matches; len(ms) != 1 || ms[0].CommitmentID != rentID || ms[0].CommitmentName != "Rent" || ms[0].DueDate != "2026-10-02" {
		t.Errorf("rent matches: %+v", ms)
	}
	var one txListView
	if rec := f.do("GET", "/api/v1/transactions/"+coffees[1], "", admin); rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &one) != nil || one.Category == nil {
		t.Errorf("one transaction: %d %s", rec.Code, rec.Body.String())
	}

	// Filters keep exactly what they say.
	filtered := func(q string, hdr map[string]string) []string {
		return ids(t, f.walkBank(t, "/api/v1/transactions?limit=2&"+q, hdr))
	}
	for q, want := range map[string][]string{
		"transfer=own_transfer":                           {streaming},
		"transfer=not_own_transfer":                       {coffees[0]},
		"transfer=own_transfer&transfer=not_own_transfer": nil,
		"transfer=possible":                               {possOut, possIn},
		"category_id=" + food:                             {coffees[1]},
		"category_id=" + coffeeCat:                        {coffees[1]},
		"q=coffee":                                        coffees,
		"q=" + url.QueryEscape("  Coffee   KIOSK "):       coffees,
		"q=landlord":                                      {rent},
		"q=coffee&transfer=not_own_transfer":              {coffees[0]},
	} {
		got := filtered(q, admin)
		slices.Sort(got)
		if want == nil {
			want = []string{coffees[0], streaming}
		}
		w := slices.Clone(want)
		slices.Sort(w)
		if fmt.Sprint(got) != fmt.Sprint(w) {
			t.Errorf("%s: %v, want %v", q, got, w)
		}
	}

	// Validation and grants. The search text never comes back.
	const sentinel = "Zq7SentinelSearch"
	for _, q := range []string{"transfer=maybe", "category_id=x", "category_id=01JZ0000000000000000000999", "q=" + sentinel + "&q=" + sentinel + "x",
		"q=" + url.QueryEscape("   "), "q=" + sentinel + strings.Repeat("y", 200), "order=amount"} {
		_, code, body := f.bankPage(t, "/api/v1/transactions?"+q, admin)
		if code != 400 || strings.Contains(body, sentinel) {
			t.Errorf("transactions?%.40s: %d %s", q, code, body)
		}
	}
	if _, code, body := f.bankPage(t, "/api/v1/transactions?q="+sentinel, token("connections:read")); code != 403 || strings.Contains(body, sentinel) {
		t.Errorf("q without banking:read: %d %s", code, body)
	}
	if _, code, _ := f.bankPage(t, "/api/v1/transactions?category_id="+food, token("connections:read,banking:read")); code != 403 {
		t.Errorf("category_id without organisation:read: %d", code)
	}
	for name, c := range map[string]struct {
		hdr      map[string]string
		redacted bool
	}{"without organisation:read": {token("connections:read"), true}, "with organisation:read": {token("connections:read,organisation:read"), false}} {
		rec := f.do("GET", "/api/v1/transactions/"+coffees[1], "", c.hdr)
		var got txListView
		if rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &got) != nil {
			t.Fatalf("%s: %d", name, rec.Code)
		}
		if got.CategoryRedacted != c.redacted || (got.Category == nil) != c.redacted {
			t.Errorf("%s: %+v", name, got)
		}
	}

	// Counts equal the list for the same filters.
	countOf := func(q string, hdr map[string]string) (countsView, int, string) {
		rec := f.do("GET", "/api/v1/transactions/counts?"+q, "", hdr)
		var c countsView
		if rec.Code == 200 {
			if err := json.Unmarshal(rec.Body.Bytes(), &c); err != nil {
				t.Fatal(err)
			}
		}
		return c, rec.Code, rec.Body.String()
	}
	for _, q := range []string{"", "transfer=own_transfer", "transfer=possible", "category_id=" + food, "q=coffee", "status=pending", "match_state=unmatched",
		"direction=out&date[gte]=2026-10-05&date[lte]=2026-10-20", "q=nothing-like-this"} {
		items := listViews(t, f.walkBank(t, "/api/v1/transactions?limit=2&"+q, admin))
		exp := countsView{Total: len(items), Suggested: new(int), Unmatched: new(int)}
		for _, v := range items {
			if v.BookingStatus == "pending" {
				exp.Pending++
			}
			if v.MatchState != nil && *v.MatchState == "suggested" {
				*exp.Suggested++
			}
			if v.MatchState != nil && *v.MatchState == "unmatched" {
				*exp.Unmatched++
			}
			if v.TransferMark != nil && v.TransferMark.Mark == "own_transfer" {
				exp.OwnTransfer++
			}
			if v.PossibleOwnTransfer {
				exp.PossibleOwnTransfer++
			}
		}
		got, code, body := countOf(q, admin)
		if code != 200 || got.Total != exp.Total || got.Pending != exp.Pending || got.Suggested == nil || *got.Suggested != *exp.Suggested ||
			*got.Unmatched != *exp.Unmatched || got.OwnTransfer != exp.OwnTransfer || got.PossibleOwnTransfer != exp.PossibleOwnTransfer || got.MatchesRedacted {
			t.Errorf("counts?%s: %d %s, list gives %+v", q, code, body, exp)
		}
	}
	if c, _, _ := countOf("", admin); c.Total != len(all) || c.OwnTransfer != 1 || c.Pending == 0 {
		t.Errorf("all counts: %+v of %d", c, len(all))
	}
	if c, code, _ := countOf("", token("connections:read")); code != 200 || !c.MatchesRedacted || c.Suggested != nil || c.Unmatched != nil || c.Total != len(all) {
		t.Errorf("counts without commitments:read: %d %+v", code, c)
	}
	for _, q := range []string{"order=newest", "limit=5", "cursor=abc", "transfer=maybe", "provider=x"} {
		if _, code, body := countOf(q, admin); code != 400 {
			t.Errorf("counts?%s: %d %s", q, code, body)
		}
	}
	if _, code, body := countOf("q="+sentinel, token("connections:read")); code != 403 || strings.Contains(body, sentinel) {
		t.Errorf("counts q without banking:read: %d %s", code, body)
	}
	if _, code, _ := countOf("category_id="+food, token("connections:read")); code != 403 {
		t.Errorf("counts category_id without organisation:read: %d", code)
	}
	if code := f.do("GET", "/api/v1/transactions/counts", "", token("banking:read,commitments:read")).Code; code != 403 {
		t.Errorf("counts without connections:read: %d", code)
	}

	// Amount orders: one block per currency, exact amounts within it, the
	// same walk whatever the page size; a cursor is bound to its order.
	for _, order := range []string{"amount_asc", "amount_desc"} {
		full := listViews(t, f.walkBank(t, "/api/v1/transactions?limit=200&order="+order, admin))
		paged := listViews(t, f.walkBank(t, "/api/v1/transactions?limit=1&order="+order, admin))
		if len(full) != len(all) || len(paged) != len(full) {
			t.Fatalf("%s: %d full, %d paged, %d all", order, len(full), len(paged), len(all))
		}
		var blocks []string
		for i, v := range full {
			if paged[i].ID != v.ID {
				t.Fatalf("%s: item %d differs between page sizes", order, i)
			}
			if len(blocks) == 0 || blocks[len(blocks)-1] != v.Amount.Currency {
				if slices.Contains(blocks, v.Amount.Currency) {
					t.Fatalf("%s: %s in two blocks", order, v.Amount.Currency)
				}
				blocks = append(blocks, v.Amount.Currency)
				continue
			}
			prev := full[i-1]
			a, b := moneypkg.MustParse(prev.Amount.Amount, prev.Amount.Currency), moneypkg.MustParse(v.Amount.Amount, v.Amount.Currency)
			c, err := a.Cmp(b)
			if err != nil {
				t.Fatal(err)
			}
			if (order == "amount_asc" && c > 0) || (order == "amount_desc" && c < 0) {
				t.Fatalf("%s: %s before %s", order, prev.Amount.Amount, v.Amount.Amount)
			}
		}
		if !slices.IsSorted(blocks) || len(blocks) < 2 {
			t.Errorf("%s: blocks %v", order, blocks)
		}
	}
	if p, _, _ := f.bankPage(t, "/api/v1/transactions?limit=1", admin); p.NextCursor == nil {
		t.Fatal("no cursor")
	} else if _, code, _ := f.bankPage(t, "/api/v1/transactions?limit=1&order=amount_asc&cursor="+url.QueryEscape(*p.NextCursor), admin); code != 400 {
		t.Errorf("a date cursor in an amount order: %d", code)
	}

	// The access log records the path, never the search text.
	if rec := f.do("GET", "/api/v1/transactions?q="+sentinel, "", admin); rec.Code != 200 {
		t.Fatalf("search: %d", rec.Code)
	}
	if rec := f.do("GET", "/api/v1/transactions/counts?q="+sentinel, "", admin); rec.Code != 200 {
		t.Fatalf("count search: %d", rec.Code)
	}
	if logs := f.log.String(); strings.Contains(logs, sentinel) || !strings.Contains(logs, "/api/v1/transactions/counts") {
		t.Errorf("log has the search text, or no request lines at all")
	}
}
