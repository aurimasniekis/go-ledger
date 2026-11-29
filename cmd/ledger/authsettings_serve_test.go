package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"path/filepath"
	"strings"
	"testing"

	"github.com/aurimasniekis/go-ledger/internal/config"
	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/httpapi"
	"github.com/aurimasniekis/go-ledger/internal/oidc/oidctest"
	"github.com/aurimasniekis/go-ledger/internal/settings"
	"github.com/aurimasniekis/go-ledger/internal/store"
)

// seedServeDB prepares a database for ledger serve: an administrator "owner"
// with testPassword (host command), then stored settings written through the
// settings service with serve's key-encryption key (each map is one group's
// merge patch, applied in order).
func seedServeDB(t *testing.T, dbPath string, groups ...map[string]map[string]json.RawMessage) {
	t.Helper()
	vars := map[string]string{"LEDGER_DATABASE_PATH": dbPath, "LEDGER_KEK_VALUE": cmdSentinel}
	var out, errb bytes.Buffer
	code := runAuth([]string{"set-password", "--create", "administrator", "owner"}, &out, &errb, opsEnv{Stdin: strings.NewReader(testPassword + "\n"),
		Options: config.Options{LookupEnv: func(k string) (string, bool) { v, ok := vars[k]; return v, ok }, Environ: func() []string { return nil }}})
	if code != 0 {
		t.Fatalf("set-password: %s", errb.String())
	}
	db, err := store.Open(context.Background(), dbPath, store.Options{})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	svc, _ := newSettingsRigOpts(t, db, store.NewAuditLog(db), map[string]string{"LEDGER_KEK_VALUE": cmdSentinel}, settings.Options{})
	for _, g := range groups {
		for name, patch := range g {
			if _, err := svc.Update(context.Background(), audit.System, name, svc.Snapshot().Group(name).Version, patch); err != nil {
				t.Fatalf("seed %s: %v", name, err)
			}
		}
	}
}

func jsonRaw(s string) json.RawMessage { b, _ := json.Marshal(s); return b }

// oidcStored is the oidc group with the fake provider, as a stored patch.
func oidcStored(op *oidctest.Provider) map[string]json.RawMessage {
	return map[string]json.RawMessage{"enabled": json.RawMessage("true"), "name": jsonRaw("Test IdP"), "issuer": jsonRaw(op.Issuer),
		"client_id": jsonRaw(oidctest.ClientID), "client_secret": jsonRaw(oidctest.ClientSecret), "redirect_url": jsonRaw(oidcRedirect)}
}

// httpCall sends one request to a running server (one connection each).
func httpCall(t *testing.T, s *served, method, path, body string, hdr map[string]string) (int, string, *http.Response) {
	t.Helper()
	req, err := http.NewRequest(method, "http://"+s.addr.String()+path, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	client := &http.Client{Transport: &http.Transport{DisableKeepAlives: true}}
	resp, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	b, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	return resp.StatusCode, string(b), resp
}

// The environment is the break-glass path (ADR-0066 point 7): with password
// sign-in disabled through the API and the identity provider gone,
// LEDGER_AUTH_PASSWORD_ENABLED=true and a restart bring password sign-in
// back, the key shows as pinned, and the API cannot turn it off again while
// the variable is set. Removing the variable restores the stored value.
func TestEnvironmentBreakGlassRestoresPasswordSignIn(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "ledger.db")
	op := oidctest.New(t)
	seedServeDB(t, dbPath, map[string]map[string]json.RawMessage{"oidc": oidcStored(op)},
		map[string]map[string]json.RawMessage{"auth": {"password.enabled": json.RawMessage("false")}})
	env := map[string]string{"LEDGER_REPORTING_TIMEZONE": "UTC"}
	signIn := func(s *served) (int, string, *http.Response) {
		return httpCall(t, s, "POST", "/api/v1/auth/sign-in", signInBody("owner", testPassword), nil)
	}
	// Locked into single sign-on, and the provider is gone.
	s := startServe(t, dbPath, env, hostIs("UTC"))
	if code, body, _ := signIn(s); code != 403 || !strings.Contains(body, "password_sign_in_disabled") {
		t.Fatalf("password sign-in while disabled: %d %s", code, body)
	}
	s.stop(t)
	op.Server.Close()
	env["LEDGER_AUTH_PASSWORD_ENABLED"] = "true"
	s = startServe(t, dbPath, env, hostIs("UTC"))
	code, body, resp := signIn(s)
	if code != 200 {
		t.Fatalf("break-glass sign-in: %d %s", code, body)
	}
	var cs currentSession
	_ = json.Unmarshal([]byte(body), &cs)
	cookie := ""
	for _, c := range resp.Cookies() {
		if c.Name == httpapi.SessionCookie {
			cookie = c.Name + "=" + c.Value
		}
	}
	hdr := map[string]string{"Cookie": cookie}
	code, body, _ = httpCall(t, s, "GET", "/api/v1/settings/auth", "", hdr)
	var g map[string]any
	_ = json.Unmarshal([]byte(body), &g)
	if code != 200 || g["password.enabled"] != true || g["sources"].(map[string]any)["password.enabled"] != "environment" ||
		!strings.Contains(jsonString(g["pinned"]), "password.enabled") {
		t.Fatalf("auth group under the break-glass: %d %s", code, body)
	}
	code, body, _ = httpCall(t, s, "PATCH", "/api/v1/settings/auth", `{"password.enabled":false}`, merge(hdr, map[string]string{
		"Content-Type": httpapi.MergePatchType, httpapi.CSRFHeader: cs.CSRFToken, "If-Match": `"` + jsonString(g["version"]) + `"`}))
	if code != 409 || !strings.Contains(body, "setting_pinned") {
		t.Fatalf("turning a pinned key off: %d %s", code, body)
	}
	s.stop(t)
	if strings.Contains(s.logs.String(), oidctest.ClientSecret) {
		t.Fatal("the client secret is in the log")
	}
	// The variable removed: the stored value applies again.
	delete(env, "LEDGER_AUTH_PASSWORD_ENABLED")
	s = startServe(t, dbPath, env, hostIs("UTC"))
	if code, body, _ := signIn(s); code != 403 {
		t.Fatalf("after the break-glass: %d %s", code, body)
	}
	s.stop(t)
}

// OIDC enabled by the environment with its client secret stored only through
// the API starts (the S2 known limit, resolved in S5): the configuration's
// validation waits for the stored layer. Without the stored secret, serve
// refuses to start, naming the key as a configuration problem.
func TestServeUsesTheStoredOIDCSecretForConfiguredOIDC(t *testing.T) {
	op := oidctest.New(t)
	env := map[string]string{"LEDGER_REPORTING_TIMEZONE": "UTC", "LEDGER_AUTH_OIDC_ENABLED": "true", "LEDGER_AUTH_OIDC_ISSUER": op.Issuer,
		"LEDGER_AUTH_OIDC_CLIENT_ID": oidctest.ClientID, "LEDGER_AUTH_OIDC_REDIRECT_URL": oidcRedirect}
	// No secret anywhere: refused.
	missing := filepath.Join(t.TempDir(), "missing.db")
	var errOut syncBuffer
	all := map[string]string{"LEDGER_KEK_VALUE": cmdSentinel, "LEDGER_DATABASE_PATH": missing}
	for k, v := range env {
		all[k] = v
	}
	code := runServe(context.Background(), []string{"--http.listen=127.0.0.1:0", "--http.management_listen="}, &errOut,
		serveEnv{Options: testOpts(all, nil)})
	if code != 1 || !strings.Contains(errOut.String(), "invalid configuration") || !strings.Contains(errOut.String(), "auth.oidc.client_secret") {
		t.Fatalf("no secret: exit %d %s", code, errOut.String())
	}
	// The secret stored through the API: single sign-on is on.
	dbPath := filepath.Join(t.TempDir(), "ledger.db")
	seedServeDB(t, dbPath, map[string]map[string]json.RawMessage{"oidc": {"client_secret": jsonRaw(oidctest.ClientSecret)}})
	s := startServe(t, dbPath, env, hostIs("UTC"))
	code2, body, _ := httpCall(t, s, "GET", "/api/v1/auth/methods", "", nil)
	if code2 != 200 || !strings.Contains(body, `"oidc":{"enabled":true`) {
		t.Fatalf("methods: %d %s", code2, body)
	}
	s.stop(t)
	if strings.Contains(s.logs.String(), oidctest.ClientSecret) || !strings.Contains(s.logs.String(), "single sign-on is enabled") {
		t.Fatalf("logs:\n%s", s.logs.String())
	}
}

// The host commands, the way back included, read the stored settings layer
// like ledger serve: "ledger auth recovery-sign-in" works with password
// sign-in disabled in the environment and single sign-on configured only
// through the API (its link uses the stored redirect URL) or with OIDC
// enabled in the environment and its secret stored; "set-password" applies a
// minimum length set through the API; "config check" accepts a configuration
// that the stored layer completes and refuses one nothing completes.
func TestHostCommandsReadTheStoredLayer(t *testing.T) {
	op := oidctest.New(t)
	dbPath := filepath.Join(t.TempDir(), "ledger.db")
	seedServeDB(t, dbPath, map[string]map[string]json.RawMessage{"oidc": oidcStored(op)},
		map[string]map[string]json.RawMessage{"auth": {"password.min_length": json.RawMessage("40")}})
	run := func(vars map[string]string, stdin string, args ...string) (int, string, string) {
		all := map[string]string{"LEDGER_DATABASE_PATH": dbPath, "LEDGER_KEK_VALUE": cmdSentinel}
		for k, v := range vars {
			all[k] = v
		}
		var out, errb bytes.Buffer
		code := runAuth(args, &out, &errb, opsEnv{Stdin: strings.NewReader(stdin),
			Options: config.Options{LookupEnv: func(k string) (string, bool) { v, ok := all[k]; return v, ok }, Environ: func() []string { return nil }}})
		return code, out.String(), errb.String()
	}
	off := map[string]string{"LEDGER_AUTH_PASSWORD_ENABLED": "false"}
	code, stdout, stderr := run(off, "", "recovery-sign-in", "owner")
	if code != 0 || !strings.Contains(stdout, "https://ledger.example.com/api/v1/auth/recovery-sign-in?token=") {
		t.Fatalf("recovery-sign-in, passwords off in the environment: %d %q %s", code, stdout, stderr)
	}
	if code, _, stderr := run(off, testPassword+"\n", "set-password", "owner"); code != 1 || !strings.Contains(stderr, "40") {
		t.Fatalf("set-password under a stored minimum of 40: %d %s", code, stderr)
	}
	if strings.Contains(stdout+stderr, oidctest.ClientSecret) {
		t.Fatal("the client secret leaked")
	}
	// OIDC enabled in the environment, its secret stored only: a second
	// database with just the secret.
	dbPath = filepath.Join(t.TempDir(), "ledger2.db")
	seedServeDB(t, dbPath, map[string]map[string]json.RawMessage{"oidc": {"client_secret": jsonRaw(oidctest.ClientSecret)}})
	envOIDC := map[string]string{"LEDGER_AUTH_OIDC_ENABLED": "true", "LEDGER_AUTH_OIDC_ISSUER": op.Issuer,
		"LEDGER_AUTH_OIDC_CLIENT_ID": oidctest.ClientID, "LEDGER_AUTH_OIDC_REDIRECT_URL": oidcRedirect}
	code, stdout, stderr = run(envOIDC, "", "recovery-sign-in", "owner")
	if code != 0 || !strings.Contains(stdout, "?token=") {
		t.Fatalf("recovery-sign-in, OIDC in the environment: %d %q %s", code, stdout, stderr)
	}
	// The stored secret completes the configuration, so the host command
	// has nothing to warn about (R200b F-C; the warning's text and the cases
	// where it is shown are in TestHostCommandsWarnOnlyWhenTheStoredLayerDoesNotCompleteTheConfiguration).
	if strings.Contains(stderr, "warning") || strings.Contains(stderr, oidctest.ClientSecret) || strings.Contains(stderr, cmdSentinel) {
		t.Fatalf("recovery-sign-in warned although the stored layer completes the configuration: %s", stderr)
	}
	check := func(db string) (int, string) {
		all := map[string]string{"LEDGER_DATABASE_PATH": db, "LEDGER_KEK_VALUE": cmdSentinel}
		for k, v := range envOIDC {
			all[k] = v
		}
		var out, errb bytes.Buffer
		code := runConfig([]string{"check"}, &out, &errb, testOpts(all, nil))
		return code, out.String() + errb.String()
	}
	if code, out := check(dbPath); code != 0 || strings.Contains(out, oidctest.ClientSecret) {
		t.Fatalf("config check with the stored secret: %d %s", code, out)
	}
	if code, out := check(filepath.Join(t.TempDir(), "none.db")); code != 1 || !strings.Contains(out, "auth.oidc.client_secret") {
		t.Fatalf("config check without a stored secret: %d %s", code, out)
	}
}
