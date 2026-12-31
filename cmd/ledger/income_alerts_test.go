package main

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/config"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/store"
	"github.com/aurimasniekis/go-ledger/internal/store/bankfacts"
)

// A salary paid in parts that changed in the middle of a month: the alerts
// speak of what each day is expected with on the day they are raised, and of no
// day that is left with nothing (ADR-0126 point 10).
func TestIncomeAlertsOfAChangedSplitSalary(t *testing.T) {
	// 1000 came; then the whole is lowered: in 400 and 800 the second day is
	// expected with 200, and at 900 with nothing.
	t.Run("less than its part", func(t *testing.T) {
		changedSplitAlerts(t, "1200.00", "400.00", "Expected on 2027-01-20: 200.00 EUR has not come.")
	})
	t.Run("left with nothing", func(t *testing.T) { changedSplitAlerts(t, "900.00", "100.00", "") })
}

// A part that differs goes away when the part is now expected with what
// arrived, whatever the whole is.
func TestIncomeDifferentOfASplitPart(t *testing.T) {
	r := newIncomeRig(t, noon(2027, 1, 2))
	const parts = `[{"share":"amount","amount":{"amount":"%s","currency":"EUR"},"schedule":{"kind":"day_of_month","every":1,"day":5,"weekend":"same"}},` +
		`{"share":"rest","schedule":{"kind":"day_of_month","every":1,"day":20,"weekend":"same"}}]`
	made := r.ok(201, "POST", "/expected-income-splits", fmt.Sprintf(`{"name":"Salary","amount":{"amount":"2500.00","currency":"EUR"},"amount_kind":"exact",`+
		`"account_id":"%s","start_date":"2027-01-01","parts":`+parts+`}`, r.bank.tx(t, "STREAMING SERVICE").AccountID, "1000.00"))
	item := "/expected-income-splits/" + made["id"].(string)
	first := asMap(t, asList(t, made["parts"])[0])["income_id"].(string)
	al := store.NewAuditLog(r.f.db)
	run := newAlertRunner(config.Alerts{}, r.f.db, al, nil, mustParts(t, r.f.db, al), bankfacts.New(r.f.db, nil), calendar.FixedZone(calendar.MustLoadZone("UTC")), func() time.Time { return r.f.now }, nil)
	run.det.Zone = calendar.MustLoadZone("UTC")
	run.det.Today = func() (calendar.Date, error) { return run.det.Zone.Today(r.f.now) }
	different := func() int {
		t.Helper()
		if _, err := run.det.Run(context.Background()); err != nil {
			t.Fatal(err)
		}
		n := 0
		for _, x := range asList(t, r.ok(200, "GET", "/alerts?state=open&object_type=expected_income", "")["items"]) {
			if asMap(t, x)["kind"] == "income_different" {
				n++
			}
		}
		return n
	}

	r.f.now = noon(2027, 1, 6)
	tx := r.books("Juniper Labs", "1500.00", "2027-01-05")
	day := "/expected-incomes/" + first + "/days/2027-01-05"
	version := func() string {
		return fmt.Sprintf("\"%v\"", one(t, r.ok(200, "GET", "/expected-income-days?from=2027-01-05&to=2027-01-05&income_id="+first, "")["items"])["version"])
	}
	r.ok(200, "PUT", day+"/arrivals/"+tx, `{"state":"confirmed"}`, "If-Match", version())
	if n := different(); n != 1 {
		t.Fatalf("1500 for 1000: %d alerts", n)
	}
	r.ok(200, "PATCH", item, fmt.Sprintf(`{"parts":`+parts+`}`, "1500.00"), "If-Match", r.splitVersion(item), "Content-Type", "application/merge-patch+json")
	if n := different(); n != 0 {
		t.Errorf("the part is now 1500: %d alerts", n)
	}
}

func changedSplitAlerts(t *testing.T, lowered, part, want string) {
	t.Helper()
	r := newIncomeRig(t, noon(2027, 1, 2))
	account := r.bank.tx(t, "STREAMING SERVICE").AccountID
	const parts = `[{"share":"amount","amount":{"amount":"%s","currency":"EUR"},"schedule":{"kind":"day_of_month","every":1,"day":5,"weekend":"same"}},` +
		`{"share":"rest","schedule":{"kind":"day_of_month","every":1,"day":20,"weekend":"same"}}]`
	made := r.ok(201, "POST", "/expected-income-splits", fmt.Sprintf(`{"name":"Salary","amount":{"amount":"2500.00","currency":"EUR"},"amount_kind":"exact",`+
		`"account_id":"%s","start_date":"2027-01-01","parts":`+parts+`}`, account, "1000.00"))
	item := "/expected-income-splits/" + made["id"].(string)
	first := asMap(t, asList(t, made["parts"])[0])["income_id"].(string)
	al := store.NewAuditLog(r.f.db)
	run := newAlertRunner(config.Alerts{}, r.f.db, al, nil, mustParts(t, r.f.db, al), bankfacts.New(r.f.db, nil), calendar.FixedZone(calendar.MustLoadZone("UTC")), func() time.Time { return r.f.now }, nil)
	run.det.Zone = calendar.MustLoadZone("UTC")
	run.det.Today = func() (calendar.Date, error) { return run.det.Zone.Today(r.f.now) }
	late := func() []string {
		t.Helper()
		if _, err := run.det.Run(context.Background()); err != nil {
			t.Fatal(err)
		}
		var out []string
		for _, x := range asList(t, r.ok(200, "GET", "/alerts?state=open&object_type=expected_income", "")["items"]) {
			out = append(out, asMap(t, x)["message"].(string))
		}
		return out
	}

	r.f.now = noon(2027, 1, 6)
	tx := r.books("Juniper Labs", "1000.00", "2027-01-05")
	version := fmt.Sprintf("\"%v\"", one(t, r.ok(200, "GET", "/expected-income-days?from=2027-01-05&to=2027-01-05&income_id="+first, "")["items"])["version"])
	r.ok(200, "PUT", "/expected-incomes/"+first+"/days/2027-01-05/arrivals/"+tx, `{"state":"confirmed"}`, "If-Match", version)
	r.ok(200, "PATCH", item, fmt.Sprintf(`{"amount":{"amount":"%s","currency":"EUR"},"parts":`+parts+`}`, lowered, part),
		"If-Match", r.splitVersion(item), "Content-Type", "application/merge-patch+json")
	// The bank is read again; its fixture does not have the payment booked here.
	r.at(noon(2027, 1, 30))
	r.exec("UPDATE bank_transactions SET no_longer_reported_at = NULL WHERE id = ?", tx)
	if got := strings.Join(late(), " | "); got != want {
		t.Errorf("late: %q, want %q", got, want)
	}
}

// The two income alerts over the stores: late only once the bank was read
// since, different once another amount is linked, and neither a name nor an
// amount without income:read.
func TestIncomeAlertsOverTheStores(t *testing.T) {
	r := newIncomeRig(t, noon(2027, 1, 2))
	id := r.ok(201, "POST", "/expected-incomes", fmt.Sprintf(`{"name":"Quillfeather","amount":{"amount":"4321.09","currency":"EUR"},"amount_kind":"exact","account_id":"%s",`+
		`"schedule":{"kind":"day_of_month","every":1,"day":10,"weekend":"same"},"start_date":"2027-01-01"}`, r.bank.tx(t, "STREAMING SERVICE").AccountID))["id"].(string)
	al := store.NewAuditLog(r.f.db)
	run := newAlertRunner(config.Alerts{}, r.f.db, al, nil, mustParts(t, r.f.db, al), bankfacts.New(r.f.db, nil), calendar.FixedZone(calendar.MustLoadZone("UTC")), func() time.Time { return r.f.now }, nil)
	run.det.Zone = calendar.MustLoadZone("UTC")
	run.det.Today = func() (calendar.Date, error) { return run.det.Zone.Today(r.f.now) }
	open := func() []map[string]any {
		t.Helper()
		if _, err := run.det.Run(context.Background()); err != nil {
			t.Fatal(err)
		}
		var out []map[string]any
		for _, x := range asList(t, r.ok(200, "GET", "/alerts?state=open&object_type=expected_income", "")["items"]) {
			out = append(out, asMap(t, x))
		}
		return out
	}

	// Ten days later, but the bank was last read before: nothing is late.
	r.f.now = noon(2027, 1, 20)
	if got := open(); len(got) != 0 {
		t.Fatalf("not checked since, yet %v", got)
	}
	r.at(noon(2027, 1, 20))
	got := open()
	if len(got) != 1 || got[0]["kind"] != "income_late" || got[0]["object_id"] != id || asMap(t, got[0]["subject"])["name"] != "Quillfeather" ||
		got[0]["message"] != "Expected on 2027-01-10: 4321.09 EUR has not come." {
		t.Fatalf("late: %v", got)
	}

	hidden := r.as(r.token("decisions:read,connections:read,commitments:read,banking:read,organisation:read"), 200, "GET", "/alerts", "")
	if s := fmt.Sprint(hidden); strings.Contains(s, "4321") || strings.Contains(s, "Quillfeather") || !strings.Contains(s, "need the income:read grant") {
		t.Errorf("without income:read: %s", s)
	}

	// It comes, short by more than 10 %, and the person closes the day.
	tx := r.books("Juniper Labs", "3000.00", "2027-01-11")
	day := "/expected-incomes/" + id + "/days/2027-01-10"
	r.ok(200, "PUT", day+"/arrivals/"+tx, `{"state":"confirmed"}`)
	version := func() string {
		return fmt.Sprintf("\"%v\"", one(t, r.ok(200, "GET", "/expected-income-days?from=2027-01-10&to=2027-01-10", "")["items"])["version"])
	}
	r.ok(200, "PUT", day+"/decision", `{"decision":"complete"}`, "If-Match", version())
	got = open()
	if len(got) != 1 || got[0]["kind"] != "income_different" || got[0]["message"] != "Expected 4321.09 EUR on 2027-01-10, and 3000.00 EUR came in." {
		t.Fatalf("different: %v", got)
	}
	// The income is now expected with what arrived: the alert goes, and the day
	// keeps its amount.
	item := "/expected-incomes/" + id
	amount := func(a string) {
		t.Helper()
		v := fmt.Sprintf("\"%v\"", r.ok(200, "GET", item, "")["version"])
		r.ok(200, "PATCH", item, fmt.Sprintf(`{"amount":{"amount":"%s","currency":"EUR"}}`, a), "If-Match", v, "Content-Type", "application/merge-patch+json")
	}
	amount("3100.00")
	if got = open(); len(got) != 0 {
		t.Errorf("expected with what arrived: %v", got)
	}
	kept := one(t, r.ok(200, "GET", "/expected-income-days?from=2027-01-10&to=2027-01-10", "")["items"])
	if asMap(t, kept["amount"])["amount"] != "4321.09" {
		t.Errorf("the past day: %v", kept["amount"])
	}
	amount("5000.00")
	if got = open(); len(got) != 1 {
		t.Errorf("expected with another amount again: %v", got)
	}
	// The link taken back: nothing differs any more.
	r.ok(200, "DELETE", day+"/arrivals/"+tx, "", "If-Match", version())
	if got = open(); len(got) != 0 {
		t.Errorf("after taking the link back: %v", got)
	}
	found := false
	for _, x := range asList(t, r.ok(200, "GET", "/alert-kinds", "")["items"]) {
		k := asMap(t, x)
		found = found || k["kind"] == "income_late" && k["value"] == 3.0
	}
	if !found {
		t.Error("income_late is not listed with its default")
	}
}
