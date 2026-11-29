package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"path/filepath"
	"strings"
	"testing"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/auth"
	"github.com/aurimasniekis/go-ledger/internal/domain/authz"
	"github.com/aurimasniekis/go-ledger/internal/domain/users"
	"github.com/aurimasniekis/go-ledger/internal/store"
)

// seedOIDCSecret stores an enabled OIDC configuration with the sentinel client
// secret, sealed with kek, and (optionally) a user who signs in by password.
func seedOIDCSecret(t *testing.T, dbPath, kek string, withUser bool) {
	t.Helper()
	withDB(t, dbPath, func(db *store.DB) {
		svc, _ := newSettingsRig(t, db, store.NewAuditLog(db), map[string]string{"LEDGER_KEK_VALUE": kek})
		_, err := svc.Update(context.Background(), audit.System, "oidc", 1, map[string]json.RawMessage{
			"enabled": json.RawMessage("true"), "issuer": json.RawMessage(`"https://id.example.com"`), "client_id": json.RawMessage(`"ledger"`),
			"redirect_url": json.RawMessage(`"https://ledger.example.com/api/v1/auth/oidc/callback"`), "client_secret": json.RawMessage(`"` + settingsSecret + `"`)})
		if err != nil {
			t.Fatal(err)
		}
		if !withUser {
			return
		}
		parts, err := buildAPI(db, store.NewAuditLog(db), testAuthConfig(), cmdSentinel, auth.NewArgon2id(cheapParams, 4), nil, nil)
		if err != nil {
			t.Fatal(err)
		}
		u, err := parts.users.Create(context.Background(), audit.System, users.New{Username: "alice", Role: authz.RoleAdministrator})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := parts.auth.SetPassword(context.Background(), authz.Principal{}, true, u.ID, testPassword, auth.ByHost); err != nil {
			t.Fatal(err)
		}
	})
}

// An unreadable stored OIDC client secret (the key-encryption key was rotated
// without a reseal) does not stop serve (ADR-0066 point 12): it starts with
// single sign-on off, password sign-in works, the settings API reports the
// secret unreadable and the group failed, and the log names the key and the
// way out, never the value.
func TestServeStartsWithAnUnreadableOIDCSecret(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "ledger.db")
	startServe(t, dbPath, nil, hostIs("UTC")).stop(t)
	seedOIDCSecret(t, dbPath, "old-"+settingsSecret, true) // serve runs with cmdSentinel

	s := startServe(t, dbPath, nil, hostIs("UTC"))
	client := &http.Client{Transport: &http.Transport{DisableKeepAlives: true}}
	base := "http://" + s.addr.String()
	get := func(path string, cookie *http.Cookie) (int, string) {
		req, _ := http.NewRequest("GET", base+path, nil)
		if cookie != nil {
			req.AddCookie(cookie)
		}
		resp, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = resp.Body.Close() }()
		b, _ := io.ReadAll(resp.Body)
		return resp.StatusCode, string(b)
	}
	if code, body := get("/api/v1/auth/methods", nil); code != 200 || !strings.Contains(body, `"oidc":{"enabled":false`) {
		t.Errorf("methods: %d %s", code, body)
	}
	resp, err := client.Post(base+"/api/v1/auth/sign-in", "application/json", strings.NewReader(signInBody("alice", testPassword)))
	if err != nil {
		t.Fatal(err)
	}
	_, _ = io.Copy(io.Discard, resp.Body)
	_ = resp.Body.Close()
	var cookie *http.Cookie
	for _, c := range resp.Cookies() {
		if c.Name == "ledger_session" || strings.Contains(c.Name, "session") {
			cookie = c
		}
	}
	if resp.StatusCode != 200 || cookie == nil {
		t.Fatalf("password sign-in: %d %s", resp.StatusCode, s.logs.String())
	}
	code, body := get("/api/v1/settings/oidc", cookie)
	var g map[string]any
	_ = json.Unmarshal([]byte(body), &g)
	as, _ := g["apply_state"].(map[string]any)
	if code != 200 || g["client_secret_state"] != "unreadable" || as["state"] != "failed" || as["code"] != "secret_unreadable" {
		t.Errorf("GET oidc: %d %s", code, body)
	}
	s.stop(t)
	logs := s.logs.String()
	if !strings.Contains(logs, "auth.oidc.client_secret") || !strings.Contains(logs, "reseal --old-kek-file") {
		t.Errorf("the log does not name the key and the recovery:\n%s", logs)
	}
	for _, leak := range []string{settingsSecret, cmdSentinel, "old-" + settingsSecret} {
		if strings.Contains(logs+body, leak) {
			t.Errorf("a secret reached a log or response: %q", leak[:12])
		}
	}
}

// "ledger settings reset <group> --host" clears the stored secrets of the
// group that no configuration layer pins, like the API's DELETE does, audited
// as integration_secret.cleared by the system: the offline way out of an
// unreadable secret. A pinned secret's stored value stays.
func TestHostResetClearsStoredSecrets(t *testing.T) {
	dbPath := newHostDB(t)
	seedOIDCSecret(t, dbPath, "old-"+settingsSecret, false)

	// Pinned by the environment: nothing is cleared.
	pinned := hostOps(dbPath, map[string]string{"LEDGER_AUTH_OIDC_CLIENT_SECRET": "pin-" + settingsSecret})
	if code, out, errb := runHost(t, pinned, "reset", "--host", "--key", "client_secret", "oidc"); code != 1 || !strings.Contains(errb, "pins it") || !strings.Contains(errb, "a configuration layer overrides its stored secrets") || strings.Contains(errb, "nothing is stored") {
		t.Errorf("pinned secret: %d %s %s", code, out, errb)
	}
	if got := auditDetails(t, dbPath, "integration_secret.cleared"); len(got) != 0 {
		t.Errorf("a pinned secret was cleared: %q", got)
	}
	// A whole-group reset whose only stored rows are pinned secrets removes
	// nothing and says so, instead of "removed the stored value of ".
	// The first reset removes the plain rows; the pinned secret stays, so
	// the second finds only that.
	if code, out, errb := runHost(t, pinned, "reset", "--host", "oidc"); code != 0 || strings.Contains(out, "client_secret") {
		t.Fatalf("pinned whole-group reset: %d %s %s", code, out, errb)
	}
	if code, out, errb := runHost(t, pinned, "reset", "--host", "oidc"); code != 0 || !strings.Contains(out, "nothing is stored") || strings.Contains(out, "removed the stored value") {
		t.Errorf("pinned-only reset: %d %s %s", code, out, errb)
	}

	code, out, errb := runHost(t, hostOps(dbPath, nil), "reset", "--host", "oidc")
	if code != 0 || !strings.Contains(out, "client_secret") {
		t.Fatalf("reset: %d %s %s", code, out, errb)
	}
	got := auditDetails(t, dbPath, "integration_secret.cleared")
	want := []string{`system setting_group oidc {"owner":"oidc","owner_type":"setting_group","secret":"client_secret"}`}
	if strings.Join(got, "|") != strings.Join(want, "|") {
		t.Errorf("audit: %q, want %q", got, want)
	}
	// Gone: show lists no secret, and serve starts with OIDC off without a warning.
	if code, out, _ := runHost(t, hostOps(dbPath, nil), "show", "oidc"); code != 0 || strings.Contains(out, "client_secret") {
		t.Errorf("show after reset: %d %s", code, out)
	}
	if code, out, _ := runHost(t, hostOps(dbPath, nil), "reset", "--host", "oidc"); code != 0 || !strings.Contains(out, "nothing") {
		t.Errorf("second reset: %d %s", code, out)
	}
}

// "ledger settings show" prints only the secret companions: set, source,
// unreadable. Never a value, a length, or the key-encryption key.
func TestHostShowPrintsOnlySecretCompanions(t *testing.T) {
	dbPath := newHostDB(t)
	seedOIDCSecret(t, dbPath, cmdSentinel, false) // the key the host command is given

	code, out, errb := runHost(t, hostOps(dbPath, nil), "show", "oidc")
	if code != 0 || !strings.Contains(out, "client_secret: secret, set, source api") || strings.Contains(out, "unreadable") {
		t.Fatalf("readable: %d %s %s", code, out, errb)
	}
	// Another key: unreadable.
	other := hostOps(dbPath, nil)
	other.Options = testOpts(map[string]string{"LEDGER_KEK_VALUE": "other-" + settingsSecret, "LEDGER_DATABASE_PATH": dbPath}, nil)
	code, out, _ = runHost(t, other, "show", "oidc")
	if code != 0 || !strings.Contains(out, "client_secret: secret, set, source api, unreadable") {
		t.Fatalf("unreadable: %d %s", code, out)
	}
	// Pinned by the environment: the source says so.
	code, out, _ = runHost(t, hostOps(dbPath, map[string]string{"LEDGER_AUTH_OIDC_CLIENT_SECRET": "pin-" + settingsSecret}), "show", "oidc")
	if code != 0 || !strings.Contains(out, "client_secret: secret, set, source environment") {
		t.Fatalf("pinned: %d %s", code, out)
	}
	for _, o := range []string{out} {
		for _, leak := range []string{settingsSecret, "pin-", "other-", cmdSentinel} {
			if strings.Contains(o, leak) {
				t.Errorf("show printed a secret: %q", leak)
			}
		}
	}
}
