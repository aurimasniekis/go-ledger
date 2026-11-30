package main

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

// TestBankAccountKindAPI covers the account kind (task B8a): the bank's code
// and kind are facts, the person's correction is a separate write that a
// refresh never undoes, the filter and the outlook show the effective kind,
// and the write needs connections:write.
func TestBankAccountKindAPI(t *testing.T) {
	f := newAPIFixture(t)
	f.now = time.Date(2026, 11, 21, 12, 0, 0, 0, time.UTC)
	admin := map[string]string{"X-Test-User": f.ids["alice"]}
	reader := map[string]string{"X-Test-User": f.ids["bob"]}
	readToken := map[string]string{"X-Test-User": f.ids["alice"], "X-Test-Token-Grants": "connections:read"}
	bank := importFakeBank(t, f)

	type account struct {
		ID                  string  `json:"id"`
		ProviderAccountType *string `json:"provider_account_type"`
		Kind                string  `json:"kind"`
		KindSource          string  `json:"kind_source"`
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
	if a := get(id); a.ProviderAccountType != nil || a.Kind != "other" || a.KindSource != "provider" {
		t.Fatalf("before: %+v", a)
	}

	put := f.do("PUT", "/api/v1/bank-accounts/"+id+"/kind", `{"kind":"savings"}`, admin)
	if put.Code != 200 {
		t.Fatalf("set kind: %d %s", put.Code, put.Body.String())
	}
	var set account
	if err := json.Unmarshal(put.Body.Bytes(), &set); err != nil {
		t.Fatal(err)
	}
	if set.ID != id || set.Kind != "savings" || set.KindSource != "user" || set.ProviderAccountType != nil {
		t.Errorf("after set: %+v", set)
	}

	// A refresh does not undo the person's word.
	bank.now = bank.now.Add(48 * time.Hour)
	bank.refresh(t)
	if a := get(id); a.Kind != "savings" || a.KindSource != "user" {
		t.Errorf("after refresh: %+v", a)
	}

	// The kind filter works on the effective kind and repeats.
	for q, want := range map[string]int{"kind=savings": 1, "kind=other": 2, "kind=savings&kind=other": 3, "kind=credit": 0} {
		if n := len(f.walkBank(t, "/api/v1/bank-accounts?"+q, admin)); n != want {
			t.Errorf("accounts?%s: %d, want %d", q, n, want)
		}
	}
	if _, code, body := f.bankPage(t, "/api/v1/bank-accounts?kind=checking", admin); code != 400 || !strings.Contains(body, "validation_failed") {
		t.Errorf("an unknown kind filter: %d %s", code, body)
	}

	// The outlook shows the effective kind next to the account.
	out := f.do("GET", "/api/v1/outlook", "", admin)
	if out.Code != 200 {
		t.Fatalf("outlook: %d %s", out.Code, out.Body.String())
	}
	var ol struct {
		Accounts []struct {
			ID   string `json:"id"`
			Kind string `json:"kind"`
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
		if a.Kind != want {
			t.Errorf("outlook account %s kind %q, want %q", a.ID, a.Kind, want)
		}
	}
	if !seen {
		t.Error("the corrected account is not in the outlook")
	}

	// Invalid bodies, unknown accounts and missing grants.
	for _, body := range []string{`{}`, `{"kind":"checking"}`, `{"kind":null}`, `{"kind":"savings","extra":1}`} {
		if rec := f.do("PUT", "/api/v1/bank-accounts/"+id+"/kind", body, admin); rec.Code != 400 || !strings.Contains(rec.Body.String(), "validation_failed") {
			t.Errorf("PUT %s: %d %s", body, rec.Code, rec.Body.String())
		}
	}
	if rec := f.do("PUT", "/api/v1/bank-accounts/01JZ0000000000000000000999/kind", `{"kind":"loan"}`, admin); rec.Code != 404 {
		t.Errorf("unknown account: %d", rec.Code)
	}
	if rec := f.do("DELETE", "/api/v1/bank-accounts/01JZ0000000000000000000999/kind", "", admin); rec.Code != 404 {
		t.Errorf("reset of an unknown account: %d", rec.Code)
	}
	for _, hdr := range []map[string]string{reader, readToken} {
		if rec := f.do("PUT", "/api/v1/bank-accounts/"+id+"/kind", `{"kind":"loan"}`, hdr); rec.Code != 403 {
			t.Errorf("PUT without connections:write: %d", rec.Code)
		}
		if rec := f.do("DELETE", "/api/v1/bank-accounts/"+id+"/kind", "", hdr); rec.Code != 403 {
			t.Errorf("DELETE without connections:write: %d", rec.Code)
		}
	}
	if a := get(id); a.Kind != "savings" {
		t.Errorf("a refused write changed the kind: %+v", a)
	}

	// Reset hands the kind back to the bank's, and is idempotent.
	for i := 0; i < 2; i++ {
		rec := f.do("DELETE", "/api/v1/bank-accounts/"+id+"/kind", "", admin)
		var a account
		if rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &a) != nil || a.Kind != "other" || a.KindSource != "provider" {
			t.Errorf("reset %d: %d %s", i, rec.Code, rec.Body.String())
		}
	}
}
