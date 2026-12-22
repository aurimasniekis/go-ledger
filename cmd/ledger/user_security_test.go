package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/auth"
	"github.com/aurimasniekis/go-ledger/internal/domain/authz"
	"github.com/aurimasniekis/go-ledger/internal/domain/tokens"
	"github.com/aurimasniekis/go-ledger/internal/store"
)

// TestEndOtherSessions: POST /auth/sessions/end-others ends every session of
// the caller but the current one, never another user's, answers the count
// and is audited once per call.
func TestEndOtherSessions(t *testing.T) {
	e := newSignInEnv(t, nil)
	a1, _ := e.signIn("alice")
	a2, _ := e.signIn("alice")
	a3, _ := e.signIn("alice")
	b1, _ := e.signIn("bob")
	b2, _ := e.signIn("bob")
	const path = "/api/v1/auth/sessions/end-others"

	// Without the CSRF token the request is refused.
	if w := e.req("POST", path, "", &browser{cookie: a1.cookie}, nil); w.Code != 403 {
		t.Fatalf("no CSRF token: %d", w.Code)
	}
	if got := e.auditActions(audit.OtherSessionsEnded); len(got) != 0 {
		t.Fatalf("refused requests were audited: %+v", got)
	}

	w := e.req("POST", path, "", a1, nil)
	if w.Code != 200 {
		t.Fatalf("end others: %d %s", w.Code, w.Body.String())
	}
	var out struct {
		SessionsEnded *int `json:"sessions_ended"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil || out.SessionsEnded == nil || *out.SessionsEnded != 2 {
		t.Fatalf("answer %s, want sessions_ended 2", w.Body.String())
	}
	if cc := w.Header().Get("Cache-Control"); !strings.Contains(cc, "no-store") {
		t.Errorf("Cache-Control %q", cc)
	}
	for name, b := range map[string]*browser{"a2": a2, "a3": a3} {
		if w := e.req("GET", "/api/v1/me", "", b, nil); w.Code != 401 {
			t.Errorf("%s survived: %d", name, w.Code)
		}
	}
	if w := e.req("GET", "/api/v1/me", "", a1, nil); w.Code != 200 {
		t.Errorf("the current session ended: %d", w.Code)
	}
	for name, b := range map[string]*browser{"b1": b1, "b2": b2} {
		if w := e.req("GET", "/api/v1/me", "", b, nil); w.Code != 200 {
			t.Errorf("another user's session %s ended: %d", name, w.Code)
		}
	}
	w = e.req("GET", "/api/v1/auth/sessions", "", a1, nil)
	if n := strings.Count(w.Body.String(), `"id":`); n != 1 {
		t.Errorf("%d sessions listed after ending the others, want 1: %s", n, w.Body.String())
	}
	// Again: nothing left to end, still answered and audited.
	if w := e.req("POST", path, "", a1, nil); w.Code != 200 || !strings.Contains(w.Body.String(), `"sessions_ended":0`) {
		t.Fatalf("second call: %d %s", w.Code, w.Body.String())
	}
	got := e.auditActions(audit.OtherSessionsEnded)
	if len(got) != 2 {
		t.Fatalf("%d audit entries, want 2", len(got))
	}
	counts := map[string]bool{}
	for _, r := range got {
		if r.Actor.Kind != audit.ActorUser || r.Actor.UserID != e.ids["alice"] || r.TargetType != "user" || r.TargetID != e.ids["alice"] {
			t.Errorf("audit entry %+v", r)
		}
		counts[r.Details["sessions_ended"]] = true
	}
	if !counts["2"] || !counts["0"] {
		t.Errorf("audited counts %v, want 2 and 0", counts)
	}
	if strings.Contains(e.log.String(), a1.cookie) || strings.Contains(e.log.String(), a2.cookie) {
		t.Error("a session token reached the log")
	}
}

// TestEndOtherSessionsReadOnly: the read-only role may end its own other
// sessions (decision C-S10-SESS-1) and no one else's; its API token may not.
func TestEndOtherSessionsReadOnly(t *testing.T) {
	e := newSignInEnv(t, nil)
	b1, _ := e.signIn("bob")
	b2, _ := e.signIn("bob")
	a1, _ := e.signIn("alice")
	const path = "/api/v1/auth/sessions/end-others"

	issued, err := e.parts.tokens.Create(context.Background(), audit.System, authz.UserPrincipal(e.ids["bob"], authz.RoleReadOnly),
		tokens.New{Name: "t", Grants: authz.Grants{authz.G(authz.ResourceCommitments, authz.ActionRead)}})
	if err != nil {
		t.Fatal(err)
	}
	if w := e.req("POST", path, "", nil, map[string]string{"Authorization": "Bearer " + issued.Secret}); w.Code != 403 {
		t.Fatalf("API token: %d %s", w.Code, w.Body.String())
	}
	if w := e.req("GET", "/api/v1/me", "", b2, nil); w.Code != 200 {
		t.Fatalf("bob's other session after the refused token: %d", w.Code)
	}
	if got := e.auditActions(audit.OtherSessionsEnded); len(got) != 0 {
		t.Fatalf("a refused request was audited: %+v", got)
	}

	if w := e.req("POST", path, "", b1, nil); w.Code != 200 || !strings.Contains(w.Body.String(), `"sessions_ended":1`) {
		t.Fatalf("read-only: %d %s", w.Code, w.Body.String())
	}
	if w := e.req("GET", "/api/v1/me", "", b2, nil); w.Code != 401 {
		t.Errorf("bob's other session survived: %d", w.Code)
	}
	for name, b := range map[string]*browser{"current": b1, "another user's": a1} {
		if w := e.req("GET", "/api/v1/me", "", b, nil); w.Code != 200 {
			t.Errorf("the %s session ended: %d", name, w.Code)
		}
	}
	got := e.auditActions(audit.OtherSessionsEnded)
	if len(got) != 1 || got[0].Actor.UserID != e.ids["bob"] || got[0].TargetID != e.ids["bob"] || got[0].Details["sessions_ended"] != "1" {
		t.Errorf("audit entries %+v", got)
	}
}

// TestEndOtherSessionsCountsLiveOnly: a session past a timeout that no sweep
// has deleted yet is neither listed nor counted as ended.
func TestEndOtherSessionsCountsLiveOnly(t *testing.T) {
	e := newSignInEnv(t, nil) // idle 30m
	a1, _ := e.signIn("alice")
	e.signIn("alice") // left idle
	e.clock.advance(20 * time.Minute)
	if w := e.req("GET", "/api/v1/me", "", a1, nil); w.Code != 200 {
		t.Fatalf("keep alive: %d", w.Code)
	}
	e.clock.advance(20 * time.Minute)
	if w := e.req("GET", "/api/v1/auth/sessions", "", a1, nil); strings.Count(w.Body.String(), `"id":`) != 1 {
		t.Fatalf("listed sessions: %s", w.Body.String())
	}
	w := e.req("POST", "/api/v1/auth/sessions/end-others", "", a1, nil)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"sessions_ended":0`) {
		t.Fatalf("end others: %d %s, want sessions_ended 0", w.Code, w.Body.String())
	}
	if got := e.auditActions(audit.OtherSessionsEnded); len(got) != 1 || got[0].Details["sessions_ended"] != "0" {
		t.Errorf("audit entries %+v", got)
	}
}

// TestUserSecurityFields: GET /users, GET /users/{id} and GET /me show the
// sign-in security derived from recorded data, in UTC, null when nothing is
// recorded; writes keep the plain user.
func TestUserSecurityFields(t *testing.T) {
	e := newSignInEnv(t, nil)
	ctx := context.Background()
	start := e.clock.now() // the host set every password here
	e.clock.advance(time.Minute)
	a, _ := e.signIn("alice")
	signedIn := e.clock.now()

	type sec struct {
		ID                string     `json:"id"`
		Username          string     `json:"username"`
		TwoFactorEnabled  *bool      `json:"two_factor_enabled"`
		SSOLinked         *bool      `json:"sso_linked"`
		LastSignInAt      *time.Time `json:"last_sign_in_at"`
		PasswordChangedAt *time.Time `json:"password_changed_at"`
	}
	get := func(id string) (sec, string) {
		t.Helper()
		w := e.req("GET", "/api/v1/users/"+id, "", a, nil)
		if w.Code != 200 {
			t.Fatalf("GET user: %d %s", w.Code, w.Body.String())
		}
		var s sec
		if err := json.Unmarshal(w.Body.Bytes(), &s); err != nil {
			t.Fatal(err)
		}
		return s, w.Body.String()
	}
	same := func(p *time.Time, want time.Time) bool { return p != nil && p.Equal(want) }

	s, body := get(e.ids["alice"])
	if s.TwoFactorEnabled == nil || *s.TwoFactorEnabled || s.SSOLinked == nil || *s.SSOLinked {
		t.Errorf("alice: %s, want two_factor_enabled and sso_linked false", body)
	}
	if !same(s.LastSignInAt, signedIn) || !same(s.PasswordChangedAt, start) {
		t.Errorf("alice: %s, want last sign-in %s and password changed %s", body, signedIn, start)
	}
	if !strings.Contains(body, `"last_sign_in_at":"2026-11-21T09:01:00Z"`) {
		t.Errorf("times are not UTC: %s", body)
	}
	// nopass has no password and never signed in: both null, not guessed.
	if s, body := get(e.ids["nopass"]); s.LastSignInAt != nil || s.PasswordChangedAt != nil ||
		!strings.Contains(body, `"last_sign_in_at":null`) || !strings.Contains(body, `"password_changed_at":null`) {
		t.Errorf("nopass: %s", body)
	}

	// A failed sign-in does not move last_sign_in_at; a password change
	// moves password_changed_at.
	e.clock.advance(time.Minute)
	if w := e.req("POST", "/api/v1/auth/sign-in", signInBody("alice", "wrong password!"), nil, nil); w.Code != 401 {
		t.Fatalf("wrong password: %d", w.Code)
	}
	e.clock.advance(time.Minute)
	changed := e.clock.now()
	if w := e.req("PUT", "/api/v1/auth/password", `{"password":"a new long password"}`, a, nil); w.Code != 200 {
		t.Fatalf("change password: %d %s", w.Code, w.Body.String())
	}
	if s, body := get(e.ids["alice"]); !same(s.LastSignInAt, signedIn) || !same(s.PasswordChangedAt, changed) {
		t.Errorf("after a failure and a change: %s, want last sign-in %s and password changed %s", body, signedIn, changed)
	}

	// Two-factor and single sign-on come from the credential tables.
	err := e.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		ts := store.Timestamp{Time: e.clock.now()}
		if _, err := tx.ExecContext(ctx, "INSERT INTO user_totp (user_id, secret, enabled_at, last_step) VALUES (?, ?, ?, 1)", e.ids["bob"], "v1."+strings.Repeat("A", 48), ts); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, "INSERT INTO oidc_links (id, user_id, issuer, subject, created_at) VALUES ('01JD3Y4C8V9M2Q7W5R6T0XZBC1', ?, 'https://idp.example.com', 'bob', ?)", e.ids["bob"], ts)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	w := e.req("GET", "/api/v1/users?limit=10", "", a, nil)
	if w.Code != 200 {
		t.Fatalf("list: %d %s", w.Code, w.Body.String())
	}
	var page struct {
		Items []sec `json:"items"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &page); err != nil {
		t.Fatal(err)
	}
	byName := map[string]sec{}
	for _, it := range page.Items {
		if it.TwoFactorEnabled == nil || it.SSOLinked == nil {
			t.Errorf("list item %s lacks security members: %s", it.Username, w.Body.String())
		}
		byName[it.Username] = it
	}
	if b := byName["bob"]; !*b.TwoFactorEnabled || !*b.SSOLinked || b.LastSignInAt != nil || !same(b.PasswordChangedAt, start) {
		t.Errorf("bob in the list: %+v", b)
	}
	if al := byName["alice"]; *al.TwoFactorEnabled || *al.SSOLinked || !same(al.LastSignInAt, signedIn) || !same(al.PasswordChangedAt, changed) {
		t.Errorf("alice in the list: %+v", al)
	}
	if n := byName["nopass"]; n.PasswordChangedAt != nil || n.LastSignInAt != nil {
		t.Errorf("nopass in the list: %+v", n)
	}

	// GET /me shows the caller's own password date.
	w = e.req("GET", "/api/v1/me", "", a, nil)
	var me struct {
		PasswordChangedAt *time.Time `json:"password_changed_at"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &me); err != nil || !same(me.PasswordChangedAt, changed) {
		t.Errorf("/me: %s, want password_changed_at %s", w.Body.String(), changed)
	}

	// Writes answer the plain user, without the derived members.
	w = e.req("PATCH", "/api/v1/users/"+e.ids["nopass"], `{"display_name":"No Pass"}`, a, map[string]string{"If-Match": `"1"`})
	if w.Code != 200 || strings.Contains(w.Body.String(), "two_factor_enabled") {
		t.Errorf("PATCH: %d %s", w.Code, w.Body.String())
	}
}

// TestCLIUserSecurity: users list, users get and me print each sign-in
// security field under its own name. Every value differs from its neighbours,
// so a dropped or swapped one fails.
func TestCLIUserSecurity(t *testing.T) {
	c := newCLIFixture(t)
	ctx := context.Background()
	alice, bob := c.api.ids["alice"], c.api.ids["bob"]
	if _, err := c.api.auth.SetPassword(ctx, authz.Principal{}, true, alice, testPassword, auth.ByHost); err != nil {
		t.Fatal(err)
	}
	// alice has two-factor and no single sign-on, bob the reverse.
	const signedIn, changed = "2026-11-03T08:00:00Z", "2026-10-02T07:00:00Z"
	at := func(s string) store.Timestamp {
		v, err := time.Parse(time.RFC3339, s)
		if err != nil {
			t.Fatal(err)
		}
		return store.Timestamp{Time: v}
	}
	if err := c.api.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, "UPDATE user_passwords SET changed_at = ? WHERE user_id = ?", at(changed), alice); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "INSERT INTO user_totp (user_id, secret, enabled_at, last_step) VALUES (?, ?, ?, 1)", alice, "v1."+strings.Repeat("A", 48), at(changed)); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, "INSERT INTO oidc_links (id, user_id, issuer, subject, created_at) VALUES ('01JD3Y4C8V9M2Q7W5R6T0XZBC1', ?, 'https://idp.example.com', 'bob', ?)", bob, at(changed))
		return err
	}); err != nil {
		t.Fatal(err)
	}
	ev := audit.SignIn(audit.Actor{Kind: audit.ActorUser, UserID: alice}, true, "password", "", at(signedIn).Time)
	if err := store.NewAuditLog(c.api.db).Record(ctx, ev); err != nil {
		t.Fatal(err)
	}

	// Each want is a whole output line with its spacing collapsed.
	cases := []struct {
		args []string
		want []string
	}{
		{[]string{"users", "list", "--username-prefix", "alice"}, []string{
			"ID USERNAME ROLE DISABLED TWO-FACTOR SSO LAST SIGN-IN VERSION",
			alice + " alice administrator false true false " + signedIn + " 1",
		}},
		{[]string{"users", "list", "--username-prefix", "bob"}, []string{
			bob + " bob read-only false false true - 1",
		}},
		{[]string{"users", "get", alice}, []string{
			"two-factor: true", "sso linked: false", "last sign-in: " + signedIn, "password changed: " + changed,
		}},
		{[]string{"users", "get", bob}, []string{
			"two-factor: false", "sso linked: true", "last sign-in: -",
		}},
		{[]string{"me"}, []string{"password changed: " + changed}},
	}
	for _, tc := range cases {
		rc, out, errb := c.run(adminToken, tc.args...)
		if rc != 0 {
			t.Fatalf("%v: exit %d: %s", tc.args, rc, errb)
		}
		lines := map[string]bool{}
		for _, l := range strings.Split(out, "\n") {
			lines[strings.Join(strings.Fields(l), " ")] = true
		}
		for _, w := range tc.want {
			if !lines[w] {
				t.Errorf("%v: no line %q in:\n%s", tc.args, w, out)
			}
		}
	}
}
