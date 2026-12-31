package main

import (
	"fmt"
	"strings"
	"testing"
	"time"
)

func noon(year int, month time.Month, day int) time.Time {
	return time.Date(year, month, day, 12, 0, 0, 0, time.UTC)
}

// at moves the clock, with the bank read on that day.
func (r *incomeRig) at(now time.Time) {
	r.t.Helper()
	r.f.now, r.bank.now = now, now
	r.admin.hdr = r.f.signIn(r.t, "alice")
	r.bank.refresh(r.t)
}

func (r *incomeRig) salary(day int) string {
	r.t.Helper()
	return "/expected-incomes/" + r.ok(201, "POST", "/expected-incomes", fmt.Sprintf(`{"name":"Salary","amount":{"amount":"1000.00","currency":"EUR"},"amount_kind":"exact","account_id":"%s",`+
		`"schedule":{"kind":"day_of_month","every":1,"day":%d,"weekend":"same"},"start_date":"2026-12-01"}`, r.bank.tx(r.t, "STREAMING SERVICE").AccountID, day))["id"].(string)
}

func (r *incomeRig) change(item, body string) {
	r.t.Helper()
	r.ok(200, "PATCH", item, body, "Content-Type", "application/merge-patch+json", "If-Match", fmt.Sprintf("\"%v\"", r.ok(200, "GET", item, "")["version"]))
}

// stands is the income of the estimate and its end.
func (r *incomeRig) stands(until string) (string, string) {
	r.t.Helper()
	for _, c := range asList(r.t, r.ok(200, "GET", "/estimate?until="+until, "")["currencies"]) {
		if m := asMap(r.t, c); m["currency"] == "EUR" {
			return amountOf(r.t, m["income"]), amountOf(r.t, asMap(r.t, asMap(r.t, m["standing"])["end"])["amount"])
		}
	}
	r.t.Fatal("no EUR")
	return "", ""
}

func (r *incomeRig) states(from, to string) string {
	r.t.Helper()
	var out []string
	for _, x := range asList(r.t, r.ok(200, "GET", "/expected-income-days?from="+from+"&to="+to, "")["items"]) {
		d := asMap(r.t, x)
		out = append(out, d["expected_date"].(string)[5:]+" "+d["state"].(string))
	}
	return strings.Join(out, ", ")
}

// A salary that has not come and whose day is moved is expected once.
func TestMovedSalaryNotHereYet(t *testing.T) {
	r := newIncomeRig(t, noon(2027, 1, 2))
	item := r.salary(10)
	r.at(noon(2027, 1, 12))
	r.link()
	income, end := r.stands("2027-01-31")
	if income != "1000.00 EUR" {
		t.Fatalf("before: %s", income)
	}
	for _, move := range []struct {
		day  int
		days string
	}{
		{15, "01-15 expected"},
		{10, "01-10 expected"},
		{20, "01-20 expected"},
		{15, "01-15 expected"},
	} {
		r.change(item, fmt.Sprintf(`{"schedule":{"kind":"day_of_month","every":1,"day":%d,"weekend":"same"}}`, move.day))
		r.link()
		if days := r.states("2027-01-01", "2027-01-31"); days != move.days {
			t.Errorf("day %d: %s, want %s", move.day, days, move.days)
		}
		if i, e := r.stands("2027-01-31"); i != income || e != end {
			t.Errorf("day %d: income %s to %s, want %s to %s", move.day, i, e, income, end)
		}
	}
	// Every 2 weeks from 1 January: the 15th and the 29th are two salaries.
	r.change(item, `{"schedule":{"kind":"every_weeks","every":2,"day":null,"weekend":"same"},"start_date":"2027-01-01"}`)
	if days := r.states("2027-01-01", "2027-02-01"); days != "01-15 expected, 01-29 expected" {
		t.Errorf("every 2 weeks: %s", days)
	}
}

// A salary that came, here early, is not expected again on a new day.
func TestMovedSalaryAlreadyHere(t *testing.T) {
	r := newIncomeRig(t, noon(2027, 1, 2))
	item := r.salary(15)
	r.at(noon(2027, 1, 14))
	r.books("Juniper Labs", "1000.00", "2027-01-13")
	if n := r.link(); n != 1 {
		t.Fatalf("linked %d", n)
	}
	income, end := r.stands("2027-01-31")
	r.change(item, `{"schedule":{"kind":"day_of_month","every":1,"day":16,"weekend":"same"}}`)
	r.link()
	if i, e := r.stands("2027-01-31"); i != income || e != end {
		t.Errorf("income %s to %s, want %s to %s", i, e, income, end)
	}
	if days := r.states("2027-01-01", "2027-02-28"); days != "01-15 arrived, 02-16 expected" {
		t.Errorf("days: %s", days)
	}
	// The day that is not expected cannot be answered either.
	r.ok(404, "PUT", item+"/days/2027-01-16/decision", `{"decision":"skipped"}`)
}

// Money the bank booked with a date after today stays in the estimate.
func TestBookedWithADateToCome(t *testing.T) {
	r := newIncomeRig(t, noon(2027, 1, 2))
	r.salary(18)
	rent := r.ok(201, "POST", "/commitments", `{"name":"Flat","kind":"service","amount":{"amount":"800.00","currency":"EUR"},`+
		`"schedule":{"version":1,"frequency":"monthly","interval":1,"day":15},"start_date":"2027-01-15","end_date":"2027-01-31"}`)["id"].(string)
	occ := one(t, r.ok(200, "GET", "/occurrences?month=2027-01&commitment_id="+rent, "")["items"])["id"].(string)
	// A Friday: the bank dates both on Monday.
	r.at(noon(2027, 1, 15))
	_, end := r.stands("2027-01-31")

	r.books("Juniper Labs", "1000.00", "2027-01-18")
	if n := r.link(); n != 1 {
		t.Fatalf("linked %d", n)
	}
	if _, e := r.stands("2027-01-31"); e != end {
		t.Errorf("the salary booked for Monday: %s, want %s", e, end)
	}
	paid := r.books("Landlord", "-800.00", "2027-01-18")
	r.ok(201, "POST", "/payment-matches", fmt.Sprintf(`{"transaction_id":%q,"occurrence_id":%q,"amount":{"amount":"800.00","currency":"EUR"}}`, paid, occ))
	if _, e := r.stands("2027-01-31"); e != end {
		t.Errorf("the rent booked for Monday: %s, want %s", e, end)
	}
	r.at(noon(2027, 1, 18))
	if _, e := r.stands("2027-01-31"); e != end {
		t.Errorf("on Monday: %s, want %s", e, end)
	}
}

// One payment is one day's salary, whatever days are asked for.
func TestDayKeepsItsStateInAnyRange(t *testing.T) {
	r := newIncomeRig(t, noon(2027, 3, 2))
	item := r.salary(10)
	r.at(noon(2027, 4, 8))
	r.link()
	tx := r.books("Juniper Labs", "1000.00", "2027-04-08")
	version := fmt.Sprintf("\"%v\"", one(t, r.ok(200, "GET", "/expected-income-days?from=2027-03-01&to=2027-03-31", "")["items"])["version"])
	r.ok(200, "PUT", item+"/days/2027-03-10/arrivals/"+tx, `{"state":"confirmed"}`, "If-Match", version)
	if got := r.states("2027-03-01", "2027-04-30"); got != "03-10 arrived, 04-10 expected" {
		t.Errorf("from March: %s", got)
	}
	if got := r.states("2027-04-01", "2027-04-30"); got != "04-10 expected" {
		t.Errorf("from April: %s", got)
	}
	r.link()
	if got := r.states("2027-04-01", "2027-04-30"); got != "04-10 expected" {
		t.Errorf("after the job: %s", got)
	}
}

// The two refusals that say what to do.
func TestIncomeRefusals(t *testing.T) {
	r := newIncomeRig(t, noon(2027, 1, 12))
	item := r.salary(12)
	refused := func(out map[string]any, field, says string) {
		t.Helper()
		if out["code"] != "validation_failed" || out["field"] != field || !strings.Contains(out["message"].(string), says) {
			t.Errorf("refused as %v", out)
		}
	}
	tx := r.books("Me", "1000.00", "2027-01-12")
	r.ok(200, "PUT", "/transactions/"+tx+"/transfer-mark", `{"mark":"own_transfer"}`)
	link := item + "/days/2027-01-12/arrivals/" + tx
	version := func() string {
		return fmt.Sprintf("\"%v\"", one(t, r.ok(200, "GET", "/expected-income-days?from=2027-01-12&to=2027-01-12", "")["items"])["version"])
	}
	refused(r.ok(400, "PUT", link, `{"state":"confirmed"}`, "If-Match", version()), "transaction_id", "mark the transaction as not an own transfer")
	r.ok(200, "PUT", "/transactions/"+tx+"/transfer-mark", `{"mark":"not_own_transfer"}`, "If-Match", `"1"`)
	r.ok(200, "PUT", link, `{"state":"confirmed"}`, "If-Match", version())

	c := "/commitments/" + r.ok(201, "POST", "/commitments", `{"name":"Gym","kind":"service","amount":{"amount":"30.00","currency":"EUR"},`+
		`"schedule":{"version":1,"frequency":"monthly","interval":1,"day":5},"start_date":"2027-01-05","end_date":"2027-12-05"}`)["id"].(string)
	r.ok(200, "PUT", c+"/contract", `{"kind":"fixed_term"}`)
	patch := []string{"Content-Type", "application/merge-patch+json", "If-Match", `"1"`}
	refused(r.ok(400, "PATCH", c, `{"end_date":null}`, patch...), "end_date", "change the kind of the contract")
	r.ok(200, "PATCH", c, `{"end_date":"2028-01-05"}`, patch...)
	r.ok(200, "PUT", c+"/contract", `{"kind":"lease"}`, "If-Match", `"1"`)
	patch[3] = `"2"`
	r.ok(200, "PATCH", c, `{"end_date":null}`, patch...)
}
