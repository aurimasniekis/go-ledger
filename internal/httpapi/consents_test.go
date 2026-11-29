package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/authz"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/decisions"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
)

// The decision-consent routes (task S9, ADR-0066 point 8) over a fake service:
// the declared access, the sensitive-write gate and the mapping of errors.

const (
	consentOwner = "01JD3Y4C8V9M2Q7W5R6T0XZBNA"
	consentToken = "01JD3Y4C8V9M2Q7W5R6T0XZBNT"
)

type fakeConsents struct {
	items   []decisions.Consent
	actors  []audit.Actor
	grants  []decisions.NewConsent
	filters []decisions.ConsentFilter
	err     error
}

func (f *fakeConsents) Grant(_ context.Context, a audit.Actor, c decisions.NewConsent) (decisions.Consent, error) {
	f.actors = append(f.actors, a)
	if f.err != nil {
		return decisions.Consent{}, f.err
	}
	f.grants = append(f.grants, c)
	att, _ := decisions.NormalizeAttestations(c.Provider, c.Attestations)
	n := decisions.Consent{ID: "01JD3Y4C8V9M2Q7W5R6T0XZC0" + string(rune('A'+len(f.items))), Provider: c.Provider, Purpose: c.Purpose, Terms: c.Terms,
		Fields: c.Fields, Attestations: att, GrantedBy: a, GrantedAt: time.Date(2026, 11, 2, 3, 4, 5, 0, time.UTC), Version: 1}
	f.items = append(f.items, n)
	return n, nil
}

func (f *fakeConsents) Revoke(_ context.Context, a audit.Actor, id string) (decisions.Consent, error) {
	f.actors = append(f.actors, a)
	if f.err != nil {
		return decisions.Consent{}, f.err
	}
	for i, c := range f.items {
		if c.ID == id {
			at := time.Date(2026, 11, 3, 3, 4, 5, 0, time.UTC)
			c.RevokedAt, c.RevokedBy, c.Version = &at, &a, 2
			f.items[i] = c
			return c, nil
		}
	}
	return decisions.Consent{}, resource.ErrNotFound
}

func (f *fakeConsents) Get(_ context.Context, id string) (decisions.Consent, error) {
	for _, c := range f.items {
		if c.ID == id {
			return c, nil
		}
	}
	return decisions.Consent{}, resource.ErrNotFound
}

func (f *fakeConsents) List(_ context.Context, fl decisions.ConsentFilter) ([]decisions.Consent, error) {
	f.filters = append(f.filters, fl)
	if f.err != nil {
		return nil, f.err
	}
	out := slices.Clone(f.items)
	if fl.After != "" {
		i := slices.IndexFunc(out, func(c decisions.Consent) bool { return c.ID == fl.After })
		if i < 0 {
			return nil, resource.ErrNotFound
		}
		out = out[i+1:]
	}
	if fl.Limit > 0 && len(out) > fl.Limit {
		out = out[:fl.Limit]
	}
	return out, nil
}

type consentCaller struct {
	name   string
	p      authz.Principal
	recent bool
}

func consentCallers() []consentCaller {
	session := authz.UserPrincipal(consentOwner, authz.RoleAdministrator)
	session.SessionID = "S"
	readOnly := authz.UserPrincipal(consentOwner, authz.RoleReadOnly)
	readOnly.SessionID = "S"
	read, write := authz.G(authz.ResourceIntegrations, authz.ActionRead), authz.G(authz.ResourceIntegrations, authz.ActionWrite)
	ordinary := authz.TokenPrincipal(consentToken, consentOwner, authz.RoleAdministrator, authz.Grants{read, write})
	root := ordinary
	root.CanCreateTokens = true
	return []consentCaller{
		{"recent session", session, true},
		{"stale session", session, false},
		{"read-only session", readOnly, true},
		{"ordinary token", ordinary, false},
		{"root token", root, false},
		{"read-only token", authz.TokenPrincipal(consentToken, consentOwner, authz.RoleAdministrator, authz.Grants{read}), false},
		{"settings-only token", authz.TokenPrincipal(consentToken, consentOwner, authz.RoleAdministrator, authz.Grants{authz.G(authz.ResourceSettings, authz.ActionWrite)}), false},
	}
}

func consentServer(t *testing.T, c consentCaller, svc ConsentService) *Server {
	t.Helper()
	log := apiServer(t).log
	opts := []Option{WithAuthenticators(fixed(c.p, nil)), WithAuditRecorder(nopRecorder{}, nil),
		WithRecentAuth(func(authz.Principal) bool { return c.recent })}
	cfg := testConfig()
	cfg.MaxBodyBytes = 1 << 16
	s := New(cfg, log, opts...)
	RegisterAPI(s, Deps{Consents: svc})
	return s
}

func consentReq(s *Server, method, path, body string, hdr map[string]string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	req.Header.Set("X-Test-Auth", "1")
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	return do(s.Handler(), req)
}

const grantBody = `{"provider":"openrouter","purpose":"categorisation","terms":"terms-v1","fields":["description","amount"],"attestations":["zdr_only"]}`

// Granting and revoking are sensitive writes; reading needs integrations:read.
func TestConsentRoutesAccess(t *testing.T) {
	type want struct{ list, grant, revoke int }
	cases := map[string]want{
		"recent session":      {200, 201, 200},
		"stale session":       {200, 403, 403},
		"read-only session":   {403, 403, 403},
		"ordinary token":      {200, 403, 403},
		"root token":          {200, 201, 200},
		"read-only token":     {200, 403, 403},
		"settings-only token": {403, 403, 403},
	}
	for _, c := range consentCallers() {
		w := cases[c.name]
		svc := &fakeConsents{}
		s := consentServer(t, c, svc)
		if rec := consentReq(s, "GET", DecisionConsentsPath, "", nil); rec.Code != w.list {
			t.Errorf("%s: list %d, want %d (%s)", c.name, rec.Code, w.list, rec.Body.String())
		}
		rec := consentReq(s, "POST", DecisionConsentsPath, grantBody, nil)
		if rec.Code != w.grant {
			t.Errorf("%s: grant %d, want %d (%s)", c.name, rec.Code, w.grant, rec.Body.String())
		}
		if w.grant != 201 {
			if len(svc.actors) != 0 {
				t.Errorf("%s: a refused grant reached the service", c.name)
			}
			svc.items = []decisions.Consent{{ID: "01JD3Y4C8V9M2Q7W5R6T0XZC0Z", Provider: "openai", Purpose: decisions.TaskAlerts, Terms: "t", Fields: []decisions.Field{"description"}, Version: 1}}
		}
		id := "01JD3Y4C8V9M2Q7W5R6T0XZC0Z"
		if w.grant == 201 {
			id = svc.items[0].ID
		}
		if rec := consentReq(s, "POST", DecisionConsentsPath+"/"+id+"/revoke", "", nil); rec.Code != w.revoke {
			t.Errorf("%s: revoke %d, want %d (%s)", c.name, rec.Code, w.revoke, rec.Body.String())
		}
		if w.grant != 201 && len(svc.actors) != 0 {
			t.Errorf("%s: a refused revoke reached the service", c.name)
		}
	}
}

// The refusals name the rule: recent authentication or the root token.
func TestConsentWriteRefusalCodes(t *testing.T) {
	codes := map[string]Code{"stale session": CodeReauthRequired, "ordinary token": CodeRootTokenRequired}
	for _, c := range consentCallers() {
		want, ok := codes[c.name]
		if !ok {
			continue
		}
		rec := consentReq(consentServer(t, c, &fakeConsents{}), "POST", DecisionConsentsPath, grantBody, nil)
		if rec.Code != 403 || decodeErr(t, rec).Code != want {
			t.Errorf("%s: %d %s, want 403 %s", c.name, rec.Code, rec.Body.String(), want)
		}
	}
}

// Not through MCP, even with the root token (ADR-0066 point 25).
func TestConsentWritesAreNotAvailableThroughMCP(t *testing.T) {
	for _, c := range consentCallers() {
		if c.name != "root token" {
			continue
		}
		svc := &fakeConsents{items: []decisions.Consent{{ID: "01JD3Y4C8V9M2Q7W5R6T0XZC0Z", Provider: "openai", Purpose: decisions.TaskAlerts, Terms: "t", Fields: []decisions.Field{"description"}, Version: 1}}}
		s := consentServer(t, c, svc)
		hdr := map[string]string{MCPToolHeader: "grant_decision_consent"}
		for _, rec := range []*httptest.ResponseRecorder{
			consentReq(s, "POST", DecisionConsentsPath, grantBody, hdr),
			consentReq(s, "POST", DecisionConsentsPath+"/01JD3Y4C8V9M2Q7W5R6T0XZC0Z/revoke", "", hdr),
		} {
			if rec.Code != 403 || decodeErr(t, rec).Code != CodeForbidden {
				t.Errorf("through MCP: %d %s, want 403 forbidden", rec.Code, rec.Body.String())
			}
		}
		if len(svc.actors) != 0 || svc.items[0].RevokedAt != nil {
			t.Error("a consent write through MCP reached the service")
		}
		if rec := consentReq(s, "GET", DecisionConsentsPath, "", hdr); rec.Code != 200 {
			t.Errorf("reading through MCP: %d", rec.Code)
		}
	}
}

func TestGrantConsentRoute(t *testing.T) {
	callers := consentCallers()
	svc := &fakeConsents{}
	s := consentServer(t, callers[0], svc)
	rec := consentReq(s, "POST", DecisionConsentsPath, grantBody, nil)
	if rec.Code != 201 || rec.Header().Get("ETag") != `"1"` || !strings.HasPrefix(rec.Header().Get("Location"), DecisionConsentsPath+"/") {
		t.Fatalf("grant: %d %v %s", rec.Code, rec.Header(), rec.Body.String())
	}
	var got map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	for _, k := range []string{"id", "provider", "purpose", "terms", "fields", "attestations", "state", "granted_by", "granted_at", "revoked_by", "revoked_at", "version"} {
		if _, ok := got[k]; !ok {
			t.Errorf("member %s missing from %s", k, rec.Body.String())
		}
	}
	if got["state"] != "active" || got["revoked_by"] != nil || got["revoked_at"] != nil {
		t.Errorf("a new consent is active: %s", rec.Body.String())
	}
	if a, _ := got["attestations"].([]any); len(a) != 1 || a[0] != "zdr_only" {
		t.Errorf("attestations %v", got["attestations"])
	}
	if len(svc.grants) != 1 || svc.grants[0].Provider != "openrouter" || svc.grants[0].Purpose != decisions.TaskCategorisation ||
		!slices.Equal(svc.grants[0].Fields, []decisions.Field{"description", "amount"}) || svc.actors[0].Kind != audit.ActorUser || svc.actors[0].UserID != consentOwner {
		t.Errorf("what the service got: %+v %+v", svc.grants, svc.actors)
	}
	// Attestations are optional and come back as an empty list.
	rec = consentReq(s, "POST", DecisionConsentsPath, `{"provider":"openai","purpose":"alerts","terms":"t","fields":["description"]}`, nil)
	if rec.Code != 201 || !strings.Contains(rec.Body.String(), `"attestations":[]`) {
		t.Errorf("without attestations: %d %s", rec.Code, rec.Body.String())
	}
	// A token acts as its owner: the actor names the token and the owner.
	svc2 := &fakeConsents{}
	rootCaller := callers[4]
	if rec := consentReq(consentServer(t, rootCaller, svc2), "POST", DecisionConsentsPath, grantBody, nil); rec.Code != 201 {
		t.Fatalf("root token grant: %d %s", rec.Code, rec.Body.String())
	}
	if a := svc2.actors[0]; a.Kind != audit.ActorToken || a.UserID != consentOwner || a.TokenID != consentToken {
		t.Errorf("token actor %+v", a)
	}
}

func TestGrantConsentValidatesTheBody(t *testing.T) {
	s := consentServer(t, consentCallers()[0], &fakeConsents{})
	cases := map[string]struct{ body, field string }{
		"not an object":      {`[]`, ""},
		"unknown member":     {`{"provider":"openai","purpose":"alerts","terms":"t","fields":["description"],"granted_by":"x"}`, "granted_by"},
		"no provider":        {`{"purpose":"alerts","terms":"t","fields":["description"]}`, "provider"},
		"null terms":         {`{"provider":"openai","purpose":"alerts","terms":null,"fields":["description"]}`, "terms"},
		"terms not a string": {`{"provider":"openai","purpose":"alerts","terms":3,"fields":["description"]}`, "terms"},
		"no fields":          {`{"provider":"openai","purpose":"alerts","terms":"t"}`, "fields"},
		"fields not a list":  {`{"provider":"openai","purpose":"alerts","terms":"t","fields":"description"}`, "fields"},
		"attestations shape": {`{"provider":"openai","purpose":"alerts","terms":"t","fields":["description"],"attestations":"zdr_only"}`, "attestations"},
	}
	for name, c := range cases {
		rec := consentReq(s, "POST", DecisionConsentsPath, c.body, nil)
		e := decodeErr(t, rec)
		if rec.Code != 400 || e.Code != CodeValidation || e.Field != c.field {
			t.Errorf("%s: %d %s (field %q)", name, rec.Code, rec.Body.String(), c.field)
		}
	}
}

func TestConsentErrorsMapToTheAPI(t *testing.T) {
	ve := commitments.Validation([]commitments.FieldError{{Field: "fields", Message: "bad"}})
	cases := []struct {
		err    error
		status int
		code   Code
	}{
		{decisions.ErrConsentExists, 409, CodeConsentExists},
		{decisions.ErrConsentRevoked, 409, CodeConsentRevoked},
		{decisions.ErrConsentActor, 403, CodeForbidden},
		{resource.ErrNotFound, 404, CodeNotFound},
		{ve, 400, CodeValidation},
		{errors.New("database is locked: secret-sentinel"), 500, CodeInternal},
	}
	for _, c := range cases {
		s := consentServer(t, consentCallers()[0], &fakeConsents{err: c.err})
		for _, req := range [][3]string{{"POST", DecisionConsentsPath, grantBody}, {"POST", DecisionConsentsPath + "/01JD3Y4C8V9M2Q7W5R6T0XZC0Z/revoke", ""}} {
			if errors.Is(c.err, decisions.ErrConsentExists) && strings.HasSuffix(req[1], "revoke") || errors.Is(c.err, decisions.ErrConsentRevoked) && !strings.HasSuffix(req[1], "revoke") {
				continue
			}
			rec := consentReq(s, req[0], req[1], req[2], nil)
			if rec.Code != c.status || decodeErr(t, rec).Code != c.code {
				t.Errorf("%v on %s: %d %s, want %d %s", c.err, req[1], rec.Code, rec.Body.String(), c.status, c.code)
			}
			if strings.Contains(rec.Body.String(), "secret-sentinel") {
				t.Errorf("an internal error leaked into the response: %s", rec.Body.String())
			}
		}
	}
	// Get of an unknown consent.
	s := consentServer(t, consentCallers()[0], &fakeConsents{})
	if rec := consentReq(s, "GET", DecisionConsentsPath+"/01JD3Y4C8V9M2Q7W5R6T0XZC0Z", "", nil); rec.Code != 404 {
		t.Errorf("unknown consent: %d", rec.Code)
	}
}

func TestListConsents(t *testing.T) {
	svc := &fakeConsents{}
	s := consentServer(t, consentCallers()[0], svc)
	for range 3 {
		if rec := consentReq(s, "POST", DecisionConsentsPath, `{"provider":"openai","purpose":"alerts","terms":"t","fields":["description"]}`, nil); rec.Code != 201 {
			t.Fatal(rec.Body.String())
		}
	}
	page := func(path string) (items []consentJSON, next *string) {
		t.Helper()
		rec := consentReq(s, "GET", path, "", nil)
		if rec.Code != 200 {
			t.Fatalf("%s: %d %s", path, rec.Code, rec.Body.String())
		}
		var body struct {
			Items      []consentJSON `json:"items"`
			NextCursor *string       `json:"next_cursor"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		return body.Items, body.NextCursor
	}
	items, next := page(DecisionConsentsPath + "?limit=2")
	if len(items) != 2 || next == nil {
		t.Fatalf("first page %d items, next %v", len(items), next)
	}
	items2, next2 := page(DecisionConsentsPath + "?limit=2&cursor=" + *next)
	if len(items2) != 1 || next2 != nil || items2[0].ID != svc.items[2].ID {
		t.Fatalf("second page %+v next %v", items2, next2)
	}
	page(DecisionConsentsPath + "?provider=openai&purpose=alerts&state=active")
	if f := svc.filters[len(svc.filters)-1]; f.Provider != "openai" || f.Purpose != decisions.TaskAlerts || f.State != "active" {
		t.Errorf("filter %+v", f)
	}
	for _, bad := range []string{"?provider=mystery", "?purpose=budgeting", "?state=pending", "?state=active&state=revoked", "?colour=red"} {
		if rec := consentReq(s, "GET", DecisionConsentsPath+bad, "", nil); rec.Code != 400 {
			t.Errorf("%s: %d, want 400", bad, rec.Code)
		}
	}
}

func TestConsentRoutesAnswer503WithoutAService(t *testing.T) {
	s := consentServer(t, consentCallers()[0], nil)
	for _, req := range [][2]string{{"GET", DecisionConsentsPath}, {"POST", DecisionConsentsPath}, {"GET", DecisionConsentsPath + "/01JD3Y4C8V9M2Q7W5R6T0XZC0Z"}, {"POST", DecisionConsentsPath + "/01JD3Y4C8V9M2Q7W5R6T0XZC0Z/revoke"}} {
		if rec := consentReq(s, req[0], req[1], grantBody, nil); rec.Code != http.StatusServiceUnavailable {
			t.Errorf("%v: %d", req, rec.Code)
		}
	}
}
