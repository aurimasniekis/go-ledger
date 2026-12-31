package main

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// Every operation of expected income from the command line, over the real
// server's routes (the incomeRig's fake bank and invented payments).
func TestCLIIncome(t *testing.T) {
	r := newIncomeRig(t, noon(2027, 1, 2))
	account := string(r.bank.tx(t, "STREAMING SERVICE").AccountID)
	// A token stands for alice, narrowed to the grants it is named after.
	grantsOf := map[string]string{"ldgr_all": "", "ldgr_commitments": "commitments:read", "ldgr_income_read": "income:read"}
	h := r.f.srv.Handler()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		grants := grantsOf[strings.TrimPrefix(req.Header.Get("Authorization"), "Bearer ")]
		req.Header.Set("X-Test-User", r.f.ids["alice"])
		if grants != "" {
			req.Header.Set("X-Test-Token-Grants", grants)
		}
		h.ServeHTTP(w, req)
	}))
	t.Cleanup(srv.Close)
	t.Setenv("HOME", t.TempDir())
	for _, name := range []string{"XDG_CONFIG_HOME", "LEDGER_TOKEN", "LEDGER_URL", "LEDGER_CLIENT_CONFIG"} {
		t.Setenv(name, "")
	}
	cli := func(token string, wantRC int, args ...string) (string, string) {
		t.Helper()
		if token == "" {
			token = "ldgr_all"
		}
		path := filepath.Join(t.TempDir(), "token")
		if err := os.WriteFile(path, []byte(token), 0o600); err != nil {
			t.Fatal(err)
		}
		var out, errb bytes.Buffer
		rc := run(append(append([]string{}, args...), "--url", srv.URL, "--token-file", path), &out, &errb)
		if rc != wantRC {
			t.Fatalf("ledger %v: exit %d, want %d: %s%s", args, rc, wantRC, out.String(), errb.String())
		}
		return out.String(), errb.String()
	}
	ok := func(args ...string) string {
		t.Helper()
		out, _ := cli("", 0, args...)
		return out
	}
	has := func(out string, words ...string) {
		t.Helper()
		for _, w := range words {
			if !strings.Contains(out, w) {
				t.Errorf("%q is not in:\n%s", w, out)
			}
		}
	}

	has(ok("incomes", "list"), "(none)")
	ok("incomes", "create", "--name", "Quillfeather", "--amount", "1000.00", "--currency", "EUR", "--account", account,
		"--schedule", "day_of_month", "--day", "10", "--start-date", "2027-01-01")
	id := r.ok(200, "GET", "/expected-incomes", "")["items"].([]any)[0].(map[string]any)["id"].(string)
	has(ok("incomes", "list"), id, "1000.00 EUR", "every 1 month(s) on day 10")
	has(ok("incomes", "get", id), "Quillfeather", "2027-01-10")
	// The amount and the schedule keep what no flag names.
	has(ok("incomes", "set", id, "--amount", "1200.00"), "1200.00 EUR", "version:     2")
	has(ok("incomes", "set", id, "--weekend", "before", "--notes", "net"), "on day 10, a weekend day moves before", "net")
	has(ok("incomes", "set", id, "--schedule", "last_working_day", "--clear-notes"), "last working day")
	has(ok("incomes", "set", id, "--schedule", "day_of_month", "--day", "10"), "on day 10")
	// A number of weeks is not a number of months, nor the other way round.
	has(ok("incomes", "set", id, "--schedule", "every_weeks", "--every", "2"), "every 2 week(s)")
	has(ok("incomes", "set", id, "--schedule", "day_of_month", "--day", "10"), "every 1 month(s) on day 10")
	has(ok("incomes", "set", id, "--every", "3"), "every 3 month(s)")
	has(ok("incomes", "set", id, "--schedule", "last_working_day"), "every 3 month(s) on the last working day")
	has(ok("incomes", "set", id, "--schedule", "every_weeks"), "every 1 week(s)")
	has(ok("incomes", "set", id, "--schedule", "day_of_month", "--day", "10", "--every", "2"), "every 2 month(s) on day 10")
	has(ok("incomes", "set", id, "--every", "1"), "every 1 month(s) on day 10")
	cli("", 2, "incomes", "set", id)
	cli("", 2, "incomes", "set", id, "--notes", "x", "--clear-notes")

	r.at(noon(2027, 1, 11))
	r.link()
	tx := r.books("Somebody Else", "1150.00", "2027-01-11")
	has(ok("incomes", "days", "--from", "2027-01-01", "--to", "2027-01-31", "--income", id), "expected", "question for "+id+" 2027-01-10: "+tx)
	// Part of an exact amount: the rest is still expected.
	has(ok("incomes", "link", id, "2027-01-10", tx), "1150.00  50.00", "confirmed: "+tx)
	has(ok("incomes", "unlink", id, "2027-01-10", tx), "question: "+tx)
	has(ok("incomes", "link", id, "2027-01-10", tx, "--reject"), "rejected: "+tx)
	has(ok("incomes", "decide", id, "2027-01-10", "--decision", "skipped"), "skipped")
	has(ok("incomes", "decide", id, "2027-01-10", "--clear"), "expected")
	cli("", 2, "incomes", "decide", id, "2027-01-10")
	cli("", 2, "incomes", "decide", id, "--clear")
	cli("", 2, "incomes", "link", id, "2027-01-10")
	cli("", 1, "incomes", "decide", id, "2027-01-09", "--decision", "skipped")

	// A salary paid in parts is kept as one, and its parts are incomes.
	has(ok("income-splits", "list"), "(none)")
	has(ok("income-splits", "amounts", "--amount", "2500.00", "--currency", "EUR", "--part", "percent:40", "--part", "rest"), "1000.00 EUR", "1500.00 EUR")
	ok("income-splits", "create", "--name", "Parted", "--amount", "2500.00", "--currency", "EUR", "--account", account, "--start-date", "2027-02-01",
		"--part", "percent:40,day=14,weekend=before", "--part", "rest,day=last")
	split := r.ok(200, "GET", "/expected-income-splits", "")["items"].([]any)[0].(map[string]any)["id"].(string)
	has(ok("income-splits", "list"), split, "1000.00 EUR + 1500.00 EUR")
	has(ok("income-splits", "get", split), "Parted", "40 %", "on day 14, a weekend day moves before", "last working day")
	has(ok("income-splits", "set", split, "--amount", "3000.00"), "1200.00 EUR", "1800.00 EUR", "version:     2")
	has(ok("income-splits", "set", split, "--part", "amount:500.00,day=14", "--part", "rest,day=28"), "500.00 EUR", "2500.00 EUR", "on day 28")
	cli("", 2, "income-splits", "set", split)
	cli("", 2, "income-splits", "set", split, "--part", "half,day=1")
	cli("", 2, "income-splits", "create", "--part", "rest,day=soon")
	cli("", 2, "income-splits", "amounts", "--part", "rest,day=1")
	cli("ldgr_income_read", 1, "income-splits", "delete", split)
	ok("income-splits", "delete", split)
	has(ok("income-splits", "list"), "(none)")

	rent := r.ok(201, "POST", "/commitments", `{"name":"Flat","kind":"service","amount":{"amount":"800.00","currency":"EUR"},`+
		`"schedule":{"version":1,"frequency":"monthly","interval":1,"day":25},"start_date":"2027-01-25"}`)["id"].(string)
	items := ok("outlook", "items", "--through", "2027-01", "--state", "upcoming")
	has(items, "Flat", "800.00 EUR", "upcoming: 800.00 EUR in 1")
	occ := r.ok(200, "GET", "/outlook/items?through=2027-01", "")["items"].([]any)[0].(map[string]any)["occurrence_id"].(string)
	has(ok("commitments", "paid-from", rent, "--income", id, "--pick", "on_or_before"), "every_time", "on_or_before")
	has(ok("commitments", "paid-from", rent), "Quillfeather")
	has(ok("commitments", "paid-from", rent, "--clear"), "cleared")
	cli("", 1, "commitments", "paid-from", rent)
	has(ok("occurrences", "paid-from", occ, "--income", id, "--day", "2027-01-10"), "once", "2027-01-10")
	has(ok("occurrences", "paid-from", occ, "--by-date"), "once")
	has(ok("occurrences", "paid-from", occ, "--clear"), "cleared")
	cli("", 2, "occurrences", "paid-from", occ)

	// The estimate shows the whole sum and its sentence, and saves no choice.
	has(ok("estimate", "--until", "2027-01-31"), "(booked_ahead_in)", "(booked_ahead_out)", "start:", "end:",
		"it is not money that is safe to spend")
	has(ok("estimate", "--until", "2027-01-31", "--try-commitment", rent, "--try-income", id, "--try-pick", "after", "--output", "json"),
		`"booked_ahead_in"`, `"booked_ahead_out"`, `"notice"`)
	// Three months of an invented payer make an offer; it is hidden and back.
	for _, on := range []string{"2026-10-20", "2026-11-20", "2026-12-21"} {
		r.books("Juniper Labs", "300.00", on)
	}
	key := r.ok(200, "GET", "/expected-income-offers", "")["items"].([]any)[0].(map[string]any)["key"].(string)
	has(ok("incomes", "offers"), key, "Juniper Labs", "300.00 EUR")
	has(ok("incomes", "offers", "--dismiss", key), "dismissed the offer")
	has(ok("incomes", "offers"), "(none)")
	has(ok("incomes", "offers", "--restore", key), "restored the offer")
	cli("", 2, "incomes", "offers", "--dismiss", "a", "--restore", "b")

	// The grants are the API's.
	cli("ldgr_commitments", 1, "incomes", "list")
	cli("ldgr_commitments", 1, "estimate")
	cli("ldgr_income_read", 1, "incomes", "delete", id, "--version", "1")
	cli("ldgr_income_read", 1, "incomes", "offers")

	has(ok("incomes", "delete", id), "removed expected income "+id)
}
