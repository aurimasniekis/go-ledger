package main

import (
	"encoding/json"
	"testing"
	"time"
)

// TestMonthSummaryCarriedInFields covers ADR-0096 on carried-in items: October
// occurrences deferred into November keep their commitment kind, their payment
// evidence and, once paid, their paid date in the November summary, as they do
// in their own month. An unpaid one carries no evidence and no paid date.
func TestMonthSummaryCarriedInFields(t *testing.T) {
	f := newAPIFixture(t)
	f.now = time.Date(2026, 10, 20, 12, 0, 0, 0, time.UTC)
	admin := map[string]string{"X-Test-User": f.ids["alice"]}
	gym := f.createCommitmentAt(t, earlier, `{"name":"Gym","kind":"subscription","amount":{"amount":"50.00","currency":"EUR"},"schedule":{"version":1,"frequency":"monthly","interval":1,"day":15},"start_date":"2026-01-01"}`)
	cloud := f.createCommitmentAt(t, earlier, `{"name":"Cloud","kind":"server","amount":{"amount":"10.00","currency":"EUR"},"schedule":{"version":1,"frequency":"monthly","interval":1,"day":5},"start_date":"2026-01-01"}`)
	gymOct := f.occurrences(t, "month=2026-10&commitment_id="+gym, "alice").Items[0].ID
	cloudOct := f.occurrences(t, "month=2026-10&commitment_id="+cloud, "alice").Items[0].ID

	// Defer both into November first: a paid occurrence cannot be deferred.
	for _, occ := range []string{gymOct, cloudOct} {
		rec := f.do("POST", "/api/v1/deferral-plans", `{"occurrence_id":"`+occ+`","plan_type":"personal","planned_date":"2026-11-20"}`, admin)
		if rec.Code != 201 {
			t.Fatalf("defer %s: %d %s", occ, rec.Code, rec.Body.String())
		}
	}
	// Then the gym occurrence is paid by hand in October; deferring does not pay it.
	rec := f.do("POST", "/api/v1/occurrences/"+gymOct+"/manual-payments", `{"amount":{"amount":"50.00","currency":"EUR"},"paid_on":"2026-10-18"}`, admin)
	if rec.Code != 201 {
		t.Fatalf("pay: %d %s", rec.Code, rec.Body.String())
	}
	var pay struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &pay); err != nil || pay.ID == "" {
		t.Fatalf("payment: %v %s", err, rec.Body.String())
	}

	rec = f.do("GET", "/api/v1/occurrences/summary?month=2026-11", "", admin)
	if rec.Code != 200 {
		t.Fatalf("summary: %d %s", rec.Code, rec.Body.String())
	}
	var s struct {
		CarriedIn []monthSummaryItem `json:"carried_in"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &s); err != nil {
		t.Fatal(err)
	}
	carried := map[string]monthSummaryItem{}
	for _, it := range s.CarriedIn {
		carried[it.ID] = it
	}
	if len(carried) != 2 {
		t.Fatalf("carried in: %+v", s.CarriedIn)
	}

	g := carried[gymOct]
	if g.CommitmentKind == nil || *g.CommitmentKind != "subscription" || g.Payment.Status != "paid" {
		t.Fatalf("gym carried in: %+v", g)
	}
	if len(g.Evidence) != 1 || g.Evidence[0].Kind != "manual_payment" || g.Evidence[0].ID != pay.ID || !g.Evidence[0].Counted || g.Evidence[0].Bank != nil || g.Evidence[0].Date != "2026-10-18" {
		t.Errorf("gym evidence: %+v", g.Evidence)
	}
	if g.Paid == nil || g.Paid.Date != "2026-10-18" || g.Paid.Kind != "manual_payment" || g.Paid.EvidenceID != pay.ID || g.Paid.ByOverride {
		t.Errorf("gym paid: %+v", g.Paid)
	}

	c := carried[cloudOct]
	if c.CommitmentKind == nil || *c.CommitmentKind != "server" || c.Payment.Status != "overdue" || len(c.Evidence) != 0 || c.Paid != nil {
		t.Errorf("cloud carried in: %+v", c)
	}
}
