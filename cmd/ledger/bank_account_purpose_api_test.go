package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"strings"
	"testing"
	"time"
)

// TestBankAccountPurposeAPI covers the account purpose (task B8a): the bank's
// code and default purpose are facts, the person's choice is a separate write
// that a refresh never undoes, the filter and the outlook show the effective
// purpose, the per-purpose counting settings, the versions and 409s of both,
// and the permissions: the purpose needs connections:write, the counting
// setting settings:write.
func TestBankAccountPurposeAPI(t *testing.T) {
	f := newAPIFixture(t)
	f.now = time.Date(2026, 11, 21, 12, 0, 0, 0, time.UTC)
	admin := map[string]string{"X-Test-User": f.ids["alice"]}
	reader := map[string]string{"X-Test-User": f.ids["bob"]}
	readToken := map[string]string{"X-Test-User": f.ids["alice"], "X-Test-Token-Grants": "connections:read"}
	connWrite := map[string]string{"X-Test-User": f.ids["alice"], "X-Test-Token-Grants": "connections:write"}
	settingsWrite := map[string]string{"X-Test-User": f.ids["alice"], "X-Test-Token-Grants": "settings:write"}
	ifMatch := func(v string) map[string]string {
		return map[string]string{"X-Test-User": f.ids["alice"], "If-Match": v}
	}
	bank := importFakeBank(t, f)

	type account struct {
		ID                  string  `json:"id"`
		ProviderAccountType *string `json:"provider_account_type"`
		Purpose             string  `json:"purpose"`
		PurposeSource       string  `json:"purpose_source"`
		PurposeVersion      *int64  `json:"purpose_version"`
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

	// The fake provider reports no account type: no code, kind day_to_day
	// (counted, ADR-0093), and the kind is the bank's.
	if a := get(id); a.ProviderAccountType != nil || a.Purpose != "day_to_day" || a.PurposeSource != "provider" {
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
	if set.ID != id || set.Purpose != "savings" || set.PurposeSource != "user" || set.ProviderAccountType != nil || set.PurposeVersion == nil || *set.PurposeVersion != 1 || put.Header().Get("ETag") != `"1"` {
		t.Errorf("after set: %+v etag %q", set, put.Header().Get("ETag"))
	}

	// Replacing needs the version: 428 without, 409 with the current account
	// when stale, 404 for a version when there is no choice; the same purpose
	// again is a no-op that keeps the version.
	if rec := f.do("PUT", "/api/v1/bank-accounts/"+id+"/purpose", `{"purpose":"loan"}`, admin); rec.Code != 428 {
		t.Errorf("replace without a version: %d %s", rec.Code, rec.Body.String())
	}
	if rec := f.do("PUT", "/api/v1/bank-accounts/"+id+"/purpose", `{"purpose":"loan"}`, ifMatch(`"5"`)); rec.Code != 409 || !strings.Contains(rec.Body.String(), "version_conflict") || !strings.Contains(rec.Body.String(), `"purpose":"savings"`) || rec.Header().Get("ETag") != `"1"` && rec.Header().Get("ETag") != "" {
		t.Errorf("stale replace: %d %s", rec.Code, rec.Body.String())
	}
	if rec := f.do("PUT", "/api/v1/bank-accounts/"+id+"/purpose", `{"purpose":"savings","version":1}`, admin); rec.Code != 200 || rec.Header().Get("ETag") != `"1"` {
		t.Errorf("the same purpose again: %d %s etag %q", rec.Code, rec.Body.String(), rec.Header().Get("ETag"))
	}
	if n := countAudit(t, f, "bank_account.purpose_set"); n != 1 {
		t.Errorf("%d audit rows after a set and a no-op, want 1", n)
	}
	if rec := f.do("PUT", "/api/v1/bank-accounts/"+id+"/purpose", `{"purpose":"loan","version":1}`, admin); rec.Code != 200 || get(id).Purpose != "loan" || *get(id).PurposeVersion != 2 {
		t.Errorf("replace with the version: %d %s", rec.Code, rec.Body.String())
	}
	if rec := f.do("PUT", "/api/v1/bank-accounts/"+id+"/purpose", `{"purpose":"savings","version":2}`, admin); rec.Code != 200 {
		t.Errorf("replace back: %d", rec.Code)
	}
	if rec := f.do("PUT", "/api/v1/bank-accounts/"+id+"/purpose", `{"purpose":"savings","version":9}`, ifMatch(`"3"`)); rec.Code != 400 {
		t.Errorf("a body version and If-Match that disagree: %d", rec.Code)
	}

	// A refresh does not undo the person's word.
	bank.now = bank.now.Add(48 * time.Hour)
	bank.refresh(t)
	if a := get(id); a.Purpose != "savings" || a.PurposeSource != "user" {
		t.Errorf("after refresh: %+v", a)
	}

	// The kind filter works on the effective kind and repeats.
	for q, want := range map[string]int{"purpose=savings": 1, "purpose=day_to_day": 2, "purpose=savings&purpose=day_to_day": 3, "purpose=other": 0, "purpose=credit_card": 0} {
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
		want := "day_to_day"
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
	if rec := f.do("DELETE", "/api/v1/bank-accounts/01JZ0000000000000000000999/purpose", "", ifMatch(`"1"`)); rec.Code != 404 {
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
	if rec := f.do("PUT", "/api/v1/bank-account-purposes/savings", `{"counts_toward_balance":true}`, admin); rec.Code != 200 || !strings.Contains(rec.Body.String(), `"counts_toward_balance":true`) || !strings.Contains(rec.Body.String(), `"default":false`) || rec.Header().Get("ETag") != `"1"` {
		t.Errorf("set counting: %d %s", rec.Code, rec.Body.String())
	}
	// The counting setting is versioned the same way: 428, 409 with the
	// current setting, a no-op for the same value, and a DELETE back to the
	// default.
	if rec := f.do("PUT", "/api/v1/bank-account-purposes/savings", `{"counts_toward_balance":false}`, admin); rec.Code != 428 {
		t.Errorf("counting replace without a version: %d", rec.Code)
	}
	if rec := f.do("PUT", "/api/v1/bank-account-purposes/savings", `{"counts_toward_balance":false,"version":4}`, admin); rec.Code != 409 || !strings.Contains(rec.Body.String(), `"counts_toward_balance":true`) {
		t.Errorf("counting stale replace: %d %s", rec.Code, rec.Body.String())
	}
	if rec := f.do("PUT", "/api/v1/bank-account-purposes/investment", `{"counts_toward_balance":true,"version":1}`, admin); rec.Code != 404 {
		t.Errorf("counting version without a setting: %d", rec.Code)
	}
	if rec := f.do("PUT", "/api/v1/bank-account-purposes/savings", `{"counts_toward_balance":true,"version":1}`, admin); rec.Code != 200 || countAudit(t, f, "account_purpose.counting_set") != 1 {
		t.Errorf("the same value again: %d, %d audit rows", rec.Code, countAudit(t, f, "account_purpose.counting_set"))
	}
	if rec := f.do("DELETE", "/api/v1/bank-account-purposes/savings", "", admin); rec.Code != 428 {
		t.Errorf("counting reset without a version: %d", rec.Code)
	}
	if rec := f.do("DELETE", "/api/v1/bank-account-purposes/savings", "", ifMatch(`"9"`)); rec.Code != 409 {
		t.Errorf("counting stale reset: %d", rec.Code)
	}
	if rec := f.do("DELETE", "/api/v1/bank-account-purposes/savings", "", ifMatch(`"1"`)); rec.Code != 200 || !strings.Contains(rec.Body.String(), `"default":true`) || !strings.Contains(rec.Body.String(), `"counts_toward_balance":false`) || countAudit(t, f, "account_purpose.counting_reset") != 1 {
		t.Errorf("counting reset: %d %s", rec.Code, rec.Body.String())
	}
	if rec := f.do("DELETE", "/api/v1/bank-account-purposes/savings", "", ifMatch(`"1"`)); rec.Code != 404 {
		t.Errorf("counting reset of a default: %d", rec.Code)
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
	// The counting setting needs settings:write, not connections:write; the
	// account's purpose the other way round.
	for _, hdr := range []map[string]string{readToken, connWrite} {
		if rec := f.do("PUT", "/api/v1/bank-account-purposes/savings", `{"counts_toward_balance":false}`, hdr); rec.Code != 403 {
			t.Errorf("counting write without settings:write: %d", rec.Code)
		}
		if rec := f.do("DELETE", "/api/v1/bank-account-purposes/savings", "", hdr); rec.Code != 403 {
			t.Errorf("counting reset without settings:write: %d", rec.Code)
		}
	}
	if rec := f.do("PUT", "/api/v1/bank-accounts/"+id+"/purpose", `{"purpose":"loan","version":1}`, settingsWrite); rec.Code != 403 {
		t.Errorf("purpose write with only settings:write: %d", rec.Code)
	}
	if rec := f.do("PUT", "/api/v1/bank-account-purposes/savings", `{"counts_toward_balance":true}`, settingsWrite); rec.Code != 200 {
		t.Errorf("counting write with settings:write: %d", rec.Code)
	}
	if rec := f.do("PUT", "/api/v1/bank-accounts/"+id+"/purpose", `{"purpose":"loan","version":1}`, connWrite); rec.Code != 409 {
		t.Errorf("purpose write with connections:write (stale version): %d", rec.Code)
	}
	if rec := f.do("GET", "/api/v1/bank-accounts/"+id+"/purpose", "", admin); rec.Code != 200 || !strings.Contains(rec.Body.String(), `"purpose_source":"user"`) || !strings.Contains(rec.Body.String(), `"default_purpose":"day_to_day"`) {
		t.Errorf("get purpose: %d %s", rec.Code, rec.Body.String())
	}

	// Reset falls back to the bank's and needs the version; a second reset
	// finds no choice.
	if rec := f.do("DELETE", "/api/v1/bank-accounts/"+id+"/purpose", "", admin); rec.Code != 428 {
		t.Errorf("reset without a version: %d", rec.Code)
	}
	if rec := f.do("DELETE", "/api/v1/bank-accounts/"+id+"/purpose", "", ifMatch(`"1"`)); rec.Code != 409 {
		t.Errorf("stale reset: %d", rec.Code)
	}
	rec := f.do("DELETE", "/api/v1/bank-accounts/"+id+"/purpose", "", ifMatch(`"3"`))
	var a account
	if rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &a) != nil || a.Purpose != "day_to_day" || a.PurposeSource != "provider" || a.PurposeVersion != nil {
		t.Errorf("reset: %d %s", rec.Code, rec.Body.String())
	}
	if rec := f.do("DELETE", "/api/v1/bank-accounts/"+id+"/purpose", "", ifMatch(`"3"`)); rec.Code != 404 {
		t.Errorf("reset without a choice: %d", rec.Code)
	}

	// An account whose bank type has never been read (as after migration 0041,
	// before its next refresh) is not_read with the default day_to_day, so it
	// keeps counting; the next successful import reads the type.
	if err := f.db.WriteTx(context.Background(), func(ctx context.Context, tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "UPDATE bank_accounts SET provider_account_type = NULL, default_purpose = NULL")
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if a := get(id); a.Purpose != "day_to_day" || a.PurposeSource != "not_read" || a.ProviderAccountType != nil {
		t.Errorf("not read yet: %+v", a)
	}
	if n := len(f.walkBank(t, "/api/v1/bank-accounts?purpose=day_to_day", admin)); n != 3 {
		t.Errorf("%d not-read accounts count as day_to_day, want 3", n)
	}
	bank.now = bank.now.Add(48 * time.Hour)
	bank.refresh(t)
	if a := get(id); a.Purpose != "day_to_day" || a.PurposeSource != "provider" {
		t.Errorf("after the next import: %+v", a)
	}
}

// countAudit is the number of audit rows with an action.
func countAudit(t *testing.T, f *apiFixture, action string) int {
	t.Helper()
	var n int
	err := f.db.ReadTx(context.Background(), func(ctx context.Context, tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "SELECT count(*) FROM audit_log WHERE action = ?", action).Scan(&n)
	})
	if err != nil {
		t.Fatal(err)
	}
	return n
}

// TestBankAccountPurposeSetAtAPI covers purpose_set_at on the account (and on
// the connection's account card) and set_at on GET /purpose: null without a
// choice, the write's instant in UTC after one, unchanged by the same purpose
// again or by a refresh, moved by a new choice and null again after a reset.
// The Accounts UI reads it for "You set … on <date>" without audit:read.
func TestBankAccountPurposeSetAtAPI(t *testing.T) {
	f := newAPIFixture(t)
	f.now = time.Date(2026, 11, 21, 12, 0, 0, 0, time.UTC)
	admin := map[string]string{"X-Test-User": f.ids["alice"]}
	readToken := map[string]string{"X-Test-User": f.ids["alice"], "X-Test-Token-Grants": "connections:read"}
	bank := importFakeBank(t, f)
	id := ids(t, f.walkBank(t, "/api/v1/bank-accounts", admin))[0]

	type account struct {
		ID             string  `json:"id"`
		Purpose        string  `json:"purpose"`
		PurposeVersion *int64  `json:"purpose_version"`
		PurposeSetAt   *string `json:"purpose_set_at"`
	}
	decode := func(what string, code int, body []byte) map[string]json.RawMessage {
		t.Helper()
		var m map[string]json.RawMessage
		if code != 200 || json.Unmarshal(body, &m) != nil {
			t.Fatalf("%s: %d %s", what, code, body)
		}
		return m
	}
	// setAt reads the date from the account, the connection's card of it and
	// GET /purpose, and fails unless all three agree.
	setAt := func(hdr map[string]string) string {
		t.Helper()
		rec := f.do("GET", "/api/v1/bank-accounts/"+id, "", hdr)
		m := decode("account", rec.Code, rec.Body.Bytes())
		fromAccount := string(m["purpose_set_at"])
		conn := strings.Trim(string(m["connection_id"]), `"`)
		rec = f.do("GET", "/api/v1/bank-connections/"+conn, "", hdr)
		var card struct {
			Accounts []map[string]json.RawMessage `json:"accounts"`
		}
		if rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &card) != nil {
			t.Fatalf("connection: %d %s", rec.Code, rec.Body.String())
		}
		fromCard := "missing"
		for _, a := range card.Accounts {
			if strings.Trim(string(a["id"]), `"`) == id {
				fromCard = string(a["purpose_set_at"])
			}
		}
		rec = f.do("GET", "/api/v1/bank-accounts/"+id+"/purpose", "", hdr)
		fromPurpose := string(decode("purpose", rec.Code, rec.Body.Bytes())["set_at"])
		if fromAccount != fromCard || fromAccount != fromPurpose {
			t.Fatalf("set dates disagree: account %s, connection card %s, purpose %s", fromAccount, fromCard, fromPurpose)
		}
		return fromAccount
	}

	if got := setAt(admin); got != "null" {
		t.Fatalf("before a choice: %s, want null", got)
	}

	// The write's instant, in UTC, whatever zone the clock is in.
	f.now = time.Date(2026, 11, 2, 20, 20, 0, 0, time.FixedZone("UTC+2", 2*60*60))
	put := f.do("PUT", "/api/v1/bank-accounts/"+id+"/purpose", `{"purpose":"savings"}`, admin)
	var set account
	if put.Code != 200 || json.Unmarshal(put.Body.Bytes(), &set) != nil || set.PurposeSetAt == nil || *set.PurposeSetAt != "2026-11-02T18:20:00Z" {
		t.Fatalf("set: %d %s", put.Code, put.Body.String())
	}
	// Read with connections:read only: no audit:read needed.
	if got := setAt(readToken); got != `"2026-11-02T18:20:00Z"` {
		t.Errorf("after a set: %s", got)
	}

	// The same purpose again changes nothing, the date included.
	f.now = time.Date(2026, 11, 5, 9, 0, 0, 0, time.UTC)
	if rec := f.do("PUT", "/api/v1/bank-accounts/"+id+"/purpose", `{"purpose":"savings","version":1}`, admin); rec.Code != 200 {
		t.Fatalf("the same purpose: %d %s", rec.Code, rec.Body.String())
	}
	if got := setAt(admin); got != `"2026-11-02T18:20:00Z"` {
		t.Errorf("the same purpose again moved the date: %s", got)
	}

	// A new choice has its own date, and a refresh keeps it.
	if rec := f.do("PUT", "/api/v1/bank-accounts/"+id+"/purpose", `{"purpose":"emergency_fund","version":1}`, admin); rec.Code != 200 {
		t.Fatalf("replace: %d %s", rec.Code, rec.Body.String())
	}
	bank.now = bank.now.Add(48 * time.Hour)
	bank.refresh(t)
	if got := setAt(admin); got != `"2026-11-05T09:00:00Z"` {
		t.Errorf("after a new choice and a refresh: %s", got)
	}

	// A reset removes the choice and its date.
	rec := f.do("DELETE", "/api/v1/bank-accounts/"+id+"/purpose", "", map[string]string{"X-Test-User": f.ids["alice"], "If-Match": `"2"`})
	var reset account
	if rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &reset) != nil || reset.PurposeSetAt != nil || reset.PurposeVersion != nil {
		t.Fatalf("reset: %d %s", rec.Code, rec.Body.String())
	}
	if got := setAt(admin); got != "null" {
		t.Errorf("after a reset: %s, want null", got)
	}
}
