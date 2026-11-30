package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"strings"
	"testing"
	"time"
)

// zoneAudit returns "actor_kind user_id token_id target_type target_id details"
// of every settings.reporting_timezone_changed entry of the fixture.
func (f *apiFixture) zoneAudit(t *testing.T) []string {
	t.Helper()
	var out []string
	err := f.db.ReadTx(context.Background(), func(ctx context.Context, tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT actor_kind, coalesce(actor_user_id, ''), coalesce(actor_token_id, ''), target_type, target_id, details FROM audit_log WHERE action = 'settings.reporting_timezone_changed' ORDER BY id")
		if err != nil {
			return err
		}
		defer func() { _ = rows.Close() }()
		for rows.Next() {
			var k, u, tok, tt, ti, d string
			if err := rows.Scan(&k, &u, &tok, &tt, &ti, &d); err != nil {
				return err
			}
			out = append(out, strings.Join([]string{k, u, tok, tt, ti, d}, " "))
		}
		return rows.Err()
	})
	if err != nil {
		t.Fatal(err)
	}
	return out
}

// outlookThrough is the month the outlook counts through by default: the
// current month in the reporting zone in force.
func (f *apiFixture) outlookThrough(t *testing.T) string {
	t.Helper()
	rec := f.do("GET", "/api/v1/outlook", "", f.admin())
	if rec.Code != 200 {
		t.Fatalf("outlook: %d %s", rec.Code, rec.Body.String())
	}
	var o struct {
		Window struct {
			Through string `json:"through"`
		} `json:"window"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &o); err != nil {
		t.Fatal(err)
	}
	return o.Window.Through
}

// The reporting zone changes live through the API (ADR-0066 point 6a): a
// change needs reclassify, names both zones when refused, is audited with the
// person's identity and applies from the next request without a restart. A
// DELETE that removes the API zone is a reclassification too, and brings the
// captured zone back.
func TestReportingZoneChangesLive(t *testing.T) {
	f := newAPIFixture(t) // captured zone UTC
	// 23:30 UTC on 30 November is already 1 December in Kiritimati (UTC+14).
	f.now = time.Date(2026, 11, 30, 23, 30, 0, 0, time.UTC)
	if got := f.outlookThrough(t); got != "2026-11" {
		t.Fatalf("outlook through %s in UTC", got)
	}
	code, g, raw := f.settingsCall("GET", "/api/v1/settings/reporting", "", "", f.admin())
	if code != 200 || g["timezone"] != "UTC" || g["sources"].(map[string]any)["timezone"] != "captured" {
		t.Fatalf("reporting group: %d %s", code, raw)
	}

	code, body, raw := f.settingsCall("PATCH", "/api/v1/settings/reporting", `{"timezone":"Pacific/Kiritimati"}`, "1", f.admin())
	rc, _ := body["reclassification"].(map[string]any)
	if code != 409 || body["code"] != "reclassification_required" || body["field"] != "reporting.timezone" || rc == nil ||
		rc["key"] != "reporting.timezone" || rc["current"] != "UTC" || rc["resulting"] != "Pacific/Kiritimati" {
		t.Fatalf("change without reclassify: %d %s", code, raw)
	}
	if got := f.outlookThrough(t); got != "2026-11" || len(f.zoneAudit(t)) != 0 {
		t.Fatalf("a refused change applied: through %s, audit %v", got, f.zoneAudit(t))
	}

	code, g, raw = f.settingsCall("PATCH", "/api/v1/settings/reporting", `{"timezone":"Pacific/Kiritimati","reclassify":true}`, "1", f.admin())
	if code != 200 || g["timezone"] != "Pacific/Kiritimati" || g["sources"].(map[string]any)["timezone"] != "api" || g["version"] != float64(2) {
		t.Fatalf("reclassified change: %d %s", code, raw)
	}
	if _, echoed := g["reclassify"]; echoed {
		t.Errorf("reclassify is write-only, but the group shows it: %s", raw)
	}
	if as := g["apply_state"].(map[string]any); as["state"] != "applied" {
		t.Errorf("apply_state %v", as)
	}
	// Live: the next request runs in the new zone.
	if got := f.outlookThrough(t); got != "2026-12" {
		t.Fatalf("outlook through %s after the change, want 2026-12", got)
	}
	want := "user " + f.ids["alice"] + "  setting reporting.timezone " + `{"from":"UTC","to":"Pacific/Kiritimati"}`
	if got := f.zoneAudit(t); len(got) != 1 || got[0] != want {
		t.Fatalf("audit %q, want %q", got, want)
	}

	// DELETE while the API zone differs from the captured one.
	code, body, raw = f.settingsCall("DELETE", "/api/v1/settings/reporting", "", "2", f.admin())
	if code != 409 || body["code"] != "reclassification_required" {
		t.Fatalf("reset without reclassify: %d %s", code, raw)
	}
	code, g, raw = f.settingsCall("DELETE", "/api/v1/settings/reporting", `{"reclassify":true}`, "2", f.admin())
	if code != 200 || g["timezone"] != "UTC" || g["sources"].(map[string]any)["timezone"] != "captured" {
		t.Fatalf("reclassified reset: %d %s", code, raw)
	}
	if got := f.outlookThrough(t); got != "2026-11" {
		t.Fatalf("outlook through %s after the reset", got)
	}
	if strings.Contains(f.log.String(), settingsSecret) {
		t.Error("the log carries a secret")
	}
	if got := f.zoneAudit(t); len(got) != 2 || !strings.HasSuffix(got[1], `{"from":"Pacific/Kiritimati","to":"UTC"}`) {
		t.Fatalf("audit after the reset %q", got)
	}
}

// GET /me carries the owner's identity and the live reporting context for any
// principal, including a token with no settings grant: the effective zone
// (never ""), the reporting currency and today in that zone, each following a
// change without a restart.
func TestMeCarriesReportingContext(t *testing.T) {
	f := newAPIFixture(t) // captured zone UTC
	f.now = time.Date(2026, 11, 30, 23, 30, 0, 0, time.UTC)
	me := func(hdr map[string]string) (int, map[string]any, string) {
		rec := f.do("GET", "/api/v1/me", "", hdr)
		var out map[string]any
		_ = json.Unmarshal(rec.Body.Bytes(), &out)
		return rec.Code, out, rec.Body.String()
	}
	// A token holding no grants reads it: it is the owner's identity.
	bare := map[string]string{"X-Test-User": f.ids["alice"], "X-Test-Token-Grants": "commitments:read"}
	code, m, raw := me(bare)
	rep, _ := m["reporting"].(map[string]any)
	if code != 200 || m["username"] != "alice" || m["kind"] != "token" || rep == nil ||
		rep["timezone"] != "UTC" || rep["today"] != "2026-11-30" || rep["currency"] != nil {
		t.Fatalf("me before: %d %s", code, raw)
	}
	// display_name is null when the user has none, a string otherwise.
	if dn, ok := m["display_name"]; !ok {
		t.Fatalf("me has no display_name: %s", raw)
	} else if _, isStr := dn.(string); dn != nil && !isStr {
		t.Fatalf("display_name is neither a string nor null: %s", raw)
	}
	if code, g, raw := f.settingsCall("PATCH", "/api/v1/settings/reporting", `{"timezone":"Pacific/Kiritimati","currency":"USD","reclassify":true}`, "1", f.admin()); code != 200 {
		t.Fatalf("change: %d %v %s", code, g, raw)
	}
	code, m, raw = me(bare)
	rep, _ = m["reporting"].(map[string]any)
	if code != 200 || rep["timezone"] != "Pacific/Kiritimati" || rep["today"] != "2026-12-01" || rep["currency"] != "USD" {
		t.Fatalf("me after: %d %s", code, raw)
	}
	// Clearing the API zone returns the captured zone, not "".
	if code, _, raw := f.settingsCall("DELETE", "/api/v1/settings/reporting", `{"reclassify":true}`, "2", f.admin()); code != 200 {
		t.Fatalf("reset: %d %s", code, raw)
	}
	_, m, raw = me(f.admin())
	rep, _ = m["reporting"].(map[string]any)
	if rep["timezone"] != "UTC" || rep["today"] != "2026-11-30" {
		t.Fatalf("me after reset: %s", raw)
	}
}

// reclassify is a boolean, only for the reporting group, and a token's
// reclassification is audited with the token.
func TestReportingReclassifyRequestMember(t *testing.T) {
	f := newAPIFixture(t)
	for _, c := range []struct{ method, group, body string }{
		{"PATCH", "reporting", `{"timezone":"Asia/Tokyo","reclassify":"yes"}`},
		{"PATCH", "reporting", `{"timezone":"Asia/Tokyo","reclassify":null}`},
		{"PATCH", "mcp", `{"burst":3,"reclassify":true}`},
		{"DELETE", "mcp", `{"reclassify":true}`},
		{"DELETE", "reporting", `{"reclassify":true,"other":1}`},
	} {
		if code, body, raw := f.settingsCall(c.method, "/api/v1/settings/"+c.group, c.body, "1", f.admin()); code != 400 || body["code"] != "validation_failed" {
			t.Errorf("%s %s %s: %d %s", c.method, c.group, c.body, code, raw)
		}
	}
	// A reader cannot reclassify.
	reader := map[string]string{"X-Test-User": f.ids["alice"], "X-Test-Token-Grants": "settings:read"}
	if code, _, raw := f.settingsCall("PATCH", "/api/v1/settings/reporting", `{"timezone":"Asia/Tokyo","reclassify":true}`, "1", reader); code != 403 {
		t.Errorf("settings:read token: %d %s", code, raw)
	}
	writer := map[string]string{"X-Test-User": f.ids["alice"], "X-Test-Token-Grants": "settings:read,settings:write"}
	if code, _, raw := f.settingsCall("PATCH", "/api/v1/settings/reporting", `{"timezone":"Asia/Tokyo","reclassify":true}`, "1", writer); code != 200 {
		t.Fatalf("settings:write token: %d %s", code, raw)
	}
	got := f.zoneAudit(t)
	if len(got) != 1 || !strings.HasPrefix(got[0], "token "+f.ids["alice"]+" 01JD3Y4C8V9M2Q7W5R6T0XZBNT setting reporting.timezone") {
		t.Errorf("token audit %q", got)
	}
	if f.reporting.Zone().Name() != "Asia/Tokyo" {
		t.Errorf("zone in force %s", f.reporting.Zone().Name())
	}
}

// A pinned zone cannot be changed through the API, reclassify or not.
func TestReportingZonePinnedByConfiguration(t *testing.T) {
	f := newAPIFixtureEnv(t, calendarUTC(), map[string]string{"LEDGER_REPORTING_TIMEZONE": "UTC"})
	code, body, raw := f.settingsCall("PATCH", "/api/v1/settings/reporting", `{"timezone":"Asia/Tokyo","reclassify":true}`, "1", f.admin())
	if code != 409 || body["code"] != "setting_pinned" {
		t.Fatalf("pinned zone: %d %s", code, raw)
	}
}

// The reporting currency is live too (ADR-0066 point 16, decision C-S3-currency):
// a change needs no reclassification and reaches the outlook's default
// currency, the rates status and the rate refresh job's next cycle without a
// restart.
func TestReportingCurrencyChangesLive(t *testing.T) {
	f := newAPIFixture(t)
	f.now = time.Date(2026, 11, 21, 9, 0, 0, 0, time.UTC)
	// The rates routes and a refresh job read the live currency, as ledger
	// serve wires them.
	f.rateDeps.Target = f.reporting.Currency
	_, job, err := buildRates(ratesCfg(f.ratesDouble.URL), f.reporting.Currency, f.db, func() time.Time { return f.now }, nil)
	if err != nil {
		t.Fatal(err)
	}
	retargeted := 0
	f.reporting.onCurrencyChange(func() { retargeted++ })

	status := func() map[string]any {
		_, s, _ := f.settingsCall("GET", "/api/v1/rates/status", "", "", f.admin())
		return s
	}
	if s := status(); s["reporting_currency"] != nil || s["refresh_available"] != false || !job.CurrentTarget().IsZero() {
		t.Fatalf("before: status %v, job target %v", s, job.CurrentTarget())
	}
	code, g, raw := f.settingsCall("PATCH", "/api/v1/settings/reporting", `{"currency":"USD"}`, "1", f.admin())
	if code != 200 || g["currency"] != "USD" {
		t.Fatalf("currency change: %d %s", code, raw)
	}
	if s := status(); s["reporting_currency"] != "USD" || s["refresh_available"] != true {
		t.Errorf("rates status after the change: %v", s)
	}
	if job.CurrentTarget().Code() != "USD" || retargeted != 1 {
		t.Errorf("job target %v, retargeted %d times", job.CurrentTarget(), retargeted)
	}
	rec := f.do("GET", "/api/v1/outlook", "", f.admin())
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), `"converted":{`) || !strings.Contains(rec.Body.String(), `"USD"`) {
		t.Errorf("outlook default currency: %d %s", rec.Code, rec.Body.String())
	}
	if len(f.zoneAudit(t)) != 0 {
		t.Error("a currency change was audited as a zone change")
	}
}
