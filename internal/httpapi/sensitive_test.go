package httpapi

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/aurimasniekis/go-ledger/internal/domain/authz"
	reg "github.com/aurimasniekis/go-ledger/internal/domain/settings"
)

// RequiresAny admits a principal holding one of its grants; the handler may
// narrow it further.
func TestRequiresAny(t *testing.T) {
	sw, iw := authz.G(authz.ResourceSettings, authz.ActionWrite), authz.G(authz.ResourceIntegrations, authz.ActionWrite)
	a := RequiresAny(sw, iw)
	if a.String() != "settings:write|integrations:write" || len(a.Grants()) != 2 {
		t.Errorf("access %q %v", a, a.Grants())
	}
	if _, ok := a.Grant(); ok {
		t.Error("an any-of access reports a single grant")
	}
	if g := Requires(sw).Grants(); len(g) != 1 || g[0] != sw || Public().Grants() != nil {
		t.Error("Grants of Requires/Public")
	}
	mustPanic(t, "one grant", func() { RequiresAny(sw) })
	mustPanic(t, "unknown grant", func() { RequiresAny(sw, authz.G("nope", authz.ActionWrite)) })
	mustPanic(t, "write route with a read grant among them", func() {
		apiServer(t).HandleAPI("POST /api/v1/x", RequiresAny(sw, authz.G(authz.ResourceIntegrations, authz.ActionRead)), http.NotFoundHandler())
	})
	for _, c := range []struct {
		grants authz.Grants
		status int
	}{{authz.Grants{sw}, 200}, {authz.Grants{iw}, 200}, {authz.Grants{authz.G(authz.ResourceUsers, authz.ActionWrite)}, 403}} {
		p := authz.TokenPrincipal("T", "A", authz.RoleAdministrator, c.grants)
		s := apiServer(t, WithAuthenticators(noCSRF(p)), WithAuditRecorder(nopRecorder{}, nil))
		s.HandleAPI("POST /api/v1/t", a, http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(200) }))
		req := httptest.NewRequest("POST", "/api/v1/t", nil)
		req.Header.Set("X-Test-Auth", "1")
		rec := do(s.Handler(), req)
		if rec.Code != c.status {
			t.Errorf("%v: %d, want %d", c.grants, rec.Code, c.status)
		}
		if c.status == 403 && !strings.Contains(rec.Body.String(), "settings:write or integrations:write") {
			t.Errorf("refusal does not name both grants: %s", rec.Body.String())
		}
	}
}

// The sensitive-write gate (ADR-0066 point 19): recent authentication from a
// session, the root token of the root account from a token, never MCP.
func TestSensitiveWriteGate(t *testing.T) {
	write := authz.G(authz.ResourceSettings, authz.ActionWrite)
	session := authz.UserPrincipal("A", authz.RoleAdministrator)
	session.SessionID = "S"
	token := authz.TokenPrincipal("T", "A", authz.RoleAdministrator, authz.Grants{write})
	root := token
	root.CanCreateTokens = true
	recentNo := func(authz.Principal) bool { return false }
	recentYes := func(authz.Principal) bool { return true }
	members := map[string][]string{AnyKey: {"secret"}}
	cases := []struct {
		name   string
		authn  Authenticator
		recent func(authz.Principal) bool
		access Access
		hdr    map[string]string
		status int
		code   Code
	}{
		{"root route, recent session", fixed(session, nil), recentYes, Requires(write).WithRecentAuth().WithRootToken(), nil, 200, ""},
		{"root route, stale session", fixed(session, nil), recentNo, Requires(write).WithRecentAuth().WithRootToken(), nil, 403, CodeReauthRequired},
		{"root route, ordinary token", noCSRF(token), recentYes, Requires(write).WithRecentAuth().WithRootToken(), nil, 403, CodeRootTokenRequired},
		{"root route, root token", noCSRF(root), recentNo, Requires(write).WithRecentAuth().WithRootToken(), nil, 200, ""},
		{"root route, root token through MCP", noCSRF(root), recentNo, Requires(write).WithRecentAuth().WithRootToken(), map[string]string{MCPToolHeader: "update_settings"}, 403, CodeForbidden},
		{"members route, ordinary write by a token", noCSRF(token), recentNo, Requires(write).WithSensitiveMembers(members), nil, 200, ""},
		{"members route, sensitive write by a token", noCSRF(token), recentNo, Requires(write).WithSensitiveMembers(members), map[string]string{"X-Sensitive": "1"}, 403, CodeRootTokenRequired},
		{"members route, sensitive write by the root token", noCSRF(root), recentNo, Requires(write).WithSensitiveMembers(members), map[string]string{"X-Sensitive": "1"}, 200, ""},
		{"members route, sensitive write through MCP", noCSRF(root), recentNo, Requires(write).WithSensitiveMembers(members), map[string]string{"X-Sensitive": "1", MCPToolHeader: "update_settings"}, 403, CodeForbidden},
		{"members route, sensitive write by a stale session", fixed(session, nil), recentNo, Requires(write).WithSensitiveMembers(members), map[string]string{"X-Sensitive": "1"}, 403, CodeReauthRequired},
		{"members route, sensitive write by a recent session", fixed(session, nil), recentYes, Requires(write).WithSensitiveMembers(members), map[string]string{"X-Sensitive": "1"}, 200, ""},
		{"members route, sensitive write without a recent-auth check", fixed(session, nil), nil, Requires(write).WithSensitiveMembers(members), map[string]string{"X-Sensitive": "1"}, 403, CodeReauthRequired},
	}
	for _, c := range cases {
		opts := []Option{WithAuthenticators(c.authn), WithAuditRecorder(nopRecorder{}, nil)}
		if c.recent != nil {
			opts = append(opts, WithRecentAuth(c.recent))
		}
		s := apiServer(t, opts...)
		s.HandleAPI("PATCH /api/v1/t", c.access, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Header.Get("X-Sensitive") != "" {
				if err := s.SensitiveWrite(r, "changing secret"); err != nil {
					WriteError(w, r, err)
					return
				}
			}
			w.WriteHeader(200)
		}))
		req := httptest.NewRequest("PATCH", "/api/v1/t", nil)
		req.Header.Set("X-Test-Auth", "1")
		for k, v := range c.hdr {
			req.Header.Set(k, v)
		}
		rec := do(s.Handler(), req)
		if rec.Code != c.status {
			t.Errorf("%s: %d, want %d (%s)", c.name, rec.Code, c.status, rec.Body.String())
			continue
		}
		if c.code != "" {
			if got := decodeErr(t, rec).Code; got != c.code {
				t.Errorf("%s: code %s, want %s", c.name, got, c.code)
			}
		}
	}
	// Declaration rules.
	ok := http.NotFoundHandler()
	mustPanic(t, "root token without recent auth", func() {
		apiServer(t).HandleAPI("POST /api/v1/x", Requires(write).WithRootToken(), ok)
	})
	mustPanic(t, "root token on a read", func() {
		apiServer(t).HandleAPI("GET /api/v1/x", Requires(authz.G(authz.ResourceSettings, authz.ActionRead)).WithRecentAuth().WithRootToken(), ok)
	})
	mustPanic(t, "members route with recent auth", func() {
		apiServer(t).HandleAPI("POST /api/v1/x", Requires(write).WithRecentAuth().WithSensitiveMembers(members), ok)
	})
	mustPanic(t, "members route without members", func() {
		apiServer(t).HandleAPI("POST /api/v1/x", Requires(write).WithSensitiveMembers(nil), ok)
	})
	mustPanic(t, "root token on a session route", func() {
		apiServer(t).HandleAPI("POST /api/v1/x", SessionOnly().WithRecentAuth().WithRootToken(), ok)
	})
	if Requires(write).RootToken() != nil || Requires(write).WithRecentAuth().WithRootToken().RootToken() != true ||
		Requires(write).WithSensitiveMembers(members).RootToken() != "members" {
		t.Error("RootToken values")
	}
}

// The contract check compares x-ledger-root-token and
// x-ledger-sensitive-members with the route.
func TestContractChecksSensitiveWrites(t *testing.T) {
	doc := []byte(`openapi: 3.1.1
servers: [{url: /api/v1}]
paths:
  /a:
    post:
      operationId: a
      x-ledger-access: settings:write
      x-ledger-recent-auth: true
      responses: {default: {$ref: "#/components/responses/Error"}}
  /b/{g}:
    parameters: [{name: g, in: path, required: true, schema: {type: string}}]
    patch:
      operationId: b
      x-ledger-access: settings:write
      x-ledger-root-token: members
      x-ledger-sensitive-members: {one: [x, y]}
      responses: {default: {$ref: "#/components/responses/Error"}}
  /c:
    patch:
      operationId: c
      x-ledger-access: settings:write
      x-ledger-root-token: members
      x-ledger-sensitive-members: [z]
      responses: {default: {$ref: "#/components/responses/Error"}}
components: {responses: {Error: {description: e}}}
`)
	w := authz.G(authz.ResourceSettings, authz.ActionWrite)
	routes := []Route{
		{Method: "POST", Path: "/api/v1/a", Access: Requires(w).WithRecentAuth().WithRootToken()},
		{Method: "PATCH", Path: "/api/v1/b/{g}", Access: Requires(w).WithSensitiveMembers(map[string][]string{"one": {"y", "x"}, "two": {"q"}})},
		{Method: "PATCH", Path: "/api/v1/c", Access: Requires(w).WithSensitiveMembers(map[string][]string{AnyKey: {"z"}})},
	}
	got := strings.Join(CheckContract(doc, routes), "\n")
	for _, want := range []string{"POST /api/v1/a: x-ledger-root-token is <nil>, the route's is true", "PATCH /api/v1/b/{g}: x-ledger-sensitive-members is"} {
		if !strings.Contains(got, want) {
			t.Errorf("missing %q in:\n%s", want, got)
		}
	}
	if strings.Contains(got, "/api/v1/c") {
		t.Errorf("an array of members was not read as AnyKey:\n%s", got)
	}
}

// The settings routes declare, and the document lists, exactly the
// registry's sensitive members and secrets of each singleton group.
func TestSettingsSensitiveMembersFollowTheRegistry(t *testing.T) {
	m := SettingsSensitiveMembers()
	for _, g := range reg.Groups() {
		for _, mem := range g.Members {
			listed := false
			for _, n := range m[g.Name] {
				listed = listed || n == mem.Name
			}
			if want := g.Kind == reg.Singleton && (mem.Sensitive || mem.Secret); listed != want {
				t.Errorf("%s.%s: listed %v, want %v", g.Name, mem.Name, listed, want)
			}
		}
	}
	for _, r := range apiServer(t).APIRoutes(SettingsGroupPath) {
		if r.Method == "GET" {
			if r.Access.RootToken() != nil {
				t.Errorf("%s has a root-token mode", r)
			}
			continue
		}
		if r.Access.RootToken() != "members" || !sameMembers(r.Access.SensitiveMembers(), m) {
			t.Errorf("%s: %v %v", r, r.Access.RootToken(), r.Access.SensitiveMembers())
		}
	}
}
