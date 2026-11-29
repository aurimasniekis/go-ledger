package main

import (
	"context"
	"database/sql"
	"strings"
	"testing"
)

// TestDecisionConsentsAPI drives /decision-consents as ledger serve wires it
// (task S9, ADR-0066 point 8): real stores, real audit log, the sensitive-write
// gate for sessions and tokens, and no model, bank or network.
func TestDecisionConsentsAPI(t *testing.T) {
	f := newAPIFixture(t)
	admin := bankCall{t: t, f: f, hdr: f.signIn(t, "alice")}
	reader := bankCall{t: t, f: f, hdr: f.signIn(t, "bob")}
	tok := func(grants string) bankCall {
		return bankCall{t: t, f: f, hdr: map[string]string{"X-Test-User": f.ids["alice"], "X-Test-Token-Grants": grants}}
	}
	const sentinel = "SENTINEL-consent-terms-text"
	grant := `{"provider":"openrouter","purpose":"categorisation","terms":"` + sentinel + `","fields":["description","merchant_name"],"attestations":["zdr_only"]}`

	// Reading is administrator-only; a token needs integrations:read.
	if code, _, _ := reader.do("GET", "/api/v1/decision-consents", ""); code != 403 {
		t.Errorf("read-only role listing: %d", code)
	}
	if code, _, _ := tok("decisions:read").do("GET", "/api/v1/decision-consents", ""); code != 403 {
		t.Errorf("a decisions:read token listing consents: %d", code)
	}
	if code, m, _ := admin.do("GET", "/api/v1/decision-consents", ""); code != 200 || len(m["items"].([]any)) != 0 {
		t.Fatalf("empty list: %d %v", code, m)
	}

	// Granting: not by a read-only role, not by an ordinary token (the root
	// token only), and nothing is recorded by a refusal.
	if code, _, _ := reader.do("POST", "/api/v1/decision-consents", grant); code != 403 {
		t.Errorf("read-only role granting: %d", code)
	}
	code, m, _ := tok("integrations:write").do("POST", "/api/v1/decision-consents", grant)
	if code != 403 || m["code"] != "root_token_required" {
		t.Errorf("ordinary token granting: %d %v", code, m)
	}
	if code, m, _ := tok("integrations:read").do("POST", "/api/v1/decision-consents", grant); code != 403 {
		t.Errorf("read token granting: %d %v", code, m)
	}
	if code, m, _ := admin.do("POST", "/api/v1/decision-consents", `{"provider":"openai","purpose":"alerts","terms":"t","fields":["iban"]}`); code != 400 || m["code"] != "validation_failed" {
		t.Errorf("an excluded field: %d %v", code, m)
	}
	if code, m, _ := admin.do("POST", "/api/v1/decision-consents", `{"provider":"openai","purpose":"alerts","terms":"t","fields":["description"],"attestations":["zdr_only"]}`); code != 400 || m["field"] != "attestations" {
		t.Errorf("an attestation the provider does not define: %d %v", code, m)
	}
	if n := consentRows(t, f); n != 0 {
		t.Fatalf("%d consents after refused grants", n)
	}

	code, m, hdr := admin.do("POST", "/api/v1/decision-consents", grant)
	if code != 201 || m["state"] != "active" || m["provider"] != "openrouter" || m["purpose"] != "categorisation" || m["version"] != float64(1) ||
		hdr.Get("ETag") != `"1"` || hdr.Get("Location") != "/api/v1/decision-consents/"+m["id"].(string) {
		t.Fatalf("grant: %d %v %v", code, m, hdr)
	}
	id := m["id"].(string)
	by := asMap(t, m["granted_by"])
	if by["kind"] != "user" || by["user_id"] != f.ids["alice"] {
		t.Errorf("granted_by %v", by)
	}
	if a := m["attestations"].([]any); len(a) != 1 || a[0] != "zdr_only" {
		t.Errorf("attestations %v", m["attestations"])
	}
	if code, m, _ := admin.do("POST", "/api/v1/decision-consents", grant); code != 409 || m["code"] != "consent_exists" {
		t.Errorf("second grant: %d %v", code, m)
	}

	// Read it back: list, filters, get; an integrations:read token may read.
	if code, m, _ := tok("integrations:read").do("GET", "/api/v1/decision-consents?provider=openrouter&state=active", ""); code != 200 || len(m["items"].([]any)) != 1 {
		t.Errorf("filtered list by token: %d %v", code, m)
	}
	if code, m, _ := admin.do("GET", "/api/v1/decision-consents?state=revoked", ""); code != 200 || len(m["items"].([]any)) != 0 {
		t.Errorf("revoked filter: %d %v", code, m)
	}
	if code, m, _ := admin.do("GET", "/api/v1/decision-consents/"+id, ""); code != 200 || m["id"] != id {
		t.Errorf("get: %d %v", code, m)
	}
	if code, _, _ := admin.do("GET", "/api/v1/decision-consents/01JD3Y4C8V9M2Q7W5R6T0XZZZZ", ""); code != 404 {
		t.Errorf("unknown: %d", code)
	}

	// Revoking: the same gate, once.
	if code, m, _ := tok("integrations:write").do("POST", "/api/v1/decision-consents/"+id+"/revoke", ""); code != 403 || m["code"] != "root_token_required" {
		t.Errorf("ordinary token revoking: %d %v", code, m)
	}
	if code, _, _ := reader.do("POST", "/api/v1/decision-consents/"+id+"/revoke", ""); code != 403 {
		t.Errorf("read-only role revoking: %d", code)
	}
	code, m, _ = admin.do("POST", "/api/v1/decision-consents/"+id+"/revoke", "")
	if code != 200 || m["state"] != "revoked" || m["version"] != float64(2) || asMap(t, m["revoked_by"])["user_id"] != f.ids["alice"] || m["revoked_at"] == nil {
		t.Fatalf("revoke: %d %v", code, m)
	}
	if code, m, _ := admin.do("POST", "/api/v1/decision-consents/"+id+"/revoke", ""); code != 409 || m["code"] != "consent_revoked" {
		t.Errorf("second revoke: %d %v", code, m)
	}
	if code, _, _ := admin.do("POST", "/api/v1/decision-consents/01JD3Y4C8V9M2Q7W5R6T0XZZZZ/revoke", ""); code != 404 {
		t.Errorf("revoking an unknown consent: %d", code)
	}
	// A new consent is a new record; the history stays.
	if code, _, _ := admin.do("POST", "/api/v1/decision-consents", grant); code != 201 {
		t.Errorf("grant after revoke: %d", code)
	}
	if code, m, _ := admin.do("GET", "/api/v1/decision-consents", ""); code != 200 || len(m["items"].([]any)) != 2 {
		t.Errorf("history: %d %v", code, m)
	}

	// Audit: the person, the names, never the terms text.
	var actions []string
	for _, l := range auditLines(t, f.log.String()) {
		if a, _ := l["action"].(string); strings.HasPrefix(a, "decision_consent.") {
			actions = append(actions, a)
			if l["actor_user_id"] != f.ids["alice"] {
				t.Errorf("%s by %v", a, l["actor_user_id"])
			}
		}
	}
	if got := strings.Join(actions, " "); got != "decision_consent.granted decision_consent.revoked decision_consent.granted" {
		t.Errorf("audit actions: %s", got)
	}
	if strings.Contains(f.log.String(), sentinel) {
		t.Error("the consent terms text reached the log")
	}
	err := f.db.ReadTx(context.Background(), func(ctx context.Context, tx *sql.Tx) error {
		var n int
		if err := tx.QueryRowContext(ctx, "SELECT count(*) FROM audit_log WHERE details LIKE ? OR target_id LIKE ?", "%"+sentinel+"%", "%"+sentinel+"%").Scan(&n); err != nil {
			return err
		}
		if n != 0 {
			t.Errorf("%d audit rows carry the terms text", n)
		}
		var d string
		if err := tx.QueryRowContext(ctx, "SELECT details FROM audit_log WHERE action = 'decision_consent.granted' ORDER BY seq LIMIT 1").Scan(&d); err != nil {
			return err
		}
		for _, want := range []string{`"provider":"openrouter"`, `"purpose":"categorisation"`, `"fields":"description,merchant_name"`, `"attestations":"zdr_only"`} {
			if !strings.Contains(d, want) {
				t.Errorf("audit details %s lack %s", d, want)
			}
		}
		var kind string
		if err := tx.QueryRowContext(ctx, "SELECT DISTINCT granted_by_kind FROM decision_consents").Scan(&kind); err != nil || kind != "user" {
			t.Errorf("granted_by_kind %q %v", kind, err)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

func consentRows(t *testing.T, f *apiFixture) int {
	t.Helper()
	var n int
	if err := f.db.ReadTx(context.Background(), func(ctx context.Context, tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "SELECT count(*) FROM decision_consents").Scan(&n)
	}); err != nil {
		t.Fatal(err)
	}
	return n
}
