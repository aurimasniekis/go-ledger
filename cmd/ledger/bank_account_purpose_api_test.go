package main

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

// TestBankAccountPurposeAPI covers the account purpose (task B8a): the bank's
// code and default purpose are facts, the person's choice is a separate write
// that a refresh never undoes, the filter and the outlook show the effective
// purpose, the per-purpose counting settings, and the writes need
// connections:write.
func TestBankAccountPurposeAPI(t *testing.T) {
	f := newAPIFixture(t)
	f.now = time.Date(2026, 11, 21, 12, 0, 0, 0, time.UTC)
	admin := map[string]string{"X-Test-User": f.ids["alice"]}
	reader := map[string]string{"X-Test-User": f.ids["bob"]}
	readToken := map[string]string{"X-Test-User": f.ids["alice"], "X-Test-Token-Grants": "connections:read"}
	bank := importFakeBank(t, f)

	type account struct {
		ID                  string  `json:"id"`
		ProviderAccountType *string `json:"provider_account_type"`
		Purpose             string  `json:"purpose"`
		PurposeSource       string  `json:"purpose_source"`
	}
	get := func(id string) account {
		t.Helper()
		rec := f.do("GET", "/api/v1/bank-accounts/"+id, "", admin)
		if rec.Code != 200 {
			t.Fatalf("get account: %d %s", rec.Code, rec.Body.String())
		}
		var a account
		if err := json.Unmarshal(rec.Body.Bytes(), &a); err != nil {
			t.Fatal(err)
		}
		return a
	}
	all := f.walkBank(t, "/api/v1/bank-accounts", admin)
	if len(all) != 3 {
		t.Fatalf("%d accounts", len(all))
	}
	id := ids(t, all)[0]

	// The fake provider reports no account type: no code, kind other, and the
	// kind is the bank's.
	if a := get(id); a.ProviderAccountType != nil || a.Purpose != "other" || a.PurposeSource != "provider" {
		t.Fatalf("before: %+v", a)
	}

	put := f.do("PUT", "/api/v1/bank-accounts/"+id+"/purpose", `{"purpose":"savings"}`, admin)
	if put.Code != 200 {
		t.Fatalf("set kind: %d %s", put.Code, put.Body.String())
	}
	var set account
	if err := json.Unmarshal(put.Body.Bytes(), &set); err != nil {
		t.Fatal(err)
	}
	if set.ID != id || set.Purpose != "savings" || set.PurposeSource != "user" || set.ProviderAccountType != nil {
		t.Errorf("after set: %+v", set)
	}

	// A refresh does not undo the person's word.
	bank.now = bank.now.Add(48 * time.Hour)
	bank.refresh(t)
	if a := get(id); a.Purpose != "savings" || a.PurposeSource != "user" {
		t.Errorf("after refresh: %+v", a)
	}

	// The kind filter works on the effective kind and repeats.
	for q, want := range map[string]int{"purpose=savings": 1, "purpose=other": 2, "purpose=savings&purpose=other": 3, "purpose=credit_card": 0} {
		if n := len(f.walkBank(t, "/api/v1/bank-accounts?"+q, admin)); n != want {
			t.Errorf("accounts?%s: %d, want %d", q, n, want)
		}
	}
	if _, code, body := f.bankPage(t, "/api/v1/bank-accounts?purpose=checking", admin); code != 400 || !strings.Contains(body, "validation_failed") {
		t.Errorf("an unknown kind filter: %d %s", code, body)
	}

	// The outlook shows the effective kind next to the account.
	out := f.do("GET", "/api/v1/outlook", "", admin)
	if out.Code != 200 {
		t.Fatalf("outlook: %d %s", out.Code, out.Body.String())
	}
	var ol struct {
		Accounts []struct {
			ID      string `json:"id"`
			Purpose string `json:"purpose"`
		} `json:"accounts"`
	}
	if err := json.Unmarshal(out.Body.Bytes(), &ol); err != nil {
		t.Fatal(err)
	}
	seen := false
	for _, a := range ol.Accounts {
		want := "other"
		if a.ID == id {
			want, seen = "savings", true
		}
		if a.Purpose != want {
			t.Errorf("outlook account %s kind %q, want %q", a.ID, a.Purpose, want)
		}
	}
	if !seen {
		t.Error("the corrected account is not in the outlook")
	}

	// Invalid bodies, unknown accounts and missing grants.
	for _, body := range []string{`{}`, `{"purpose":"checking"}`, `{"purpose":null}`, `{"purpose":"savings","extra":1}`} {
		if rec := f.do("PUT", "/api/v1/bank-accounts/"+id+"/purpose", body, admin); rec.Code != 400 || !strings.Contains(rec.Body.String(), "validation_failed") {
			t.Errorf("PUT %s: %d %s", body, rec.Code, rec.Body.String())
		}
	}
	if rec := f.do("PUT", "/api/v1/bank-accounts/01JZ0000000000000000000999/purpose", `{"purpose":"loan"}`, admin); rec.Code != 404 {
		t.Errorf("unknown account: %d", rec.Code)
	}
	if rec := f.do("DELETE", "/api/v1/bank-accounts/01JZ0000000000000000000999/purpose", "", admin); rec.Code != 404 {
		t.Errorf("reset of an unknown account: %d", rec.Code)
	}
	for _, hdr := range []map[string]string{reader, readToken} {
		if rec := f.do("PUT", "/api/v1/bank-accounts/"+id+"/purpose", `{"purpose":"loan"}`, hdr); rec.Code != 403 {
			t.Errorf("PUT without connections:write: %d", rec.Code)
		}
		if rec := f.do("DELETE", "/api/v1/bank-accounts/"+id+"/purpose", "", hdr); rec.Code != 403 {
			t.Errorf("DELETE without connections:write: %d", rec.Code)
		}
	}
	if a := get(id); a.Purpose != "savings" {
		t.Errorf("a refused write changed the kind: %+v", a)
	}

	// The per-purpose counting settings: only day_to_day counts by default, a
	// write is audited-and-stored, and no total moves.
	list := f.do("GET", "/api/v1/bank-account-purposes", "", admin)
	var ps struct {
		Items []struct {
			Purpose string `json:"purpose"`
			Counts  bool   `json:"counts_toward_balance"`
			Default bool   `json:"default"`
		} `json:"items"`
	}
	if list.Code != 200 || json.Unmarshal(list.Body.Bytes(), &ps) != nil || len(ps.Items) != 7 {
		t.Fatalf("purposes: %d %s", list.Code, list.Body.String())
	}
	for _, p := range ps.Items {
		if p.Counts != (p.Purpose == "day_to_day") || !p.Default {
			t.Errorf("default setting of %s: %+v", p.Purpose, p)
		}
	}
	if rec := f.do("PUT", "/api/v1/bank-account-purposes/savings", `{"counts_toward_balance":true}`, admin); rec.Code != 200 || !strings.Contains(rec.Body.String(), `"counts_toward_balance":true`) || !strings.Contains(rec.Body.String(), `"default":false`) {
		t.Errorf("set counting: %d %s", rec.Code, rec.Body.String())
	}
	for _, c := range []struct {
		path, body string
		want       int
	}{
		{"/api/v1/bank-account-purposes/bogus", `{"counts_toward_balance":true}`, 404},
		{"/api/v1/bank-account-purposes/savings", `{}`, 400},
		{"/api/v1/bank-account-purposes/savings", `{"counts_toward_balance":"yes"}`, 400},
	} {
		if rec := f.do("PUT", c.path, c.body, admin); rec.Code != c.want {
			t.Errorf("PUT %s %s: %d", c.path, c.body, rec.Code)
		}
	}
	if rec := f.do("PUT", "/api/v1/bank-account-purposes/savings", `{"counts_toward_balance":false}`, readToken); rec.Code != 403 {
		t.Errorf("counting write without connections:write: %d", rec.Code)
	}
	if rec := f.do("GET", "/api/v1/bank-accounts/"+id+"/purpose", "", admin); rec.Code != 200 || !strings.Contains(rec.Body.String(), `"purpose_source":"user"`) || !strings.Contains(rec.Body.String(), `"default_purpose":"other"`) {
		t.Errorf("get purpose: %d %s", rec.Code, rec.Body.String())
	}

	// Reset falls back to the bank's, and is idempotent.
	for i := 0; i < 2; i++ {
		rec := f.do("DELETE", "/api/v1/bank-accounts/"+id+"/purpose", "", admin)
		var a account
		if rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &a) != nil || a.Purpose != "other" || a.PurposeSource != "provider" {
			t.Errorf("reset %d: %d %s", i, rec.Code, rec.Body.String())
		}
	}
}
