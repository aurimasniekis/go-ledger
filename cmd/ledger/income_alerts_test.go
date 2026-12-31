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
