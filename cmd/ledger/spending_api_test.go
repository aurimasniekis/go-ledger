package main

import (
	"context"
	"database/sql"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/alerts"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/store"
	commitmentstore "github.com/aurimasniekis/go-ledger/internal/store/commitments"
)

// TestSpendingAPI drives the spending, budget, recurring-cost, contract and
// proposal routes (ADR-0124) as ledger serve wires them, over the fake bank's
// October data.
func TestSpendingAPI(t *testing.T) {
	month, err := calendar.ParseYearMonth("2026-10")
	if err != nil {
		t.Fatal(err)
	}
	day, err := calendar.ParseDate("2026-11-21")
	if err != nil {
		t.Fatal(err)
	}
	f := newAPIFixture(t)
	f.now = time.Date(2026, 11, 21, 12, 0, 0, 0, time.UTC)
	b := importFakeBank(t, f)
	admin := bankCall{t: t, f: f, hdr: f.signIn(t, "alice")}
	money := func(v any) string {
		t.Helper()
		m := asMap(t, v)
		return m["amount"].(string) + " " + m["currency"].(string)
	}
	ok := func(want int, method, path, body string, hdr ...string) map[string]any {
		t.Helper()
		code, out, _ := admin.do(method, path, body, hdr...)
		if code != want {
			t.Fatalf("%s %s: %d %v", method, path, code, out)
		}
		return out
	}
	eur := func(body map[string]any) map[string]any {
		t.Helper()
		for _, c := range asList(t, body["currencies"]) {
			if m := asMap(t, c); m["currency"] == "EUR" {
				return m
			}
		}
		t.Fatalf("no EUR in %v", body)
		return nil
	}

	// With nothing set up, October is all there, under no category, and adds
	// up to the cash flow.
	flow := eur(ok(200, "GET", "/api/v1/cash-flow?month=2026-10", ""))
	out := eur(ok(200, "GET", "/api/v1/spending?to=2026-10", ""))
	if money(out["money_out"]) != money(flow["money_out"]) || money(asMap(t, out["uncategorised"])["money_out"]) != money(flow["money_out"]) {
		t.Fatalf("spending %v, cash flow %v", out, flow["money_out"])
	}

	// A category on the rent, and the streaming payment read as cash.
	food := ok(201, "POST", "/api/v1/categories", `{"name":"Home"}`)["id"].(string)
	rent, stream := string(b.tx(t, "RENT 2026-10").ID), string(b.tx(t, "STREAMING SERVICE").ID)
	ok(200, "PUT", "/api/v1/organisation/transaction/"+rent+"/category", `{"category_id":"`+food+`"}`)
	err = f.db.WriteTx(context.Background(), func(ctx context.Context, tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "INSERT INTO transaction_details (transaction_id, field, value, set_by_kind, set_by_via, set_at, origin, source)"+
			" VALUES (?, 'kind', 'cash', 'system', 'system', '2026-11-01T00:00:00.000000000Z', 'model', 'test')", stream)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	out = eur(ok(200, "GET", "/api/v1/spending?to=2026-10", ""))
	lines := asList(t, out["lines"])
	if len(lines) != 1 || money(asMap(t, lines[0])["money_out"]) != "800.00 EUR" || asMap(t, asMap(t, lines[0])["category"])["name"] != "Home" {
		t.Errorf("lines: %v", lines)
	}
	if apart := asList(t, out["set_apart"]); len(apart) != 1 || asMap(t, apart[0])["kind"] != "cash" || money(asMap(t, apart[0])["money_out"]) != "12.99 EUR" {
		t.Errorf("set apart: %v", apart)
	}
	if l := ok(200, "GET", "/api/v1/spending?to=2026-10&group_by=label", ""); l["overlapping"] != true {
		t.Errorf("by label: %v", l)
	}
	ok(200, "GET", "/api/v1/spending?to=2026-10&group_by=merchant", "")
	for _, q := range []string{"?to=2026-12", "?from=2026-11&to=2026-10", "?group_by=bank", "?month=2026-10"} {
		ok(400, "GET", "/api/v1/spending"+q, "")
	}

	// What the budget alerts read: nothing for a budget switched off.
	spent := spendingDeps(f.db, store.NewAuditLog(f.db), commitmentstore.New(f.db, store.NewAuditLog(f.db), nil, nil), func() time.Time { return f.now })
	used := func() []alerts.BudgetUse {
		t.Helper()
		got, err := (alertBudgets{budgets: spent.Budgets, query: spent.Query}).Use(context.Background(),
			month, day)
		if err != nil {
			t.Fatal(err)
		}
		return got
	}

	// A budget from October, changed from November; October keeps its amount.
	bud := ok(201, "POST", "/api/v1/budgets", `{"category_id":"`+food+`","from_month":"2026-10","amount":{"amount":"1000.00","currency":"EUR"}}`)
	id := bud["id"].(string)
	ok(409, "POST", "/api/v1/budgets", `{"category_id":"`+food+`","amount":{"amount":"1.00","currency":"EUR"}}`)
	ok(400, "PATCH", "/api/v1/budgets/"+id, `{"amount":{"amount":"5.00","currency":"USD"}}`, "If-Match", `"1"`)
	ok(428, "PATCH", "/api/v1/budgets/"+id, `{"amount":{"amount":"5.00","currency":"EUR"}}`)
	ok(200, "PATCH", "/api/v1/budgets/"+id, `{"amount":{"amount":"900.00","currency":"EUR"}}`, "If-Match", `"1"`)
	ok(409, "DELETE", "/api/v1/budgets/"+id, "", "If-Match", `"1"`)
	list := ok(200, "GET", "/api/v1/budgets?month=2026-10", "")
	item := asMap(t, asList(t, list["items"])[0])
	st := asMap(t, item["standing"])
	if money(item["amount"]) != "1000.00 EUR" || money(st["used"]) != "800.00 EUR" || money(st["left"]) != "200.00 EUR" || st["state"] != "ok" {
		t.Errorf("October budget: %v", item)
	}
	if total := asMap(t, asList(t, list["totals"])[0]); money(total["used"]) != "800.00 EUR" {
		t.Errorf("totals: %v", total)
	}
	if got := used(); len(got) != 1 || got[0].ID != id || got[0].Used.String() != "800.00 EUR" || got[0].Limit.String() != "1000.00 EUR" {
		t.Errorf("what the alerts read: %v", got)
	}
	if off := ok(200, "PATCH", "/api/v1/budgets/"+id, `{"from_month":"2026-11","amount":{"amount":"900.00","currency":"EUR"},"notify":false}`, "If-Match", `"2"`); off["notify"] != false {
		t.Errorf("switched off: %v", off)
	}
	if got := used(); len(got) != 0 {
		t.Errorf("a switched off budget is told about: %v", got)
	}
	ok(409, "DELETE", "/api/v1/categories/"+food, "", "If-Match", `"1"`)
	ok(204, "DELETE", "/api/v1/budgets/"+id, "", "If-Match", `"3"`)

	// A contract on a commitment with an end.
	car := ok(201, "POST", "/api/v1/commitments", `{"name":"Car lease","kind":"service","amount":{"amount":"300.00","currency":"EUR"},`+
		`"schedule":{"version":1,"frequency":"monthly","interval":1,"day":5},"start_date":"2026-11-05","end_date":"2027-10-05"}`)["id"].(string)
	contract := "/api/v1/commitments/" + car + "/contract"
	ok(404, "GET", contract, "")
	k := ok(200, "PUT", contract, `{"kind":"lease","deposit":{"amount":"1000.00","currency":"EUR"},"paid_before_count":2}`)
	fig := asMap(t, k["figures"])
	if fig["count"] != float64(14) || money(fig["left"]) != "3600.00 EUR" {
		t.Errorf("figures: %v", fig)
	}
	ok(428, "PUT", contract, `{"kind":"loan"}`)
	ok(200, "PUT", contract, `{"kind":"loan"}`, "If-Match", `"1"`)
	ok(400, "PUT", contract, `{"kind":"loan","total":{"amount":"1.00","currency":"USD"}}`, "If-Match", `"2"`)
	rec := eur(ok(200, "GET", "/api/v1/recurring-costs", ""))
	if money(rec["year"]) != "3600.00 EUR" || money(rec["average_month"]) != "300.00 EUR" {
		t.Errorf("recurring: %v", rec)
	}
	upcoming := asMap(t, rec["upcoming"])
	// The next three payments, of one commitment too.
	if money(upcoming["total"]) != "900.00 EUR" || len(upcoming["items"].([]any)) != 3 {
		t.Errorf("upcoming: %v", upcoming)
	}
	ok(200, "GET", "/api/v1/recurring-costs?group_by=label", "")
	ok(204, "DELETE", contract, "", "If-Match", `"2"`)

	// Without an end only a fixed term is refused, and nothing is said about
	// what is left.
	open := "/api/v1/commitments/" + ok(201, "POST", "/api/v1/commitments", `{"name":"Office","kind":"service","amount":{"amount":"200.00","currency":"EUR"},`+
		`"schedule":{"version":1,"frequency":"monthly","interval":1,"day":5},"start_date":"2027-11-05"}`)["id"].(string)
	ok(400, "PUT", open+"/contract", `{"kind":"fixed_term"}`)
	if c := ok(200, "PUT", open+"/contract", `{"kind":"lease"}`); c["figures"] != nil {
		t.Errorf("a contract without an end: %v", c)
	}
	ok(204, "DELETE", open, "", "If-Match", `"1"`)

	// The same payment in August and September makes a series of three.
	err = f.db.WriteTx(context.Background(), func(ctx context.Context, tx *sql.Tx) error {
		for i, date := range []string{"2026-08-05", "2026-09-05"} {
			copyID := []string{"01JD3Y4C8V9M2Q7W5R6T0XZBS1", "01JD3Y4C8V9M2Q7W5R6T0XZBS2"}[i]
			if _, err := tx.ExecContext(ctx, "INSERT INTO bank_transactions (id, account_id, provider, dedupe_key, key_kind, booking_status, provider_status,"+
				" source_amount, source_currency, booking_date, raw_description, counterparty_name, imported_at, last_seen_at)"+
				" SELECT ?, account_id, provider, 'fb:copy'||?||'#1', 'fallback', booking_status, provider_status, source_amount, source_currency, ?,"+
				" raw_description, counterparty_name, imported_at, last_seen_at FROM bank_transactions WHERE id = ?", copyID, date, date, stream); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	// On November 21 the next payment is too long overdue for the series to
	// be running; on the 12th it is not.
	if late := asList(t, ok(200, "GET", "/api/v1/commitment-proposals", "")["items"]); len(late) != 0 {
		t.Fatalf("a series that stopped: %v", late)
	}
	f.now = time.Date(2026, 11, 12, 12, 0, 0, 0, time.UTC)
	admin.hdr = f.signIn(t, "alice")
	// The alerts find the series without anybody opening the page.
	looked, err := (alertProposals{found: proposalService(f.db, store.NewAuditLog(f.db), commitmentstore.New(f.db, store.NewAuditLog(f.db), nil, nil), func() time.Time { return f.now }),
		zone: calendar.FixedZone(calendar.MustLoadZone("UTC")), now: func() time.Time { return f.now }}).Open(context.Background())
	if err != nil || len(looked) != 1 || looked[0].Amount.String() != "12.99 EUR" {
		t.Fatalf("what the alerts read: %v %v", looked, err)
	}
	found := asList(t, ok(200, "GET", "/api/v1/commitment-proposals", "")["items"])
	if len(found) != 1 {
		t.Fatalf("proposals: %v", found)
	}
	p := asMap(t, found[0])
	if p["looks_like"] != "subscription" || money(p["amount"]) != "12.99 EUR" || len(asList(t, p["payments"])) != 3 || asMap(t, p["draft"])["start_date"] != "2026-11-05" {
		t.Errorf("proposal: %v", p)
	}
	item2 := "/api/v1/commitment-proposals/" + p["id"].(string)
	ok(400, "POST", item2+"/accept", `{}`, "If-Match", `"1"`)
	ok(200, "POST", item2+"/dismiss", "", "If-Match", `"1"`)
	ok(409, "POST", item2+"/dismiss", "", "If-Match", `"2"`)
	if again := asList(t, ok(200, "GET", "/api/v1/commitment-proposals", "")["items"]); len(again) != 0 {
		t.Errorf("a dismissed series came back: %v", again)
	}
}
