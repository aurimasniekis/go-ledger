package main

import (
	"encoding/json"
	"testing"

	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking/bankingtest"
)

// TestMonthSummaryBankReading reads freshness.bank through the API over the
// real connection service (ADR-0119): a bank whose application is off is never
// called current. The states themselves are held in internal/httpapi.
func TestMonthSummaryBankReading(t *testing.T) {
	f := newAPIFixture(t)
	c := bankCall{t: t, f: f, hdr: f.signIn(t, "alice")}
	bank := func() map[string]any {
		t.Helper()
		rec := f.do("GET", "/api/v1/occurrences/summary", "", c.hdr)
		var out struct {
			Freshness struct {
				Bank map[string]any `json:"bank"`
			} `json:"freshness"`
		}
		if rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &out) != nil {
			t.Fatalf("month summary: %d %s", rec.Code, rec.Body.String())
		}
		return out.Freshness.Bank
	}
	if got := bank(); got["reading"] != "none" || got["state"] != "none" || got["available"] != false {
		t.Errorf("no connection: %v", got)
	}

	code, body, _ := c.do("POST", "/api/v1/bank-connections", `{"application":"fake-app","institution_id":"Fake Bank","country":"FI"}`)
	if code != 201 {
		t.Fatalf("start: %d %v", code, body)
	}
	id := asMap(t, body["connection"])["id"].(string)
	state := stateOf(t, body["authorization_url"].(string))
	if got := bank(); got["reading"] != "disconnected" || got["banks"] != 0.0 {
		t.Errorf("an unfinished connection is not counted: %v", got)
	}
	if code, body, _ := c.do("POST", "/api/v1/bank-connections/complete", `{"state":"`+state+`","code":"`+bankingtest.AuthorizationCode(state).Reveal()+`"}`); code != 200 {
		t.Fatalf("complete: %d %v", code, body)
	}
	if code, body, _ := c.do("POST", "/api/v1/bank-connections/"+id+"/refresh", ""); code != 200 {
		t.Fatalf("refresh: %d %v", code, body)
	}
	if got := bank(); got["banks"] != 1.0 || got["accounts"] != 3.0 || got["last_success_at"] == nil || got["oldest_success_at"] == nil || got["reading"] == "application_off" {
		t.Errorf("after a refresh: %v", got)
	}

	f.connections.LiveProviders = func() map[string]banking.Provider { return nil }
	if got := bank(); got["reading"] != "application_off" || got["state"] != "disconnected" || got["banks_affected"] != 1.0 {
		t.Errorf("application off: %v", got)
	}
}
