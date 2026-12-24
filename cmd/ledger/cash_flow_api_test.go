package main

import (
	"strings"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/banking/bankingtest"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	moneypkg "github.com/aurimasniekis/go-ledger/internal/domain/money"
)

// TestCashFlowAPI drives GET /cash-flow and the transfer-mark routes (task
// B6a, ADR-0088) as ledger serve wires them, over the fake bank's October
// data: booked transactions only, per currency, the same-span comparison,
// coverage, user marks in both directions, versions, grants and audit.
func TestCashFlowAPI(t *testing.T) {
	f := newAPIFixture(t)
	f.now = time.Date(2026, 11, 21, 12, 0, 0, 0, time.UTC)
	b := importFakeBank(t, f)
	admin := bankCall{t: t, f: f, hdr: f.signIn(t, "alice")}
	reader := bankCall{t: t, f: f, hdr: f.signIn(t, "bob")}
	money := func(v any) string {
		t.Helper()
		m := asMap(t, v)
		return m["amount"].(string) + " " + m["currency"].(string)
	}
	lines := func(cf map[string]any) map[string]map[string]any {
		t.Helper()
		out := map[string]map[string]any{}
		for _, l := range asList(t, cf["currencies"]) {
			lm := asMap(t, l)
			out[lm["currency"].(string)] = lm
		}
		return out
	}

	// The current month so far: nothing booked in November yet, compared
	// with October 1 to 21 (the salary, rent, streaming, two coffees and the
	// card purchase abroad; the interest on the 31st is after the span).
	code, cf, hdr := admin.do("GET", "/api/v1/cash-flow", "")
	if code != 200 || cf["month"] != "2026-11" || cf["as_of"] != "2026-11-21" || cf["partial_month"] != true || hdr.Get("Cache-Control") != "no-store" {
		t.Fatalf("current month: %d %v", code, cf)
	}
	if p, c := asMap(t, cf["period"]), asMap(t, cf["compare_to"]); p["from"] != "2026-11-01" || p["to"] != "2026-11-21" || c["from"] != "2026-10-01" || c["to"] != "2026-10-21" {
		t.Errorf("spans: %v %v", p, c)
	}
	if td := asMap(t, cf["transfer_detection"]); td["automatic"] != false || !strings.Contains(td["note"].(string), "not recognised automatically") {
		t.Errorf("transfer detection: %v", td)
	}
	if !strings.Contains(cf["notice"].(string), "never a statement of money that is safe to spend") {
		t.Errorf("notice: %v", cf["notice"])
	}
	ls := lines(cf)
	if len(ls) != 2 || ls["EUR"] == nil || ls["GBP"] == nil {
		t.Fatalf("lines: %v", cf["currencies"])
	}
	eur := ls["EUR"]
	if money(eur["money_in"]) != "0.00 EUR" || money(eur["money_out"]) != "0.00 EUR" || eur["transaction_count"] != float64(0) ||
		money(eur["previous_money_in"]) != "2500.00 EUR" || money(eur["previous_money_out"]) != "843.16 EUR" || eur["previous_transaction_count"] != float64(6) {
		t.Errorf("EUR November so far: %v", eur)
	}
	// The weekly series carries the same figures: Monday-start weeks tile
	// both spans (November 1 is a Sunday, October 1 a Thursday).
	if wk := asList(t, eur["weekly"]); len(wk) != 4 || asMap(t, wk[0])["from"] != "2026-11-01" || asMap(t, wk[3])["to"] != "2026-11-21" {
		t.Errorf("EUR weekly: %v", eur["weekly"])
	}
	if wk := asList(t, eur["previous_weekly"]); len(wk) != 4 || asMap(t, wk[0])["from"] != "2026-10-01" || asMap(t, wk[3])["to"] != "2026-10-21" {
		t.Errorf("EUR previous_weekly: %v", eur["previous_weekly"])
	}
	// Last imported on November 1: stale by the 21st, and the counterparty
	// identifiers are never there.
	if cov := asMap(t, eur["coverage"]); cov["accounts"] != float64(1) || cov["stale_accounts"] != float64(1) || cov["accounts_without_counterparty_ids"] != float64(1) ||
		cov["history_starts_after_month_start"] != float64(0) || cov["history_starts_after_compare_start"] != float64(0) {
		t.Errorf("EUR coverage: %v", cov)
	}

	// October, a completed month, compared with the whole of September
	// (nothing imported then: the history starts after it).
	code, cf, _ = admin.do("GET", "/api/v1/cash-flow?month=2026-10", "")
	if code != 200 || cf["partial_month"] != false {
		t.Fatalf("October: %d %v", code, cf)
	}
	ls = lines(cf)
	eur, gbp := ls["EUR"], ls["GBP"]
	if money(eur["money_in"]) != "2500.00 EUR" || money(eur["money_out"]) != "843.16 EUR" || eur["transaction_count"] != float64(6) ||
		money(eur["previous_money_in"]) != "0.00 EUR" || eur["previous_transaction_count"] != float64(0) {
		t.Errorf("EUR October: %v", eur)
	}
	if ex := asMap(t, eur["excluded"]); ex["pending"] != float64(2) || ex["cancelled"] != float64(0) || ex["superseded"] != float64(0) || ex["no_longer_reported"] != float64(0) {
		t.Errorf("EUR excluded: %v", ex)
	}
	if cov := asMap(t, eur["coverage"]); cov["history_starts_after_month_start"] != float64(0) || cov["history_starts_after_compare_start"] != float64(1) {
		t.Errorf("EUR October coverage: %v", cov)
	}
	if money(gbp["money_in"]) != "0.25 GBP" || money(gbp["money_out"]) != "0.00 GBP" {
		t.Errorf("GBP October: %v", gbp)
	}
	if cov := asMap(t, gbp["coverage"]); cov["history_starts_after_month_start"] != float64(1) {
		t.Errorf("GBP coverage (first transaction on the 31st): %v", cov)
	}

	// Refused queries.
	for _, q := range []string{"?month=2026-12", "?month=2026-13", "?month=nov", "?month=2026-10&month=2026-09", "?from=2026-10-01"} {
		if code, body, _ := admin.do("GET", "/api/v1/cash-flow"+q, ""); code != 400 || body["code"] != "validation_failed" {
			t.Errorf("%s: %d %v", q, code, body)
		}
	}

	// Marks. The rent is marked an own transfer: it leaves money out.
	rent, hold := string(b.tx(t, "RENT 2026-10").ID), string(b.tx(t, "HOTEL HOLD").ID)
	mark := "/api/v1/transactions/" + rent + "/transfer-mark"
	if code, body, _ := admin.do("GET", mark, ""); code != 404 || body["code"] != "not_found" {
		t.Errorf("no mark yet: %d %v", code, body)
	}
	code, m, hdr := admin.do("PUT", mark, `{"mark":"own_transfer"}`)
	if code != 200 || m["mark"] != "own_transfer" || m["version"] != float64(1) || m["transaction_id"] != rent || hdr.Get("ETag") != `"1"` ||
		asMap(t, m["by"])["kind"] != "user" || asMap(t, m["by"])["via"] != "session" {
		t.Fatalf("set: %d %v", code, m)
	}
	_, cf, _ = admin.do("GET", "/api/v1/cash-flow?month=2026-10", "")
	eur = lines(cf)["EUR"]
	own := asMap(t, eur["own_transfers_excluded"])
	if money(eur["money_out"]) != "43.16 EUR" || eur["transaction_count"] != float64(5) || own["count"] != float64(1) || money(own["money_out"]) != "800.00 EUR" {
		t.Errorf("after marking the rent: %v", eur)
	}
	// It stays out of the November comparison too.
	_, cf, _ = admin.do("GET", "/api/v1/cash-flow", "")
	if eur = lines(cf)["EUR"]; money(eur["previous_money_out"]) != "43.16 EUR" {
		t.Errorf("November comparison after marking: %v", eur)
	}
	// Replacing needs the version.
	if code, body, _ := admin.do("PUT", mark, `{"mark":"not_own_transfer"}`); code != 428 || body["code"] != "precondition_required" {
		t.Errorf("replace without a version: %d %v", code, body)
	}
	if code, body, _ := admin.do("PUT", mark, `{"mark":"not_own_transfer","version":7}`); code != 409 || body["code"] != "version_conflict" {
		t.Errorf("replace with a stale version: %d %v", code, body)
	}
	if code, m, _ = admin.do("PUT", mark, `{"mark":"not_own_transfer"}`, "If-Match", `"1"`); code != 200 || m["mark"] != "not_own_transfer" || m["version"] != float64(2) {
		t.Fatalf("replace: %d %v", code, m)
	}
	_, cf, _ = admin.do("GET", "/api/v1/cash-flow?month=2026-10", "")
	if eur = lines(cf)["EUR"]; money(eur["money_out"]) != "843.16 EUR" {
		t.Errorf("a not-own-transfer mark still counts: %v", eur)
	}
	// Refusals: bad bodies, a pending transaction, a version without a mark.
	for _, body := range []string{"{}", `{"mark":"maybe"}`, `{"mark":"own_transfer","extra":1}`} {
		if code, out, _ := admin.do("PUT", mark, body, "If-Match", `"2"`); code != 400 {
			t.Errorf("PUT %s: %d %v", body, code, out)
		}
	}
	if code, body, _ := admin.do("PUT", "/api/v1/transactions/"+hold+"/transfer-mark", `{"mark":"own_transfer"}`); code != 409 || body["code"] != "transaction_not_booked" {
		t.Errorf("marking a pending transaction: %d %v", code, body)
	}
	if code, _, _ := admin.do("PUT", "/api/v1/transactions/"+hold+"/transfer-mark", `{"mark":"own_transfer","version":1}`); code != 404 {
		t.Errorf("a version for a mark that does not exist: %d", code)
	}
	if code, _, _ := admin.do("PUT", "/api/v1/transactions/01JZ0000000000000000009999/transfer-mark", `{"mark":"own_transfer"}`); code != 404 {
		t.Errorf("unknown transaction: %d", code)
	}
	// The read-only role holds no connections grant (bank data is
	// administrator data, ADR-0081): it can neither read nor mark. A token
	// with connections:read only reads; one without it cannot.
	if code, _, _ := reader.do("GET", "/api/v1/cash-flow", ""); code != 403 {
		t.Errorf("reader GET: %d", code)
	}
	if code, _, _ := reader.do("GET", mark, ""); code != 403 {
		t.Errorf("reader GET mark: %d", code)
	}
	readToken := map[string]string{"X-Test-User": f.ids["alice"], "X-Test-Token-Grants": "connections:read"}
	if rec := f.do("GET", "/api/v1/cash-flow", "", readToken); rec.Code != 200 {
		t.Errorf("connections:read token GET: %d", rec.Code)
	}
	if rec := f.do("GET", mark, "", readToken); rec.Code != 200 {
		t.Errorf("connections:read token GET mark: %d", rec.Code)
	}
	if rec := f.do("PUT", mark, `{"mark":"own_transfer","version":2}`, readToken); rec.Code != 403 {
		t.Errorf("connections:read token PUT: %d", rec.Code)
	}
	if code, _, _ := reader.do("PUT", mark, `{"mark":"own_transfer"}`, "If-Match", `"2"`); code != 403 {
		t.Errorf("reader PUT: %d", code)
	}
	if code, _, _ := reader.do("DELETE", mark, "", "If-Match", `"2"`); code != 403 {
		t.Errorf("reader DELETE: %d", code)
	}
	if rec := f.do("GET", "/api/v1/cash-flow", "", map[string]string{"X-Test-User": f.ids["alice"], "X-Test-Token-Grants": "commitments:read"}); rec.Code != 403 {
		t.Errorf("token without connections:read: %d", rec.Code)
	}
	// Clearing needs the current version.
	if code, body, _ := admin.do("DELETE", mark, ""); code != 428 || body["code"] != "precondition_required" {
		t.Errorf("clear without a version: %d %v", code, body)
	}
	if code, body, _ := admin.do("DELETE", mark, "", "If-Match", `"1"`); code != 409 || asMap(t, asMap(t, body["reconciliation"])["current"])["version"] != float64(2) {
		t.Errorf("clear with a stale version: %d %v", code, body)
	}
	if code, _, _ := admin.do("DELETE", mark, "", "If-Match", `"2"`); code != 204 {
		t.Errorf("clear: %d", code)
	}
	if code, _, _ := admin.do("DELETE", mark, "", "If-Match", `"2"`); code != 404 {
		t.Errorf("clear again: %d", code)
	}

	// Audited, without amounts or bank text; no response carries an account
	// number.
	log := f.log.String()
	for _, want := range []string{"transaction.transfer_mark_set", "transaction.transfer_mark_cleared"} {
		if !strings.Contains(log, want) {
			t.Errorf("no %s in the audit log", want)
		}
	}
	for _, leak := range []string{"RENT 2026-10", "800.00", bankingtest.SyntheticIBANEUR} {
		for _, line := range strings.Split(log, "\n") {
			if strings.Contains(line, "transfer_mark") && strings.Contains(line, leak) {
				t.Errorf("audit line carries %q: %s", leak, line)
			}
		}
	}
	for _, month := range []string{"", "?month=2026-10"} {
		rec := f.do("GET", "/api/v1/cash-flow"+month, "", map[string]string{"X-Test-User": f.ids["alice"]})
		for _, leak := range []string{bankingtest.SyntheticIBANEUR, bankingtest.SyntheticIBANGBP} {
			if strings.Contains(rec.Body.String(), leak) {
				t.Errorf("the cash flow carries %q", leak)
			}
		}
		if found := bankTextIn(t, rec.Body.Bytes(), "RENT 2026-10", "Example Landlord"); len(found) != 0 {
			t.Errorf("the cash flow carries bank text: %v", found)
		}
	}
}

// TestCashFlowWeeksFollowTheReportingZone pins the weekly series (ADR-0094)
// at the edge of a month and a zone: the same instant is October 31 in UTC
// and November 1 (a Sunday) in Pacific/Kiritimati, so the current month, its
// span and its weeks follow the reporting zone. In every case the weeks tile
// period and compare_to, and per currency they add up exactly to the totals.
func TestCashFlowWeeksFollowTheReportingZone(t *testing.T) {
	instant := time.Date(2026, 10, 31, 10, 30, 0, 0, time.UTC)
	for _, c := range []struct {
		zone, month, from, to, compareFrom, compareTo string
		weeks                                         int
	}{
		{"UTC", "2026-10", "2026-10-01", "2026-10-31", "2026-09-01", "2026-09-30", 5},
		{"Pacific/Kiritimati", "2026-11", "2026-11-01", "2026-11-01", "2026-10-01", "2026-10-01", 1},
	} {
		t.Run(c.zone, func(t *testing.T) {
			f := newAPIFixtureIn(t, calendar.MustLoadZone(c.zone))
			f.now = instant
			importFakeBank(t, f)
			admin := bankCall{t: t, f: f, hdr: f.signIn(t, "alice")}
			code, cf, _ := admin.do("GET", "/api/v1/cash-flow", "")
			if code != 200 || cf["month"] != c.month {
				t.Fatalf("current month: %d %v", code, cf)
			}
			p, cmp := asMap(t, cf["period"]), asMap(t, cf["compare_to"])
			if p["from"] != c.from || p["to"] != c.to || cmp["from"] != c.compareFrom || cmp["to"] != c.compareTo {
				t.Errorf("spans: %v %v", p, cmp)
			}
			for _, l := range asList(t, cf["currencies"]) {
				if wk := asList(t, asMap(t, l)["weekly"]); len(wk) != c.weeks {
					t.Errorf("%v weekly: %d weeks, want %d: %v", asMap(t, l)["currency"], len(wk), c.weeks, wk)
				}
			}
			checkCashFlowWeeks(t, cf)
			// A completed month in the same zone: October, compared with September.
			code, cf, _ = admin.do("GET", "/api/v1/cash-flow?month=2026-10", "")
			if code != 200 {
				t.Fatalf("October: %d %v", code, cf)
			}
			checkCashFlowWeeks(t, cf)
			for _, l := range asList(t, cf["currencies"]) {
				lm := asMap(t, l)
				if lm["currency"] == "EUR" && (asMap(t, lm["money_in"])["amount"] != "2500.00" || asMap(t, lm["money_out"])["amount"] != "843.16") {
					t.Errorf("EUR October: %v", lm)
				}
			}
		})
	}
}

// checkCashFlowWeeks asserts that, per currency, the weekly series tile the
// spans from Monday and add up exactly (decimal, never float) to the totals.
func checkCashFlowWeeks(t *testing.T, cf map[string]any) {
	t.Helper()
	for _, s := range []struct{ series, span, in, out, count string }{
		{"weekly", "period", "money_in", "money_out", "transaction_count"},
		{"previous_weekly", "compare_to", "previous_money_in", "previous_money_out", "previous_transaction_count"},
	} {
		span := asMap(t, cf[s.span])
		for _, l := range asList(t, cf["currencies"]) {
			lm := asMap(t, l)
			cur := lm["currency"].(string)
			in, out, count := moneypkg.NewDecimal(0, 0), moneypkg.NewDecimal(0, 0), 0.0
			next := span["from"]
			weeks := asList(t, lm[s.series])
			for i, w := range weeks {
				wm := asMap(t, w)
				if wm["from"] != next {
					t.Errorf("%s %s week %d starts %v, want %v", cur, s.series, i, wm["from"], next)
				}
				to, err := calendar.ParseDate(wm["to"].(string))
				if err != nil {
					t.Fatal(err)
				}
				if i < len(weeks)-1 && to.Weekday() != time.Sunday {
					t.Errorf("%s %s week %d ends on %v, not a Sunday", cur, s.series, i, to.Weekday())
				}
				nd, err := to.AddDays(1)
				if err != nil {
					t.Fatal(err)
				}
				next = nd.String()
				for _, side := range []struct {
					key string
					sum *moneypkg.Decimal
				}{{"money_in", &in}, {"money_out", &out}} {
					m := asMap(t, wm[side.key])
					if m["currency"] != cur {
						t.Errorf("%s %s week %d %s currency %v", cur, s.series, i, side.key, m["currency"])
					}
					*side.sum = side.sum.Add(moneypkg.MustParseDecimal(m["amount"].(string)))
				}
				count += wm["count"].(float64)
			}
			if len(weeks) == 0 || asMap(t, weeks[len(weeks)-1])["to"] != span["to"] {
				t.Errorf("%s %s does not end at %v: %v", cur, s.series, span["to"], weeks)
			}
			if want := moneypkg.MustParseDecimal(asMap(t, lm[s.in])["amount"].(string)); !in.Equal(want) {
				t.Errorf("%s %s money in: weeks %s, total %s", cur, s.series, in, want)
			}
			if want := moneypkg.MustParseDecimal(asMap(t, lm[s.out])["amount"].(string)); !out.Equal(want) {
				t.Errorf("%s %s money out: weeks %s, total %s", cur, s.series, out, want)
			}
			if count != lm[s.count].(float64) {
				t.Errorf("%s %s count: weeks %v, total %v", cur, s.series, count, lm[s.count])
			}
		}
	}
}
