package main

import (
	"context"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/aurimasniekis/go-ledger/internal/config"
	"github.com/aurimasniekis/go-ledger/internal/providers/enablebanking"
)

// Bank applications through the Management API (task S7, ADR-0066 point 8).
// Everything here is offline: the Enable Banking API is an httptest double
// that checks the application JWT, and the keys are generated for the test.

type ebKeys struct {
	pem [2]string
	key [2]*rsa.PrivateKey
}

var testEBKeys = sync.OnceValue(func() *ebKeys {
	var k ebKeys
	for i := range k.key {
		key, err := rsa.GenerateKey(rand.Reader, 2048)
		if err != nil {
			panic(err)
		}
		der, err := x509.MarshalPKCS8PrivateKey(key)
		if err != nil {
			panic(err)
		}
		k.key[i] = key
		k.pem[i] = string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der}))
	}
	return &k
})

// pemBody is the base64 text of a PEM key, the part that must never leak.
func pemBody(p string) string {
	var b []string
	for _, l := range strings.Split(p, "\n") {
		if l = strings.TrimSpace(l); l != "" && !strings.HasPrefix(l, "-----") {
			b = append(b, l)
		}
	}
	return strings.Join(b, "")
}

// leakNeedles are fragments of a private key that no response, log line,
// audit row or database column may contain.
func leakNeedles(p string) []string {
	body := pemBody(p)
	return []string{body[:48], body[len(body)/2 : len(body)/2+48], body[len(body)-48:]}
}

func fingerprint(k *rsa.PrivateKey) string {
	der, _ := x509.MarshalPKIXPublicKey(&k.PublicKey)
	sum := sha256.Sum256(der)
	return hex.EncodeToString(sum[:])
}

const (
	appUUIDApp = "0f6c3c1e-1b2a-4c3d-9e8f-123456789abc"
	appUUIDDev = "1a2b3c4d-5e6f-4a1b-8c2d-0123456789ab"
)

// ebDouble is an offline stand-in for the Enable Banking API. It verifies the
// RS256 application JWT of every request against the key registered for its
// kid and records which application asked.
type ebDouble struct {
	t    *testing.T
	srv  *httptest.Server
	mu   sync.Mutex
	pubs map[string]*rsa.PublicKey // kid -> key
	seen []string                  // kids of the requests the double accepted
	bad  int                       // requests whose JWT did not verify
}

func newEBDouble(t *testing.T) *ebDouble {
	d := &ebDouble{t: t, pubs: map[string]*rsa.PublicKey{}}
	d.srv = httptest.NewServer(http.HandlerFunc(d.serve))
	t.Cleanup(d.srv.Close)
	return d
}

func (d *ebDouble) register(kid string, k *rsa.PrivateKey) { d.pubs[kid] = &k.PublicKey }

func (d *ebDouble) verify(r *http.Request) (string, bool) {
	tok, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	parts := strings.Split(tok, ".")
	if !ok || len(parts) != 3 {
		return "", false
	}
	hdr, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		return "", false
	}
	var h struct{ Kid, Alg string }
	if json.Unmarshal(hdr, &h) != nil || h.Alg != "RS256" {
		return "", false
	}
	sig, err := base64.RawURLEncoding.DecodeString(parts[2])
	d.mu.Lock()
	pub := d.pubs[h.Kid]
	d.mu.Unlock()
	if err != nil || pub == nil {
		return "", false
	}
	sum := sha256.Sum256([]byte(parts[0] + "." + parts[1]))
	return h.Kid, rsa.VerifyPKCS1v15(pub, crypto.SHA256, sum[:], sig) == nil
}

func (d *ebDouble) serve(w http.ResponseWriter, r *http.Request) {
	kid, ok := d.verify(r)
	d.mu.Lock()
	if ok {
		d.seen = append(d.seen, kid)
	} else {
		d.bad++
	}
	d.mu.Unlock()
	if !ok {
		http.Error(w, `{"error":"bad token"}`, http.StatusUnauthorized)
		return
	}
	if r.Method == http.MethodGet && r.URL.Path == "/aspsps" {
		_, _ = fmt.Fprintf(w, `{"aspsps":[{"name":"Example Bank","country":%q,"psu_types":["personal"],"maximum_consent_validity":15552000}]}`, r.URL.Query().Get("country"))
		return
	}
	http.NotFound(w, r)
}

func (d *ebDouble) kids() []string {
	d.mu.Lock()
	defer d.mu.Unlock()
	return append([]string(nil), d.seen...)
}

// appsRig is the fixture with the bank applications bound as ledger serve
// binds them: the adapter registry rebuilds after every write.
type appsRig struct {
	*bankingRig
	eb *ebDouble
}

func newAppsRig(t *testing.T, env map[string]string) *appsRig {
	t.Helper()
	b := newBankingRig(t, env, nil)
	r := &appsRig{bankingRig: b, eb: newEBDouble(t)}
	b.live.log = slog.New(slog.NewJSONHandler(b.log, nil))
	b.live.build = func(config.EnableBanking) ([]*enablebanking.Provider, error) { return nil, nil }
	b.live.SetApps(b.bankApps.Runtime)
	b.bankApps.SetApplier(b.live)
	return r
}

// createBody is a create request; key picks one of the two generated keys.
func (r *appsRig) createBody(name, mode, appID string, key int) string {
	return jsonString(map[string]any{"name": name, "mode": mode, "app_id": appID, "base_url": r.eb.srv.URL, "private_key": testEBKeys().pem[key]})
}

func (r *appsRig) create(t *testing.T, body string, hdr map[string]string) (int, map[string]any, string) {
	t.Helper()
	return r.settingsCall("POST", "/api/v1/bank-applications", body, "", hdr)
}

func appVersion(m map[string]any) string { return jsonString(m["version"]) }

// rows runs a read query and returns each row's columns as text.
func (r *appsRig) rows(t *testing.T, q string, args ...any) [][]string {
	t.Helper()
	var out [][]string
	err := r.db.ReadTx(context.Background(), func(ctx context.Context, tx *sql.Tx) error {
		rs, err := tx.QueryContext(ctx, q, args...)
		if err != nil {
			return err
		}
		defer func() { _ = rs.Close() }()
		cols, _ := rs.Columns()
		for rs.Next() {
			vals := make([]sql.NullString, len(cols))
			ptrs := make([]any, len(cols))
			for i := range vals {
				ptrs[i] = &vals[i]
			}
			if err := rs.Scan(ptrs...); err != nil {
				return err
			}
			row := make([]string, len(cols))
			for i, v := range vals {
				row[i] = v.String
			}
			out = append(out, row)
		}
		return rs.Err()
	})
	if err != nil {
		t.Fatal(err)
	}
	return out
}

// text is the first column of the first row, or "".
func (r *appsRig) text(t *testing.T, q string, args ...any) string {
	t.Helper()
	if rs := r.rows(t, q, args...); len(rs) > 0 {
		return rs[0][0]
	}
	return ""
}

func (r *appsRig) exec(t *testing.T, q string, args ...any) {
	t.Helper()
	err := r.db.WriteTx(context.Background(), func(ctx context.Context, tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, q, args...)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
}

// A bank application is created, read, changed and deleted by name; the key is
// write-only and the fingerprint identifies it.
func TestBankApplicationsCRUD(t *testing.T) {
	r := newAppsRig(t, nil)
	keys := testEBKeys()
	code, app, raw := r.create(t, r.createBody("alpha", "app", appUUIDApp, 0), r.root())
	if code != 201 {
		t.Fatalf("create: %d %s", code, raw)
	}
	for _, c := range []struct {
		k    string
		want any
	}{{"name", "alpha"}, {"mode", "app"}, {"environment", "production"}, {"enabled", true}, {"source", "api"}, {"account_access", "all"},
		{"private_key_set", true}, {"private_key_state", "ok"}, {"public_key_sha256", fingerprint(keys.key[0])}, {"app_id", appUUIDApp}, {"version", float64(1)}} {
		if app[c.k] != c.want {
			t.Errorf("%s: %v, want %v", c.k, app[c.k], c.want)
		}
	}
	if _, has := app["private_key"]; has {
		t.Error("the response carries private_key")
	}
	if id, _ := app["id"].(string); len(id) != 26 {
		t.Errorf("id: %v", app["id"])
	}
	if st, _ := app["apply_state"].(map[string]any); st["state"] != "applied" {
		t.Errorf("apply_state: %v", app["apply_state"])
	}
	if code, _, raw = r.create(t, r.createBody("alpha", "developer", appUUIDDev, 1), r.root()); code != 409 || !strings.Contains(raw, "already exists") {
		t.Errorf("duplicate name: %d %s", code, raw)
	}

	// The list holds the configured applications (read-only, no id) and the
	// stored one; reads need only connections:read.
	code, list, raw := r.settingsCall("GET", "/api/v1/bank-applications", "", "", r.token("connections:read"))
	if code != 200 {
		t.Fatalf("list: %d %s", code, raw)
	}
	sources := map[string]string{}
	for _, it := range list["items"].([]any) {
		m := it.(map[string]any)
		sources[m["name"].(string)] = m["source"].(string)
		if m["source"] == "config" && (m["id"] != nil || m["version"] != nil || m["app_id"] != nil) {
			t.Errorf("a configured application shows stored members: %v", m)
		}
	}
	if len(sources) != 3 || sources["alpha"] != "api" || sources["fake-app"] != "config" {
		t.Errorf("sources: %v", sources)
	}
	code, got, raw := r.settingsCall("GET", "/api/v1/bank-applications/alpha", "", "", r.token("connections:read"))
	if code != 200 || got["name"] != "alpha" {
		t.Fatalf("get: %d %s", code, raw)
	}

	// Change: disable (a disabled application is still listed), then a new
	// key (the fingerprint follows), then drop the own address.
	code, app, raw = r.settingsCall("PATCH", "/api/v1/bank-applications/alpha", `{"enabled":false}`, "1", r.root())
	if code != 200 || app["enabled"] != false || appVersion(app) != "2" {
		t.Fatalf("disable: %d %s", code, raw)
	}
	code, app, raw = r.settingsCall("PATCH", "/api/v1/bank-applications/alpha", jsonString(map[string]any{"private_key": keys.pem[1], "base_url": nil}), "2", r.root())
	if code != 200 || app["public_key_sha256"] != fingerprint(keys.key[1]) || app["base_url"] != nil || appVersion(app) != "3" {
		t.Fatalf("key and address: %d %s", code, raw)
	}
	// An empty patch changes nothing and keeps the version.
	if code, app, raw = r.settingsCall("PATCH", "/api/v1/bank-applications/alpha", `{}`, "3", r.root()); code != 200 || appVersion(app) != "3" {
		t.Errorf("empty patch: %d %s", code, raw)
	}
	if code, _, raw = r.settingsCall("PATCH", "/api/v1/bank-applications/alpha", `{"enabled":true}`, "2", r.root()); code != 409 || !strings.Contains(raw, "version_conflict") {
		t.Errorf("stale version: %d %s", code, raw)
	}
	if code, _, raw = r.settingsCall("DELETE", "/api/v1/bank-applications/alpha", "", "2", r.root()); code != 409 {
		t.Errorf("stale delete: %d %s", code, raw)
	}
	if code, _, raw = r.settingsCall("DELETE", "/api/v1/bank-applications/alpha", "", "3", r.root()); code != 204 {
		t.Fatalf("delete: %d %s", code, raw)
	}
	if code, _, _ = r.settingsCall("GET", "/api/v1/bank-applications/alpha", "", "", r.admin()); code != 404 {
		t.Errorf("get after delete: %d", code)
	}
	if n := r.text(t, "SELECT (SELECT count(*) FROM bank_applications) + (SELECT count(*) FROM integration_secrets WHERE owner_type = 'bank_application')"); n != "0" {
		t.Errorf("rows left after the delete: %s", n)
	}
}

// Validation uses the configuration rules, and says which field is wrong.
func TestBankApplicationValidation(t *testing.T) {
	r := newAppsRig(t, nil)
	keys := testEBKeys()
	base := func(over map[string]any) string {
		m := map[string]any{"name": "alpha", "mode": "app", "app_id": appUUIDApp, "private_key": keys.pem[0]}
		for k, v := range over {
			if v == nil {
				delete(m, k)
			} else {
				m[k] = v
			}
		}
		return jsonString(m)
	}
	for _, c := range []struct {
		name  string
		body  string
		field string
	}{
		{"bad name", base(map[string]any{"name": "Alpha Bank"}), "name"},
		{"mode is not an environment", base(map[string]any{"mode": "sandbox"}), "mode"},
		{"bad environment", base(map[string]any{"environment": "test"}), "environment"},
		{"app id is not a UUID", base(map[string]any{"app_id": "not-a-uuid"}), "app_id"},
		{"missing key", base(map[string]any{"private_key": nil}), "private_key"},
		{"key is not PEM", base(map[string]any{"private_key": "SENTINEL-not-a-key"}), "private_key"},
		{"credentials in the address", base(map[string]any{"base_url": "https://user:pw@api.example.com"}), "base_url"},
		{"query in the address", base(map[string]any{"base_url": "https://api.example.com/?k=1"}), "base_url"},
		{"plain http off loopback", base(map[string]any{"base_url": "http://api.example.com"}), "base_url"},
		{"unknown member", base(map[string]any{"colour": "red"}), "colour"},
		{"other provider", base(map[string]any{"provider": "other"}), "provider"},
	} {
		code, _, raw := r.create(t, c.body, r.root())
		if code != 400 || !strings.Contains(raw, c.field) {
			t.Errorf("%s: %d %s", c.name, code, raw)
			continue
		}
		if strings.Contains(raw, "SENTINEL-not-a-key") || strings.Contains(raw, "user:pw") {
			t.Errorf("%s: the error echoes the input: %s", c.name, raw)
		}
	}
	if code, _, raw := r.create(t, base(map[string]any{"base_url": "http://127.0.0.1:9", "environment": "sandbox"}), r.root()); code != 201 {
		t.Errorf("a loopback test server and the sandbox environment are accepted: %d %s", code, raw)
	}
	// Read-only members and null on required ones are refused on a patch.
	for _, body := range []string{`{"id":"x"}`, `{"public_key_sha256":"x"}`, `{"apply_state":{}}`, `{"source":"config"}`, `{"name":null}`, `{"private_key":null}`, `{"enabled":"yes"}`, `{"base_url":"ftp://x"}`} {
		if code, _, raw := r.settingsCall("PATCH", "/api/v1/bank-applications/alpha", body, "1", r.root()); code != 400 {
			t.Errorf("patch %s: %d %s", body, code, raw)
		}
	}
}

// The configured applications are read-only, and their names are taken.
func TestConfiguredBankApplicationsAreReadOnly(t *testing.T) {
	r := newAppsRig(t, nil)
	keys := testEBKeys()
	names := map[string]string{}
	for _, it := range func() []any {
		_, l, _ := r.settingsCall("GET", "/api/v1/bank-applications", "", "", r.admin())
		return l["items"].([]any)
	}() {
		m := it.(map[string]any)
		names[m["mode"].(string)] = m["name"].(string)
	}
	cfgApp := names["app"]
	code, e, raw := r.settingsCall("PATCH", "/api/v1/bank-applications/"+cfgApp, `{"enabled":false}`, "1", r.root())
	if code != 409 || e["code"] != "setting_pinned" || !strings.Contains(raw, "banking.enable_banking.app") || !strings.Contains(raw, "environment") {
		t.Errorf("patch a configured application: %d %s", code, raw)
	}
	if code, e, raw = r.settingsCall("DELETE", "/api/v1/bank-applications/"+cfgApp, "", "1", r.root()); code != 409 || e["code"] != "setting_pinned" {
		t.Errorf("delete a configured application: %d %s", code, raw)
	}
	if code, e, raw = r.create(t, jsonString(map[string]any{"name": cfgApp, "mode": "developer", "app_id": appUUIDDev, "private_key": keys.pem[1]}), r.root()); code != 409 || e["code"] != "conflict" {
		t.Errorf("take a configured name: %d %s", code, raw)
	}
	// Renaming a stored application onto a configured name is refused too.
	if code, _, raw = r.create(t, r.createBody("alpha", "app", appUUIDApp, 0), r.root()); code != 201 {
		t.Fatalf("create: %d %s", code, raw)
	}
	if code, e, raw = r.settingsCall("PATCH", "/api/v1/bank-applications/alpha", jsonString(map[string]any{"name": cfgApp}), "1", r.root()); code != 409 || e["code"] != "conflict" {
		t.Errorf("rename onto a configured name: %d %s", code, raw)
	}
}

// Grants (ADR-0066 points 18 and 19): reads need connections:read, writes
// need integrations:write and are sensitive.
func TestBankApplicationGrants(t *testing.T) {
	r := newAppsRig(t, nil)
	if code, _, raw := r.create(t, r.createBody("alpha", "app", appUUIDApp, 0), r.root()); code != 201 {
		t.Fatalf("create: %d %s", code, raw)
	}
	bob := map[string]string{"X-Test-User": r.ids["bob"]}
	body := r.createBody("beta", "developer", appUUIDDev, 1)
	for _, c := range []struct {
		name, method, path, body string
		hdr                      map[string]string
		want                     int
		code                     string
	}{
		{"read-only user lists", "GET", "/api/v1/bank-applications", "", bob, 403, ""},
		{"read-only user reads one", "GET", "/api/v1/bank-applications/alpha", "", bob, 403, ""},
		{"connections:read lists", "GET", "/api/v1/bank-applications", "", r.token("connections:read"), 200, ""},
		{"integrations:read alone does not read", "GET", "/api/v1/bank-applications", "", r.token("integrations:read"), 403, ""},
		{"connections:write alone cannot create", "POST", "/api/v1/bank-applications", body, r.token("connections:write"), 403, ""},
		{"integrations:write token is not the root token", "POST", "/api/v1/bank-applications", body, r.token("integrations:write"), 403, "root_token_required"},
		{"settings:write does not stand in", "POST", "/api/v1/bank-applications", body, r.token("settings:write"), 403, ""},
		{"ordinary token cannot patch", "PATCH", "/api/v1/bank-applications/alpha", `{"enabled":false}`, r.token("integrations:write"), 403, "root_token_required"},
		{"ordinary token cannot delete", "DELETE", "/api/v1/bank-applications/alpha", "", r.token("integrations:write"), 403, "root_token_required"},
		{"read-only user cannot create", "POST", "/api/v1/bank-applications", body, bob, 403, ""},
		{"the root token creates", "POST", "/api/v1/bank-applications", body, r.root(), 201, ""},
	} {
		version := ""
		if c.method != "GET" && c.method != "POST" {
			version = "1"
		}
		code, e, raw := r.settingsCall(c.method, c.path, c.body, version, c.hdr)
		if code != c.want || (c.code != "" && e["code"] != c.code) {
			t.Errorf("%s: %d %v, want %d %s: %s", c.name, code, e["code"], c.want, c.code, raw)
		}
	}
	// None of the refused writes changed anything.
	if n := r.text(t, "SELECT count(*) FROM bank_applications"); n != "2" {
		t.Errorf("applications: %s", n)
	}
}

// Both Enable Banking modes work from stored applications, through the
// double: each signs with its own key and application id, the account access
// follows the mode, an own address and the shared address both work, and the
// registry is rebuilt live (no restart) after each write.
func TestBankApplicationsBothModesOffline(t *testing.T) {
	r := newAppsRig(t, nil)
	keys := testEBKeys()
	r.eb.register(appUUIDApp, keys.key[0])
	r.eb.register(appUUIDDev, keys.key[1])
	ask := func(name string) (int, string) {
		code, _, raw := r.settingsCall("GET", "/api/v1/bank-applications/"+name+"/institutions?country=FI", "", "", r.admin())
		return code, raw
	}
	if code, _ := ask("alpha"); code != 404 {
		t.Fatalf("an application that does not exist yet: %d", code)
	}
	// App mode (an unrestricted production application) with its own address.
	code, app, raw := r.create(t, r.createBody("alpha", "app", appUUIDApp, 0), r.root())
	if code != 201 || app["account_access"] != "all" {
		t.Fatalf("app mode: %d %s", code, raw)
	}
	if code, raw = ask("alpha"); code != 200 || !strings.Contains(raw, "Example Bank") {
		t.Fatalf("institutions through the app-mode application: %d %s", code, raw)
	}
	// Developer mode (a restricted production application) with no address of
	// its own: it follows the shared address of the banking group, which a
	// sensitive write points at the double before anything is asked (the
	// default address is the real service, never contacted by a test).
	body := jsonString(map[string]any{"name": "beta", "mode": "developer", "app_id": appUUIDDev, "private_key": keys.pem[1]})
	code, app, raw = r.create(t, body, r.root())
	if code != 201 || app["account_access"] != "linked_only" || app["base_url"] != nil {
		t.Fatalf("developer mode: %d %s", code, raw)
	}
	_, g, _ := r.settingsCall("GET", "/api/v1/settings/banking", "", "", r.root())
	if code, _, raw = r.settingsCall("PATCH", "/api/v1/settings/banking", jsonString(map[string]any{"enable_banking.base_url": r.eb.srv.URL}), appVersion(g), r.root()); code != 200 {
		t.Fatalf("shared base_url: %d %s", code, raw)
	}
	if code, raw = ask("beta"); code != 200 || !strings.Contains(raw, "Example Bank") {
		t.Fatalf("institutions through the developer-mode application on the shared address: %d %s", code, raw)
	}
	seen := map[string]int{}
	for _, kid := range r.eb.kids() {
		seen[kid]++
	}
	if seen[appUUIDApp] != 1 || seen[appUUIDDev] != 1 || r.eb.bad != 0 {
		t.Errorf("requests by application id: %v, unverified: %d", seen, r.eb.bad)
	}
	// A disabled application is listed but refused for new connections,
	// listing institutions and reconnecting, as an unknown one is.
	if code, _, raw = r.settingsCall("PATCH", "/api/v1/bank-applications/alpha", `{"enabled":false}`, "1", r.root()); code != 200 {
		t.Fatalf("disable: %d %s", code, raw)
	}
	if code, _ = ask("alpha"); code != 404 {
		t.Errorf("institutions through a disabled application: %d", code)
	}
	code, _, raw = r.settingsCall("POST", "/api/v1/bank-connections", `{"application":"alpha","institution_id":"Example Bank","country":"FI"}`, "", r.admin())
	if code != 404 && code != 409 {
		t.Errorf("start a connection with a disabled application: %d %s", code, raw)
	}
	_, list, _ := r.settingsCall("GET", "/api/v1/bank-applications/alpha", "", "", r.admin())
	if list["enabled"] != false || list["name"] != "alpha" {
		t.Errorf("a disabled application is still listed: %v", list)
	}
	// Enabled again, it works again.
	if code, _, raw = r.settingsCall("PATCH", "/api/v1/bank-applications/alpha", `{"enabled":true}`, "2", r.root()); code != 200 {
		t.Fatalf("enable: %d %s", code, raw)
	}
	if code, _ = ask("alpha"); code != 200 {
		t.Errorf("institutions after enabling: %d", code)
	}
}

// insertConnection records a bank connection made with an application.
func (r *appsRig) insertConnection(t *testing.T, application string) {
	t.Helper()
	r.exec(t, `INSERT INTO bank_connections (id, provider, application, mode, environment, account_access, institution_id, institution_name, institution_country, status, created_at, updated_at)
VALUES ('01JD3Y4C8V9M2Q7W5R6T0XZC0C', 'enablebanking', ?, 'app', 'production', 'all', 'Example Bank', 'Example Bank', 'FI', 'disconnected', '2026-02-04T03:04:05.000000000Z', '2026-02-04T03:04:05.000000000Z')`, application)
}

// An application that a connection records cannot be renamed, deleted or have
// its identity changed; disabling it, replacing its key and changing its
// address are the ways to change it.
func TestBankApplicationRulesAgainstConnections(t *testing.T) {
	r := newAppsRig(t, nil)
	keys := testEBKeys()
	if code, _, raw := r.create(t, r.createBody("alpha", "app", appUUIDApp, 0), r.root()); code != 201 {
		t.Fatalf("create: %d %s", code, raw)
	}
	r.insertConnection(t, "alpha")
	for _, c := range []struct{ name, body string }{
		{"rename", `{"name":"gamma"}`}, {"mode", `{"mode":"developer"}`}, {"environment", `{"environment":"sandbox"}`}, {"application id", jsonString(map[string]any{"app_id": appUUIDDev})},
	} {
		code, e, raw := r.settingsCall("PATCH", "/api/v1/bank-applications/alpha", c.body, "1", r.root())
		if code != 409 || e["code"] != "conflict" {
			t.Errorf("%s: %d %s", c.name, code, raw)
		}
	}
	if code, e, raw := r.settingsCall("DELETE", "/api/v1/bank-applications/alpha", "", "1", r.root()); code != 409 || e["code"] != "conflict" {
		t.Errorf("delete: %d %s", code, raw)
	}
	// Setting a member to the value it has is not a change.
	if code, _, raw := r.settingsCall("PATCH", "/api/v1/bank-applications/alpha", `{"name":"alpha","mode":"app"}`, "1", r.root()); code != 200 {
		t.Errorf("unchanged identity: %d %s", code, raw)
	}
	code, app, raw := r.settingsCall("PATCH", "/api/v1/bank-applications/alpha", jsonString(map[string]any{"enabled": false, "private_key": keys.pem[1], "base_url": "http://127.0.0.1:9"}), "1", r.root())
	if code != 200 || app["enabled"] != false {
		t.Errorf("disable, new key and address: %d %s", code, raw)
	}
	// The connection and its data are untouched.
	if n := r.text(t, "SELECT count(*) FROM bank_connections WHERE application = 'alpha'"); n != "1" {
		t.Errorf("connections: %s", n)
	}
}

// The adapter registry rebuilds live and a failure is sticky and visible: a
// failed rebuild shows on the group and on every application, keeps no old
// adapters, and the next write retries.
func TestBankApplicationRebuildFailureIsStickyAndVisible(t *testing.T) {
	r := newAppsRig(t, nil)
	keys := testEBKeys()
	r.eb.register(appUUIDApp, keys.key[0])
	if code, _, raw := r.create(t, r.createBody("alpha", "app", appUUIDApp, 0), r.root()); code != 201 {
		t.Fatalf("create: %d %s", code, raw)
	}
	ask := func() int {
		code, _, _ := r.settingsCall("GET", "/api/v1/bank-applications/alpha/institutions?country=FI", "", "", r.admin())
		return code
	}
	if ask() != 200 {
		t.Fatal("the application is not in force after the create")
	}
	// The builder of the configured applications fails on the next rebuild.
	realBuild := r.live.build
	r.live.build = func(config.EnableBanking) ([]*enablebanking.Provider, error) {
		return nil, fmt.Errorf("boom https://secret.example")
	}
	code, app, raw := r.settingsCall("PATCH", "/api/v1/bank-applications/alpha", `{"enabled":true,"base_url":null}`, "1", r.root())
	if code != 200 {
		t.Fatalf("the write is committed even though the rebuild fails: %d %s", code, raw)
	}
	if st, _ := app["apply_state"].(map[string]any); st["state"] != "failed" || st["code"] != "adapter_rebuild_failed" {
		t.Errorf("apply_state: %v", app["apply_state"])
	}
	if strings.Contains(raw, "secret.example") || strings.Contains(r.log.String(), "secret.example") {
		t.Error("the rebuild failure leaks its cause")
	}
	if ask() != 404 {
		t.Error("the previous adapters are kept after a failed rebuild")
	}
	// Sticky: a write to another group that does not touch base_url retries.
	r.live.build = realBuild
	_, g, _ := r.settingsCall("GET", "/api/v1/settings/banking", "", "", r.root())
	if code, _, raw = r.settingsCall("PATCH", "/api/v1/settings/banking", `{"stale_after":"36h"}`, appVersion(g), r.root()); code != 200 {
		t.Fatalf("banking write: %d %s", code, raw)
	}
	code, app, _ = r.settingsCall("GET", "/api/v1/bank-applications/alpha", "", "", r.admin())
	if st, _ := app["apply_state"].(map[string]any); code != 200 || st["state"] != "applied" {
		t.Errorf("apply_state after the retry: %v", app["apply_state"])
	}
}

// A stored key that does not open is shown, never skipped silently, and
// nothing falls back; writing the key again is the way out. A sealed value
// copied to another application's row does not open there.
func TestBankApplicationUnreadableKey(t *testing.T) {
	r := newAppsRig(t, nil)
	keys := testEBKeys()
	r.eb.register(appUUIDApp, keys.key[0])
	r.eb.register(appUUIDDev, keys.key[1])
	for _, c := range []struct {
		name, mode, id string
		key            int
	}{{"alpha", "app", appUUIDApp, 0}, {"beta", "developer", appUUIDDev, 1}} {
		if code, _, raw := r.create(t, r.createBody(c.name, c.mode, c.id, c.key), r.root()); code != 201 {
			t.Fatalf("create %s: %d %s", c.name, code, raw)
		}
	}
	// Swap the two sealed keys: each is bound to its own row (the ULID is in
	// the associated data), so neither opens under the other.
	a := r.text(t, "SELECT sealed FROM integration_secrets s JOIN bank_applications a ON a.id = s.owner_key WHERE a.name = 'alpha'")
	b := r.text(t, "SELECT sealed FROM integration_secrets s JOIN bank_applications a ON a.id = s.owner_key WHERE a.name = 'beta'")
	for _, q := range []struct{ name, sealed string }{{"alpha", b}, {"beta", a}} {
		r.exec(t, "UPDATE integration_secrets SET sealed = ? WHERE owner_key = (SELECT id FROM bank_applications WHERE name = ?)", q.sealed, q.name)
	}
	if err := r.live.Reload(context.Background()); err != nil {
		t.Fatalf("a per-application failure is not a failure of the whole set: %v", err)
	}
	for _, name := range []string{"alpha", "beta"} {
		code, app, raw := r.settingsCall("GET", "/api/v1/bank-applications/"+name, "", "", r.admin())
		st, _ := app["apply_state"].(map[string]any)
		if code != 200 || app["private_key_state"] != "unreadable" || app["private_key_set"] != true || st["state"] != "failed" || st["code"] != "secret_unreadable" {
			t.Errorf("%s: %d %s", name, code, raw)
		}
		if c, _, _ := r.settingsCall("GET", "/api/v1/bank-applications/"+name+"/institutions?country=FI", "", "", r.admin()); c != 404 {
			t.Errorf("%s: institutions with an unreadable key: %d", name, c)
		}
	}
	// Writing the key again repairs one application and leaves the other shown.
	code, app, raw := r.settingsCall("PATCH", "/api/v1/bank-applications/alpha", jsonString(map[string]any{"private_key": keys.pem[0]}), "1", r.root())
	if st, _ := app["apply_state"].(map[string]any); code != 200 || app["private_key_state"] != "ok" || st["state"] != "applied" {
		t.Fatalf("rewrite: %d %s", code, raw)
	}
	if c, _, _ := r.settingsCall("GET", "/api/v1/bank-applications/alpha/institutions?country=FI", "", "", r.admin()); c != 200 {
		t.Errorf("institutions after the rewrite: %d", c)
	}
	_, other, _ := r.settingsCall("GET", "/api/v1/bank-applications/beta", "", "", r.admin())
	if other["private_key_state"] != "unreadable" {
		t.Errorf("the other application: %v", other["private_key_state"])
	}
}

// No secret value in any response, log line, audit row or database column,
// and the audit log names fields, never values.
func TestBankApplicationSecretsNeverLeak(t *testing.T) {
	r := newAppsRig(t, nil)
	keys := testEBKeys()
	needles := append(leakNeedles(keys.pem[0]), leakNeedles(keys.pem[1])...)
	const addr = "http://127.0.0.1:9/SENTINEL-path-bank"
	var bodies []string
	note := func(code int, raw string) { bodies = append(bodies, raw); _ = code }
	code, _, raw := r.create(t, jsonString(map[string]any{"name": "alpha", "mode": "app", "app_id": appUUIDApp, "base_url": addr, "private_key": keys.pem[0]}), r.root())
	note(code, raw)
	if code != 201 {
		t.Fatalf("create: %d %s", code, raw)
	}
	code, _, raw = r.settingsCall("PATCH", "/api/v1/bank-applications/alpha", jsonString(map[string]any{"private_key": keys.pem[1], "enabled": false}), "1", r.root())
	note(code, raw)
	code, _, raw = r.settingsCall("GET", "/api/v1/bank-applications", "", "", r.admin())
	note(code, raw)
	code, _, raw = r.settingsCall("GET", "/api/v1/bank-applications/alpha", "", "", r.admin())
	note(code, raw)
	for _, bad := range []string{"SENTINEL-bad-key-text", keys.pem[0][:60]} {
		code, _, raw = r.settingsCall("PATCH", "/api/v1/bank-applications/alpha", jsonString(map[string]any{"private_key": bad}), "2", r.root())
		note(code, raw)
	}
	code, _, raw = r.settingsCall("DELETE", "/api/v1/bank-applications/alpha", "", "2", r.root())
	note(code, raw)
	if code != 204 {
		t.Fatalf("delete: %d %s", code, raw)
	}

	// Audit rows: names only.
	var all []string
	actions := map[string]int{}
	for _, row := range r.rows(t, "SELECT action, coalesce(target_type,''), coalesce(target_id,''), coalesce(details,'') FROM audit_log ORDER BY id") {
		actions[row[0]]++
		all = append(all, strings.Join(row, " "))
		if strings.HasPrefix(row[0], "bank_application.") && strings.Contains(row[3], "SENTINEL") {
			t.Errorf("audit detail holds a value: %s", row[3])
		}
	}
	for _, row := range all {
		if strings.Contains(row, "SENTINEL-path-bank") {
			t.Errorf("an audit row holds the address: %s", row)
		}
	}
	for _, a := range []string{"bank_application.created", "bank_application.updated", "bank_application.deleted", "integration_secret.set", "integration_secret.cleared"} {
		if actions[a] == 0 {
			t.Errorf("no %s audit entry (have %v)", a, actions)
		}
	}
	if actions["integration_secret.set"] != 2 {
		t.Errorf("integration_secret.set entries: %d", actions["integration_secret.set"])
	}
	upd := r.text(t, "SELECT details FROM audit_log WHERE action = 'bank_application.updated'")
	if !strings.Contains(upd, "private_key") || !strings.Contains(upd, "enabled") {
		t.Errorf("the update names its fields: %s", upd)
	}

	// Database columns: re-create an application and read every stored text.
	if code, _, raw = r.create(t, jsonString(map[string]any{"name": "alpha", "mode": "app", "app_id": appUUIDApp, "private_key": keys.pem[0]}), r.root()); code != 201 {
		t.Fatalf("re-create: %d %s", code, raw)
	}
	for _, row := range r.rows(t, "SELECT sealed FROM integration_secrets UNION ALL SELECT name || app_id || coalesce(base_url,'') || public_key_sha256 FROM bank_applications") {
		all = append(all, row[0])
	}
	all = append(all, bodies...)
	all = append(all, r.log.String())
	for _, text := range all {
		for _, n := range needles {
			if strings.Contains(text, n) {
				t.Fatalf("a private key fragment appears in: %.200s", text)
			}
		}
	}
	// The address is an egress value: the audit log and the log name the member only.
	if strings.Contains(r.log.String(), "SENTINEL-path-bank") {
		t.Error("the log holds the address")
	}
	// The log redactor masks the key if something logs it by mistake.
	if got := r.redactor.Text("oops " + pemBody(keys.pem[0])); strings.Contains(got, needles[0]) {
		t.Errorf("the redactor does not know the key: %s", got)
	}
}

// The scheduler follows the registry: after a rebuild it is given the new
// adapters.
//
// The rig binds the scheduler the way ledger serve does (bindBanking), and no
// banking-group write happens in this test: the scheduler must follow the
// application writes alone.
func TestBankApplicationsReachTheScheduler(t *testing.T) {
	r := newAppsRig(t, nil)
	keys := testEBKeys()
	if _, ok := r.sched.Providers()["alpha"]; ok {
		t.Fatal("the scheduler has the application before it exists")
	}
	code, app, raw := r.create(t, r.createBody("alpha", "app", appUUIDApp, 0), r.root())
	if code != 201 {
		t.Fatalf("create: %d %s", code, raw)
	}
	first, ok := r.sched.Providers()["alpha"]
	if !ok || first != r.live.Providers()["alpha"] {
		t.Fatalf("after create the scheduler's providers are not the live ones: %v", r.sched.Providers())
	}
	// A new key builds a new adapter, and the scheduler is given it.
	code, app, raw = r.settingsCall("PATCH", "/api/v1/bank-applications/alpha", jsonString(map[string]any{"private_key": keys.pem[1]}), appVersion(app), r.root())
	if code != 200 {
		t.Fatalf("replace key: %d %s", code, raw)
	}
	second := r.sched.Providers()["alpha"]
	if second == nil || second == first || second != r.live.Providers()["alpha"] {
		t.Errorf("after the key replacement the scheduler still has the old adapter")
	}
	// Disabling takes it out of the scheduler's map.
	if code, app, raw = r.settingsCall("PATCH", "/api/v1/bank-applications/alpha", `{"enabled":false}`, appVersion(app), r.root()); code != 200 {
		t.Fatalf("disable: %d %s", code, raw)
	}
	if _, ok := r.sched.Providers()["alpha"]; ok {
		t.Error("a disabled application is still in the scheduler's providers")
	}
	// Enabling puts it back; deleting takes it out again.
	if code, app, raw = r.settingsCall("PATCH", "/api/v1/bank-applications/alpha", `{"enabled":true}`, appVersion(app), r.root()); code != 200 {
		t.Fatalf("enable: %d %s", code, raw)
	}
	if _, ok := r.sched.Providers()["alpha"]; !ok {
		t.Error("an enabled application is not in the scheduler's providers")
	}
	if code, _, raw = r.settingsCall("DELETE", "/api/v1/bank-applications/alpha", "", appVersion(app), r.root()); code != 204 && code != 200 {
		t.Fatalf("delete: %d %s", code, raw)
	}
	if _, ok := r.sched.Providers()["alpha"]; ok {
		t.Error("a deleted application is still in the scheduler's providers")
	}
}

// insertConnection records a connection made through the application name.
func (r *appsRig) insertConnectionAs(t *testing.T, id, application, mode, env string) {
	t.Helper()
	r.exec(t, `INSERT INTO bank_connections (id, provider, application, mode, environment, account_access, institution_id, institution_name, institution_country, status, session_reference, consent_expires_at, consent_granted_at, created_at, updated_at)
VALUES (?, 'enablebanking', ?, ?, ?, 'all', 'Example Bank', 'Example Bank', 'FI', 'active', 'synthetic-session', '2099-01-01T00:00:00.000000000Z', '2026-02-04T03:04:05.000000000Z', '2026-02-04T03:04:05.000000000Z', '2026-02-04T03:04:05.000000000Z')`, id, application, mode, env)
}

// A name that connections already record (C-S7-name-adoption): created or
// renamed to with the same mode and environment, the application adopts them
// and the audit log says so; with another mode or environment it is refused.
func TestBankApplicationNameAdoption(t *testing.T) {
	r := newAppsRig(t, nil)
	r.insertConnectionAs(t, "01JD3Y4C8V9M2Q7W5R6T0XZC0A", "orphan", "app", "production")
	r.insertConnectionAs(t, "01JD3Y4C8V9M2Q7W5R6T0XZC0B", "orphan", "app", "production")
	r.insertConnectionAs(t, "01JD3Y4C8V9M2Q7W5R6T0XZC0C", "other", "developer", "sandbox")
	body := func(name, mode, appID, env string) string {
		return jsonString(map[string]any{"name": name, "mode": mode, "app_id": appID, "environment": env, "base_url": r.eb.srv.URL, "private_key": testEBKeys().pem[0]})
	}
	adopted := func() []string {
		var out []string
		for _, row := range r.rows(t, "SELECT details FROM audit_log WHERE action = 'bank_application.adopted' ORDER BY id") {
			out = append(out, row[0])
		}
		return out
	}
	count := func() string { return r.text(t, "SELECT count(*) FROM bank_applications") }

	// Create: another mode, or another environment, is refused; nothing is written.
	for _, c := range [][3]string{{"developer", appUUIDDev, "production"}, {"app", appUUIDApp, "sandbox"}} {
		code, _, raw := r.create(t, body("orphan", c[0], c[1], c[2]), r.root())
		if code != 409 || !strings.Contains(raw, "bank_application_name_in_use") {
			t.Errorf("create %v: %d %s", c, code, raw)
		}
	}
	if count() != "0" || len(adopted()) != 0 {
		t.Fatalf("a refused create wrote something: %s applications, %d adoptions", count(), len(adopted()))
	}
	// Create with the recorded mode and environment is adopted.
	code, orphan, raw := r.create(t, body("orphan", "app", appUUIDApp, "production"), r.root())
	if code != 201 {
		t.Fatalf("create adopting: %d %s", code, raw)
	}
	got := adopted()
	if len(got) != 1 || !strings.Contains(got[0], `"connections":"2"`) || !strings.Contains(got[0], `"name":"orphan"`) {
		t.Fatalf("adopted audit: %v", got)
	}
	for _, leak := range []string{appUUIDApp, r.eb.srv.URL, "PRIVATE KEY"} {
		if strings.Contains(got[0], leak) {
			t.Errorf("the adoption event holds %q", leak)
		}
	}

	// Rename: a stored application without connections renames to a recorded name.
	code, beta, raw := r.create(t, body("beta", "app", appUUIDApp, "sandbox"), r.root())
	if code != 201 {
		t.Fatalf("create beta: %d %s", code, raw)
	}
	code, _, raw = r.settingsCall("PATCH", "/api/v1/bank-applications/beta", `{"name":"other"}`, appVersion(beta), r.root())
	if code != 409 || !strings.Contains(raw, "bank_application_name_in_use") {
		t.Errorf("rename to a name with another mode: %d %s", code, raw)
	}
	if n := r.text(t, "SELECT count(*) FROM bank_applications WHERE name = 'beta'"); n != "1" {
		t.Error("a refused rename changed the row")
	}
	code, gamma, raw := r.create(t, body("gamma", "developer", appUUIDDev, "sandbox"), r.root())
	if code != 201 {
		t.Fatalf("create gamma: %d %s", code, raw)
	}
	code, renamed, raw := r.settingsCall("PATCH", "/api/v1/bank-applications/gamma", `{"name":"other"}`, appVersion(gamma), r.root())
	if code != 200 || renamed["name"] != "other" {
		t.Fatalf("rename adopting: %d %s", code, raw)
	}
	got = adopted()
	if len(got) != 2 || !strings.Contains(got[1], `"connections":"1"`) || !strings.Contains(got[1], `"name":"other"`) {
		t.Fatalf("adopted audit after the rename: %v", got)
	}
	// The adopted application is now the one its connections use.
	if code, _, raw := r.settingsCall("DELETE", "/api/v1/bank-applications/orphan", "", appVersion(orphan), r.root()); code != 409 {
		t.Errorf("delete of an application with connections: %d %s", code, raw)
	}
}

// Stored applications are built at start, as ledger serve does it: a new
// registry over the same database has them in force after one Reload, and a
// configured slot listed beside them carries the layer that sets it and the
// key's fingerprint.
func TestBankApplicationsAreBuiltAtStart(t *testing.T) {
	r := newAppsRig(t, nil)
	keys := testEBKeys()
	r.eb.register(appUUIDApp, keys.key[0])
	if code, _, raw := r.create(t, r.createBody("alpha", "app", appUUIDApp, 0), r.root()); code != 201 {
		t.Fatalf("create: %d %s", code, raw)
	}
	if code, _, raw := r.create(t, jsonString(map[string]any{"name": "off", "mode": "developer", "app_id": appUUIDDev, "enabled": false, "private_key": keys.pem[1]}), r.root()); code != 201 {
		t.Fatalf("create disabled: %d %s", code, raw)
	}
	restarted := newBankingLive(r.settings.Snapshot().Config().Banking, nil)
	restarted.SetApps(r.bankApps.Runtime)
	if err := restarted.Reload(context.Background()); err != nil {
		t.Fatal(err)
	}
	provs := restarted.Providers()
	if _, ok := provs["alpha"]; !ok || len(provs) != 1 {
		t.Errorf("providers after a restart: %v", provs)
	}
	if st := restarted.Status("off"); st.State != "applied" {
		t.Errorf("a disabled application has nothing to apply: %+v", st)
	}

	cfg := config.EnableBanking{BaseURL: r.eb.srv.URL, App: config.EnableBankingApp{Enabled: true, AppID: appUUIDApp, Environment: "production", PrivateKey: keys.pem[0]}}
	built, err := bankingProviders(cfg)
	if err != nil {
		t.Fatal(err)
	}
	got := configuredBankApps(cfg, built, r.settings.Snapshot())
	if len(got) != 1 || got[0].Name != "enablebanking-app" || got[0].Key != "banking.enable_banking.app" || got[0].PublicKeySHA256 != fingerprint(keys.key[0]) || got[0].Layer == "" {
		t.Errorf("configured applications: %+v", got)
	}
}

// Disabling an application shows its connections as disconnected until it is
// enabled again; nothing stored changes.
func TestDisabledApplicationShowsItsConnectionsDisconnected(t *testing.T) {
	// The rig's scheduler never runs a pass, so what the answers say about the
	// schedule is the API's own, with background refresh on and off.
	for name, env := range map[string]map[string]string{"refresh on": nil, "refresh off": {"LEDGER_BANKING_REFRESH_ENABLED": "false"}} {
		t.Run(name, func(t *testing.T) { testDisabledApplication(t, env) })
	}
}

func testDisabledApplication(t *testing.T, env map[string]string) {
	r := newAppsRig(t, env)
	if code, _, raw := r.create(t, r.createBody("alpha", "app", appUUIDApp, 0), r.root()); code != 201 {
		t.Fatalf("create: %d %s", code, raw)
	}
	const id = "01JD3Y4C8V9M2Q7W5R6T0XZC0D"
	r.exec(t, `INSERT INTO bank_connections (id, provider, application, mode, environment, account_access, institution_id, institution_name, institution_country, status, session_reference, consent_expires_at, consent_granted_at, created_at, updated_at)
VALUES (?, 'enablebanking', 'alpha', 'app', 'production', 'all', 'Example Bank', 'Example Bank', 'FI', 'active', 'synthetic-session', '2099-01-01T00:00:00.000000000Z', '2026-02-04T03:04:05.000000000Z', '2026-02-04T03:04:05.000000000Z', '2026-02-04T03:04:05.000000000Z')`, id)
	r.exec(t, `INSERT INTO bank_accounts (id, connection_id, provider, external_id, name, currency, first_seen_at, last_seen_at)
VALUES ('01JD3Y4C8V9M2Q7W5R6T0XZC0E', ?, 'enablebanking', 'synthetic-account', 'Everyday', 'EUR', '2026-02-04T03:04:05.000000000Z', '2026-02-04T03:04:05.000000000Z')`, id)
	r.exec(t, `INSERT INTO bank_balance_snapshots (id, account_id, balance_type, provider_type, amount, currency, obtained_at)
VALUES ('01JD3Y4C8V9M2Q7W5R6T0XZC0F', '01JD3Y4C8V9M2Q7W5R6T0XZC0E', 'booked', 'CLBD', '12.34', 'EUR', '2026-02-04T03:04:05.000000000Z')`)
	// counted is the account's outlook figures: a switched-off application
	// does not take a balance out of them (ADR-0112).
	counted := func() {
		t.Helper()
		code, o, raw := r.settingsCall("GET", "/api/v1/outlook", "", "", r.admin())
		if code != 200 || !strings.Contains(raw, `"not_counted_reason":null`) || !strings.Contains(raw, `"balance":{"amount":"12.34","currency":"EUR"}`) {
			t.Errorf("the outlook must count the account: %d %v %s", code, o, raw)
		}
	}
	status := func() string {
		t.Helper()
		code, c, raw := r.settingsCall("GET", "/api/v1/bank-connections/"+id, "", "", r.admin())
		if code != 200 {
			t.Fatalf("connection: %d %s", code, raw)
		}
		s := c["status"].(string) + "/" + c["freshness"].(string)
		if sched, ok := c["schedule"].(map[string]any); ok {
			s += "/" + sched["state"].(string)
		}
		return s
	}
	if got := status(); !strings.HasPrefix(got, "active/") || strings.Contains(got, "no_provider") {
		t.Fatalf("with the application in force: %s", got)
	}
	if code, _, raw := r.settingsCall("PATCH", "/api/v1/bank-applications/alpha", `{"enabled":false}`, "1", r.root()); code != 200 {
		t.Fatalf("disable: %d %s", code, raw)
	}
	if got := status(); got != "disconnected/disconnected/no_provider" {
		t.Errorf("with the application disabled: %s", got)
	}
	counted()
	if stored := r.text(t, "SELECT status FROM bank_connections WHERE id = ?", id); stored != "active" {
		t.Errorf("the stored status changed: %s", stored)
	}
	if code, _, raw := r.settingsCall("POST", "/api/v1/bank-connections/"+id+"/refresh", "", "", r.admin()); code != 404 && code != 409 {
		t.Errorf("refresh with the application disabled: %d %s", code, raw)
	}
	if code, _, raw := r.settingsCall("PATCH", "/api/v1/bank-applications/alpha", `{"enabled":true}`, "2", r.root()); code != 200 {
		t.Fatalf("enable: %d %s", code, raw)
	}
	if got := status(); !strings.HasPrefix(got, "active/") || strings.Contains(got, "no_provider") {
		t.Errorf("with the application enabled again: %s", got)
	}
	// Disconnected by the person while the application is off: not only off.
	r.exec(t, "UPDATE bank_connections SET status = 'disconnected' WHERE id = ?", id)
	if code, _, raw := r.settingsCall("PATCH", "/api/v1/bank-applications/alpha", `{"enabled":false}`, "3", r.root()); code != 200 {
		t.Fatalf("disable again: %d %s", code, raw)
	}
	if got := status(); strings.Contains(got, "no_provider") {
		t.Errorf("disconnected by the person, application off: %s", got)
	}
}
