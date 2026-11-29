package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/config"
	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/authz"
	domsettings "github.com/aurimasniekis/go-ledger/internal/domain/settings"
	"github.com/aurimasniekis/go-ledger/internal/httpapi"
	"github.com/aurimasniekis/go-ledger/internal/logging"
	"github.com/aurimasniekis/go-ledger/internal/oidc/oidctest"
	"github.com/aurimasniekis/go-ledger/internal/redact"
	"github.com/aurimasniekis/go-ledger/internal/settings"
	"github.com/aurimasniekis/go-ledger/internal/store"
)

// authSettingsEnv is ledger serve's API stack with the auth and oidc settings
// groups live (ADR-0066, task S5): the settings service, the appliers that
// rebuild the sign-in policy and single sign-on, and the usable-OIDC guard,
// against a local fake identity provider. Single sign-on starts off; tests
// turn it on through the API.
type authSettingsEnv struct {
	*oidcEnv
	svc  *settings.Service
	live *httpapi.LiveOIDC
	red  *redact.Redactor
	// onDiscover, when set, runs at the start of each discovery the
	// usable-OIDC guard makes, before the provider is asked.
	onDiscover atomic.Pointer[func()]
}

// discoverer is discoverOIDC behind the onDiscover hook.
func (e *authSettingsEnv) discoverer() func(context.Context, config.AuthOIDC) error {
	return func(ctx context.Context, c config.AuthOIDC) error {
		if h := e.onDiscover.Load(); h != nil {
			(*h)()
		}
		return discoverOIDC(ctx, c)
	}
}

// newAuthSettingsEnv builds the stack. env is the configuration's
// environment; seed, when set, runs on the database before the settings
// service opens (for example to store settings sealed with another
// key-encryption key).
func newAuthSettingsEnv(t *testing.T, env map[string]string, seed func(db *store.DB, al *store.AuditLog), opts settings.Options) *authSettingsEnv {
	t.Helper()
	op := oidctest.New(t)
	out := &authSettingsEnv{red: redact.New()}
	e := newSignInEnvWith(t, nil, func(e *signInEnv, _ config.Auth) {
		op.Now = e.clock.now
		if seed != nil {
			seed(e.db, e.al)
		}
		opts.Redact = out.red.Add
		// The stored layer stamps writes with the test clock, which the
		// sessions' authentication times follow.
		opts.Now = e.clock.now
		svc, _ := newSettingsRigOpts(t, e.db, e.al, env, opts)
		out.svc = svc
		e.parts.settings = svc
		log, err := logging.New(e.log, "debug", "json", out.red)
		if err != nil {
			t.Fatal(err)
		}
		// As ledger serve: the policy in force is the snapshot's, single
		// sign-on is built from it (off while its secret does not open), and
		// both follow later writes.
		if err := e.parts.auth.Apply(authConfig(svc.Snapshot().Config().Auth)); err != nil {
			t.Fatal(err)
		}
		d, _, _ := liveOIDCDeps(svc.Snapshot(), nil, e.clock.now)
		out.live = httpapi.NewLiveOIDC(d)
		e.parts.oidc = out.live
		t.Cleanup(bindAuth(svc, e.parts.auth, out.live, discoverOIDC, e.clock.now, log))
		t.Cleanup(svc.Guard(signInGuard(e.parts.auth, func(ctx context.Context) (domsettings.CredentialStamp, error) {
			return svc.CredentialStamp(ctx, "oidc")
		}, out.discoverer(), log), "auth", "oidc"))
		e.parts.auth.SetPolicyLock(policyLock(svc))
		t.Cleanup(func() { e.parts.auth.SetPolicyLock(nil) })
	})
	out.oidcEnv = &oidcEnv{signInEnv: e, op: op}
	return out
}

// write sends a merge patch to a settings group at its current version.
func (e *authSettingsEnv) write(group, body string, b *browser, hdr map[string]string) (int, map[string]any, string) {
	e.t.Helper()
	v := fmt.Sprint(e.svc.Snapshot().Group(group).Version)
	w := e.req("PATCH", "/api/v1/settings/"+group, body, b, merge(hdr, ifMatch(v)))
	var out map[string]any
	_ = json.Unmarshal(w.Body.Bytes(), &out)
	return w.Code, out, w.Body.String()
}

// oidcOn is the patch that turns single sign-on on with the fake provider.
func (e *authSettingsEnv) oidcOn() string {
	return `{"enabled":true,"name":"Test IdP","issuer":"` + e.op.Issuer + `","client_id":"` + oidctest.ClientID +
		`","client_secret":"` + oidctest.ClientSecret + `","redirect_url":"` + oidcRedirect + `","clock_skew":"1m"}`
}

type methodsJSON struct {
	Password struct {
		Enabled bool `json:"enabled"`
	} `json:"password"`
	OIDC struct {
		Enabled bool    `json:"enabled"`
		Name    *string `json:"name"`
	} `json:"oidc"`
}

func (e *authSettingsEnv) methods() methodsJSON {
	e.t.Helper()
	w := e.req("GET", "/api/v1/auth/methods", "", nil, nil)
	var m methodsJSON
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &m) != nil {
		e.t.Fatalf("methods: %d %s", w.Code, w.Body.String())
	}
	return m
}

func applyState(body map[string]any) (string, string) {
	as, _ := body["apply_state"].(map[string]any)
	s, _ := as["state"].(string)
	c, _ := as["code"].(string)
	return s, c
}

// fieldsOf lists the fields a validation_failed answer names.
func fieldsOf(body map[string]any) []string {
	var out []string
	if f, ok := body["field"].(string); ok && f != "" {
		out = append(out, f)
	}
	errs, _ := body["errors"].([]any)
	for _, x := range errs {
		if m, ok := x.(map[string]any); ok {
			if f, _ := m["field"].(string); f != "" {
				out = append(out, f)
			}
		}
	}
	return out
}

func hasField(body map[string]any, f string) bool {
	for _, x := range fieldsOf(body) {
		if x == f {
			return true
		}
	}
	return false
}

// sessionAuthMethod reads how a session last authenticated, straight from
// the database.
func (e *authSettingsEnv) sessionAuthMethod(b *browser) (started, last string) {
	e.t.Helper()
	w := e.req("GET", "/api/v1/auth/session", "", b, nil)
	var cs currentSession
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &cs) != nil {
		e.t.Fatalf("session: %d %s", w.Code, w.Body.String())
	}
	err := e.db.ReadTx(context.Background(), func(ctx context.Context, tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "SELECT method, authenticated_method FROM sessions WHERE id = ?", cs.Session.ID).Scan(&started, &last)
	})
	if err != nil {
		e.t.Fatal(err)
	}
	return started, last
}

// The auth group applies without a restart (ADR-0066 point 16): sign-in
// limits, the idle and absolute timeouts (a shorter one ends older sessions,
// a longer one never extends a session), the re-authentication window,
// required two-factor authentication and the password policy, each from the
// next request. The audit entries name fields, never values.
func TestAuthGroupAppliesLive(t *testing.T) {
	e := newAuthSettingsEnv(t, nil, nil, settings.Options{})
	alice, _ := e.signIn("alice")
	// Sign-in limits: two failures now block the account.
	if code, body, raw := e.write("auth", `{"sign_in.account_max_failures":2,"password.min_length":20}`, alice, nil); code != 200 {
		t.Fatalf("PATCH auth: %d %s", code, raw)
	} else if s, _ := applyState(body); s != settings.Applied {
		t.Errorf("apply state %s", raw)
	}
	for range 2 {
		if w := e.req("POST", "/api/v1/auth/sign-in", signInBody("bob", "wrong password here"), nil, nil); w.Code != 401 {
			t.Fatalf("wrong password: %d %s", w.Code, w.Body.String())
		}
	}
	if w := e.req("POST", "/api/v1/auth/sign-in", signInBody("bob", testPassword), nil, nil); w.Code != 429 {
		t.Fatalf("third attempt under a limit of two: %d %s", w.Code, w.Body.String())
	}
	if e.parts.auth.Config().Policy.MinBytes != 20 {
		t.Errorf("password policy not applied: %+v", e.parts.auth.Config().Policy)
	}
	// Re-authentication window: one minute.
	if code, _, raw := e.write("auth", `{"session.reauth_window":"1m"}`, alice, nil); code != 200 {
		t.Fatalf("PATCH reauth_window: %d %s", code, raw)
	}
	e.clock.advance(2 * time.Minute)
	if code, body, raw := e.write("auth", `{"password.min_length":21}`, alice, nil); code != 403 || body["code"] != "reauthentication_required" {
		t.Fatalf("a 2-minute-old sign-in under a 1-minute window: %d %s", code, raw)
	}
	if w := e.req("POST", "/api/v1/auth/reauthenticate", `{"password":"`+testPassword+`"}`, alice, nil); w.Code != 200 {
		t.Fatalf("reauthenticate: %d %s", w.Code, w.Body.String())
	}
	// Idle timeout: five minutes. alice stays active, carol (bob) does not.
	e.clock.advance(15 * time.Minute) // the account block of bob ends
	alice, _ = e.signIn("alice")
	bob, _ := e.signIn("bob")
	if code, _, raw := e.write("auth", `{"session.idle_timeout":"5m","session.reauth_window":"10m"}`, alice, nil); code != 200 {
		t.Fatalf("PATCH idle_timeout: %d %s", code, raw)
	}
	e.clock.advance(3 * time.Minute)
	if w := e.req("GET", "/api/v1/auth/session", "", alice, nil); w.Code != 200 {
		t.Fatalf("alice after 3 minutes: %d", w.Code)
	}
	e.clock.advance(3 * time.Minute)
	if w := e.req("GET", "/api/v1/auth/session", "", bob, nil); w.Code != 401 {
		t.Fatalf("bob idle for 6 minutes under a 5-minute timeout: %d", w.Code)
	}
	if w := e.req("GET", "/api/v1/auth/session", "", alice, nil); w.Code != 200 {
		t.Fatalf("alice used 3 minutes ago: %d", w.Code)
	}
	// Absolute timeout: a shorter one ends sessions that are already older.
	alice, _ = e.signIn("alice")
	if code, _, raw := e.write("auth", `{"session.absolute_timeout":"20m"}`, alice, nil); code != 200 {
		t.Fatalf("PATCH absolute_timeout: %d %s", code, raw)
	}
	for range 4 {
		e.clock.advance(4 * time.Minute)
		if w := e.req("GET", "/api/v1/auth/session", "", alice, nil); w.Code != 200 {
			t.Fatalf("alice before 20 minutes: %d", w.Code)
		}
	}
	e.clock.advance(4 * time.Minute)
	if w := e.req("GET", "/api/v1/auth/session", "", alice, nil); w.Code != 401 {
		t.Fatalf("alice past a shortened absolute timeout: %d", w.Code)
	}
	// A longer one never extends a session past what it was issued with.
	alice, _ = e.signIn("alice")
	var cs currentSession
	w := e.req("GET", "/api/v1/auth/session", "", alice, nil)
	_ = json.Unmarshal(w.Body.Bytes(), &cs)
	issued := cs.Session.ExpiresAt
	if code, _, raw := e.write("auth", `{"session.absolute_timeout":"24h"}`, alice, nil); code != 200 {
		t.Fatalf("PATCH absolute_timeout 24h: %d %s", code, raw)
	}
	w = e.req("GET", "/api/v1/auth/session", "", alice, nil)
	_ = json.Unmarshal(w.Body.Bytes(), &cs)
	if !cs.Session.ExpiresAt.Equal(issued) || !issued.Equal(e.clock.now().Add(20*time.Minute)) {
		t.Errorf("expiry %v, issued %v", cs.Session.ExpiresAt, issued)
	}
	// Required two-factor authentication: bob (no authenticator) is confined
	// to enrolment from his next request.
	bob, _ = e.signIn("bob")
	if w := e.req("GET", "/api/v1/commitments", "", bob, nil); w.Code != 200 {
		t.Fatalf("bob before require_2fa: %d %s", w.Code, w.Body.String())
	}
	if code, _, raw := e.write("auth", `{"require_2fa":true}`, alice, nil); code != 200 {
		t.Fatalf("PATCH require_2fa: %d %s", code, raw)
	}
	if w := e.req("GET", "/api/v1/commitments", "", bob, nil); w.Code != 403 || errCode(w.Body.String()) != "two_factor_enrollment_required" {
		t.Fatalf("bob after require_2fa: %d %s", w.Code, w.Body.String())
	}
	// Audit: the group and member names, never a value.
	g, _ := domsettings.Lookup("auth")
	n := 0
	for _, r := range e.auditActions(audit.SettingsUpdated) {
		if r.Details["group"] != "auth" {
			continue
		}
		n++
		for _, f := range strings.Split(r.Details["fields"], ",") {
			if _, ok := g.Member(f); !ok || len(r.Details) != 2 {
				t.Errorf("audit details %v", r.Details)
			}
		}
	}
	if n != 6 {
		t.Errorf("%d settings.updated entries for auth, want 6", n)
	}
}

// The oidc group is rebuilt live (ADR-0066 point 16): turning single sign-on
// on, renaming it and turning it off apply from the next request; a rebuild
// whose discovery fails reports the group failed (point 17) and a later
// write recovers it. The client secret is write-only: it never appears in a
// response, a log line, the audit log or the database in clear.
func TestOIDCGroupIsRebuiltLive(t *testing.T) {
	e := newAuthSettingsEnv(t, nil, nil, settings.Options{})
	if m := e.methods(); m.OIDC.Enabled {
		t.Fatal("single sign-on is on before it was configured")
	}
	alice, _ := e.signIn("alice")
	var bodies []string
	code, body, raw := e.write("oidc", e.oidcOn(), alice, nil)
	bodies = append(bodies, raw)
	if code != 200 || body["client_secret_set"] != true || body["client_secret_source"] != "api" {
		t.Fatalf("turn on: %d %s", code, raw)
	}
	if s, _ := applyState(body); s != settings.Applied {
		t.Errorf("apply state %s", raw)
	}
	if m := e.methods(); !m.OIDC.Enabled || m.OIDC.Name == nil || *m.OIDC.Name != "Test IdP" || !m.Password.Enabled {
		t.Fatalf("methods after turning on: %+v", m)
	}
	// It works: link, then sign in with the provider.
	if w := e.link(alice); w.Code != 303 || location(w) != "/?oidc=linked" {
		t.Fatalf("link: %d %s", w.Code, location(w))
	}
	b := e.sessionFrom(e.signInOIDC())
	if started, last := e.sessionAuthMethod(b); started != "oidc" || last != "oidc" {
		t.Errorf("OIDC session: started %s, last %s", started, last)
	}
	// A rename applies at once.
	code, _, raw = e.write("oidc", `{"name":"Corp SSO"}`, alice, nil)
	bodies = append(bodies, raw)
	if code != 200 {
		t.Fatalf("rename: %d %s", code, raw)
	}
	if m := e.methods(); *m.OIDC.Name != "Corp SSO" {
		t.Errorf("name %q", *m.OIDC.Name)
	}
	// Discovery fails after the commit: stored, failed, single sign-on in
	// force with the new settings (the previous instance is not kept).
	e.op.DiscoveryIssuer = "https://elsewhere.example.com"
	code, body, raw = e.write("oidc", `{"name":"Broken SSO"}`, alice, nil)
	bodies = append(bodies, raw)
	if s, c := applyState(body); code != 200 || s != settings.Failed || c != "discovery_failed" {
		t.Fatalf("failed rebuild: %d %s", code, raw)
	}
	if m := e.methods(); *m.OIDC.Name != "Broken SSO" {
		t.Errorf("name %q", *m.OIDC.Name)
	}
	e.op.DiscoveryIssuer = ""
	code, body, raw = e.write("oidc", `{"name":"Corp SSO"}`, alice, nil)
	bodies = append(bodies, raw)
	if s, _ := applyState(body); code != 200 || s != settings.Applied {
		t.Fatalf("recovered rebuild: %d %s", code, raw)
	}
	if w := e.signInOIDC(); cookieValue(w, httpapi.SessionCookie) == "" {
		t.Fatalf("sign-in after the rebuild: %s", location(w))
	}
	// Off: the routes answer as not configured from the next request.
	code, _, raw = e.write("oidc", `{"enabled":false}`, alice, nil)
	bodies = append(bodies, raw)
	if code != 200 {
		t.Fatalf("turn off: %d %s", code, raw)
	}
	if m := e.methods(); m.OIDC.Enabled {
		t.Error("single sign-on still on")
	}
	if w := e.req("GET", httpapi.OIDCAuthorizePath, "", nil, nil); location(w) != "/sign-in?oidc_error=not_configured" {
		t.Errorf("authorize while off: %s", location(w))
	}
	// The secret, nowhere.
	w := e.req("GET", "/api/v1/settings/oidc", "", alice, nil)
	bodies = append(bodies, w.Body.String())
	all, _ := e.al.List(context.Background(), audit.Filter{Limit: 500})
	for _, a := range all {
		bodies = append(bodies, fmt.Sprint(a.Details))
	}
	bodies = append(bodies, e.log.String(), dumpDatabase(t, e.db))
	for i, s := range bodies {
		if strings.Contains(s, oidctest.ClientSecret) {
			t.Errorf("the client secret is in output %d", i)
		}
	}
	if n := len(e.auditActions(audit.IntegrationSecretSet)); n != 1 {
		t.Errorf("integration_secret.set %d times", n)
	}
}

// An unreadable stored client secret starts the server with single sign-on
// off (C-S2-unreadable); writing the secret again through the API brings it
// back live, with no restart.
func TestOIDCComesBackLiveWhenAnUnreadableSecretIsRewritten(t *testing.T) {
	var seeded *settings.Service
	op := oidctest.New(t)
	seed := func(db *store.DB, al *store.AuditLog) {
		// Stored with another key-encryption key: the secret does not open.
		seeded, _ = newSettingsRigOpts(t, db, al, nil, settings.Options{KEK: settingsSecret + "-old-kek"})
		body := map[string]json.RawMessage{"enabled": json.RawMessage("true"), "name": json.RawMessage(`"Test IdP"`),
			"issuer": json.RawMessage(`"` + op.Issuer + `"`), "client_id": json.RawMessage(`"` + oidctest.ClientID + `"`),
			"client_secret": json.RawMessage(`"` + oidctest.ClientSecret + `"`), "redirect_url": json.RawMessage(`"` + oidcRedirect + `"`),
			"clock_skew": json.RawMessage(`"1m"`)}
		if _, err := seeded.Update(context.Background(), audit.System, "oidc", 1, body); err != nil {
			t.Fatal(err)
		}
	}
	e := newAuthSettingsEnv(t, nil, seed, settings.Options{})
	e.op = op
	op.Now = e.clock.now
	if e.live.Current() != nil || e.methods().OIDC.Enabled {
		t.Fatal("single sign-on is on with an unreadable client secret")
	}
	if st := e.svc.ApplyState("oidc"); st.State != settings.Failed || st.Code != settings.CodeSecretUnreadable {
		t.Fatalf("apply state %+v", st)
	}
	alice, _ := e.signIn("alice")
	// Another member cannot be applied without the secret.
	if code, body, raw := e.write("oidc", `{"name":"Renamed"}`, alice, nil); code != 409 || body["code"] != "secret_unreadable" {
		t.Fatalf("rename with an unreadable secret: %d %s", code, raw)
	}
	code, body, raw := e.write("oidc", `{"client_secret":"`+oidctest.ClientSecret+`"}`, alice, nil)
	if s, _ := applyState(body); code != 200 || s != settings.Applied || body["client_secret_state"] != "ok" {
		t.Fatalf("rewrite the secret: %d %s", code, raw)
	}
	if m := e.methods(); !m.OIDC.Enabled {
		t.Fatal("single sign-on did not come back")
	}
	if w := e.link(alice); location(w) != "/?oidc=linked" {
		t.Fatalf("link: %s", location(w))
	}
	if w := e.signInOIDC(); cookieValue(w, httpapi.SessionCookie) == "" {
		t.Fatalf("sign-in: %s", location(w))
	}
}

// reauthOIDC re-authenticates b's session with the provider.
func (e *authSettingsEnv) reauthOIDC(b *browser) {
	e.t.Helper()
	// A re-authentication proves the credentials only when it is later than
	// the last change to them, which the test clock must show.
	e.clock.advance(time.Second)
	u, c := e.start("/api/v1/auth/oidc/reauthenticate", b)
	if w, _ := e.callback(u, c); location(w) != "/?oidc=reauthenticated" {
		e.t.Fatalf("OIDC re-authentication: %s", location(w))
	}
}

// recoverySession signs userID in with a recovery link issued on the host.
func (e *authSettingsEnv) recoverySession(userID string) *browser {
	e.t.Helper()
	tok, _, err := e.parts.auth.IssueRecoverySignIn(context.Background(), userID, 10*time.Minute)
	if err != nil {
		e.t.Fatal(err)
	}
	r := httptest.NewRequest("POST", "/api/v1/auth/recovery-sign-in", strings.NewReader(url.Values{"token": {tok}}.Encode()))
	r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	r.RemoteAddr = "192.0.2.10:4000"
	w := httptest.NewRecorder()
	e.srv.Handler().ServeHTTP(w, r)
	return e.sessionFrom(w)
}

// A write that leaves password sign-in disabled is accepted only while single
// sign-on is usable by the person writing it (ADR-0066 point 19a): an
// identity linked for the effective issuer (or provisioning), a recent OIDC
// sign-in or OIDC re-authentication behind a session write (never a password
// or a recovery link), and discovery that succeeds before the commit. A
// refusal is 400 validation_failed naming the fields and stores nothing.
func TestPasswordSignInCanOnlyBeDisabledWithUsableOIDC(t *testing.T) {
	e := newAuthSettingsEnv(t, nil, nil, settings.Options{})
	ctx := context.Background()
	alice, _ := e.signIn("alice")
	root := e.createToken(alice, `{"name":"terraform","root":true}`)
	if code, _, raw := e.write("oidc", e.oidcOn(), alice, nil); code != 200 {
		t.Fatalf("turn single sign-on on: %d %s", code, raw)
	}
	disable := `{"password.enabled":false}`
	refused := func(name string, code int, body map[string]any, raw string, fields ...string) {
		t.Helper()
		if code != 400 || body["code"] != "validation_failed" || !hasField(body, "auth.password.enabled") {
			t.Fatalf("%s: %d %s", name, code, raw)
		}
		for _, f := range fields {
			if !hasField(body, f) {
				t.Errorf("%s: %s not named: %s", name, f, raw)
			}
		}
		if strings.Contains(raw, oidctest.ClientSecret) {
			t.Fatalf("%s: the secret is in the answer", name)
		}
	}
	auditedAuth := func() int {
		n := 0
		for _, r := range e.auditActions(audit.SettingsUpdated) {
			if r.Details["group"] == "auth" {
				n++
			}
		}
		return n
	}
	// No identity linked, password session: refused, naming the issuer.
	code, body, raw := e.write("auth", disable, alice, nil)
	refused("unlinked", code, body, raw, "auth.oidc.issuer")
	// Linked, but the recent authentication is a password check.
	e.link(alice)
	code, body, raw = e.write("auth", disable, alice, nil)
	refused("password session", code, body, raw)
	if hasField(body, "auth.oidc.issuer") {
		t.Errorf("a linked identity named the issuer: %s", raw)
	}
	if w := e.req("POST", "/api/v1/auth/reauthenticate", `{"password":"`+testPassword+`"}`, alice, nil); w.Code != 200 {
		t.Fatalf("password re-authentication: %d", w.Code)
	}
	if _, last := e.sessionAuthMethod(alice); last != "password" {
		t.Errorf("after a password re-authentication the session last authenticated with %s", last)
	}
	code, body, raw = e.write("auth", disable, alice, nil)
	refused("password re-authentication", code, body, raw)
	// After an OIDC re-authentication the session last authenticated with
	// the provider, but discovery fails: refused, nothing stored.
	e.reauthOIDC(alice)
	if started, last := e.sessionAuthMethod(alice); started != "password" || last != "oidc" {
		t.Errorf("after an OIDC re-authentication: started %s, last %s", started, last)
	}
	e.op.DiscoveryIssuer = "https://elsewhere.example.com"
	code, body, raw = e.write("auth", disable, alice, nil)
	refused("discovery failing", code, body, raw, "auth.oidc.issuer")
	if auditedAuth() != 0 || e.svc.Snapshot().Group("auth").Exists || !e.methods().Password.Enabled {
		t.Fatal("a refused write changed something")
	}
	// Discovery works: accepted.
	e.op.DiscoveryIssuer = ""
	discoveries := e.op.Discoveries.Load()
	if code, _, raw := e.write("auth", disable, alice, nil); code != 200 {
		t.Fatalf("usable single sign-on: %d %s", code, raw)
	}
	if e.op.Discoveries.Load() <= discoveries {
		t.Error("no discovery before the commit")
	}
	if m := e.methods(); m.Password.Enabled {
		t.Fatal("password sign-in still on")
	}
	if w := e.req("POST", "/api/v1/auth/sign-in", signInBody("bob", testPassword), nil, nil); w.Code == 200 {
		t.Fatal("a password sign-in worked after it was disabled")
	}
	// Passwords stay off: a write that changes who single sign-on is usable
	// by is checked. A new issuer the account is not linked for is refused.
	code, body, raw = e.write("oidc", `{"issuer":"https://other-idp.example.com"}`, alice, nil)
	refused("another issuer", code, body, raw, "auth.oidc.issuer")
	// A fresh OIDC sign-in counts as the recent authentication.
	b := e.sessionFrom(e.signInOIDC())
	if code, _, raw := e.write("oidc", `{"provisioning.enabled":true}`, b, nil); code != 200 {
		t.Fatalf("OIDC session: %d %s", code, raw)
	}
	// A recovery sign-in does not.
	rec := e.recoverySession(e.ids["alice"])
	if started, last := e.sessionAuthMethod(rec); started != "recovery" || last != "recovery" {
		t.Errorf("recovery session: %s %s", started, last)
	}
	code, body, raw = e.write("oidc", `{"provisioning.enabled":false}`, rec, nil)
	refused("recovery session", code, body, raw)
	// The root token acts as its owner: linked, accepted with no session
	// check; once the owner's link is gone (host unlink), refused, and
	// provisioning does not make up for it (C-S5-19a-provisioning).
	tok := bearer(root.Secret)
	if code, _, raw := e.write("oidc", `{"provisioning.enabled":false}`, nil, tok); code != 200 {
		t.Fatalf("root token, linked owner: %d %s", code, raw)
	}
	if err := e.parts.auth.UnlinkOIDC(ctx, authz.Principal{}, true, e.ids["alice"]); err != nil {
		t.Fatal(err)
	}
	code, body, raw = e.write("oidc", `{"provisioning.enabled":true}`, nil, tok)
	refused("root token, unlinked owner, provisioning", code, body, raw, "auth.oidc.issuer")
	// Writes that cannot change who can sign in are not checked.
	if code, _, raw := e.write("oidc", `{"name":"Unlinked SSO"}`, nil, tok); code != 200 {
		t.Fatalf("display name, unlinked owner: %d %s", code, raw)
	}
	// A secret that does not open (set behind the service's back by a
	// sealed copy from another key) is covered by the service itself; an
	// empty secret is not possible through the API. Turning single sign-on
	// off while passwords are off is refused by validation, naming both.
	code, body, raw = e.write("oidc", `{"enabled":false}`, nil, tok)
	if code != 400 || !hasField(body, "auth.password.enabled") {
		t.Fatalf("single sign-on off with passwords off: %d %s", code, raw)
	}
	// Turning passwords back on needs no single sign-on at all, even with the
	// provider down.
	e.op.Server.Close()
	if code, _, raw := e.write("auth", `{"password.enabled":true}`, nil, tok); code != 200 {
		t.Fatalf("passwords back on: %d %s", code, raw)
	}
	if !e.methods().Password.Enabled {
		t.Fatal("password sign-in still off")
	}
	if _, cs := e.signIn("bob"); cs.UserID != e.ids["bob"] {
		t.Fatal("bob cannot sign in with a password again")
	}
	// Audit: field names, never values, and the secret nowhere.
	for _, r := range e.auditActions(audit.SettingsUpdated) {
		if strings.Contains(fmt.Sprint(r.Details), "example.com") || strings.Contains(fmt.Sprint(r.Details), "SSO") {
			t.Errorf("an audit entry carries a value: %v", r.Details)
		}
	}
	if s := e.log.String() + dumpDatabase(t, e.db); strings.Contains(s, oidctest.ClientSecret) {
		t.Error("the client secret leaked")
	}
}

// The same check through DELETE: a reset of the oidc group while passwords
// are off would leave nobody able to sign in, and is refused.
func TestResettingOIDCWithPasswordsOffIsRefused(t *testing.T) {
	e := newAuthSettingsEnv(t, nil, nil, settings.Options{})
	alice, _ := e.signIn("alice")
	if code, _, raw := e.write("oidc", e.oidcOn(), alice, nil); code != 200 {
		t.Fatalf("on: %d %s", code, raw)
	}
	e.link(alice)
	e.reauthOIDC(alice)
	if code, _, raw := e.write("auth", `{"password.enabled":false}`, alice, nil); code != 200 {
		t.Fatalf("passwords off: %d %s", code, raw)
	}
	v := fmt.Sprint(e.svc.Snapshot().Group("oidc").Version)
	w := e.req("DELETE", "/api/v1/settings/oidc", "", alice, ifMatch(v))
	if w.Code != 400 || !strings.Contains(w.Body.String(), "auth.password.enabled") {
		t.Fatalf("reset oidc with passwords off: %d %s", w.Code, w.Body.String())
	}
	if !e.svc.Snapshot().Config().Auth.OIDC.Enabled {
		t.Fatal("the refused reset changed something")
	}
}

// A refused write that carries a new client secret (refused because
// password sign-in is off, whatever else holds) never stores, logs, audits or
// echoes it.
func TestRefusedOIDCWriteNeverLeaksItsSecret(t *testing.T) {
	e := newAuthSettingsEnv(t, nil, nil, settings.Options{})
	alice, _ := e.signIn("alice")
	if code, _, raw := e.write("oidc", e.oidcOn(), alice, nil); code != 200 {
		t.Fatalf("on: %d %s", code, raw)
	}
	e.link(alice)
	e.reauthOIDC(alice)
	if code, _, raw := e.write("auth", `{"password.enabled":false}`, alice, nil); code != 200 {
		t.Fatalf("passwords off: %d %s", code, raw)
	}
	var out []string
	// Another issuer the account is not linked for.
	code, body, raw := e.write("oidc", `{"client_secret":"`+settingsSecret+`","issuer":"https://other-idp.example.com"}`, alice, nil)
	out = append(out, raw)
	if code != 409 || body["code"] != "passwords_required_for_credential_change" {
		t.Fatalf("unlinked issuer: %d %s", code, raw)
	}
	// Discovery failing.
	e.op.DiscoveryIssuer = "https://elsewhere.example.com"
	code, body, raw = e.write("oidc", `{"client_secret":"`+settingsSecret+`"}`, alice, nil)
	out = append(out, raw)
	if code != 409 || body["code"] != "passwords_required_for_credential_change" {
		t.Fatalf("discovery failing: %d %s", code, raw)
	}
	all, _ := e.al.List(context.Background(), audit.Filter{Limit: 500})
	for _, a := range all {
		out = append(out, fmt.Sprint(a.Details))
	}
	out = append(out, e.log.String(), dumpDatabase(t, e.db))
	for i, s := range out {
		if strings.Contains(s, settingsSecret) || strings.Contains(s, oidctest.ClientSecret) {
			t.Errorf("a secret is in output %d", i)
		}
	}
	if n := len(e.auditActions(audit.IntegrationSecretSet)); n != 1 {
		t.Errorf("integration_secret.set %d times, want only the first write", n)
	}
	// The secret in force is still the one the provider knows.
	e.op.DiscoveryIssuer = ""
	if w := e.signInOIDC(); cookieValue(w, httpapi.SessionCookie) == "" {
		t.Fatalf("sign-in with the secret in force: %s", location(w))
	}
}

// passwordsOffWithOIDC turns single sign-on on, links alice and turns
// password sign-in off from alice's OIDC re-authenticated session, which it
// returns with alice's root token.
func (e *authSettingsEnv) passwordsOffWithOIDC() (*browser, map[string]string) {
	e.t.Helper()
	alice, _ := e.signIn("alice")
	root := e.createToken(alice, `{"name":"terraform","root":true}`)
	if code, _, raw := e.write("oidc", e.oidcOn(), alice, nil); code != 200 {
		e.t.Fatalf("on: %d %s", code, raw)
	}
	e.link(alice)
	e.reauthOIDC(alice)
	if code, _, raw := e.write("auth", `{"password.enabled":false}`, alice, nil); code != 200 {
		e.t.Fatalf("passwords off: %d %s", code, raw)
	}
	return alice, bearer(root.Secret)
}

// Provisioning is not proof that single sign-on is usable by the caller
// (C-S5-19a-provisioning, review finding F1): it creates a new read-only
// account for an unknown identity, so an administrator who moves single
// sign-on to an issuer they are not linked for would keep no administration
// rights. The probe of the review: passwords off, alice linked at issuer A,
// PATCH oidc {issuer: B, provisioning.enabled: true} is refused; so is the
// root token whose owner has no link.
func TestProvisioningIsNoProofOfUsableSingleSignOn(t *testing.T) {
	e := newAuthSettingsEnv(t, nil, nil, settings.Options{})
	alice, tok := e.passwordsOffWithOIDC()
	issuerBefore := e.svc.Snapshot().Config().Auth.OIDC.Issuer
	probe := `{"issuer":"https://other-idp.example.com","provisioning.enabled":true}`
	for _, c := range []struct {
		name string
		b    *browser
		hdr  map[string]string
	}{{"session", alice, nil}, {"root token", nil, tok}} {
		code, body, raw := e.write("oidc", probe, c.b, c.hdr)
		if code != 400 || body["code"] != "validation_failed" || !hasField(body, "auth.oidc.issuer") || !hasField(body, "auth.password.enabled") {
			t.Fatalf("%s: issuer B with provisioning: %d %s", c.name, code, raw)
		}
	}
	// Provisioning on the issuer alice is linked for is fine; then the owner
	// of the root token loses the link and provisioning no longer helps.
	if code, _, raw := e.write("oidc", `{"provisioning.enabled":true}`, nil, tok); code != 200 {
		t.Fatalf("provisioning on the linked issuer: %d %s", code, raw)
	}
	if err := e.parts.auth.UnlinkOIDC(context.Background(), authz.Principal{}, true, e.ids["alice"]); err != nil {
		t.Fatal(err)
	}
	code, body, raw := e.write("oidc", `{"provisioning.role":"administrator"}`, nil, tok)
	if code != 400 || !hasField(body, "auth.oidc.issuer") {
		t.Fatalf("root token, unlinked owner, provisioning on: %d %s", code, raw)
	}
	if got := e.svc.Snapshot().Config().Auth.OIDC; got.Issuer != issuerBefore || got.Provisioning.Role != "read-only" {
		t.Fatalf("a refused write changed single sign-on: %+v", got.Provisioning)
	}
}

// While password sign-in is off, the single-sign-on client credentials
// (client_id, client_secret, redirect_url, scopes) cannot change: discovery
// cannot tell whether the provider accepts them (C-S5-credentials, review
// finding F2). The refusal is 409 passwords_required_for_credential_change
// naming the keys; the refused secret is never stored, echoed, logged or
// audited. With password sign-in on, the same change is accepted (the
// rotation procedure), and turning passwords off again runs the check.
func TestCredentialChangesNeedPasswordSignIn(t *testing.T) {
	e := newAuthSettingsEnv(t, nil, nil, settings.Options{})
	alice, tok := e.passwordsOffWithOIDC()
	var out []string
	for _, c := range []struct{ patch, key string }{
		{`{"client_secret":"` + settingsSecret + `"}`, "auth.oidc.client_secret"},
		{`{"client_id":"another-client"}`, "auth.oidc.client_id"},
		{`{"redirect_url":"https://ledger.example.net/api/v1/auth/oidc/callback"}`, "auth.oidc.redirect_url"},
		{`{"scopes":["openid"]}`, "auth.oidc.scopes"},
	} {
		for _, who := range []struct {
			b   *browser
			hdr map[string]string
		}{{alice, nil}, {nil, tok}} {
			code, body, raw := e.write("oidc", c.patch, who.b, who.hdr)
			out = append(out, raw)
			if code != 409 || body["code"] != "passwords_required_for_credential_change" || !hasField(body, c.key) {
				t.Fatalf("%s while passwords are off: %d %s", c.key, code, raw)
			}
		}
	}
	if n := len(e.auditActions(audit.IntegrationSecretSet)); n != 1 {
		t.Errorf("integration_secret.set %d times, want only the first write", n)
	}
	// Rotation: passwords on (never checked), new credentials, an OIDC
	// re-authentication with them, passwords off again (checked).
	if code, _, raw := e.write("auth", `{"password.enabled":true}`, nil, tok); code != 200 {
		t.Fatalf("passwords on: %d %s", code, raw)
	}
	if code, _, raw := e.write("oidc", `{"client_secret":"`+oidctest.ClientSecret+`","scopes":["openid","email"]}`, nil, tok); code != 200 {
		t.Fatalf("credentials with passwords on: %d %s", code, raw)
	}
	e.clock.advance(time.Second)
	e.reauthOIDC(alice)
	if code, _, raw := e.write("auth", `{"password.enabled":false}`, alice, nil); code != 200 {
		t.Fatalf("passwords off after the rotation: %d %s", code, raw)
	}
	all, _ := e.al.List(context.Background(), audit.Filter{Limit: 500})
	for _, a := range all {
		out = append(out, fmt.Sprint(a.Details))
	}
	out = append(out, e.log.String(), dumpDatabase(t, e.db))
	for i, s := range out {
		if strings.Contains(s, settingsSecret) || strings.Contains(s, oidctest.ClientSecret) {
			t.Errorf("a secret is in output %d", i)
		}
	}
}

// The rotation's proof step (C-S5-rotation-proof, review finding F-A): after
// the credentials changed through the API, turning passwords off needs a
// single-sign-on authentication by the caller (a token's owner) later than the
// change. The reviewer's probe: passwords on, a wrong client secret, passwords
// off, from the root token and from a session inside the re-authentication
// window, which signed in with the provider before the change. Both are
// refused naming auth.password.enabled and the changed credential; a sign-in
// after the change opens it; the stamp stays out of every representation.
func TestPasswordsOffNeedsASignInAfterTheCredentialChange(t *testing.T) {
	e := newAuthSettingsEnv(t, nil, nil, settings.Options{})
	alice, tok := e.passwordsOffWithOIDC()
	off := `{"password.enabled":false}`
	if code, _, raw := e.write("auth", `{"password.enabled":true}`, nil, tok); code != 200 {
		t.Fatalf("passwords on: %d %s", code, raw)
	}
	e.clock.advance(time.Second)
	if code, _, raw := e.write("oidc", `{"client_secret":"`+settingsSecret+`"}`, nil, tok); code != 200 {
		t.Fatalf("a wrong secret with passwords on: %d %s", code, raw)
	}
	e.clock.advance(time.Second)
	refused := func(name string, b *browser, hdr map[string]string) {
		t.Helper()
		code, body, raw := e.write("auth", off, b, hdr)
		if code != 400 || body["code"] != "validation_failed" || !hasField(body, "auth.password.enabled") || !hasField(body, "auth.oidc.client_secret") ||
			!strings.Contains(raw, "single sign-on after the credential change") {
			t.Fatalf("%s: %d %s", name, code, raw)
		}
		if strings.Contains(raw, settingsSecret) || strings.Contains(raw, oidctest.ClientSecret) {
			t.Fatalf("%s: a secret is in the answer", name)
		}
		if !e.methods().Password.Enabled {
			t.Fatalf("%s: the refused write turned passwords off", name)
		}
	}
	refused("root token", nil, tok)
	// alice's session is OIDC-authenticated and recent, but before the change.
	refused("session inside the window", alice, nil)
	// The fixed credentials, then a sign-in with them: accepted for the
	// session; for the token only once its owner has authenticated after the
	// last change too.
	e.clock.advance(time.Second)
	if code, _, raw := e.write("oidc", `{"client_secret":"`+oidctest.ClientSecret+`"}`, nil, tok); code != 200 {
		t.Fatalf("the right secret: %d %s", code, raw)
	}
	e.clock.advance(time.Second)
	refused("root token before signing in again", nil, tok)
	refused("session before signing in again", alice, nil)
	e.reauthOIDC(alice)
	if code, _, raw := e.write("auth", off, nil, tok); code != 200 {
		t.Fatalf("root token after the owner signed in with single sign-on: %d %s", code, raw)
	}
	// The stamp is internal: no group representation carries it.
	for _, g := range []string{"auth", "oidc"} {
		w := e.req("GET", "/api/v1/settings/"+g, "", nil, tok)
		if strings.Contains(w.Body.String(), "changed_at") || strings.Contains(w.Body.String(), "credentials_changed") {
			t.Errorf("group %s shows the stamp: %s", g, w.Body.String())
		}
	}
}

// Equal timestamps are not "later": a credential write and an authentication
// at the same instant leave the proof missing, for a session and for a token.
func TestSameInstantAuthenticationIsNoProofAfterACredentialChange(t *testing.T) {
	e := newAuthSettingsEnv(t, nil, nil, settings.Options{})
	alice, tok := e.passwordsOffWithOIDC()
	if code, _, raw := e.write("auth", `{"password.enabled":true}`, nil, tok); code != 200 {
		t.Fatalf("passwords on: %d %s", code, raw)
	}
	e.clock.advance(time.Second)
	if code, _, raw := e.write("oidc", `{"scopes":["openid","email"]}`, nil, tok); code != 200 {
		t.Fatalf("credential write: %d %s", code, raw)
	}
	// Re-authenticate without advancing the clock: same instant as the stamp.
	u, c := e.start("/api/v1/auth/oidc/reauthenticate", alice)
	if w, _ := e.callback(u, c); location(w) != "/?oidc=reauthenticated" {
		t.Fatalf("OIDC re-authentication: %s", location(w))
	}
	off := `{"password.enabled":false}`
	for name, who := range map[string]struct {
		b   *browser
		hdr map[string]string
	}{"session": {alice, nil}, "token": {nil, tok}} {
		code, body, raw := e.write("auth", off, who.b, who.hdr)
		if code != 400 || !hasField(body, "auth.password.enabled") || !hasField(body, "auth.oidc.scopes") {
			t.Fatalf("%s at the same instant: %d %s", name, code, raw)
		}
	}
	e.reauthOIDC(alice) // a later one opens it
	if code, _, raw := e.write("auth", off, nil, tok); code != 200 {
		t.Fatalf("after a later authentication: %d %s", code, raw)
	}
}

// A re-authentication that began before a credential write and finished after
// it ran on the old client: it is recorded at its start and is no proof
// (review R200c).
func TestReauthenticationStartedBeforeACredentialChangeIsNoProof(t *testing.T) {
	e := newAuthSettingsEnv(t, nil, nil, settings.Options{})
	alice, tok := e.passwordsOffWithOIDC()
	if code, _, raw := e.write("auth", `{"password.enabled":true}`, nil, tok); code != 200 {
		t.Fatalf("passwords on: %d %s", code, raw)
	}
	e.clock.advance(time.Second)
	u, c := e.start("/api/v1/auth/oidc/reauthenticate", alice) // begins on the old credentials
	e.clock.advance(time.Second)
	if code, _, raw := e.write("oidc", `{"scopes":["openid","email"]}`, nil, tok); code != 200 {
		t.Fatalf("credential write: %d %s", code, raw)
	}
	e.clock.advance(time.Second)
	if w, _ := e.callback(u, c); location(w) != "/?oidc=reauthenticated" {
		t.Fatalf("OIDC re-authentication: %s", location(w))
	}
	off := `{"password.enabled":false}`
	if code, body, raw := e.write("auth", off, alice, nil); code != 400 || !hasField(body, "auth.oidc.scopes") {
		t.Fatalf("session after a flow that straddled the change: %d %s", code, raw)
	}
	if code, body, raw := e.write("auth", off, nil, tok); code != 400 || !hasField(body, "auth.oidc.scopes") {
		t.Fatalf("token after a flow that straddled the change: %d %s", code, raw)
	}
	e.reauthOIDC(alice)
	if code, _, raw := e.write("auth", off, alice, nil); code != 200 {
		t.Fatalf("after a flow started later: %d %s", code, raw)
	}
}

// DELETE /settings/oidc resets the credentials, so it moves the stamp too.
func TestResettingOIDCMovesTheCredentialStamp(t *testing.T) {
	e := newAuthSettingsEnv(t, nil, nil, settings.Options{})
	alice, tok := e.passwordsOffWithOIDC()
	if code, _, raw := e.write("auth", `{"password.enabled":true}`, nil, tok); code != 200 {
		t.Fatalf("passwords on: %d %s", code, raw)
	}
	ctx := context.Background()
	before, err := e.svc.CredentialStamp(ctx, "oidc")
	if err != nil {
		t.Fatal(err)
	}
	e.clock.advance(time.Minute)
	v := fmt.Sprint(e.svc.Snapshot().Group("oidc").Version)
	if w := e.req("DELETE", "/api/v1/settings/oidc", "", alice, ifMatch(v)); w.Code != 200 && w.Code != 204 {
		t.Fatalf("reset oidc: %d %s", w.Code, w.Body.String())
	}
	after, err := e.svc.CredentialStamp(ctx, "oidc")
	if err != nil {
		t.Fatal(err)
	}
	if !after.At.After(before.At) || !after.At.Equal(e.clock.now()) || len(after.Keys) == 0 {
		t.Fatalf("stamp before %v, after %+v: want it moved to now with keys", before, after)
	}
}

// The proof is checked again inside the write transaction: a credential change
// committed through the store between the first check and the commit refuses
// the write.
func TestCredentialChangeDuringDiscoveryRefusesPasswordsOff(t *testing.T) {
	e := newAuthSettingsEnv(t, nil, nil, settings.Options{})
	alice, tok := e.passwordsOffWithOIDC()
	if code, _, raw := e.write("auth", `{"password.enabled":true}`, nil, tok); code != 200 {
		t.Fatalf("passwords on: %d %s", code, raw)
	}
	e.reauthOIDC(alice)
	e.clock.advance(time.Second)
	done := false
	fn := func() {
		if done {
			return
		}
		done = true
		// Stands in for a host-side change of the credentials while discovery
		// runs (no settings write can: writes are serialised).
		err := e.db.WriteTx(context.Background(), func(ctx context.Context, tx *sql.Tx) error {
			_, err := tx.ExecContext(ctx, "INSERT INTO settings (key, value, updated_at) VALUES ('credentials_changed:oidc', 'auth.oidc.client_id', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
				store.Timestamp{Time: e.clock.now().Add(time.Second)})
			return err
		})
		if err != nil {
			t.Error(err)
		}
	}
	e.onDiscover.Store(&fn)
	code, body, raw := e.write("auth", `{"password.enabled":false}`, nil, tok)
	if code != 400 || !hasField(body, "auth.password.enabled") || !hasField(body, "auth.oidc.client_id") {
		t.Fatalf("a credential change during discovery: %d %s", code, raw)
	}
	if !e.methods().Password.Enabled {
		t.Fatal("the write was committed")
	}
}

// The check covers only writes that turn password sign-in off or change who
// single sign-on is usable by while it is off (C-S5-guard-scope): with the
// provider down, timeouts, limits, require_2fa and the provider's display
// name still change, and passwords can be turned back on.
func TestOtherAuthWritesWorkDuringAnIdentityProviderOutage(t *testing.T) {
	e := newAuthSettingsEnv(t, nil, nil, settings.Options{})
	alice, tok := e.passwordsOffWithOIDC()
	e.op.Server.Close()
	discoveries := e.op.Discoveries.Load()
	// From a session too (before require_2fa below asks alice to enrol).
	if code, _, raw := e.write("auth", `{"session.idle_timeout":"25m"}`, alice, nil); code != 200 {
		t.Fatalf("session write during an outage: %d %s", code, raw)
	}
	for _, c := range []struct{ group, patch string }{
		{"auth", `{"session.idle_timeout":"20m","session.absolute_timeout":"8h"}`},
		{"auth", `{"sign_in.account_max_failures":5,"sign_in.window":"10m"}`},
		{"auth", `{"require_2fa":true}`},
		{"oidc", `{"require_2fa":true,"name":"Corp SSO"}`},
	} {
		if code, _, raw := e.write(c.group, c.patch, nil, tok); code != 200 {
			t.Fatalf("%s %s during an outage: %d %s", c.group, c.patch, code, raw)
		}
	}
	if e.op.Discoveries.Load() != discoveries {
		t.Error("an unchecked write asked the provider")
	}
	// A checked write still is checked, and fails while the provider is down.
	code, body, raw := e.write("oidc", `{"provisioning.enabled":true}`, nil, tok)
	if code != 400 || !hasField(body, "auth.oidc.issuer") {
		t.Fatalf("checked write during an outage: %d %s", code, raw)
	}
	if code, _, raw := e.write("auth", `{"password.enabled":true}`, nil, tok); code != 200 {
		t.Fatalf("passwords on during an outage: %d %s", code, raw)
	}
}

// The link is read again inside the settings write transaction (review
// finding F4): an unlink that commits while the guard waits on discovery
// refuses the write. The host unlink stands in for anything that removes
// the link meanwhile.
func TestUnlinkDuringDiscoveryRefusesTheSettingsWrite(t *testing.T) {
	e := newAuthSettingsEnv(t, nil, nil, settings.Options{})
	alice, _ := e.signIn("alice")
	if code, _, raw := e.write("oidc", e.oidcOn(), alice, nil); code != 200 {
		t.Fatalf("on: %d %s", code, raw)
	}
	e.link(alice)
	e.reauthOIDC(alice)
	hook := func() {
		if err := e.parts.auth.UnlinkOIDC(context.Background(), authz.Principal{}, true, e.ids["alice"]); err != nil {
			t.Errorf("host unlink during discovery: %v", err)
		}
	}
	e.onDiscover.Store(&hook)
	code, body, raw := e.write("auth", `{"password.enabled":false}`, alice, nil)
	e.onDiscover.Store(nil)
	if code != 400 || !hasField(body, "auth.oidc.issuer") {
		t.Fatalf("passwords off after the link went during discovery: %d %s", code, raw)
	}
	if !e.svc.Snapshot().Config().Auth.Password.Enabled || e.svc.Snapshot().Group("auth").Exists {
		t.Fatal("the refused write was stored")
	}
}

// A user's own unlink is serialised with the settings writes (review finding
// F4): started while a write that disables password sign-in waits on
// discovery, it runs only after that write commits and then sees password
// sign-in off, so it is refused as the last sign-in method. Without the lock
// it would read the policy in memory (passwords still on) and remove the
// only usable sign-in.
func TestUserUnlinkWaitsForASettingsWrite(t *testing.T) {
	e := newAuthSettingsEnv(t, nil, nil, settings.Options{})
	alice, _ := e.signIn("alice")
	if code, _, raw := e.write("oidc", e.oidcOn(), alice, nil); code != 200 {
		t.Fatalf("on: %d %s", code, raw)
	}
	e.link(alice)
	e.reauthOIDC(alice)
	unlinked := make(chan string, 1)
	hook := func() {
		go func() {
			w := e.req("DELETE", "/api/v1/auth/oidc/link", "", alice, nil)
			unlinked <- fmt.Sprint(w.Code, " ", w.Body.String())
		}()
		// The unlink cannot finish while this write holds the settings.
		select {
		case got := <-unlinked:
			t.Errorf("the unlink finished during the settings write: %s", got)
			unlinked <- got
		case <-time.After(200 * time.Millisecond):
		}
	}
	e.onDiscover.Store(&hook)
	code, _, raw := e.write("auth", `{"password.enabled":false}`, alice, nil)
	e.onDiscover.Store(nil)
	if code != 200 {
		t.Fatalf("passwords off: %d %s", code, raw)
	}
	select {
	case got := <-unlinked:
		if strings.HasPrefix(got, "204") {
			t.Fatalf("unlink after password sign-in was disabled: %s, want a refusal", got)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("the unlink never finished")
	}
	if _, err := e.parts.auth.OIDCLinkOf(context.Background(), e.ids["alice"]); err != nil {
		t.Fatalf("the link is gone: %v", err)
	}
}

// A pending sign-in survives a rebuild that keeps the issuer and client,
// and is dropped by one that changes the client (C-S5-guard-scope).
func TestPendingSignInsDroppedWhenTheClientChanges(t *testing.T) {
	e := newAuthSettingsEnv(t, nil, nil, settings.Options{})
	alice, _ := e.signIn("alice")
	if code, _, raw := e.write("oidc", e.oidcOn(), alice, nil); code != 200 {
		t.Fatalf("on: %d %s", code, raw)
	}
	before := e.live.Current().Transactions
	if code, _, raw := e.write("oidc", `{"name":"Renamed"}`, alice, nil); code != 200 {
		t.Fatalf("rename: %d %s", code, raw)
	}
	if e.live.Current().Transactions != before {
		t.Error("a rebuild that keeps the provider dropped the pending sign-ins")
	}
	if code, _, raw := e.write("oidc", `{"client_id":"another-client"}`, alice, nil); code != 200 {
		t.Fatalf("client change: %d %s", code, raw)
	}
	if e.live.Current().Transactions == before {
		t.Error("a rebuild with another client kept the pending sign-ins")
	}
}
