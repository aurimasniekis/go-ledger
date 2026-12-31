package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/store"
)

func (r *incomeRig) splitVersion(path string) string {
	r.t.Helper()
	return fmt.Sprintf("\"%v\"", r.ok(200, "GET", path, "")["version"])
}

// TestSplitSalaryAPI follows a salary paid in parts from the offer through its
// arrivals, a raise and its undo to the estimate, a restore and the delete.
func TestSplitSalaryAPI(t *testing.T) {
	r := newIncomeRig(t, time.Date(2027, 1, 4, 12, 0, 0, 0, time.UTC))
	for _, p := range [][2]string{{"1000.00", "2026-10-15"}, {"1500.00", "2026-10-30"}, {"1000.00", "2026-11-13"}, {"1500.00", "2026-11-30"}, {"1000.00", "2026-12-15"}, {"1500.00", "2026-12-31"}} {
		r.books("Juniper Labs", p[0], p[1])
	}

	// Two regular payments of one payer are one offer, dismissed and taken as one.
	offer := one(t, r.ok(200, "GET", "/expected-income-offers", "")["items"])
	draft := asMap(t, offer["split_draft"])
	if offer["draft"] != nil || len(asList(t, offer["payments"])) != 6 || offer["next_date"] != "2027-01-15" || offer["account"] == nil || amountOf(t, draft["amount"]) != "2500.00 EUR" {
		t.Fatalf("offer: %v", offer)
	}
	dismissal := "/expected-income-offers/" + offer["key"].(string) + "/dismissal"
	r.ok(204, "PUT", dismissal, "")
	if left := asList(t, r.ok(200, "GET", "/expected-income-offers", "")["items"]); len(left) != 0 {
		t.Errorf("a dismissed offer: %v", left)
	}
	r.ok(204, "DELETE", dismissal, "")
	body, err := json.Marshal(draft)
	if err != nil {
		t.Fatal(err)
	}
	taken := r.ok(201, "POST", "/expected-income-splits", string(body))
	if left := asList(t, r.ok(200, "GET", "/expected-income-offers", "")["items"]); len(left) != 0 {
		t.Errorf("an accepted offer: %v", left)
	}
	r.ok(204, "DELETE", "/expected-income-splits/"+taken["id"].(string), "", "If-Match", `"1"`)

	// 40 % on the 15th, the rest on the last working day.
	const parts = `[{"share":"percent","percent":"40","schedule":{"kind":"day_of_month","every":1,"day":15,"weekend":"before"}},{"share":"rest","schedule":{"kind":"last_working_day","every":1,"weekend":"same"}}]`
	good := `{"name":"Salary","amount":{"amount":"2500.00","currency":"EUR"},"amount_kind":"exact","account_id":"` + draft["account_id"].(string) +
		`","start_date":"2027-01-01","payer_key":"` + draft["payer_key"].(string) + `","parts":` + parts + `}`
	amounts := func(whole, currency string) string {
		t.Helper()
		var out []string
		for _, a := range asList(t, r.ok(200, "POST", "/expected-income-splits/amounts", `{"amount":{"amount":"`+whole+`","currency":"`+currency+`"},"parts":[{"share":"percent","percent":"33.33"},{"share":"rest"}]}`)["amounts"]) {
			out = append(out, amountOf(t, a))
		}
		return strings.Join(out, " + ")
	}
	if a, b := amounts("1000.01", "EUR"), amounts("100001", "JPY"); a != "333.30 EUR + 666.71 EUR" || b != "33330 JPY + 66671 JPY" {
		t.Errorf("calculated %s and %s", a, b)
	}
	for _, bad := range []struct{ old, new, field string }{
		{`"percent":"40"`, `"percent":"100"`, "parts[0].percent"},
		{`"percent":"40"`, `"percent":40`, "parts[0].percent"},
		{`"percent":"40"`, `"percent":"040"`, "parts[0].percent"},
		{`"percent":"40"`, `"percent":"+40"`, "parts[0].percent"},
		{`"percent":"40"`, `"percent":"40","amount":{"amount":"1000.00","currency":"EUR"}`, "parts[0].amount"},
		{`"share":"percent","percent":"40"`, `"share":"amount","amount":{"amount":"2500.00","currency":"EUR"}`, "nothing for the rest"},
		{`"share":"percent","percent":"40"`, `"share":"amount"`, "parts[0].amount"},
		{`"day":15`, `"day":31`, "parts[1].schedule"},
		{`"every":1,"day":15`, `"every":2,"day":15`, "parts[0].schedule"},
		{`"2500.00"`, `"2500.005"`, "amount"},
		{`,"parts":` + parts, "", "parts"},
		{`"name":"Salary",`, "", "name"},
		{`"name"`, `"schedule"`, "schedule"},
	} {
		if out := fmt.Sprint(r.ok(400, "POST", "/expected-income-splits", strings.Replace(good, bad.old, bad.new, 1))); !strings.Contains(out, bad.field) {
			t.Errorf("%s: %v", bad.field, out)
		}
	}
	made := r.ok(201, "POST", "/expected-income-splits", good)
	item := "/expected-income-splits/" + made["id"].(string)
	first, last := asMap(t, asList(t, made["parts"])[0]), asMap(t, asList(t, made["parts"])[1])
	if amountOf(t, first["amount"]) != "1000.00 EUR" || amountOf(t, last["amount"]) != "1500.00 EUR" || first["percent"] != "40" || last["percent"] != nil ||
		asMap(t, made["next"])["income_id"] != first["income_id"] || made["payer_name"] == nil || len(asList(t, made["former_income_ids"])) != 0 {
		t.Errorf("created: %v", made)
	}

	// A part is an expected income that can't be changed or deleted alone. An
	// income that is none answers as before, without the member.
	part := "/expected-incomes/" + first["income_id"].(string)
	if got := asMap(t, r.ok(200, "GET", part, "")["split"]); got["id"] != made["id"] || got["part"] != 1.0 || got["parts"] != 2.0 {
		t.Errorf("the part: %v", got)
	}
	patch := []string{"Content-Type", "application/merge-patch+json"}
	r.ok(409, "PATCH", part, `{"end_date":"2027-06-30","version":1}`, patch...)
	r.ok(409, "DELETE", part, "", "If-Match", `"1"`)
	single := r.ok(201, "POST", "/expected-incomes", `{"name":"Bonus","amount":{"amount":"10.00","currency":"EUR"},"amount_kind":"exact","schedule":{"kind":"day_of_month","every":1,"day":20,"weekend":"same"},"start_date":"2027-01-01"}`)
	if _, there := single["split"]; there {
		t.Errorf("a single income names a salary: %v", single)
	}
	single2 := "/expected-incomes/" + single["id"].(string)
	days := func(from, to string) string {
		t.Helper()
		var out []string
		for _, x := range asList(t, r.ok(200, "GET", "/expected-income-days?from="+from+"&to="+to, "")["items"]) {
			d := asMap(t, x)
			if _, there := d["split"]; there == (d["name"] == "Bonus") {
				t.Errorf("split of a day of %v: %v", d["name"], d["split"])
			}
			if d["name"] == "Salary" {
				out = append(out, fmt.Sprintf("%s %s %s", d["expected_date"].(string)[5:], amountOf(t, d["amount"]), d["state"]))
			}
		}
		return strings.Join(out, ", ")
	}
	r.ok(204, "DELETE", single2, "", "If-Match", `"1"`)

	// The estimate counts each part once, on its day, and a commitment is paid
	// from one of them.
	estimate := func() string {
		t.Helper()
		for _, c := range asList(t, r.ok(200, "GET", "/estimate?until=2027-01-31", "")["currencies"]) {
			m := asMap(t, c)
			if m["currency"] != "EUR" {
				continue
			}
			var out []string
			for _, s := range asList(t, m["stretches"]) {
				s := asMap(t, s)
				line := s["from"].(string)[5:] + " " + amountOf(t, s["income"])
				for _, x := range asList(t, s["starts_with"]) {
					line += fmt.Sprintf(" %v dated=%v", asMap(t, x)["name"], asMap(t, x)["name_with_date"])
				}
				for _, p := range asList(t, s["items"]) {
					line += fmt.Sprintf(" [%v]", asMap(t, p)["name"])
				}
				out = append(out, line)
			}
			return strings.Join(out, "; ") + " = " + amountOf(t, m["income"])
		}
		return ""
	}
	rent := r.ok(201, "POST", "/commitments", `{"name":"Flat","kind":"service","amount":{"amount":"800.00","currency":"EUR"},"schedule":{"version":1,"frequency":"monthly","interval":1,"day":30},"start_date":"2027-01-01"}`)["id"].(string)
	if got := estimate(); got != "01-04 0.00 EUR; 01-15 1000.00 EUR Salary dated=true; 01-29 1500.00 EUR Salary dated=true [Flat] = 2500.00 EUR" {
		t.Errorf("estimate: %s", got)
	}
	r.ok(200, "PUT", "/commitments/"+rent+"/paid-from", `{"income_id":"`+first["income_id"].(string)+`","pick":"on_or_before"}`)
	if got := estimate(); got != "01-04 0.00 EUR; 01-15 1000.00 EUR Salary dated=true [Flat]; 01-29 1500.00 EUR Salary dated=true = 2500.00 EUR" {
		t.Errorf("paid from the first part: %s", got)
	}

	// The first part arrives and is linked to it alone; the second is late on
	// its own, and neither changes the other.
	r.f.now = time.Date(2027, 1, 15, 18, 0, 0, 0, time.UTC)
	r.books("Juniper Labs", "1000.00", "2027-01-15")
	if n := r.link(); n != 1 {
		t.Errorf("linked %d", n)
	}
	if n := r.link(); n != 0 {
		t.Errorf("linked again: %d", n)
	}
	r.admin.hdr = r.f.signIn(t, "alice")
	if got := days("2027-01-01", "2027-01-31"); got != "01-15 1000.00 EUR arrived, 01-29 1500.00 EUR expected" {
		t.Errorf("half way: %s", got)
	}
	if got := estimate(); !strings.HasSuffix(got, "= 1500.00 EUR") {
		t.Errorf("an arrived part is counted again: %s", got)
	}

	// A raise keeps what arrived; the body of before undoes it.
	r.ok(428, "PATCH", item, `{"amount":{"amount":"3000.00","currency":"EUR"}}`, patch...)
	r.ok(409, "PATCH", item, `{"amount":{"amount":"3000.00","currency":"EUR"},"version":9}`, patch...)
	raised := r.ok(200, "PATCH", item, `{"amount":{"amount":"3000.00","currency":"EUR"},"version":1}`, patch...)
	if raised["version"] != 2.0 || amountOf(t, raised["amount"]) != "3000.00 EUR" {
		t.Errorf("raised: %v", raised)
	}
	if got := days("2027-01-01", "2027-02-28"); got != "01-15 1000.00 EUR arrived, 01-29 1800.00 EUR expected, 02-15 1200.00 EUR expected, 02-26 1800.00 EUR expected" {
		t.Errorf("raised: %s", got)
	}
	r.ok(200, "PATCH", item, `{"amount":{"amount":"2500.00","currency":"EUR"},"version":2}`, patch...)
	if got := days("2027-01-01", "2027-02-28"); got != "01-15 1000.00 EUR arrived, 01-29 1500.00 EUR expected, 02-15 1000.00 EUR expected, 02-26 1500.00 EUR expected" {
		t.Errorf("undone: %s", got)
	}
	r.f.now = time.Date(2027, 2, 3, 9, 0, 0, 0, time.UTC)
	r.link()
	r.admin.hdr = r.f.signIn(t, "alice")
	if got := days("2027-01-01", "2027-01-31"); got != "01-15 1000.00 EUR arrived, 01-29 1500.00 EUR late" && got != "01-15 1000.00 EUR arrived, 01-29 1500.00 EUR not_checked" {
		t.Errorf("the second part did not come: %s", got)
	}

	// Without banking:read nothing says who pays.
	for _, path := range []string{item, "/expected-income-splits"} {
		if out := fmt.Sprint(r.as(r.token("income:read"), 200, "GET", path, "")); strings.Contains(strings.ToLower(out), "juniper") {
			t.Errorf("GET %s shows bank text: %s", path, out)
		}
	}
	r.as(r.token("income:read"), 403, "PATCH", item, `{"notes":"x","version":3}`, patch...)
	r.as(r.token("commitments:read"), 403, "GET", item, "")

	// A backup restored elsewhere has the salary and its parts.
	splits := func(db *store.DB) (n int) {
		t.Helper()
		if err := db.ReadTx(context.Background(), func(ctx context.Context, tx *sql.Tx) error {
			return tx.QueryRowContext(ctx, "SELECT count(*) FROM expected_income_splits s WHERE (SELECT count(*) FROM expected_incomes i WHERE i.split_id = s.id AND i.part IS NOT NULL) = 2").Scan(&n)
		}); err != nil {
			t.Fatal(err)
		}
		return n
	}
	kept, dir := r.rows(), t.TempDir()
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
	if got := incomeRows(t, restored); got != kept || !strings.HasPrefix(got, "2/") || splits(restored) != 1 {
		t.Errorf("restored %s, want %s", got, kept)
	}

	// Deleted as one: the parts, their days, links and choices.
	r.ok(409, "DELETE", item, "", "If-Match", `"1"`)
	r.ok(204, "DELETE", item, "", "If-Match", r.splitVersion(item))
	r.ok(404, "GET", item, "")
	r.ok(404, "GET", part, "")
	r.ok(404, "GET", "/commitments/"+rent+"/paid-from", "")
	if got := r.rows(); got != "0/0 0/0 0/0 0/0 0/0 0/0 " || splits(r.f.db) != 0 {
		t.Errorf("left after the delete: %s", got)
	}
}

// TestSplitSalaryChangedAPI reads the estimate on the days after a change in the
// middle of a month: no money is counted twice, and none is lost once the day of
// a removed part is late. The job does not run in between.
func TestSplitSalaryChangedAPI(t *testing.T) {
	r := newIncomeRig(t, time.Date(2027, 1, 12, 12, 0, 0, 0, time.UTC))
	to := func(day int) {
		r.f.now = time.Date(2027, 1, day, 12, 0, 0, 0, time.UTC)
		r.admin.hdr = r.f.signIn(t, "alice")
	}
	fixed := func(amount string, day int) string {
		return fmt.Sprintf(`{"share":"amount","amount":{"amount":"%s","currency":"EUR"},"schedule":{"kind":"day_of_month","every":1,"day":%d,"weekend":"same"}}`, amount, day)
	}
	rest := func(day int) string {
		return fmt.Sprintf(`{"share":"rest","schedule":{"kind":"day_of_month","every":1,"day":%d,"weekend":"same"}}`, day)
	}
	income := func() string {
		t.Helper()
		for _, c := range asList(t, r.ok(200, "GET", "/estimate?until=2027-01-31", "")["currencies"]) {
			if m := asMap(t, c); m["currency"] == "EUR" {
				return amountOf(t, m["income"])
			}
		}
		return ""
	}
	want := func(what, amount string) {
		t.Helper()
		if got := income(); got != amount+" EUR" {
			t.Errorf("%s: the estimate has %s of income, want %s", what, got, amount)
		}
	}
	patch := []string{"Content-Type", "application/merge-patch+json"}

	account := string(r.bank.tx(t, "STREAMING SERVICE").AccountID)
	item := "/expected-income-splits/" + r.ok(201, "POST", "/expected-income-splits", `{"name":"Salary","amount":{"amount":"2500.00","currency":"EUR"},"amount_kind":"exact","account_id":"`+account+`","start_date":"2027-01-01","parts":[`+
		fixed("1000.00", 12)+","+fixed("500.00", 14)+","+rest(26)+`]}`)["id"].(string)
	change := func(parts string) {
		t.Helper()
		r.ok(200, "PATCH", item, `{"parts":[`+parts+`]}`, append([]string{"If-Match", r.splitVersion(item)}, patch...)...)
	}
	want("before anything came", "2500.00")
	r.books("Juniper Labs", "1000.00", "2027-01-12")
	if n := r.link(); n != 1 {
		t.Fatalf("linked %d", n)
	}
	want("the first part came", "1500.00")

	to(15)
	change(fixed("1000.00", 12) + "," + rest(15))
	want("the middle part is gone and the rest moved to today", "1500.00")
	change(fixed("1000.00", 12) + "," + rest(26))
	want("the rest moved back", "1500.00")
	to(18)
	want("the day of the removed part is late", "1500.00")
	to(26)
	want("on the day", "1500.00")
	r.books("Juniper Labs", "1500.00", "2027-01-26")
	if n := r.link(); n != 1 {
		t.Errorf("the whole rest is not recognised: linked %d", n)
	}
	want("all came", "0.00")
}
