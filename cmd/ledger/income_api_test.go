package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/authz"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	moneypkg "github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/httpapi"
	"github.com/aurimasniekis/go-ledger/internal/store"
	"github.com/aurimasniekis/go-ledger/internal/store/bankfacts"
)

// incomeRig is the API over the fake bank with payments of a made-up payer.
type incomeRig struct {
	t     *testing.T
	f     *apiFixture
	bank  *bankFixture
	admin bankCall
	n     int
}

func newIncomeRig(t *testing.T, now time.Time) *incomeRig {
	t.Helper()
	f := newAPIFixture(t)
	f.now = now
	return &incomeRig{t: t, f: f, bank: importFakeBank(t, f), admin: bankCall{t: t, f: f, hdr: f.signIn(t, "alice")}}
}

func (r *incomeRig) exec(query string, args ...any) {
	r.t.Helper()
	err := r.f.db.WriteTx(context.Background(), func(ctx context.Context, tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, query, args...)
		return err
	})
	if err != nil {
		r.t.Fatal(err)
	}
}

// books puts one booked transaction in the account of the fake bank's
// streaming payment.
func (r *incomeRig) books(name, amount, date string) string {
	r.t.Helper()
	r.n++
	id := fmt.Sprintf("01JD3Y4C8V9M2Q7W5R6T0XY%03d", r.n)
	r.exec("INSERT INTO bank_transactions (id, account_id, provider, dedupe_key, key_kind, booking_status, provider_status,"+
		" source_amount, source_currency, booking_date, raw_description, counterparty_name, imported_at, last_seen_at)"+
		" SELECT ?, account_id, provider, 'fb:income'||?||'#1', 'fallback', booking_status, provider_status, ?, source_currency, ?,"+
		" ?, ?, imported_at, last_seen_at FROM bank_transactions WHERE id = ?", id, r.n, amount, date, name, name, string(r.bank.tx(r.t, "STREAMING SERVICE").ID))
	return id
}

func (r *incomeRig) as(hdr map[string]string, want int, method, path, body string, extra ...string) map[string]any {
	r.t.Helper()
	c := r.admin
	if hdr != nil {
		c.hdr = hdr
	}
	code, out, _ := c.do(method, "/api/v1"+path, body, extra...)
	if code != want {
		r.t.Fatalf("%s %s: %d, want %d: %v", method, path, code, want, out)
	}
	return out
}

func (r *incomeRig) ok(want int, method, path, body string, extra ...string) map[string]any {
	r.t.Helper()
	return r.as(nil, want, method, path, body, extra...)
}

func (r *incomeRig) token(grants string) map[string]string {
	return map[string]string{"X-Test-User": r.f.ids["alice"], "X-Test-Token-Grants": grants}
}

// link is what the job does after payment matching.
func (r *incomeRig) link() int {
	r.t.Helper()
	clock, zone := func() time.Time { return r.f.now }, calendar.FixedZone(calendar.MustLoadZone("UTC"))
	al := store.NewAuditLog(r.f.db)
	n, err := linkIncome(incomeService(r.f.db, al, bankfacts.New(r.f.db, nil), zone, clock), zone, clock)(context.Background())
	if err != nil {
		r.t.Fatal(err)
	}
	return n
}

// rows counts the rows of every income table, with their versions added up.
func (r *incomeRig) rows() string { r.t.Helper(); return incomeRows(r.t, r.f.db) }

func incomeRows(t *testing.T, db *store.DB) string {
	t.Helper()
	var out strings.Builder
	for _, q := range []string{
		"SELECT count(*), coalesce(sum(version), 0) FROM expected_incomes",
		"SELECT count(*), coalesce(sum(version), 0) FROM expected_income_days",
		"SELECT count(*), coalesce(sum(version), 0) FROM expected_income_arrivals",
		"SELECT count(*), 0 FROM expected_income_dismissals",
		"SELECT count(*), 0 FROM commitment_paid_from",
		"SELECT count(*), 0 FROM occurrence_paid_from",
	} {
		var a, b int
		if err := db.ReadTx(context.Background(), func(ctx context.Context, tx *sql.Tx) error { return tx.QueryRowContext(ctx, q).Scan(&a, &b) }); err != nil {
			t.Fatal(err)
		}
		fmt.Fprintf(&out, "%d/%d ", a, b)
	}
	return out.String()
}

func amountOf(t *testing.T, v any) string {
	t.Helper()
	m := asMap(t, v)
	return m["amount"].(string) + " " + m["currency"].(string)
}

func one(t *testing.T, v any) map[string]any {
	t.Helper()
	l := asList(t, v)
	if len(l) != 1 {
		t.Fatalf("want one, got %v", l)
	}
	return asMap(t, l[0])
}

// TestIncomeAPI follows an income from the offer through an arrival, an answer
// and its undo to the estimate, the month and the attention counts.
func TestIncomeAPI(t *testing.T) {
	r := newIncomeRig(t, time.Date(2026, 11, 21, 12, 0, 0, 0, time.UTC))
	for _, p := range [][2]string{{"1400.00", "2026-08-31"}, {"1403.20", "2026-09-30"}, {"1380.00", "2026-10-30"}} {
		r.books("Juniper Labs", p[0], p[1])
	}

	// The offer, dismissed and back, then accepted as its draft.
	offer := one(t, r.ok(200, "GET", "/expected-income-offers", "")["items"])
	if offer["payer_name"] == "" || len(asList(t, offer["payments"])) != 3 || offer["next_date"] != "2026-11-30" || offer["account"] == nil {
		t.Errorf("offer: %v", offer)
	}
	dismissal := "/expected-income-offers/" + offer["key"].(string) + "/dismissal"
	r.ok(404, "DELETE", dismissal, "")
	r.ok(204, "PUT", dismissal, "")
	if left := asList(t, r.ok(200, "GET", "/expected-income-offers", "")["items"]); len(left) != 0 {
		t.Errorf("a dismissed offer: %v", left)
	}
	r.ok(204, "DELETE", dismissal, "")
	draft := asMap(t, offer["draft"])
	account := draft["account_id"].(string)
	body := `{"name":"Salary","amount":{"amount":"1400.00","currency":"EUR"},"amount_kind":"about","account_id":"` + account +
		`","schedule":{"kind":"last_working_day","every":1,"day":null,"weekend":"same"},"start_date":"` + draft["start_date"].(string) + `","payer_key":"` + draft["payer_key"].(string) + `"}`
	made := r.ok(201, "POST", "/expected-incomes", body)
	id := made["id"].(string)
	item := "/expected-incomes/" + id
	if made["starts_stretch"] != true || made["payer_name"] != offer["payer_name"] || asMap(t, made["next"])["expected_date"] != "2026-11-30" || made["version"] != 1.0 {
		t.Errorf("created: %v", made)
	}
	if left := asList(t, r.ok(200, "GET", "/expected-income-offers", "")["items"]); len(left) != 0 {
		t.Errorf("an accepted offer: %v", left)
	}

	// What is wrong is named, and a change needs the version.
	for _, bad := range []struct{ body, field string }{
		{`{"name":"x"}`, "amount"}, {strings.Replace(body, account, "01JD3Y4C8V9M2Q7W5R6T0XZZZZ", 1), "account_id"},
		{strings.Replace(body, `"every":1`, `"every":13`, 1), "schedule.every"}, {strings.Replace(body, `"name"`, `"nom"`, 1), "nom"},
	} {
		if out := r.ok(400, "POST", "/expected-incomes", bad.body); !strings.Contains(fmt.Sprint(out), bad.field) {
			t.Errorf("%s: %v", bad.field, out)
		}
	}
	patch := []string{"Content-Type", "application/merge-patch+json"}
	r.ok(428, "PATCH", item, `{"notes":"net"}`, patch...)
	got := r.ok(200, "PATCH", item, `{"notes":"net","version":1}`, patch...)
	if got["notes"] != "net" || got["version"] != 2.0 || got["name"] != "Salary" {
		t.Errorf("changed: %v", got)
	}
	r.ok(409, "PATCH", item, `{"notes":null,"version":1}`, patch...)
	r.ok(409, "DELETE", item, "", "If-Match", `"1"`)

	// The salary comes; the job links it, once, and the day is done.
	r.f.now = time.Date(2026, 12, 1, 9, 0, 0, 0, time.UTC)
	r.link()
	r.books("Juniper Labs", "1390.00", "2026-11-30")
	if n := r.link(); n != 1 {
		t.Fatalf("linked %d", n)
	}
	if n := r.link(); n != 0 {
		t.Errorf("linked again: %d", n)
	}
	november := "/expected-income-days?from=2026-11-01&to=2026-11-30"
	d := one(t, r.ok(200, "GET", november, "")["items"])
	if d["state"] != "arrived" || amountOf(t, d["arrived"]) != "1390.00 EUR" || amountOf(t, d["remaining"]) != "0.00 EUR" || amountOf(t, d["difference"]) != "-10.00 EUR" || one(t, d["arrivals"])["text"] != "Juniper Labs" {
		t.Errorf("arrived: %v", d)
	}

	// Somebody else pays near the next day: a question, answered and undone.
	r.f.now = time.Date(2027, 1, 1, 9, 0, 0, 0, time.UTC)
	r.link()
	tx := r.books("Somebody Else", "1400.00", "2026-12-31")
	if n := r.link(); n != 0 {
		t.Errorf("linked an uncertain payment: %d", n)
	}
	if n := r.ok(200, "GET", "/attention", "")["income_questions"]; n != 1.0 {
		t.Errorf("questions: %v", n)
	}
	december := item + "/days/2026-12-31"
	arrival := december + "/arrivals/" + tx
	version := func() string {
		for _, x := range asList(t, r.ok(200, "GET", "/expected-income-days?from=2026-12-01&to=2026-12-31&income_id="+id, "")["items"]) {
			return fmt.Sprintf("\"%v\"", asMap(t, x)["version"])
		}
		t.Fatal("no day")
		return ""
	}
	r.ok(428, "PUT", arrival, `{"state":"confirmed"}`)
	r.ok(409, "PUT", arrival, `{"state":"confirmed"}`, "If-Match", `"99"`)
	d = r.ok(200, "PUT", arrival, `{"state":"confirmed"}`, "If-Match", version())
	if d["state"] != "arrived" || len(asList(t, d["questions"])) != 0 {
		t.Errorf("confirmed: %v", d)
	}
	r.ok(400, "PUT", december+"/arrivals/"+string(r.bank.tx(t, "STREAMING SERVICE").ID), `{"state":"confirmed"}`, "If-Match", version())
	d = r.ok(200, "DELETE", arrival, "", "If-Match", version())
	if len(asList(t, d["questions"])) != 1 {
		t.Errorf("taken back: %v", d)
	}
	d = r.ok(200, "PUT", arrival, `{"state":"rejected"}`, "If-Match", version())
	if len(asList(t, d["questions"])) != 0 || amountOf(t, d["arrived"]) != "0.00 EUR" || d["difference"] != nil {
		t.Errorf("refused: %v", d)
	}
	d = r.ok(200, "PUT", december+"/decision", `{"decision":"skipped"}`, "If-Match", version())
	if d["state"] != "skipped" {
		t.Errorf("skipped: %v", d)
	}
	r.ok(200, "DELETE", december+"/decision", "", "If-Match", version())
	r.ok(404, "PUT", item+"/days/2026-12-30/decision", `{"decision":"skipped"}`)
	for _, q := range []string{"?from=2027-02-01&to=2027-01-01", "?from=2026-01-01&to=2027-01-31", "?to=2028-02-01", "?from=x", "?income_id=x", "?day=1"} {
		r.ok(400, "GET", "/expected-income-days"+q, "")
	}

	// Paid from: every time, and by its date once.
	rent := r.ok(201, "POST", "/commitments", `{"name":"Flat","kind":"service","amount":{"amount":"800.00","currency":"EUR"},`+
		`"schedule":{"version":1,"frequency":"monthly","interval":1,"day":25},"start_date":"2027-01-25"}`)["id"].(string)
	every := "/commitments/" + rent + "/paid-from"
	r.ok(404, "GET", every, "")
	r.ok(400, "PUT", every, `{"income_id":"01JD3Y4C8V9M2Q7W5R6T0XZZZZ","pick":"after"}`)
	r.ok(400, "PUT", every, `{"income_id":"`+id+`","pick":"soon"}`)
	r.ok(404, "PUT", "/commitments/01JD3Y4C8V9M2Q7W5R6T0XZZZZ/paid-from", `{"income_id":"`+id+`","pick":"after"}`)
	if c := r.ok(200, "PUT", every, `{"income_id":"`+id+`","pick":"after"}`); c["scope"] != "every_time" || c["income_name"] != "Salary" || c["pick"] != "after" || c["scheduled_date"] != nil {
		t.Errorf("paid from: %v", c)
	}
	occ := one(t, r.ok(200, "GET", "/outlook/items?through=2027-01&state=upcoming", "")["items"])["occurrence_id"].(string)
	placed := func() string {
		t.Helper()
		e := r.ok(200, "GET", "/estimate?until=2027-01-31", "")
		for _, c := range asList(t, e["currencies"]) {
			for _, s := range asList(t, asMap(t, c)["stretches"]) {
				for _, p := range asList(t, asMap(t, s)["items"]) {
					if asMap(t, p)["occurrence_id"] == occ {
						return fmt.Sprint(asMap(t, s)["from"], " ", asMap(t, p)["placed_by"])
					}
				}
			}
		}
		return "nowhere"
	}
	if got := placed(); got != "2027-01-29 commitment" {
		t.Errorf("every time: %s", got)
	}
	once := "/occurrences/" + occ + "/paid-from"
	r.ok(400, "PUT", once, `{"income_id":"`+id+`"}`)
	r.ok(400, "PUT", once, `{"income_id":"`+id+`","scheduled_date":"2027-01-28"}`)
	if c := r.ok(200, "PUT", once, `{"income_id":null,"scheduled_date":null}`); c["scope"] != "once" || c["income_id"] != nil || c["pick"] != nil {
		t.Errorf("by its date: %v", c)
	}
	if got := placed(); got != "2027-01-03 due_date" {
		t.Errorf("by its date: %s", got)
	}
	if c := r.ok(200, "PUT", once, `{"income_id":"`+id+`","scheduled_date":"2027-01-29"}`); c["scheduled_date"] != "2027-01-29" {
		t.Errorf("once: %v", c)
	}
	r.ok(204, "DELETE", once, "")
	r.ok(404, "DELETE", once, "")

	// The month says the same as the days.
	in := asMap(t, r.ok(200, "GET", "/occurrences/summary?month=2027-01", "")["income"])
	if len(asList(t, in["days"])) != 1 || amountOf(t, one(t, in["currencies"])["expected"]) != "1400.00 EUR" {
		t.Errorf("month: %v", in)
	}

	// Reading writes no income row, for whoever reads.
	before := r.rows()
	narrow := r.token("income:read,commitments:read")
	for _, path := range []string{"/expected-incomes", item, "/expected-income-days", every, "/estimate", "/estimate?until=2027-06-30", "/outlook", "/outlook/items", "/attention", "/occurrences/summary?month=2027-01", "/occurrences/summary?month=2027-02"} {
		r.ok(200, "GET", path, "")
		out := fmt.Sprint(r.as(narrow, 200, "GET", path, ""))
		for _, secret := range []string{"juniper", "Juniper", "Somebody Else"} {
			if strings.Contains(out, secret) {
				t.Errorf("GET %s shows bank text without banking:read: %s", path, out)
			}
		}
	}
	r.ok(200, "GET", "/expected-income-offers", "")
	if after := r.rows(); after != before {
		t.Errorf("reading changed the income rows: %s, then %s", before, after)
	}
	// A backup restored elsewhere has every one of them.
	r.ok(204, "PUT", dismissal, "")
	r.ok(200, "PUT", once, `{"income_id":null,"scheduled_date":null}`)
	kept, dir := r.rows(), t.TempDir()
	if strings.HasPrefix(kept, "0/") || strings.Contains(kept, " 0/") {
		t.Fatalf("some income tables are empty: %s", kept)
	}
	if _, err := store.Backup(context.Background(), r.f.db.Path(), filepath.Join(dir, "backup.db"), 0); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Restore(context.Background(), filepath.Join(dir, "backup.db"), filepath.Join(dir, "restored.db"), false, r.f.now); err != nil {
		t.Fatal(err)
	}
	restored, err := store.Open(context.Background(), filepath.Join(dir, "restored.db"), store.Options{})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = restored.Close() }()
	if got := incomeRows(t, restored); got != kept {
		t.Errorf("restored %s, want %s", got, kept)
	}
	r.ok(204, "DELETE", once, "")

	e := r.as(narrow, 200, "GET", "/estimate", "")
	if e["balances_shown"] != false || e["converted"] != nil {
		t.Errorf("balances without connections:read: %v", e)
	}
	for _, c := range asList(t, e["currencies"]) {
		if m := asMap(t, c); m["standing"] != nil || len(asList(t, m["accounts"])) != 0 {
			t.Errorf("balances without connections:read: %v", m)
		}
	}
	r.as(r.token("income:read"), 403, "GET", "/estimate", "")
	r.as(r.token("income:read"), 403, "GET", "/expected-income-offers", "")
	r.as(r.token("commitments:read"), 403, "GET", every, "")
	r.as(r.token("commitments:write"), 403, "PUT", every, `{"income_id":"`+id+`","pick":"after"}`)
	r.ok(400, "GET", "/estimate?until=2026-12-31", "")
	r.ok(400, "GET", "/estimate?until=2028-12-31", "")

	r.ok(204, "DELETE", every, "")
	r.ok(204, "DELETE", item, "", "If-Match", fmt.Sprintf("\"%v\"", r.ok(200, "GET", item, "")["version"]))
	r.ok(404, "GET", item, "")
}

// TestPaidFromPreview: with the household of the plan's worked example A, what
// a choice would do is what it does once saved, for B, C and by its date.
func TestPaidFromPreview(t *testing.T) {
	r := newIncomeRig(t, time.Date(2027, 1, 1, 12, 0, 0, 0, time.UTC))
	account := string(r.bank.tx(t, "STREAMING SERVICE").AccountID)
	salary := func(name, amount, kind, day string) string {
		t.Helper()
		return r.ok(201, "POST", "/expected-incomes", `{"name":"`+name+`","amount":{"amount":"`+amount+`","currency":"EUR"},"amount_kind":"`+kind+`","account_id":"`+account+
			`","schedule":{"kind":"day_of_month","every":1,"day":`+day+`,"weekend":"same"},"start_date":"2027-01-11"}`)["id"].(string)
	}
	a, b := salary("Salary A", "1100.00", "exact", "15"), salary("Salary B", "1400.00", "about", "29")
	ids := map[string]string{}
	for _, c := range [][3]string{{"Phone", "30.00", "8"}, {"Electricity", "90.00", "13"}, {"Rent", "850.00", "18"}, {"Internet", "35.00", "25"}, {"Gym", "45.00", "30"}, {"Insurance", "120.00", "31"}} {
		ids[c[0]] = r.ok(201, "POST", "/commitments", `{"name":"`+c[0]+`","kind":"service","amount":{"amount":"`+c[1]+`","currency":"EUR"},`+
			`"schedule":{"version":1,"frequency":"monthly","interval":1,"day":`+c[2]+`},"start_date":"2027-01-01"}`)["id"].(string)
	}
	r.f.now = time.Date(2027, 1, 11, 12, 0, 0, 0, time.UTC)
	r.admin.hdr = r.f.signIn(t, "alice")
	occ := map[string]string{}
	for _, x := range asList(t, r.ok(200, "GET", "/outlook/items?through=2027-01", "")["items"]) {
		occ[asMap(t, x)["name"].(string)] = asMap(t, x)["occurrence_id"].(string)
	}
	estimate := func(try string) string {
		t.Helper()
		out, err := json.Marshal(r.ok(200, "GET", "/estimate?until=2027-01-31"+try, ""))
		if err != nil {
			t.Fatal(err)
		}
		return string(out)
	}
	// stretches is what each stretch has to pay.
	stretches := func(answer string) string {
		t.Helper()
		var e struct {
			Currencies []struct {
				Currency  string
				Stretches []struct{ Payments struct{ Amount string } }
			}
		}
		if err := json.Unmarshal([]byte(answer), &e); err != nil {
			t.Fatal(err)
		}
		var out []string
		for _, c := range e.Currencies {
			for _, s := range c.Stretches {
				if c.Currency == "EUR" {
					out = append(out, s.Payments.Amount)
				}
			}
		}
		return strings.Join(out, " ")
	}
	once, every := func(name string) string { return "/occurrences/" + occ[name] + "/paid-from" }, func(name string) string { return "/commitments/" + ids[name] + "/paid-from" }
	plain := estimate("")
	if got := stretches(plain); got != "120.00 885.00 165.00" {
		t.Fatalf("example A: %s", got)
	}
	for _, c := range []struct{ name, try, path, body, want string }{
		{"B once", "&try_occurrence=" + occ["Insurance"] + "&try_income=" + a + "&try_day=2027-01-15", once("Insurance"), `{"income_id":"` + a + `","scheduled_date":"2027-01-15"}`, "120.00 1005.00 45.00"},
		{"B every time", "&try_commitment=" + ids["Insurance"] + "&try_income=" + a + "&try_pick=on_or_before", every("Insurance"), `{"income_id":"` + a + `","pick":"on_or_before"}`, "120.00 1005.00 45.00"},
		{"C", "&try_commitment=" + ids["Internet"] + "&try_income=" + b + "&try_pick=after", every("Internet"), `{"income_id":"` + b + `","pick":"after"}`, "120.00 850.00 200.00"},
	} {
		rows := r.rows()
		preview := estimate(c.try)
		if after := r.rows(); after != rows {
			t.Errorf("%s: trying wrote %s, then %s", c.name, rows, after)
		}
		if again := estimate(""); again != plain {
			t.Errorf("%s: trying changed the estimate", c.name)
		}
		r.ok(200, "PUT", c.path, c.body)
		if saved := estimate(""); saved != preview || stretches(saved) != c.want {
			t.Errorf("%s: %s, want %s\npreview %s\nsaved   %s", c.name, stretches(saved), c.want, preview, saved)
		}
		r.ok(204, "DELETE", c.path, "")
	}

	// By its date once, and no salary any more, over a saved choice.
	r.ok(200, "PUT", every("Internet"), `{"income_id":"`+b+`","pick":"after"}`)
	preview := estimate("&try_occurrence=" + occ["Internet"])
	r.ok(200, "PUT", once("Internet"), `{"income_id":null,"scheduled_date":null}`)
	if saved := estimate(""); saved != preview || stretches(saved) != "120.00 885.00 165.00" {
		t.Errorf("by its date: %s\n%s", preview, saved)
	}
	// Every time, with the occurrence's own choice taken back.
	preview = estimate("&try_occurrence=" + occ["Internet"] + "&try_commitment=" + ids["Internet"] + "&try_income=" + b + "&try_pick=after")
	r.ok(204, "DELETE", once("Internet"), "")
	if saved := estimate(""); saved != preview || stretches(saved) != "120.00 850.00 200.00" {
		t.Errorf("every time again: %s\n%s", preview, saved)
	}
	preview = estimate("&try_commitment=" + ids["Internet"])
	r.ok(204, "DELETE", every("Internet"), "")
	if saved := estimate(""); saved != preview || saved != plain {
		t.Errorf("no salary: %s\n%s", preview, saved)
	}

	// What saving would refuse is refused, and so is half a question.
	const nobody = "01JD3Y4C8V9M2Q7W5R6T0XZZZZ"
	for _, c := range [][2]string{
		{"&try_income=" + a, "try_occurrence"}, {"&try_occurrence=" + nobody, "try_occurrence"}, {"&try_commitment=" + nobody, "try_commitment"},
		{"&try_occurrence=" + occ["Rent"] + "&try_income=" + a, "try_day"}, {"&try_occurrence=" + occ["Rent"] + "&try_income=" + a + "&try_day=2027-01-16", "try_day"},
		{"&try_occurrence=" + occ["Rent"] + "&try_income=" + nobody + "&try_day=2027-01-15", "try_income"}, {"&try_occurrence=" + occ["Rent"] + "&try_pick=after", "try_pick"},
		{"&try_commitment=" + ids["Rent"] + "&try_income=" + a + "&try_pick=soon", "try_pick"}, {"&try_commitment=x", "try_commitment"},
	} {
		if out := r.ok(400, "GET", "/estimate?until=2027-01-31"+c[0], ""); !strings.Contains(fmt.Sprint(out), c[1]) {
			t.Errorf("%s: %v", c[0], out)
		}
	}

	// The month's missing money, by what can be said about it: A is late, and
	// after a new reading of the account it is known to be.
	missing := func() string {
		t.Helper()
		c := one(t, asMap(t, r.ok(200, "GET", "/occurrences/summary?month=2027-01", "")["income"])["currencies"])
		return amountOf(t, c["to_come"]) + ", " + amountOf(t, c["late"]) + ", " + amountOf(t, c["not_checked"])
	}
	if got := missing(); got != "2500.00 EUR, 0.00 EUR, 0.00 EUR" {
		t.Errorf("on the 11th: %s", got)
	}
	r.f.now = time.Date(2027, 1, 20, 12, 0, 0, 0, time.UTC)
	r.admin.hdr = r.f.signIn(t, "alice")
	if got := missing(); got != "1400.00 EUR, 0.00 EUR, 1100.00 EUR" {
		t.Errorf("on the 20th, not read since: %s", got)
	}
	r.bank.now = r.f.now
	r.bank.refresh(t)
	if got := missing(); got != "1400.00 EUR, 1100.00 EUR, 0.00 EUR" {
		t.Errorf("on the 20th, read: %s", got)
	}
	r.ok(200, "PUT", "/expected-incomes/"+a+"/days/2027-01-15/decision", `{"decision":"skipped"}`)
	if got := missing(); got != "1400.00 EUR, 0.00 EUR, 0.00 EUR" {
		t.Errorf("skipped: %s", got)
	}
}

// TestIncomeStaysHidden calls every route that reads as a token with every
// grant but income:read: no answer carries an income amount or name.
func TestIncomeStaysHidden(t *testing.T) {
	r := newIncomeRig(t, time.Date(2026, 11, 21, 12, 0, 0, 0, time.UTC))
	account := string(r.bank.tx(t, "STREAMING SERVICE").AccountID)
	rent := r.ok(201, "POST", "/commitments", `{"name":"Flat","kind":"service","amount":{"amount":"800.00","currency":"EUR"},`+
		`"schedule":{"version":1,"frequency":"monthly","interval":1,"day":25},"start_date":"2026-11-25"}`)["id"].(string)
	outlook := fmt.Sprint(r.ok(200, "GET", "/outlook?through=2026-12", ""))
	id := r.ok(201, "POST", "/expected-incomes", `{"name":"Quillfeather","amount":{"amount":"4321.09","currency":"EUR"},"amount_kind":"exact","account_id":"`+account+
		`","schedule":{"kind":"last_working_day","every":1,"weekend":"same"},"start_date":"2026-11-01"}`)["id"].(string)
	r.ok(200, "PUT", "/commitments/"+rent+"/paid-from", `{"income_id":"`+id+`","pick":"after"}`)
	r.ok(200, "PUT", "/expected-incomes/"+id+"/days/2026-11-30/decision", `{"decision":"complete"}`)
	r.link()
	if now := fmt.Sprint(r.ok(200, "GET", "/outlook?through=2026-12", "")); now != outlook {
		t.Errorf("an income changed the outlook: %s, then %s", outlook, now)
	}

	var grants []string
	for _, ri := range authz.Resources() {
		if ri.Name != authz.ResourceIncome {
			grants = append(grants, string(ri.Name)+":read")
		}
	}
	hdr := r.token(strings.Join(grants, ","))
	seen := 0
	for _, route := range r.f.srv.APIRoutes(httpapi.APIPrefix) {
		if route.Method != http.MethodGet || strings.HasPrefix(route.Path, "/api/v1/openapi") {
			continue
		}
		first := id
		if strings.Contains(route.Path, "/commitments/") {
			first = rent
		}
		path := strings.NewReplacer("{id}", first, "{scheduled_date}", "2026-11-30").Replace(route.Path)
		for _, q := range []string{"", "?month=2026-11"} {
			rec := r.f.do(http.MethodGet, path+q, "", hdr)
			if rec.Code == http.StatusOK {
				seen++
			}
			for _, secret := range []string{"4321.09", "Quillfeather"} {
				if strings.Contains(rec.Body.String(), secret) {
					t.Errorf("GET %s%s shows %s without income:read: %s", path, q, secret, rec.Body.String())
				}
			}
		}
	}
	if seen < 30 {
		t.Errorf("only %d answers were read", seen)
	}
	for _, path := range []string{"/occurrences/summary?month=2026-11", "/attention"} {
		out := r.as(hdr, 200, "GET", path, "")
		if out["income"] != nil || out["income_questions"] != nil {
			t.Errorf("%s: %v", path, out)
		}
	}
	// With the grant they are there, so the names above are the right ones.
	if out := fmt.Sprint(r.ok(200, "GET", "/occurrences/summary?month=2026-11", "")); !strings.Contains(out, "4321.09") || !strings.Contains(out, "Quillfeather") {
		t.Errorf("the month does not show the income: %s", out)
	}
}

// TestOutlookItemsAddUp: for every currency, state, bucket and month asked for,
// the items come to the outlook's own figures; one is overdue for over a year.
func TestOutlookItemsAddUp(t *testing.T) {
	r := newIncomeRig(t, time.Date(2025, 3, 10, 12, 0, 0, 0, time.UTC))
	commitment := func(name, amount, currency, start, end string) string {
		t.Helper()
		return r.ok(201, "POST", "/commitments", `{"name":"`+name+`","kind":"service","amount":{"amount":"`+amount+`","currency":"`+currency+`"},`+
			`"schedule":{"version":1,"frequency":"monthly","interval":1,"day":15},"start_date":"`+start+`","end_date":`+end+`}`)["id"].(string)
	}
	old := commitment("Old bill", "70.00", "EUR", "2025-04-15", `"2025-04-30"`)
	phone := commitment("Phone", "30.00", "EUR", "2025-10-15", "null")
	commitment("Server", "12.50", "USD", "2026-10-15", "null")
	r.ok(200, "GET", "/occurrences?month=2025-04", "")
	r.f.now = time.Date(2026, 11, 21, 12, 0, 0, 0, time.UTC)
	r.admin.hdr = r.f.signIn(t, "alice")
	var occ string
	for _, x := range asList(t, r.ok(200, "GET", "/occurrences?month=2026-10&commitment_id="+phone, "")["items"]) {
		occ = asMap(t, x)["id"].(string)
	}
	r.ok(201, "POST", "/occurrences/"+occ+"/manual-payments", `{"amount":{"amount":"12.34","currency":"EUR"},"paid_on":"2026-10-16"}`)
	bucket := r.ok(201, "POST", "/buckets", `{"name":"Home"}`)["id"].(string)
	r.ok(204, "PUT", "/buckets/"+bucket+"/members/commitment/"+phone, "")

	sum := func(items []any, currency, state string) (string, int) {
		t.Helper()
		total, n := moneypkg.MustParse("0.00", currency), 0
		for _, x := range items {
			m := asMap(t, x)
			a := asMap(t, m["outstanding"])
			if a["currency"] != currency || state != "" && m["state"] != state {
				continue
			}
			v, err := total.Add(moneypkg.MustParse(a["amount"].(string), currency))
			if err != nil {
				t.Fatal(err)
			}
			total, n = v, n+1
		}
		return total.String(), n
	}
	compared, oldest := 0, "9"
	for _, q := range []string{"?through=2026-11", "?through=2027-02", "?through=2026-11&bucket=" + bucket, "?through=2027-02&bucket=" + bucket} {
		outlook := r.ok(200, "GET", "/outlook"+q, "")
		all := r.ok(200, "GET", "/outlook/items"+q, "")
		items := asList(t, all["items"])
		for _, c := range asList(t, outlook["currencies"]) {
			line := asMap(t, c)
			cur := line["currency"].(string)
			for state, member := range map[string]string{"overdue": "overdue", "upcoming": "upcoming", "": "still_due"} {
				total, n := sum(items, cur, state)
				if want := amountOf(t, line[member]); total != want {
					t.Errorf("%s %s %q: the items come to %s, the outlook says %s", q, cur, state, total, want)
				}
				if state == "" {
					continue
				}
				if state == "overdue" && float64(n) != line["overdue_count"] {
					t.Errorf("%s %s: %d overdue items, the outlook says %v", q, cur, n, line["overdue_count"])
				}
				// Asked for alone they are the same.
				part := r.ok(200, "GET", "/outlook/items"+q+"&currency="+cur+"&state="+state, "")
				if got, m := sum(asList(t, part["items"]), cur, state); got != total || m != n || len(asList(t, part["items"])) != n {
					t.Errorf("%s %s %s alone: %s in %d", q, cur, state, got, m)
				}
				if n > 0 {
					if tot := one(t, part["totals"]); amountOf(t, tot["amount"]) != total || tot["count"] != float64(n) || tot["state"] != state {
						t.Errorf("%s: totals %v, want %s in %d", q, tot, total, n)
					}
					compared++
				}
			}
		}
		for _, x := range items {
			m := asMap(t, x)
			oldest = min(oldest, m["due_date"].(string))
			if m["name"] == nil || m["name"] == "" {
				t.Errorf("no name: %v", m)
			}
			if strings.Contains(q, "bucket") && m["commitment_id"] != phone {
				t.Errorf("%s holds %v", q, m)
			}
			if m["occurrence_id"] == occ && (amountOf(t, m["paid"]) != "12.34 EUR" || amountOf(t, m["outstanding"]) != "17.66 EUR" || len(asList(t, m["payments"])) != 1) {
				t.Errorf("partly paid: %v", m)
			}
			if m["commitment_id"] == phone && m["occurrence_id"] != occ && len(asList(t, m["last_payments"])) != 1 {
				t.Errorf("last payments: %v", m)
			}
		}
	}
	if compared < 9 || oldest != "2025-04-15" {
		t.Errorf("compared %d figures, the oldest item is of %s (%s)", compared, oldest, old)
	}
	for _, q := range []string{"?state=paid", "?currency=euro", "?bucket=" + old, "?through=2035-01", "?month=2026-11"} {
		r.ok(400, "GET", "/outlook/items"+q, "")
	}
	r.as(r.token("commitments:read"), 403, "GET", "/outlook/items?bucket="+bucket, "")
}
