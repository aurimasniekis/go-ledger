package main

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/config"
	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/redact"
	"github.com/aurimasniekis/go-ledger/internal/store"
)

// merge returns the union of header maps (later ones win).
func merge(hs ...map[string]string) map[string]string {
	out := map[string]string{}
	for _, h := range hs {
		for k, v := range h {
			out[k] = v
		}
	}
	return out
}

func ifMatch(v string) map[string]string { return map[string]string{"If-Match": `"` + v + `"`} }

func errCodeOf(body []byte) string {
	var e struct {
		Code string `json:"code"`
	}
	_ = json.Unmarshal(body, &e)
	return e.Code
}

// The sensitive-write gate of ADR-0066 point 19, end to end with real
// sessions and real tokens: a sensitive member needs recent authentication
// from a session and the root token of the root account from a token, never
// MCP; an ordinary member of the same group does not; a DELETE that resets a
// stored sensitive member is sensitive, one that resets only ordinary
// members is not.
func TestSettingsSensitiveWriteGate(t *testing.T) {
	e := newSignInEnvWith(t, nil, func(e *signInEnv, _ config.Auth) {
		e.parts.settings, _ = newSettingsRig(t, e.db, e.al, nil)
	})
	alice, _ := e.signIn("alice")
	rootTok := e.createToken(alice, `{"name":"terraform","root":true}`)
	narrow := e.createToken(alice, `{"name":"ci","grants":["settings:write","integrations:write"]}`)
	patch := func(group, body, version string, b *browser, hdr map[string]string) (int, string) {
		w := e.req("PATCH", "/api/v1/settings/"+group, body, b, merge(hdr, ifMatch(version)))
		return w.Code, w.Body.String()
	}
	del := func(group, version string, b *browser, hdr map[string]string) (int, string) {
		w := e.req("DELETE", "/api/v1/settings/"+group, "", b, merge(hdr, ifMatch(version)))
		return w.Code, w.Body.String()
	}
	// A fresh session writes a sensitive member.
	if code, body := patch("auth", `{"password.min_length":14}`, "1", alice, nil); code != 200 {
		t.Fatalf("recent session: %d %s", code, body)
	}
	// An ordinary token: 403 root_token_required for sensitive members,
	// ordinary members of a mixed group still work.
	tok := bearer(narrow.Secret)
	for _, c := range []struct{ group, body string }{
		{"auth", `{"password.min_length":15}`},
		{"banking", `{"redirect_url":"https://ledger.example.com/api/v1/bank/callback","stale_after":"72h"}`},
		{"rates", `{"base_url":"https://rates.example.com"}`},
		{"oidc", `{"client_secret":"` + settingsSecret + `"}`},
		{"alerts", `{"channels":[]}`},
	} {
		version := "1"
		if c.group == "auth" {
			version = "2"
		}
		code, body := patch(c.group, c.body, version, nil, tok)
		if code != 403 || errCodeOf([]byte(body)) != "root_token_required" || strings.Contains(body, settingsSecret) {
			t.Errorf("ordinary token %s: %d %s", c.group, code, body)
		}
	}
	if code, body := patch("banking", `{"stale_after":"72h"}`, "1", nil, tok); code != 200 {
		t.Errorf("ordinary member by an ordinary token: %d %s", code, body)
	}
	// The root token writes sensitive members, but never through MCP.
	if code, body := patch("banking", `{"redirect_url":"https://ledger.example.com/connections/callback"}`, "2", nil, merge(bearer(rootTok.Secret), map[string]string{"X-Ledger-MCP-Tool": "update_settings"})); code != 403 || errCodeOf([]byte(body)) != "forbidden" || !strings.Contains(body, "MCP") {
		t.Errorf("root token through MCP: %d %s", code, body)
	}
	if code, body := patch("banking", `{"redirect_url":"https://ledger.example.com/connections/callback"}`, "2", nil, bearer(rootTok.Secret)); code != 200 {
		t.Fatalf("root token: %d %s", code, body)
	}
	// A DELETE that resets the stored redirect_url is sensitive ...
	if code, body := del("banking", "3", nil, tok); code != 403 || errCodeOf([]byte(body)) != "root_token_required" {
		t.Errorf("ordinary token resetting a sensitive member: %d %s", code, body)
	}
	// ... and one that resets only ordinary members is not.
	if code, body := patch("banking", `{"redirect_url":null}`, "3", nil, bearer(rootTok.Secret)); code != 200 {
		t.Fatalf("root token clearing redirect_url: %d %s", code, body)
	}
	if code, body := del("banking", "4", nil, tok); code != 200 || !strings.Contains(body, `"version":5`) {
		t.Errorf("ordinary reset by an ordinary token: %d %s", code, body)
	}
	// A session whose re-authentication window has passed: 403
	// reauthentication_required for sensitive writes and resets, fine for
	// ordinary ones; re-authenticating opens the gate again.
	e.clock.advance(11 * time.Minute)
	if code, body := patch("auth", `{"password.min_length":16}`, "2", alice, nil); code != 403 || errCodeOf([]byte(body)) != "reauthentication_required" {
		t.Errorf("stale session: %d %s", code, body)
	}
	if code, body := del("auth", "2", alice, nil); code != 403 || errCodeOf([]byte(body)) != "reauthentication_required" {
		t.Errorf("stale session reset: %d %s", code, body)
	}
	if code, body := patch("mcp", `{"burst":4}`, "1", alice, nil); code != 200 {
		t.Errorf("stale session, ordinary group: %d %s", code, body)
	}
	if w := e.req("POST", "/api/v1/auth/reauthenticate", `{"password":"`+testPassword+`"}`, alice, nil); w.Code != 200 {
		t.Fatalf("reauthenticate: %d %s", w.Code, w.Body.String())
	}
	if code, body := del("auth", "2", alice, nil); code != 200 {
		t.Errorf("re-authenticated reset: %d %s", code, body)
	}
	// Nothing a refused request named was stored or audited.
	for _, r := range e.auditActions(audit.SettingsUpdated) {
		if r.Actor.TokenID == narrow.Token.ID && r.Details["group"] != "banking" {
			t.Errorf("a refused write was audited: %+v", r)
		}
	}
	if n := len(e.auditActions(audit.IntegrationSecretSet)); n != 0 {
		t.Errorf("a refused secret write was audited %d times", n)
	}
}

// Review finding F1: the integrations groups need their own grant only. An
// integrations-only token reads pulse and reaches its write path (where the
// sensitive-write gate applies) but not auth; a settings-only token cannot
// read pulse; the list shows each caller only what it can read.
func TestSettingsIntegrationsGroupsNeedTheirOwnGrantOnly(t *testing.T) {
	f := newAPIFixture(t)
	tok := func(grants string) map[string]string {
		return map[string]string{"X-Test-User": f.ids["alice"], "X-Test-Token-Grants": grants}
	}
	ir, iw, sr := tok("integrations:read"), tok("integrations:write"), tok("settings:read")
	if code, _, raw := f.settingsCall("GET", "/api/v1/settings/pulse", "", "", ir); code != 200 {
		t.Errorf("integrations:read GET pulse: %d %s", code, raw)
	}
	if code, body, _ := f.settingsCall("GET", "/api/v1/settings/auth", "", "", ir); code != 403 || !strings.Contains(body["message"].(string), "settings:read") {
		t.Errorf("integrations:read GET auth: %d %v", code, body)
	}
	if code, _, _ := f.settingsCall("GET", "/api/v1/settings/deployment", "", "", ir); code != 403 {
		t.Errorf("integrations:read GET deployment: %d", code)
	}
	_, list, _ := f.settingsCall("GET", "/api/v1/settings", "", "", ir)
	var groups []string
	for _, it := range list["items"].([]any) {
		groups = append(groups, it.(map[string]any)["group"].(string))
	}
	if strings.Join(groups, ",") != "merchant_enrichment,pulse,assistant,logos" {
		t.Errorf("integrations:read list: %v", groups)
	}
	// The write path: an empty patch passes the grant check; a sensitive
	// member then needs the root token; auth is not reachable at all.
	if code, _, raw := f.settingsCall("PATCH", "/api/v1/settings/pulse", "{}", "1", iw); code != 200 {
		t.Errorf("integrations:write empty PATCH pulse: %d %s", code, raw)
	}
	if code, body, _ := f.settingsCall("PATCH", "/api/v1/settings/pulse", `{"enabled":false}`, "1", iw); code != 403 || body["code"] != "root_token_required" {
		t.Errorf("integrations:write PATCH pulse: %d %v", code, body)
	}
	if code, body, _ := f.settingsCall("PATCH", "/api/v1/settings/auth", "{}", "1", iw); code != 403 || body["code"] != "forbidden" {
		t.Errorf("integrations:write PATCH auth: %d %v", code, body)
	}
	if code, body, _ := f.settingsCall("DELETE", "/api/v1/settings/logging", "", "1", iw); code != 403 || body["code"] != "forbidden" {
		t.Errorf("integrations:write DELETE logging: %d %v", code, body)
	}
	// The root token (owner's grants) writes pulse.
	root := map[string]string{"X-Test-User": f.ids["alice"], "X-Test-Root-Token": "1"}
	if code, got, raw := f.settingsCall("PATCH", "/api/v1/settings/pulse", `{"enabled":false}`, "1", root); code != 200 || got["version"] != float64(2) {
		t.Errorf("root token PATCH pulse: %d %s", code, raw)
	}
	// A settings-only token never sees pulse.
	if code, body, _ := f.settingsCall("GET", "/api/v1/settings/pulse", "", "", sr); code != 403 || !strings.Contains(body["message"].(string), "integrations:read") {
		t.Errorf("settings:read GET pulse: %d %v", code, body)
	}
	_, list, _ = f.settingsCall("GET", "/api/v1/settings", "", "", sr)
	for _, it := range list["items"].([]any) {
		if g := it.(map[string]any)["group"]; g == "pulse" || g == "merchant_enrichment" || g == "assistant" {
			t.Errorf("settings:read list shows %v", g)
		}
	}
	// A token with neither grant does not reach the routes.
	if code, _, _ := f.settingsCall("GET", "/api/v1/settings", "", "", tok("rates:read")); code != 403 {
		t.Errorf("rates:read GET list: %d", code)
	}
}

// Review finding F2: a secret pinned by its environment variable or its
// *_file key appears in pinned (the group view and the list's flag) and a
// write to it is 409 setting_pinned.
func TestSettingsPinnedSecrets(t *testing.T) {
	file := filepath.Join(t.TempDir(), "oidc-secret")
	if err := os.WriteFile(file, []byte(settingsSecret+"-file\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct {
		name, layer string
		env         map[string]string
	}{
		{"environment", "environment", map[string]string{"LEDGER_AUTH_OIDC_CLIENT_SECRET": settingsSecret}},
		{"secret file", "file", map[string]string{"LEDGER_AUTH_OIDC_CLIENT_SECRET_FILE": file}},
	} {
		f := newAPIFixtureEnv(t, calendarUTC(), c.env)
		code, oidc, raw := f.settingsCall("GET", "/api/v1/settings/oidc", "", "", f.admin())
		if code != 200 || !strings.Contains(jsonString(oidc["pinned"]), `"client_secret"`) || oidc["sources"].(map[string]any)["client_secret"] != c.layer ||
			oidc["client_secret_set"] != true || oidc["client_secret_source"] != c.layer || oidc["client_secret_state"] != "ok" || oidc["client_secret_set_at"] != nil {
			t.Errorf("%s: GET oidc: %d %s", c.name, code, raw)
		}
		_, list, _ := f.settingsCall("GET", "/api/v1/settings", "", "", f.admin())
		for _, it := range list["items"].([]any) {
			if m := it.(map[string]any); m["group"] == "oidc" && m["pinned"] != true {
				t.Errorf("%s: list: oidc not pinned: %v", c.name, m)
			}
		}
		for _, body := range []string{`{"client_secret":"` + settingsSecret + `-api"}`, `{"client_secret":null}`} {
			code, got, raw := f.settingsCall("PATCH", "/api/v1/settings/oidc", body, "1", f.admin())
			if code != 409 || got["code"] != "setting_pinned" || got["field"] != "auth.oidc.client_secret" || !strings.Contains(got["message"].(string), "set by "+c.layer) || strings.Contains(raw, settingsSecret) {
				t.Errorf("%s: PATCH %s: %d %s", c.name, body, code, raw)
			}
		}
	}
}

// Sentinel test: a secret written through the API never comes back in a
// response, a log line, an audit entry, an error or the database; the
// database holds only its sealed form, and the redactor knows it.
func TestSettingsSecretNeverLeaks(t *testing.T) {
	f := newAPIFixture(t)
	const secret = "SENTINEL-oidc-client-secret-written-through-the-api-0123"
	var all strings.Builder
	call := func(method, path, body, version string) (int, map[string]any) {
		code, got, raw := f.settingsCall(method, path, body, version, f.admin())
		all.WriteString(raw)
		return code, got
	}
	// Refused writes first: invalid values next to the secret, a wrong type.
	if code, _ := call("PATCH", "/api/v1/settings/oidc", `{"client_secret":"`+secret+`","clock_skew":"soon"}`, "1"); code != 400 {
		t.Errorf("invalid clock_skew: %d", code)
	}
	if code, _ := call("PATCH", "/api/v1/settings/oidc", `{"client_secret":"`+secret+`","enabled":true,"issuer":"`+secret+`"}`, "1"); code != 400 {
		t.Errorf("invalid issuer: %d", code)
	}
	call("PATCH", "/api/v1/settings/oidc", `{"client_secret":["`+secret+`"]}`, "1")
	call("PATCH", "/api/v1/settings/oidc", `{"client_secret":"`+secret+`"}`, "7")
	// Then the write that lands, enabling OIDC with it.
	code, got := call("PATCH", "/api/v1/settings/oidc", `{"enabled":true,"issuer":"https://id.example.com","client_id":"ledger","redirect_url":"https://ledger.example.com/api/v1/auth/oidc/callback","client_secret":"`+secret+`"}`, "1")
	if code != 200 || got["client_secret_set"] != true || got["client_secret_source"] != "api" || got["client_secret_state"] != "ok" || got["client_secret_set_at"] == nil || got["version"] != float64(2) {
		t.Fatalf("write: %d %v", code, got)
	}
	if _, ok := got["client_secret"]; ok {
		t.Fatal("the secret is a member of the representation")
	}
	if !strings.Contains(jsonString(got["sources"]), `"client_secret":"api"`) || strings.Contains(jsonString(got["pinned"]), "client_secret") {
		t.Errorf("sources/pinned: %v %v", got["sources"], got["pinned"])
	}
	call("GET", "/api/v1/settings/oidc", "", "")
	call("GET", "/api/v1/settings", "", "")
	call("GET", "/api/v1/settings/deployment", "", "")
	// Replace, then clear (OIDC off first, since it needs the secret).
	call("PATCH", "/api/v1/settings/oidc", `{"client_secret":"`+secret+`-2"}`, "2")
	if code, got = call("PATCH", "/api/v1/settings/oidc", `{"client_secret":null}`, "3"); code != 400 || got["code"] != "validation_failed" {
		t.Errorf("clearing a needed secret: %d %v", code, got)
	}
	call("PATCH", "/api/v1/settings/oidc", `{"enabled":false}`, "3")
	if code, got = call("PATCH", "/api/v1/settings/oidc", `{"client_secret":null}`, "4"); code != 200 || got["client_secret_set"] != false || got["client_secret_source"] != nil {
		t.Errorf("clear: %d %v", code, got)
	}
	// The redactor masks it in anything logged later.
	if f.redactor.Text("x "+secret+" y") != "x "+redact.Mask+" y" {
		t.Error("the stored secret is not registered with the redactor")
	}
	// Audit: names only, in order.
	var actions []string
	for _, l := range auditLines(t, f.log.String()) {
		if l["target_id"] == "oidc" {
			actions = append(actions, l["action"].(string))
		}
	}
	want := "settings.updated integration_secret.set integration_secret.set settings.updated integration_secret.cleared"
	if strings.Join(actions, " ") != want {
		t.Errorf("audit actions: %v", actions)
	}
	recs, err := store.NewAuditLog(f.db).List(context.Background(), audit.Filter{Limit: 500})
	if err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(recs)
	all.Write(b)
	all.WriteString(f.log.String())
	all.WriteString(dumpDatabase(t, f.db))
	if strings.Contains(all.String(), secret) {
		i := strings.Index(all.String(), secret)
		t.Fatalf("the secret leaked: ...%s...", all.String()[max(0, i-80):min(all.Len(), i+80)])
	}
}

// An unreadable stored secret (the KEK changed) is visible, refuses the
// writes that need it with 409 secret_unreadable, and is repaired by writing
// it again.
func TestSettingsUnreadableSecretOverTheAPI(t *testing.T) {
	ctx := context.Background()
	e := newSignInEnvWith(t, nil, func(e *signInEnv, _ config.Auth) {
		first, _ := newSettingsRig(t, e.db, e.al, map[string]string{"LEDGER_KEK_VALUE": "first-" + settingsSecret})
		_, err := first.Update(ctx, audit.System, "oidc", 1, map[string]json.RawMessage{
			"enabled": json.RawMessage("true"), "issuer": json.RawMessage(`"https://id.example.com"`), "client_id": json.RawMessage(`"ledger"`),
			"redirect_url": json.RawMessage(`"https://ledger.example.com/api/v1/auth/oidc/callback"`), "client_secret": json.RawMessage(`"` + settingsSecret + `"`)})
		if err != nil {
			t.Fatal(err)
		}
		e.parts.settings, _ = newSettingsRig(t, e.db, e.al, map[string]string{"LEDGER_KEK_VALUE": "second-" + settingsSecret})
	})
	alice, _ := e.signIn("alice")
	w := e.req("GET", "/api/v1/settings/oidc", "", alice, nil)
	var g map[string]any
	_ = json.Unmarshal(w.Body.Bytes(), &g)
	as, _ := g["apply_state"].(map[string]any)
	if w.Code != 200 || g["client_secret_set"] != true || g["client_secret_state"] != "unreadable" || g["client_secret_source"] != "api" ||
		as["state"] != "failed" || as["code"] != "secret_unreadable" {
		t.Fatalf("GET oidc: %d %s", w.Code, w.Body.String())
	}
	w = e.req("PATCH", "/api/v1/settings/oidc", `{"name":"Company SSO"}`, alice, ifMatch("2"))
	if w.Code != 409 || errCodeOf(w.Body.Bytes()) != "secret_unreadable" || strings.Contains(w.Body.String(), settingsSecret) {
		t.Fatalf("write needing the secret: %d %s", w.Code, w.Body.String())
	}
	w = e.req("PATCH", "/api/v1/settings/oidc", `{"client_secret":"`+settingsSecret+`-new"}`, alice, ifMatch("2"))
	_ = json.Unmarshal(w.Body.Bytes(), &g)
	if w.Code != 200 || g["client_secret_state"] != "ok" {
		t.Fatalf("replace: %d %s", w.Code, w.Body.String())
	}
}

// ledger settings reseal --old-kek-file: refuses while serve runs (instance
// lock), reseals with the old key, is idempotent, refuses the whole run when
// a value opens with neither key (owners and names only), and audits.
func TestSettingsResealCommand(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	path := filepath.Join(dir, "ledger.db")
	oldFile := filepath.Join(dir, "old-kek")
	if err := os.WriteFile(oldFile, []byte("old-"+settingsSecret+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	withDB(t, path, func(db *store.DB) {
		svc, _ := newSettingsRig(t, db, store.NewAuditLog(db), map[string]string{"LEDGER_KEK_VALUE": "old-" + settingsSecret})
		if _, err := svc.Update(ctx, audit.System, "oidc", 1, map[string]json.RawMessage{"client_secret": json.RawMessage(`"` + settingsSecret + `"`)}); err != nil {
			t.Fatal(err)
		}
	})
	env := func(kek string) opsEnv {
		return opsEnv{Options: config.Options{
			LookupEnv: func(k string) (string, bool) {
				switch k {
				case "LEDGER_DATABASE_PATH":
					return path, true
				case "LEDGER_KEK_VALUE":
					return kek, true
				}
				return "", false
			},
			Environ: func() []string { return nil },
		}}
	}
	newEnv := env("new-" + settingsSecret)
	var out, errb bytes.Buffer
	run := func(e opsEnv, args ...string) int {
		out.Reset()
		errb.Reset()
		return runSettings(args, &out, &errb, e, mgmtEnv{})
	}
	if code := run(newEnv, "reseal"); code != 2 {
		t.Errorf("without --old-kek-file: %d", code)
	}
	if code := run(newEnv, "reseal", "--old-kek-file", filepath.Join(dir, "missing")); code != 1 || strings.Contains(errb.String(), settingsSecret) {
		t.Errorf("missing old key file: %d %s", code, errb.String())
	}
	// The instance lock refuses while the database is in use.
	lock, err := store.LockInstance(path)
	if err != nil {
		t.Fatal(err)
	}
	if code := run(newEnv, "reseal", "--old-kek-file", oldFile); code != 1 || !strings.Contains(errb.String(), "stop it first") {
		t.Errorf("while locked: %d %s", code, errb.String())
	}
	_ = lock.Close()
	if code := run(newEnv, "reseal", "--old-kek-file", oldFile); code != 0 || !strings.Contains(out.String(), "resealed 1 integration secret(s); 0 already used the configured key") {
		t.Fatalf("reseal: %d %s %s", code, out.String(), errb.String())
	}
	if code := run(newEnv, "reseal", "--old-kek-file", oldFile); code != 0 || !strings.Contains(out.String(), "resealed 0 integration secret(s); 1 already used") {
		t.Errorf("second run: %d %s", code, out.String())
	}
	// Opened with the new key by the service, at the same version.
	withDB(t, path, func(db *store.DB) {
		svc, _ := newSettingsRig(t, db, store.NewAuditLog(db), map[string]string{"LEDGER_KEK_VALUE": "new-" + settingsSecret})
		snap := svc.Snapshot()
		if v, err := snap.Secret("auth.oidc.client_secret"); err != nil || v != settingsSecret || snap.Group("oidc").Version != 2 {
			t.Errorf("after reseal: %v version %d", err, snap.Group("oidc").Version)
		}
		var n int
		var details string
		err := db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
			return tx.QueryRowContext(ctx, "SELECT count(*), coalesce(max(details), '') FROM audit_log WHERE action = 'integration_secret.resealed'").Scan(&n, &details)
		})
		if err != nil || n != 1 || details != `{"count":"1"}` {
			t.Errorf("reseal audit: %d %q %v", n, details, err)
		}
	})
	// A configured key that opens nothing: refused whole, owners and names only.
	if code := run(env("third-"+settingsSecret), "reseal", "--old-kek-file", oldFile); code != 1 ||
		!strings.Contains(errb.String(), "setting_group|oidc|client_secret") || strings.Contains(errb.String()+out.String(), settingsSecret) {
		t.Errorf("unopenable: %d %s", code, errb.String())
	}
}
