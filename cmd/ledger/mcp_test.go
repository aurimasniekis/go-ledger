package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/aurimasniekis/go-ledger/internal/bankapps"
	"github.com/aurimasniekis/go-ledger/internal/config"
	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/authz"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking/bankingtest"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/fx"
	"github.com/aurimasniekis/go-ledger/internal/domain/tokens"
	"github.com/aurimasniekis/go-ledger/internal/domain/users"
	"github.com/aurimasniekis/go-ledger/internal/httpapi"
	"github.com/aurimasniekis/go-ledger/internal/jobs"
	"github.com/aurimasniekis/go-ledger/internal/mcpserver"
	"github.com/aurimasniekis/go-ledger/internal/settings"
	"github.com/aurimasniekis/go-ledger/internal/store"
	bankappsstore "github.com/aurimasniekis/go-ledger/internal/store/bankapps"
	"github.com/aurimasniekis/go-ledger/internal/store/bankfacts"
	commitmentstore "github.com/aurimasniekis/go-ledger/internal/store/commitments"
	jobstore "github.com/aurimasniekis/go-ledger/internal/store/jobs"
	matchstore "github.com/aurimasniekis/go-ledger/internal/store/matches"
	paymentstore "github.com/aurimasniekis/go-ledger/internal/store/payments"
)

// mcpFixture is the real API with real API tokens (hashed in the database, the
// token authenticator, the audit table) and the MCP endpoint in front of it.
type mcpFixture struct {
	srv   *httpapi.Server
	ts    *httptest.Server
	db    *store.DB
	al    *store.AuditLog
	parts apiParts
	admin users.User
	ro    users.User
	// bank is the fake provider behind the bank connection routes.
	bank *bankingtest.Provider
	// ratesDouble and job are the Frankfurter test double and the refresh job
	// behind the rates routes.
	ratesDouble *frankfurterDouble
	job         *fx.RefreshJob
	// settings and endpoint are set with mcpOpts.live.
	settings *settings.Service
	endpoint *mcpserver.Endpoint
}

type mcpOpts struct {
	disabled bool
	limiter  *mcpserver.Limiter
	maxBytes int64
	// live puts the settings service and the live endpoint (the mcp group of
	// ADR-0066) in front of the API, with the limiter on now.
	live bool
	now  func() time.Time
}

var mcpNow = time.Date(2026, 11, 15, 10, 0, 0, 0, time.UTC)

func newMCPFixture(t *testing.T, o mcpOpts) *mcpFixture {
	t.Helper()
	ctx := context.Background()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "ledger.db"), store.Options{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	al := store.NewAuditLog(db)
	parts := mustParts(t, db, al)
	clock := func() time.Time { return mcpNow }
	parts.commitments = commitmentstore.New(db, al, clock, nil)
	parts.payments = paymentstore.New(db, al, clock, nil)
	parts.matches = matchstore.New(db, al, clock, nil)
	bank, devBank, svc := newFakeBanking(db, al, clock)
	parts.banking = svc
	f := &mcpFixture{db: db, al: al, parts: parts, bank: bank}
	f.ratesDouble, f.job, _, f.parts.rateCache = newRatesRig(t, db, al, func() time.Time { return time.Date(2026, 11, 21, 9, 0, 0, 0, time.UTC) })
	f.admin, err = parts.users.Create(ctx, audit.System, users.New{Username: "alice", Role: authz.RoleAdministrator})
	if err != nil {
		t.Fatal(err)
	}
	f.ro, err = parts.users.Create(ctx, audit.System, users.New{Username: "bob", Role: authz.RoleReadOnly})
	if err != nil {
		t.Fatal(err)
	}
	f.srv = httpapi.New(config.HTTP{MaxBodyBytes: 1 << 20, ShutdownTimeout: time.Second}, slog.New(slog.DiscardHandler),
		httpapi.WithAuthenticators(httpapi.NewTokenAuth(parts.tokens)), httpapi.WithAuditRecorder(al, nil))
	if o.live {
		f.settings, _ = newSettingsRig(t, db, al, nil)
		f.parts.settings = f.settings
		msrv, err := mcpserver.NewServer(mcpserver.Options{Caller: mcpserver.InProcess(f.srv.Handler()), Audit: al, Version: "test", Now: clock})
		if err != nil {
			t.Fatal(err)
		}
		f.endpoint = mcpserver.NewEndpoint(msrv, mcpSettings(f.settings.Snapshot().Config().MCP), o.now)
		f.parts.mcp = f.endpoint
		t.Cleanup(bindMCP(f.settings, f.endpoint, slog.New(slog.DiscardHandler)))
	} else if !o.disabled {
		msrv, err := mcpserver.NewServer(mcpserver.Options{Caller: mcpserver.InProcess(f.srv.Handler()), Audit: al, Version: "test", Now: clock})
		if err != nil {
			t.Fatal(err)
		}
		f.parts.mcp = mcpserver.Handler(msrv, mcpserver.HandlerOptions{Limiter: o.limiter, MaxRequestBytes: o.maxBytes})
	}
	if f.settings == nil {
		f.settings, _ = newSettingsRig(t, db, al, nil)
		f.parts.settings = f.settings
	}
	f.parts.alertKinds = alertKinds{run: newAlertRunner(config.Alerts{}, db, al, nil, f.parts, bankfacts.New(db, nil), calendar.FixedZone(calendar.MustLoadZone("UTC")), nil, nil), pass: &passTimes{every: func() time.Duration { return time.Hour }}}
	f.parts.jobs = &httpapi.JobsDeps{Runner: jobs.New(ctx, jobstore.New(db), nil, clock), Audit: recorder{db: db, w: al}}
	f.parts.bankApps = bankapps.New(bankapps.Options{Store: bankappsstore.New(db, al, clock), KEK: f.settings.Snapshot().Config().KEK.Value,
		Configured: []bankapps.Configured{
			{Name: bank.Capabilities().Application, Mode: banking.ModeApp, Environment: bank.Capabilities().Environment, Key: "banking.enable_banking.app", Layer: "environment", PublicKeySHA256: strings.Repeat("a", 64)},
			{Name: devBank.Capabilities().Application, Mode: banking.ModeDeveloper, Environment: devBank.Capabilities().Environment, Key: "banking.enable_banking.developer", Layer: "yaml", PublicKeySHA256: strings.Repeat("b", 64)},
		}})
	registerAPI(f.srv, al, f.parts, calendar.FixedZone(calendar.MustLoadZone("UTC")), clock)
	f.ts = httptest.NewServer(f.srv.Handler())
	t.Cleanup(f.ts.Close)
	return f
}

// token issues a token owned by the administrator (or, with owner set, by
// that user) holding grants, and returns its secret and ID.
func (f *mcpFixture) token(t *testing.T, owner users.User, grants ...string) (secret, id string) {
	t.Helper()
	var gs authz.Grants
	for _, s := range grants {
		g, err := authz.ParseGrant(s)
		if err != nil {
			t.Fatal(err)
		}
		gs = append(gs, g)
	}
	iss, err := f.parts.tokens.Create(context.Background(), audit.System, authz.UserPrincipal(owner.ID, owner.Role), tokens.New{Name: "mcp-test", Grants: gs})
	if err != nil {
		t.Fatal(err)
	}
	return iss.Secret, iss.Token.ID
}

type bearerTransport struct{ secret string }

func (b bearerTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	r = r.Clone(r.Context())
	r.Header.Set("Authorization", "Bearer "+b.secret)
	return http.DefaultTransport.RoundTrip(r)
}

func (f *mcpFixture) connect(t *testing.T, secret string) *mcp.ClientSession {
	t.Helper()
	tr := &mcp.StreamableClientTransport{Endpoint: f.ts.URL + httpapi.MCPPath, HTTPClient: &http.Client{Transport: bearerTransport{secret}}, DisableStandaloneSSE: true}
	cs, err := mcp.NewClient(&mcp.Implementation{Name: "test-client", Version: "1"}, nil).Connect(context.Background(), tr, nil)
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	t.Cleanup(func() { _ = cs.Close() })
	return cs
}

func call(t *testing.T, cs *mcp.ClientSession, tool string, args map[string]any) *mcp.CallToolResult {
	t.Helper()
	res, err := cs.CallTool(context.Background(), &mcp.CallToolParams{Name: tool, Arguments: args})
	if err != nil {
		t.Fatalf("%s: protocol error: %v", tool, err)
	}
	return res
}

func resultText(res *mcp.CallToolResult) string {
	var b strings.Builder
	for _, c := range res.Content {
		if tc, ok := c.(*mcp.TextContent); ok {
			b.WriteString(tc.Text)
		}
	}
	return b.String()
}

func newCommitmentArgs(name string) map[string]any {
	return map[string]any{
		"name": name, "kind": "subscription",
		"amount":     map[string]any{"amount": "12.50", "currency": "EUR"},
		"schedule":   map[string]any{"version": 1, "frequency": "monthly", "interval": 1, "day": 20},
		"start_date": "2026-11-01",
	}
}

func (f *mcpFixture) auditEntries(t *testing.T, action audit.Action) []audit.Record {
	t.Helper()
	got, err := f.al.List(context.Background(), audit.Filter{Actions: []audit.Action{action}, Limit: 100})
	if err != nil {
		t.Fatal(err)
	}
	return got
}

func (f *mcpFixture) post(t *testing.T, secret, body string, hdr map[string]string) *http.Response {
	t.Helper()
	req, _ := http.NewRequest("POST", f.ts.URL+httpapi.MCPPath, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	if secret != "" {
		req.Header.Set("Authorization", "Bearer "+secret)
	}
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = resp.Body.Close() })
	return resp
}

const initBody = `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"t","version":"1"}}}`

// TestMCPClientListsToolsAndCallsReadTool is the P-MCP1 acceptance path: a
// client authenticates with an API token, lists the tools and calls a read tool.
func TestMCPClientListsToolsAndCallsReadTool(t *testing.T) {
	f := newMCPFixture(t, mcpOpts{})
	secret, _ := f.token(t, f.admin, "commitments:write")
	cs := f.connect(t, secret)

	// A commitment made through the HTTP API is visible through MCP.
	body, _ := json.Marshal(newCommitmentArgs("Streaming"))
	req, _ := http.NewRequest("POST", f.ts.URL+"/api/v1/commitments", bytes.NewReader(body))
	req.Header.Set("Authorization", "Bearer "+secret)
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil || resp.StatusCode != 201 {
		t.Fatalf("create over HTTP: %v %v", err, resp)
	}
	_ = resp.Body.Close()

	lt, err := cs.ListTools(context.Background(), nil)
	if err != nil {
		t.Fatal(err)
	}
	want := mcpserver.Tools()
	if len(lt.Tools) != len(want) {
		t.Fatalf("listed %d tools, registry has %d", len(lt.Tools), len(want))
	}
	byName := map[string]*mcp.Tool{}
	for _, tl := range lt.Tools {
		byName[tl.Name] = tl
		if tl.Description == "" || tl.InputSchema == nil || tl.Annotations == nil {
			t.Errorf("tool %s lacks a description, schema or annotations", tl.Name)
		}
	}
	for _, w := range want {
		a := byName[w.Name].Annotations
		switch w.Kind {
		case mcpserver.KindRead:
			if !a.ReadOnlyHint {
				t.Errorf("%s must be read-only", w.Name)
			}
		case mcpserver.KindWrite:
			if a.ReadOnlyHint || a.DestructiveHint == nil || *a.DestructiveHint {
				t.Errorf("%s must be a non-destructive write: %+v", w.Name, a)
			}
		case mcpserver.KindDestructive:
			if a.ReadOnlyHint || a.DestructiveHint == nil || !*a.DestructiveHint {
				t.Errorf("%s must be destructive: %+v", w.Name, a)
			}
		}
	}

	res := call(t, cs, "list_commitments", map[string]any{"kind": []string{"subscription"}})
	if res.IsError {
		t.Fatalf("list_commitments: %s", resultText(res))
	}
	var page struct {
		Items []struct {
			Name   string
			Amount struct{ Amount, Currency string }
		}
	}
	if err := json.Unmarshal([]byte(resultText(res)), &page); err != nil || len(page.Items) != 1 || page.Items[0].Name != "Streaming" || page.Items[0].Amount.Amount != "12.50" {
		t.Fatalf("list_commitments result %s (%v)", resultText(res), err)
	}
	if res.StructuredContent == nil {
		t.Error("a read result carries structured content")
	}

	sum := call(t, cs, "get_month_summary", map[string]any{"month": "2026-11"})
	if sum.IsError || !strings.Contains(resultText(sum), "freshness") || !strings.Contains(resultText(sum), "12.50") ||
		!strings.Contains(resultText(sum), `"reading"`) || !strings.Contains(resultText(sum), `"banks_affected"`) {
		t.Fatalf("get_month_summary: %s", resultText(sum))
	}
	occ := call(t, cs, "list_occurrences", map[string]any{"month": "2026-11"})
	if occ.IsError || !strings.Contains(resultText(occ), "2026-11-20") {
		t.Fatalf("list_occurrences: %s", resultText(occ))
	}

	// Resources: read-only context without secrets.
	rl, err := cs.ListResources(context.Background(), nil)
	if err != nil || len(rl.Resources) != 3 {
		t.Fatalf("resources: %v %v", rl, err)
	}
	me, err := cs.ReadResource(context.Background(), &mcp.ReadResourceParams{URI: "ledger://me"})
	if err != nil || !strings.Contains(me.Contents[0].Text, "commitments:write") {
		t.Fatalf("ledger://me: %v %v", me, err)
	}
	if strings.Contains(me.Contents[0].Text, secret) {
		t.Error("a resource must never carry the token")
	}
}

func TestMCPRequiresAnAPIToken(t *testing.T) {
	f := newMCPFixture(t, mcpOpts{})
	secret, id := f.token(t, f.admin, "commitments:read")
	if got := f.post(t, "", initBody, nil).StatusCode; got != 401 {
		t.Errorf("no token: %d, want 401", got)
	}
	if got := f.post(t, "ldgr_notatoken", initBody, nil).StatusCode; got != 401 {
		t.Errorf("bad token: %d, want 401", got)
	}
	if got := f.post(t, secret, initBody, nil).StatusCode; got != 200 {
		t.Errorf("valid token: %d, want 200", got)
	}
	// GET and DELETE are not served (stateless transport).
	for _, m := range []string{"GET", "DELETE"} {
		req, _ := http.NewRequest(m, f.ts.URL+httpapi.MCPPath, nil)
		req.Header.Set("Authorization", "Bearer "+secret)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		_ = resp.Body.Close()
		if resp.StatusCode != 405 {
			t.Errorf("%s: %d, want 405", m, resp.StatusCode)
		}
	}
	// Revocation applies to the very next MCP request.
	cs := f.connect(t, secret)
	if res := call(t, cs, "list_commitments", nil); res.IsError {
		t.Fatalf("before revoke: %s", resultText(res))
	}
	if err := f.parts.tokens.Revoke(context.Background(), audit.System, id, f.admin.ID); err != nil {
		t.Fatal(err)
	}
	if got := f.post(t, secret, initBody, nil).StatusCode; got != 401 {
		t.Errorf("revoked token: %d, want 401", got)
	}
	if _, err := cs.CallTool(context.Background(), &mcp.CallToolParams{Name: "list_commitments"}); err == nil {
		t.Error("a revoked token's open client must fail")
	}
}

func TestMCPDisabledAnswers404(t *testing.T) {
	f := newMCPFixture(t, mcpOpts{disabled: true})
	secret, _ := f.token(t, f.admin, "commitments:read")
	if got := f.post(t, secret, initBody, nil).StatusCode; got != 404 {
		t.Errorf("disabled: %d, want 404", got)
	}
	if got := f.post(t, "", initBody, nil).StatusCode; got != 401 {
		t.Errorf("disabled, no token: %d, want 401", got)
	}
}

func TestMCPRefusesCrossSiteBrowserRequests(t *testing.T) {
	f := newMCPFixture(t, mcpOpts{})
	secret, _ := f.token(t, f.admin, "commitments:read")
	resp := f.post(t, secret, initBody, map[string]string{"Origin": "https://evil.example", "Sec-Fetch-Site": "cross-site"})
	if resp.StatusCode != 403 {
		t.Errorf("cross-site: %d, want 403", resp.StatusCode)
	}
}

func TestMCPRateAndSizeLimits(t *testing.T) {
	now := time.Unix(1000, 0)
	lim := mcpserver.NewLimiter(60, 2, func() time.Time { return now })
	f := newMCPFixture(t, mcpOpts{limiter: lim, maxBytes: 2048})
	a, _ := f.token(t, f.admin, "commitments:read")
	b, _ := f.token(t, f.admin, "commitments:read")
	for i := 0; i < 2; i++ {
		if got := f.post(t, a, initBody, nil).StatusCode; got != 200 {
			t.Fatalf("request %d: %d", i, got)
		}
	}
	resp := f.post(t, a, initBody, nil)
	if resp.StatusCode != 429 || resp.Header.Get("Retry-After") == "" {
		t.Fatalf("third request: %d retry-after %q, want 429 with Retry-After", resp.StatusCode, resp.Header.Get("Retry-After"))
	}
	var env struct{ Code string }
	_ = json.NewDecoder(resp.Body).Decode(&env)
	if env.Code != "rate_limited" {
		t.Errorf("code %q, want rate_limited", env.Code)
	}
	// Another token has its own bucket; time refills the first.
	if got := f.post(t, b, initBody, nil).StatusCode; got != 200 {
		t.Errorf("other token: %d", got)
	}
	now = now.Add(2 * time.Second)
	if got := f.post(t, a, initBody, nil).StatusCode; got != 200 {
		t.Errorf("after refill: %d", got)
	}
	big := `{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{"pad":"` + strings.Repeat("x", 4096) + `"}}`
	if got := f.post(t, b, big, nil).StatusCode; got != 413 {
		t.Errorf("oversized body: %d, want 413", got)
	}
}

// TestMCPRefusesBatches: a JSON-RPC batch must not get around the per-token
// rate limit, whatever protocol version the client claims (or none).
func TestMCPRefusesBatches(t *testing.T) {
	now := time.Unix(1000, 0)
	lim := mcpserver.NewLimiter(1, 1, func() time.Time { return now })
	f := newMCPFixture(t, mcpOpts{limiter: lim})
	secret, _ := f.token(t, f.admin, "commitments:write")
	var msgs []string
	for i := 0; i < 25; i++ {
		msgs = append(msgs, `{"jsonrpc":"2.0","id":`+strconv.Itoa(i+1)+`,"method":"tools/call","params":{"name":"create_commitment","arguments":{"name":"B`+strconv.Itoa(i)+`","kind":"service"}}}`)
	}
	for _, lead := range []string{"", " \n\t"} {
		batch := lead + "[" + strings.Join(msgs, ",") + "]"
		now = now.Add(time.Hour) // a fresh burst each round
		if got := f.post(t, secret, batch, nil).StatusCode; got != 400 {
			t.Errorf("batch %q: %d, want 400", lead, got)
		}
	}
	if n := len(f.auditEntries(t, audit.TokenWriteUsed)); n != 0 {
		t.Errorf("a refused batch created %d writes", n)
	}
	// A single message still works under the same limiter.
	now = now.Add(time.Hour)
	if got := f.post(t, secret, initBody, nil).StatusCode; got != 200 {
		t.Errorf("single message: %d, want 200", got)
	}
}

// TestMCPMissingGrantIsAClearPermissionError and the audit of every write call.
func TestMCPMissingGrantAndWriteAudit(t *testing.T) {
	f := newMCPFixture(t, mcpOpts{})
	reader, readerID := f.token(t, f.admin, "commitments:read")
	writer, writerID := f.token(t, f.admin, "commitments:write")
	// A token whose owner is read-only: the write grant is cut down by the role.
	capped, cappedID := f.token(t, f.ro, "commitments:read")

	rc := f.connect(t, reader)
	res := call(t, rc, "create_commitment", newCommitmentArgs("Denied"))
	if !res.IsError || !strings.Contains(resultText(res), "commitments:write") || !strings.Contains(resultText(res), "permission denied") {
		t.Fatalf("a missing grant must be a clear permission error naming the grant: %q", resultText(res))
	}
	if list := call(t, rc, "list_commitments", nil); strings.Contains(resultText(list), "Denied") {
		t.Fatal("a denied call changed state")
	}
	// A read grant is enough for reads; a write grant also reads.
	if r := call(t, f.connect(t, writer), "list_commitments", nil); r.IsError {
		t.Fatalf("write implies read: %s", resultText(r))
	}
	cr := call(t, f.connect(t, capped), "delete_commitment", map[string]any{"id": "01JD3Y4C8V9M2Q7W5R6T0XZBNT", "version": 1})
	if !cr.IsError || !strings.Contains(resultText(cr), "commitments:write") {
		t.Fatalf("capped token delete: %q", resultText(cr))
	}

	wc := f.connect(t, writer)
	ok := call(t, wc, "create_commitment", newCommitmentArgs("Allowed"))
	if ok.IsError || !strings.Contains(resultText(ok), "Allowed") {
		t.Fatalf("create_commitment: %s", resultText(ok))
	}
	var created struct {
		ID      string
		Version int64
	}
	if err := json.Unmarshal([]byte(resultText(ok)), &created); err != nil || created.ID == "" {
		t.Fatal(err, resultText(ok))
	}
	// Invalid input is rejected by the schema, and by the API's validation when
	// the schema allows it; both are audited as failed writes.
	if r := call(t, wc, "create_commitment", map[string]any{"name": "x"}); !r.IsError || !strings.Contains(resultText(r), "invalid arguments") {
		t.Fatalf("schema rejection: %q", resultText(r))
	}
	bad := newCommitmentArgs("Bad")
	bad["amount"] = map[string]any{"amount": "0", "currency": "EUR"}
	if r := call(t, wc, "create_commitment", bad); !r.IsError || !strings.Contains(resultText(r), "validation") {
		t.Fatalf("API validation: %q", resultText(r))
	}
	// Destructive call, with the optimistic version.
	if r := call(t, wc, "delete_commitment", map[string]any{"id": created.ID, "version": created.Version + 5}); !r.IsError || !strings.Contains(resultText(r), "version_conflict") {
		t.Fatalf("stale delete: %q", resultText(r))
	}
	if r := call(t, wc, "delete_commitment", map[string]any{"id": created.ID, "version": created.Version}); r.IsError {
		t.Fatalf("delete: %s", resultText(r))
	}

	type row struct{ tool, outcome, token string }
	var got []row
	for _, e := range f.auditEntries(t, audit.MCPToolCalled) {
		if e.Actor.Kind != audit.ActorToken || e.Actor.UserID == "" {
			t.Errorf("entry %+v does not name a token actor", e)
		}
		got = append(got, row{e.Details["tool"], e.Details["outcome"], e.Actor.TokenID})
	}
	wantRows := []row{
		{"create_commitment", "denied", readerID},
		{"delete_commitment", "denied", cappedID},
		{"create_commitment", "succeeded", writerID},
		{"create_commitment", "failed", writerID},
		{"create_commitment", "failed", writerID},
		{"delete_commitment", "failed", writerID},
		{"delete_commitment", "succeeded", writerID},
	}
	if len(got) != len(wantRows) {
		t.Fatalf("audit rows %v, want %v", got, wantRows)
	}
	for i := range wantRows {
		if got[i] != wantRows[i] {
			t.Errorf("audit row %d = %v, want %v", i, got[i], wantRows[i])
		}
	}
	// Reads are not audited as MCP calls.
	for _, r := range got {
		if r.tool == "list_commitments" {
			t.Error("a read call was audited")
		}
	}
	// The operation itself is still audited as a token write, and no entry or
	// table holds a token secret.
	if n := len(f.auditEntries(t, audit.TokenWriteUsed)); n != 4 {
		t.Errorf("token.write_used entries = %d, want 4 (the writes that reached the API: not the schema rejection, not the denied ones)", n)
	}
	dump := dumpDatabase(t, f.db)
	for _, s := range []string{reader, writer, capped} {
		if strings.Contains(dump, s) {
			t.Fatal("a token secret is stored in the database in the clear")
		}
	}
}

// routeOfTool finds the route a tool maps to: the same method and path, or a
// route whose placeholder stands for the tool's fixed segment (PATCH
// /settings/reporting is served by PATCH /settings/{group}).
func routeOfTool(routes map[string]httpapi.Route, tl mcpserver.Tool) (httpapi.Route, bool) {
	if r, ok := routes[tl.Method+" "+tl.Path]; ok {
		return r, true
	}
	want := strings.Split(tl.Path, "/")
	for key, r := range routes {
		method, path, _ := strings.Cut(key, " ")
		if method != tl.Method {
			continue
		}
		have := strings.Split(path, "/")
		if len(have) != len(want) {
			continue
		}
		match := true
		for i := range have {
			if have[i] != want[i] && (!strings.HasPrefix(have[i], "{") || strings.HasPrefix(want[i], "{")) {
				match = false
			}
		}
		if match {
			return r, true
		}
	}
	return httpapi.Route{}, false
}

// TestMCPHTTPGrantParity: the grant a tool declares is the grant of the route it
// maps to, and for every tool and every kind of token the MCP outcome (allowed
// or permission error) is the HTTP outcome (not 403, or 403).
const (
	fakeID  = "01JD3Y4C8V9M2Q7W5R6T0XZBNT"
	fakeID2 = "01JD3Y4C8V9M2Q7W5R6T0XZBNV"
)

func fakeGroup() []map[string]any {
	return []map[string]any{{"id": fakeID, "version": 1}, {"id": fakeID2, "version": 1}}
}

func createMatchArgs() map[string]any {
	return map[string]any{"transaction_id": fakeID, "occurrence_id": fakeID, "amount": map[string]any{"amount": "1.00", "currency": "EUR"}}
}

func mustJSON(v any) []byte {
	b, err := json.Marshal(v)
	if err != nil {
		panic(err)
	}
	return b
}

func containsAny(s string, subs []string) bool {
	for _, x := range subs {
		if strings.Contains(s, x) {
			return true
		}
	}
	return false
}

func sortedGrants(gs []authz.Grant) []string {
	out := make([]string, len(gs))
	for i, g := range gs {
		out[i] = g.String()
	}
	slices.Sort(out)
	return out
}

func TestMCPHTTPGrantParity(t *testing.T) {
	f := newMCPFixture(t, mcpOpts{})
	routes := map[string]httpapi.Route{}
	for _, r := range f.srv.APIRoutes(httpapi.APIPrefix) {
		routes[r.Method+" "+strings.TrimPrefix(r.Path, httpapi.APIPrefix)] = r
	}
	for _, tl := range mcpserver.Tools() {
		r, ok := routeOfTool(routes, tl)
		if !ok {
			t.Errorf("tool %s maps to %s %s, which is not a registered route", tl.Name, tl.Method, tl.Path)
			continue
		}
		// A route that accepts either of two grants (the settings group routes) is
		// matched by the tool's grant being one of them; the group's own grant is
		// the tool's ObjectGrants and is compared with the HTTP outcome below.
		// A tool with AnyGrants mirrors the route's list exactly; a single-grant tool
		// (the settings writes, which are settings:write only) names one of them.
		if len(tl.AnyGrants) > 0 && !slices.Equal(sortedGrants(tl.AnyGrants), sortedGrants(r.Access.Grants())) ||
			len(tl.AnyGrants) == 0 && !slices.Contains(r.Access.Grants(), tl.Grant) {
			t.Errorf("tool %s declares grants %v, its route requires %s", tl.Name, tl.Grants(), r.Access)
		}
	}

	// A tool that takes an object_type declares the merchants grant the route's merchantGate
	// asks for: read for a read, write for a change. The route is the authority; its answer to a
	// merchant object is checked below with and without that grant.
	matched := 0
	for _, tl := range mcpserver.Tools() {
		if !strings.HasPrefix(tl.Path, "/organisation/{object_type}/") {
			continue
		}
		matched++
		want := authz.G(authz.ResourceMerchants, authz.ActionWrite)
		if tl.Kind == mcpserver.KindRead {
			want = authz.G(authz.ResourceMerchants, authz.ActionRead)
		}
		if g, ok := tl.ObjectGrants["merchant"]; !ok || g != want {
			t.Errorf("tool %s declares object grants %v for merchant, the route's merchantGate needs %s", tl.Name, tl.ObjectGrants, want)
		}
	}
	// Zero matches would pass the loop above vacuously, so the guard must not be silent.
	if matched == 0 {
		t.Fatal("no MCP tool maps to /organisation/{object_type}/: the merchant grant parity check would test nothing")
	}

	// Real objects for the argument samples.
	adminSecret, _ := f.token(t, f.admin, "commitments:write")
	ac := f.connect(t, adminSecret)
	created := call(t, ac, "create_commitment", newCommitmentArgs("Parity"))
	var c struct {
		ID      string
		Version int64
	}
	_ = json.Unmarshal([]byte(resultText(created)), &c)
	var occ struct{ Items []struct{ ID string } }
	_ = json.Unmarshal([]byte(resultText(call(t, ac, "list_occurrences", map[string]any{"month": "2026-11"}))), &occ)
	if c.ID == "" || len(occ.Items) == 0 {
		t.Fatalf("no sample objects: %s", resultText(created))
	}
	httpReq := map[string]func() (string, string, string){
		"list_commitments":            func() (string, string, string) { return "GET", "/commitments", "" },
		"list_commitment_occurrences": func() (string, string, string) { return "GET", "/commitments/" + c.ID + "/occurrences", "" },
		"preview_commitment_update": func() (string, string, string) {
			return "POST", "/commitments/" + c.ID + "/preview", `{"notes":"x","version":1}`
		},
		"get_commitment":        func() (string, string, string) { return "GET", "/commitments/" + c.ID, "" },
		"list_occurrences":      func() (string, string, string) { return "GET", "/occurrences?month=2026-11", "" },
		"get_month_summary":     func() (string, string, string) { return "GET", "/occurrences/summary?month=2026-11", "" },
		"get_outlook":           func() (string, string, string) { return "GET", "/outlook", "" },
		"get_attention":         func() (string, string, string) { return "GET", "/attention", "" },
		"get_occurrence":        func() (string, string, string) { return "GET", "/occurrences/" + occ.Items[0].ID, "" },
		"list_expected_incomes": func() (string, string, string) { return "GET", "/expected-incomes", "" },
		"get_expected_income":   func() (string, string, string) { return "GET", "/expected-incomes/" + fakeID, "" },
		"create_expected_income": func() (string, string, string) {
			return "POST", "/expected-incomes", string(mustJSON(createIncomeArgs()))
		},
		"set_expected_income": func() (string, string, string) {
			return "PATCH", "/expected-incomes/" + fakeID, `{"notes":"x","version":1}`
		},
		"delete_expected_income":      func() (string, string, string) { return "DELETE", "/expected-incomes/" + fakeID, "" },
		"list_expected_income_splits": func() (string, string, string) { return "GET", "/expected-income-splits", "" },
		"get_expected_income_split":   func() (string, string, string) { return "GET", "/expected-income-splits/" + fakeID, "" },
		"create_expected_income_split": func() (string, string, string) {
			return "POST", "/expected-income-splits", string(mustJSON(createSplitArgs()))
		},
		"set_expected_income_split": func() (string, string, string) {
			return "PATCH", "/expected-income-splits/" + fakeID, `{"notes":"x","version":1}`
		},
		"delete_expected_income_split": func() (string, string, string) { return "DELETE", "/expected-income-splits/" + fakeID, "" },
		"calculate_expected_income_split": func() (string, string, string) {
			return "POST", "/expected-income-splits/amounts", string(mustJSON(calculateSplitArgs()))
		},
		"list_expected_income_days": func() (string, string, string) { return "GET", "/expected-income-days", "" },
		"set_expected_income_day_decision": func() (string, string, string) {
			return "PUT", "/expected-incomes/" + fakeID + "/days/2026-11-30/decision", `{"decision":"skipped"}`
		},
		"clear_expected_income_day_decision": func() (string, string, string) {
			return "DELETE", "/expected-incomes/" + fakeID + "/days/2026-11-30/decision", ""
		},
		"set_expected_income_arrival": func() (string, string, string) {
			return "PUT", "/expected-incomes/" + fakeID + "/days/2026-11-30/arrivals/" + fakeID, `{"state":"rejected"}`
		},
		"clear_expected_income_arrival": func() (string, string, string) {
			return "DELETE", "/expected-incomes/" + fakeID + "/days/2026-11-30/arrivals/" + fakeID, ""
		},
		"list_expected_income_offers": func() (string, string, string) { return "GET", "/expected-income-offers", "" },
		"dismiss_expected_income_offer": func() (string, string, string) {
			return "PUT", "/expected-income-offers/" + fakeOfferKey + "/dismissal", ""
		},
		"restore_expected_income_offer": func() (string, string, string) {
			return "DELETE", "/expected-income-offers/" + fakeOfferKey + "/dismissal", ""
		},
		"get_estimate":             func() (string, string, string) { return "GET", "/estimate", "" },
		"list_outlook_items":       func() (string, string, string) { return "GET", "/outlook/items", "" },
		"get_commitment_paid_from": func() (string, string, string) { return "GET", "/commitments/" + fakeID + "/paid-from", "" },
		"set_commitment_paid_from": func() (string, string, string) {
			return "PUT", "/commitments/" + fakeID + "/paid-from", `{"income_id":"` + fakeID + `","pick":"after"}`
		},
		"clear_commitment_paid_from": func() (string, string, string) { return "DELETE", "/commitments/" + fakeID + "/paid-from", "" },
		"set_occurrence_paid_from": func() (string, string, string) {
			return "PUT", "/occurrences/" + fakeID + "/paid-from", `{"income_id":null,"scheduled_date":null}`
		},
		"clear_occurrence_paid_from": func() (string, string, string) { return "DELETE", "/occurrences/" + fakeID + "/paid-from", "" },
		"create_commitment": func() (string, string, string) {
			b, _ := json.Marshal(newCommitmentArgs("Parity 2"))
			return "POST", "/commitments", string(b)
		},
		"delete_commitment": func() (string, string, string) { return "DELETE", "/commitments/01JD3Y4C8V9M2Q7W5R6T0XZBNT", "" },

		"list_payment_matches":     func() (string, string, string) { return "GET", "/payment-matches", "" },
		"get_payment_match_counts": func() (string, string, string) { return "GET", "/payment-matches/counts", "" },
		"get_payment_match":        func() (string, string, string) { return "GET", "/payment-matches/" + fakeID, "" },
		"create_payment_match": func() (string, string, string) {
			return "POST", "/payment-matches", string(mustJSON(createMatchArgs()))
		},
		"confirm_payment_match": func() (string, string, string) {
			return "POST", "/payment-matches/" + fakeID + "/confirm", `{"version":1}`
		},
		"correct_payment_match": func() (string, string, string) {
			return "POST", "/payment-matches/" + fakeID + "/correct", `{"version":1,"amount":{"amount":"1.00","currency":"EUR"}}`
		},
		"reject_payment_match": func() (string, string, string) {
			return "POST", "/payment-matches/" + fakeID + "/reject", `{"version":1}`
		},
		"unmatch_payment_match": func() (string, string, string) {
			return "POST", "/payment-matches/" + fakeID + "/unmatch", `{"version":1}`
		},
		"reverse_payment_match": func() (string, string, string) {
			return "POST", "/payment-matches/" + fakeID + "/reverse", `{"version":1}`
		},
		"unconfirm_payment_match": func() (string, string, string) {
			return "POST", "/payment-matches/" + fakeID + "/unconfirm", `{"version":1}`
		},
		"unreject_payment_match": func() (string, string, string) {
			return "POST", "/payment-matches/" + fakeID + "/unreject", `{"version":1}`
		},
		"reject_payment_match_group": func() (string, string, string) {
			return "POST", "/payment-matches/reject-group", `{"matches":[{"id":"` + fakeID + `","version":1},{"id":"` + fakeID2 + `","version":1}]}`
		},
		"unreject_payment_match_group": func() (string, string, string) {
			return "POST", "/payment-matches/unreject-group", `{"matches":[{"id":"` + fakeID + `","version":1},{"id":"` + fakeID2 + `","version":1}]}`
		},
		"confirm_payment_match_replacing": func() (string, string, string) {
			return "POST", "/payment-matches/" + fakeID + "/confirm-replacing", `{"version":1,"manual_payment_ids":["` + fakeID + `"]}`
		},
		"run_payment_matching":            func() (string, string, string) { return "POST", "/payment-matching/runs", "{}" },
		"get_latest_payment_matching_run": func() (string, string, string) { return "GET", "/payment-matching/runs/latest", "" },
		"record_manual_payment": func() (string, string, string) {
			return "POST", "/occurrences/" + fakeID + "/manual-payments", `{"amount":{"amount":"1.00","currency":"EUR"},"paid_on":"2026-11-01"}`
		},
		"delete_manual_payment": func() (string, string, string) {
			return "DELETE", "/occurrences/" + fakeID + "/manual-payments/" + fakeID, ""
		},
		"list_manual_payments": func() (string, string, string) { return "GET", "/occurrences/" + fakeID + "/manual-payments", "" },
		"get_manual_payment": func() (string, string, string) {
			return "GET", "/occurrences/" + fakeID + "/manual-payments/" + fakeID, ""
		},
		"set_occurrence_status_override": func() (string, string, string) {
			return "PUT", "/occurrences/" + fakeID + "/status-override", `{"version":1,"status":"unpaid","reason":"Parity"}`
		},
		"undo_occurrence_status_override": func() (string, string, string) {
			return "DELETE", "/occurrences/" + fakeID + "/status-override", ""
		},
		"set_occurrence_expected_amount": func() (string, string, string) {
			return "PUT", "/occurrences/" + fakeID + "/expected-amount", `{"version":1,"amount":{"amount":"1.00","currency":"EUR"}}`
		},
		"preview_occurrence_expected_amount": func() (string, string, string) {
			return "POST", "/occurrences/" + fakeID + "/expected-amount/preview", `{"version":1,"amount":{"amount":"1.00","currency":"EUR"}}`
		},
		"undo_occurrence_expected_amount": func() (string, string, string) {
			return "DELETE", "/occurrences/" + fakeID + "/expected-amount", ""
		},
		"update_commitment": func() (string, string, string) {
			return "PATCH", "/commitments/" + fakeID, `{"version":1,"notes":"Parity"}`
		},
		"list_merchants":           func() (string, string, string) { return "GET", "/merchants", "" },
		"get_merchant":             func() (string, string, string) { return "GET", "/merchants/" + fakeID, "" },
		"list_merchant_sources":    func() (string, string, string) { return "GET", "/merchants/sources", "" },
		"get_transaction_merchant": func() (string, string, string) { return "GET", "/transactions/" + fakeID + "/merchant", "" },
		"create_merchant": func() (string, string, string) {
			return "POST", "/merchants", `{"display_name":"Parity"}`
		},
		"update_merchant": func() (string, string, string) {
			return "PATCH", "/merchants/" + fakeID, `{"version":1,"display_name":"Parity"}`
		},
		"archive_merchant":   func() (string, string, string) { return "POST", "/merchants/" + fakeID + "/archive", "{}" },
		"unarchive_merchant": func() (string, string, string) { return "POST", "/merchants/" + fakeID + "/unarchive", "{}" },
		"delete_merchant":    func() (string, string, string) { return "DELETE", "/merchants/" + fakeID, "" },
		"add_merchant_alias": func() (string, string, string) {
			return "POST", "/merchants/" + fakeID + "/aliases", `{"name":"Parity"}`
		},
		"remove_merchant_alias": func() (string, string, string) {
			return "DELETE", "/merchants/" + fakeID + "/aliases/" + fakeID, ""
		},
		"merge_merchants": func() (string, string, string) {
			return "POST", "/merchants/" + fakeID + "/merge", `{"merchant_id":"` + fakeID + `"}`
		},
		"set_transaction_merchant_decision": func() (string, string, string) {
			return "PUT", "/transactions/" + fakeID + "/merchant/review", `{"decision":"rejected"}`
		},
		"clear_transaction_merchant_decision": func() (string, string, string) {
			return "DELETE", "/transactions/" + fakeID + "/merchant/review", ""
		},

		"list_deferral_plans":        func() (string, string, string) { return "GET", "/deferral-plans", "" },
		"get_deferral_plan":          func() (string, string, string) { return "GET", "/deferral-plans/" + fakeID, "" },
		"list_deferral_plan_history": func() (string, string, string) { return "GET", "/deferral-plans/" + fakeID + "/history", "" },
		"create_deferral_plan": func() (string, string, string) {
			return "POST", "/deferral-plans", `{"occurrence_id":"` + fakeID + `","plan_type":"personal","planned_date":"2026-12-01"}`
		},
		"revise_deferral_plan": func() (string, string, string) {
			return "PATCH", "/deferral-plans/" + fakeID, `{"version":1,"planned_date":"2026-12-02"}`
		},
		"undo_deferral_plan": func() (string, string, string) { return "POST", "/deferral-plans/" + fakeID + "/undo", `{"version":1}` },
		"add_deferral_adjustment": func() (string, string, string) {
			return "POST", "/deferral-plans/" + fakeID + "/adjustments", `{"version":1,"kind":"fee","amount":{"amount":"1.00","currency":"EUR"}}`
		},
		"remove_deferral_adjustment": func() (string, string, string) {
			return "DELETE", "/deferral-plans/" + fakeID + "/adjustments/" + fakeID, ""
		},
		"mark_deferral_adjustment_paid": func() (string, string, string) {
			return "POST", "/deferral-plans/" + fakeID + "/adjustments/" + fakeID + "/paid", ""
		},
		"unmark_deferral_adjustment_paid": func() (string, string, string) {
			return "POST", "/deferral-plans/" + fakeID + "/adjustments/" + fakeID + "/unpaid", ""
		},

		"list_settings_groups":    func() (string, string, string) { return "GET", "/settings", "" },
		"get_settings_group":      func() (string, string, string) { return "GET", "/settings/reporting", "" },
		"get_deployment_settings": func() (string, string, string) { return "GET", "/settings/deployment", "" },
		"update_reporting_settings": func() (string, string, string) {
			return "PATCH", "/settings/reporting", `{"version":99,"currency":"EUR"}`
		},
		"update_banking_settings": func() (string, string, string) {
			return "PATCH", "/settings/banking", `{"version":99,"consent_ttl":"2160h"}`
		},
		"update_rates_settings":   func() (string, string, string) { return "PATCH", "/settings/rates", `{"version":99,"source":"ECB"}` },
		"update_logging_settings": func() (string, string, string) { return "PATCH", "/settings/logging", `{"version":99,"level":"info"}` },
		"list_decision_providers": func() (string, string, string) { return "GET", "/decision-providers", "" },
		"get_decision_provider":   func() (string, string, string) { return "GET", "/decision-providers/openai", "" },
		"list_decision_tasks":     func() (string, string, string) { return "GET", "/decision-tasks", "" },
		"get_decision_task":       func() (string, string, string) { return "GET", "/decision-tasks/categorisation", "" },
		"list_decision_consents":  func() (string, string, string) { return "GET", "/decision-consents", "" },
		"get_decision_consent":    func() (string, string, string) { return "GET", "/decision-consents/" + fakeID, "" },
		"get_bank_application":    func() (string, string, string) { return "GET", "/bank-applications/fake-app", "" },
		"list_rules":              func() (string, string, string) { return "GET", "/rules", "" },
		"get_rule":                func() (string, string, string) { return "GET", "/rules/" + fakeID, "" },
		"create_rule":             func() (string, string, string) { return "POST", "/rules", `{"name":"Parity","expression":"("}` },
		"update_rule":             func() (string, string, string) { return "PATCH", "/rules/" + fakeID, `{"version":1,"name":"Parity"}` },
		"archive_rule":            func() (string, string, string) { return "POST", "/rules/" + fakeID + "/archive", "" },
		"unarchive_rule":          func() (string, string, string) { return "POST", "/rules/" + fakeID + "/unarchive", "" },
		"delete_rule":             func() (string, string, string) { return "DELETE", "/rules/" + fakeID, "" },
		"evaluate_rule": func() (string, string, string) {
			return "POST", "/rules/evaluate", `{"expression":"true"}`
		},

		"list_bank_applications": func() (string, string, string) { return "GET", "/bank-applications", "" },
		"list_bank_institutions": func() (string, string, string) {
			return "GET", "/bank-applications/fake-app/institutions?country=FI", ""
		},
		"list_bank_connections": func() (string, string, string) { return "GET", "/bank-connections", "" },
		"get_bank_connection":   func() (string, string, string) { return "GET", "/bank-connections/" + fakeID, "" },
		"list_bank_accounts":    func() (string, string, string) { return "GET", "/bank-accounts", "" },
		"get_bank_account":      func() (string, string, string) { return "GET", "/bank-accounts/" + fakeID, "" },
		"set_bank_account_purpose": func() (string, string, string) {
			return "PUT", "/bank-accounts/" + fakeID + "/purpose", `{"purpose":"savings"}`
		},
		"list_bank_account_purposes": func() (string, string, string) { return "GET", "/bank-account-purposes", "" },
		"set_bank_account_purpose_counting": func() (string, string, string) {
			return "PUT", "/bank-account-purposes/savings", `{"counts_toward_balance":true}`
		},
		"reset_bank_account_purpose": func() (string, string, string) { return "DELETE", "/bank-accounts/" + fakeID + "/purpose", "" },
		"reset_bank_account_purpose_counting": func() (string, string, string) {
			return "DELETE", "/bank-account-purposes/savings", ""
		},
		"list_bank_account_balances": func() (string, string, string) {
			return "GET", "/bank-accounts/" + fakeID + "/balances", ""
		},
		"list_bank_transactions":  func() (string, string, string) { return "GET", "/transactions", "" },
		"count_bank_transactions": func() (string, string, string) { return "GET", "/transactions/counts", "" },
		"get_bank_transaction":    func() (string, string, string) { return "GET", "/transactions/" + fakeID, "" },
		"get_cash_flow":           func() (string, string, string) { return "GET", "/cash-flow", "" },
		"get_spending":            func() (string, string, string) { return "GET", "/spending", "" },
		"list_budgets":            func() (string, string, string) { return "GET", "/budgets", "" },
		"create_budget": func() (string, string, string) {
			return "POST", "/budgets", `{"category_id":"` + fakeID + `","amount":{"amount":"1.00","currency":"EUR"}}`
		},
		"set_budget":          func() (string, string, string) { return "PATCH", "/budgets/" + fakeID, `{"amount":null}` },
		"delete_budget":       func() (string, string, string) { return "DELETE", "/budgets/" + fakeID, "" },
		"get_recurring_costs": func() (string, string, string) { return "GET", "/recurring-costs", "" },
		"get_commitment_contract": func() (string, string, string) {
			return "GET", "/commitments/" + fakeID + "/contract", ""
		},
		"set_commitment_contract": func() (string, string, string) {
			return "PUT", "/commitments/" + fakeID + "/contract", `{"kind":"loan"}`
		},
		"list_commitment_proposals": func() (string, string, string) { return "GET", "/commitment-proposals", "" },
		"list_sorting_rules":        func() (string, string, string) { return "GET", "/sorting-rules", "" },
		"get_sorting_rule":          func() (string, string, string) { return "GET", "/sorting-rules/" + fakeID, "" },
		"preview_sorting_rules":     func() (string, string, string) { return "POST", "/sorting-rules/preview", `{"rules":[]}` },
		"create_sorting_rule":       func() (string, string, string) { return "POST", "/sorting-rules", `{"match":{},"set":{}}` },
		"update_sorting_rule":       func() (string, string, string) { return "PATCH", "/sorting-rules/" + fakeID, `{"enabled":false}` },
		"delete_sorting_rule":       func() (string, string, string) { return "DELETE", "/sorting-rules/" + fakeID, "" },
		"list_sorting_runs":         func() (string, string, string) { return "GET", "/sorting-runs", "" },
		"get_sorting_run":           func() (string, string, string) { return "GET", "/sorting-runs/" + fakeID, "" },
		"list_sorting_run_changes":  func() (string, string, string) { return "GET", "/sorting-runs/" + fakeID + "/changes", "" },
		"get_transaction_transfer_mark": func() (string, string, string) {
			return "GET", "/transactions/" + fakeID + "/transfer-mark", ""
		},
		"set_transaction_detail": func() (string, string, string) {
			return "PUT", "/transactions/" + fakeID + "/details/title", `{"value":"Parity"}`
		},
		"reset_transaction_detail": func() (string, string, string) {
			return "DELETE", "/transactions/" + fakeID + "/details/title", ""
		},
		"set_transaction_fee_of": func() (string, string, string) {
			return "PUT", "/transactions/" + fakeID + "/fee-of", `{"payment_id":null}`
		},
		"set_transaction_transfer_mark": func() (string, string, string) {
			return "PUT", "/transactions/" + fakeID + "/transfer-mark", `{"mark":"own_transfer"}`
		},
		"clear_transaction_transfer_mark": func() (string, string, string) {
			return "DELETE", "/transactions/" + fakeID + "/transfer-mark", ""
		},
		"refresh_bank_connection": func() (string, string, string) { return "POST", "/bank-connections/" + fakeID + "/refresh", "{}" },

		"list_exchange_rates":      func() (string, string, string) { return "GET", "/rates", "" },
		"get_exchange_rate_status": func() (string, string, string) { return "GET", "/rates/status", "" },

		"list_categories":     func() (string, string, string) { return "GET", "/categories", "" },
		"get_category":        func() (string, string, string) { return "GET", "/categories/" + fakeID, "" },
		"create_category":     func() (string, string, string) { return "POST", "/categories", `{"name":"Parity"}` },
		"update_category":     func() (string, string, string) { return "PATCH", "/categories/" + fakeID, `{"name":"Parity 2"}` },
		"archive_category":    func() (string, string, string) { return "POST", "/categories/" + fakeID + "/archive", "{}" },
		"unarchive_category":  func() (string, string, string) { return "POST", "/categories/" + fakeID + "/unarchive", "{}" },
		"delete_category":     func() (string, string, string) { return "DELETE", "/categories/" + fakeID, "" },
		"list_labels":         func() (string, string, string) { return "GET", "/labels", "" },
		"get_label":           func() (string, string, string) { return "GET", "/labels/" + fakeID, "" },
		"create_label":        func() (string, string, string) { return "POST", "/labels", `{"name":"Parity"}` },
		"update_label":        func() (string, string, string) { return "PATCH", "/labels/" + fakeID, `{"name":"Parity 2"}` },
		"archive_label":       func() (string, string, string) { return "POST", "/labels/" + fakeID + "/archive", "{}" },
		"unarchive_label":     func() (string, string, string) { return "POST", "/labels/" + fakeID + "/unarchive", "{}" },
		"delete_label":        func() (string, string, string) { return "DELETE", "/labels/" + fakeID, "" },
		"list_buckets":        func() (string, string, string) { return "GET", "/buckets", "" },
		"get_bucket":          func() (string, string, string) { return "GET", "/buckets/" + fakeID, "" },
		"create_bucket":       func() (string, string, string) { return "POST", "/buckets", `{"name":"Parity"}` },
		"update_bucket":       func() (string, string, string) { return "PATCH", "/buckets/" + fakeID, `{"name":"Parity 2"}` },
		"archive_bucket":      func() (string, string, string) { return "POST", "/buckets/" + fakeID + "/archive", "{}" },
		"unarchive_bucket":    func() (string, string, string) { return "POST", "/buckets/" + fakeID + "/unarchive", "{}" },
		"delete_bucket":       func() (string, string, string) { return "DELETE", "/buckets/" + fakeID, "" },
		"list_bucket_members": func() (string, string, string) { return "GET", "/buckets/" + fakeID + "/members", "" },
		"add_bucket_member": func() (string, string, string) {
			return "PUT", "/buckets/" + fakeID + "/members/commitment/" + fakeID, ""
		},
		"remove_bucket_member": func() (string, string, string) {
			return "DELETE", "/buckets/" + fakeID + "/members/commitment/" + fakeID, ""
		},
		"list_suggestions":  func() (string, string, string) { return "GET", "/suggestions", "" },
		"get_suggestion":    func() (string, string, string) { return "GET", "/suggestions/" + fakeID, "" },
		"accept_suggestion": func() (string, string, string) { return "POST", "/suggestions/" + fakeID + "/accept", "{}" },
		"correct_suggestion": func() (string, string, string) {
			return "POST", "/suggestions/" + fakeID + "/correct", `{"category_id":null}`
		},
		"reject_suggestion":       func() (string, string, string) { return "POST", "/suggestions/" + fakeID + "/reject", "{}" },
		"revert_suggestion":       func() (string, string, string) { return "POST", "/suggestions/" + fakeID + "/revert", "{}" },
		"list_jobs":               func() (string, string, string) { return "GET", "/jobs", "" },
		"get_job":                 func() (string, string, string) { return "GET", "/jobs/alerts", "" },
		"list_job_runs":           func() (string, string, string) { return "GET", "/jobs/alerts/runs", "" },
		"get_job_run":             func() (string, string, string) { return "GET", "/job-runs/" + fakeID, "" },
		"list_job_run_lines":      func() (string, string, string) { return "GET", "/job-runs/" + fakeID + "/lines", "" },
		"list_alert_kinds":        func() (string, string, string) { return "GET", "/alert-kinds", "" },
		"list_alerts":             func() (string, string, string) { return "GET", "/alerts", "" },
		"get_alert":               func() (string, string, string) { return "GET", "/alerts/" + fakeID, "" },
		"dismiss_alert":           func() (string, string, string) { return "POST", "/alerts/" + fakeID + "/dismiss", "{}" },
		"get_object_organisation": func() (string, string, string) { return "GET", "/organisation/transaction/" + fakeID, "" },
		"set_object_category": func() (string, string, string) {
			return "PUT", "/organisation/transaction/" + fakeID + "/category", `{"category_id":null}`
		},
		"reset_object_category": func() (string, string, string) {
			return "DELETE", "/organisation/transaction/" + fakeID + "/category", ""
		},
		"add_object_label": func() (string, string, string) {
			return "PUT", "/organisation/transaction/" + fakeID + "/labels/" + fakeID, ""
		},
		"remove_object_label": func() (string, string, string) {
			return "DELETE", "/organisation/transaction/" + fakeID + "/labels/" + fakeID, ""
		},
	}
	// The same tools against a merchant object: the route refuses without the declared merchants
	// grant (403) and lets it through with it (the sample merchant simply does not exist).
	for _, tl := range mcpserver.Tools() {
		mg, ok := tl.ObjectGrants["merchant"]
		if !ok || tl.ObjectGrantArg != "" {
			continue
		}
		method, path, body := httpReq[tl.Name]()
		path = strings.Replace(path, "/organisation/transaction/", "/organisation/merchant/", 1)
		for _, withGrant := range []bool{false, true} {
			grants := []string{tl.Grant.String()}
			if withGrant {
				grants = append(grants, mg.String())
			}
			secret, _ := f.token(t, f.admin, grants...)
			req, _ := http.NewRequest(method, f.ts.URL+"/api/v1"+path, strings.NewReader(body))
			req.Header.Set("Authorization", "Bearer "+secret)
			if body != "" {
				req.Header.Set("Content-Type", "application/json")
			}
			resp, err := http.DefaultClient.Do(req)
			if err != nil {
				t.Fatal(err)
			}
			_, _ = io.Copy(io.Discard, resp.Body)
			_ = resp.Body.Close()
			if denied := resp.StatusCode == 403; denied == withGrant {
				t.Errorf("%s on a merchant with grants %v: HTTP status %d", tl.Name, grants, resp.StatusCode)
			}
		}
	}
	mcpArgs := map[string]map[string]any{
		"list_commitments":            nil,
		"get_commitment":              {"id": c.ID},
		"list_commitment_occurrences": {"id": c.ID},
		"preview_commitment_update":   {"id": c.ID, "version": 1, "notes": "x"},
		"list_occurrences":            {"month": "2026-11"},
		"get_month_summary":           {"month": "2026-11"},
		"get_outlook":                 nil,
		"get_attention":               nil,
		"get_occurrence":              {"id": occ.Items[0].ID},
		"create_commitment":           newCommitmentArgs("Parity 2"),

		"list_expected_incomes":              nil,
		"get_expected_income":                {"id": fakeID},
		"create_expected_income":             createIncomeArgs(),
		"set_expected_income":                {"id": fakeID, "version": 1, "notes": "x"},
		"delete_expected_income":             {"id": fakeID, "version": 1},
		"list_expected_income_splits":        nil,
		"get_expected_income_split":          {"id": fakeID},
		"create_expected_income_split":       createSplitArgs(),
		"set_expected_income_split":          {"id": fakeID, "version": 1, "notes": "x"},
		"delete_expected_income_split":       {"id": fakeID, "version": 1},
		"calculate_expected_income_split":    calculateSplitArgs(),
		"list_expected_income_days":          nil,
		"set_expected_income_day_decision":   {"id": fakeID, "scheduled_date": "2026-11-30", "decision": "skipped"},
		"clear_expected_income_day_decision": {"id": fakeID, "scheduled_date": "2026-11-30", "version": 1},
		"set_expected_income_arrival":        {"id": fakeID, "scheduled_date": "2026-11-30", "transaction_id": fakeID, "state": "rejected"},
		"clear_expected_income_arrival":      {"id": fakeID, "scheduled_date": "2026-11-30", "transaction_id": fakeID, "version": 1},
		"list_expected_income_offers":        nil,
		"dismiss_expected_income_offer":      {"key": fakeOfferKey},
		"restore_expected_income_offer":      {"key": fakeOfferKey},
		"get_estimate":                       nil,
		"list_outlook_items":                 nil,
		"get_commitment_paid_from":           {"id": fakeID},
		"set_commitment_paid_from":           {"id": fakeID, "income_id": fakeID, "pick": "after"},
		"clear_commitment_paid_from":         {"id": fakeID},
		"set_occurrence_paid_from":           {"id": fakeID, "income_id": nil, "scheduled_date": nil},
		"clear_occurrence_paid_from":         {"id": fakeID},
		"delete_commitment":                  {"id": "01JD3Y4C8V9M2Q7W5R6T0XZBNT", "version": 1},

		"list_payment_matches":                nil,
		"get_payment_match_counts":            nil,
		"get_payment_match":                   {"id": fakeID},
		"create_payment_match":                createMatchArgs(),
		"confirm_payment_match":               {"id": fakeID, "version": 1},
		"correct_payment_match":               {"id": fakeID, "version": 1, "amount": map[string]any{"amount": "1.00", "currency": "EUR"}},
		"reject_payment_match":                {"id": fakeID, "version": 1},
		"unmatch_payment_match":               {"id": fakeID, "version": 1},
		"reverse_payment_match":               {"id": fakeID, "version": 1},
		"unconfirm_payment_match":             {"id": fakeID, "version": 1},
		"unreject_payment_match":              {"id": fakeID, "version": 1},
		"reject_payment_match_group":          {"matches": fakeGroup()},
		"unreject_payment_match_group":        {"matches": fakeGroup()},
		"confirm_payment_match_replacing":     {"id": fakeID, "version": 1, "manual_payment_ids": []string{fakeID}},
		"run_payment_matching":                nil,
		"get_latest_payment_matching_run":     nil,
		"record_manual_payment":               {"id": fakeID, "amount": map[string]any{"amount": "1.00", "currency": "EUR"}, "paid_on": "2026-11-01"},
		"delete_manual_payment":               {"id": fakeID, "payment_id": fakeID, "version": 1},
		"list_manual_payments":                {"id": fakeID},
		"get_manual_payment":                  {"id": fakeID, "payment_id": fakeID},
		"set_occurrence_status_override":      {"id": fakeID, "version": 1, "status": "unpaid", "reason": "Parity"},
		"undo_occurrence_status_override":     {"id": fakeID, "version": 1},
		"set_occurrence_expected_amount":      {"id": fakeID, "version": 1, "amount": map[string]any{"amount": "1.00", "currency": "EUR"}},
		"preview_occurrence_expected_amount":  {"id": fakeID, "version": 1, "amount": map[string]any{"amount": "1.00", "currency": "EUR"}},
		"undo_occurrence_expected_amount":     {"id": fakeID, "version": 1},
		"update_commitment":                   {"id": fakeID, "version": 1, "notes": "Parity"},
		"list_merchants":                      nil,
		"get_merchant":                        {"id": fakeID},
		"list_merchant_sources":               nil,
		"get_transaction_merchant":            {"id": fakeID},
		"create_merchant":                     {"display_name": "Parity"},
		"update_merchant":                     {"id": fakeID, "version": 1, "display_name": "Parity"},
		"archive_merchant":                    {"id": fakeID, "version": 1},
		"unarchive_merchant":                  {"id": fakeID, "version": 1},
		"delete_merchant":                     {"id": fakeID, "version": 1},
		"add_merchant_alias":                  {"id": fakeID, "name": "Parity"},
		"remove_merchant_alias":               {"id": fakeID, "alias_id": fakeID},
		"merge_merchants":                     {"id": fakeID, "version": 1, "merchant_id": fakeID},
		"set_transaction_merchant_decision":   {"id": fakeID, "decision": "rejected"},
		"clear_transaction_merchant_decision": {"id": fakeID},

		"list_deferral_plans":        nil,
		"get_deferral_plan":          {"id": fakeID},
		"list_deferral_plan_history": {"id": fakeID},
		"create_deferral_plan":       {"occurrence_id": fakeID, "plan_type": "personal", "planned_date": "2026-12-01"},
		"revise_deferral_plan":       {"id": fakeID, "version": 1, "planned_date": "2026-12-02"},
		"undo_deferral_plan":         {"id": fakeID, "version": 1},
		"add_deferral_adjustment":    {"id": fakeID, "version": 1, "kind": "fee", "amount": map[string]any{"amount": "1.00", "currency": "EUR"}},
		"remove_deferral_adjustment": {"id": fakeID, "adjustment_id": fakeID, "version": 1},

		"mark_deferral_adjustment_paid":   {"id": fakeID, "adjustment_id": fakeID, "version": 1},
		"unmark_deferral_adjustment_paid": {"id": fakeID, "adjustment_id": fakeID, "version": 1},

		"list_settings_groups":      nil,
		"get_settings_group":        {"group": "reporting"},
		"get_deployment_settings":   nil,
		"update_reporting_settings": {"version": 99, "currency": "EUR"},
		"update_banking_settings":   {"version": 99, "consent_ttl": "2160h"},
		"update_rates_settings":     {"version": 99, "source": "ECB"},
		"update_logging_settings":   {"version": 99, "level": "info"},
		"list_decision_providers":   nil,
		"get_decision_provider":     {"provider": "openai"},
		"list_decision_tasks":       nil,
		"get_decision_task":         {"task": "categorisation"},
		"list_decision_consents":    nil,
		"get_decision_consent":      {"id": fakeID},
		"get_bank_application":      {"application": "fake-app"},
		"list_rules":                nil,
		"get_rule":                  {"id": fakeID},
		"create_rule":               {"name": "Parity", "expression": "("},
		"update_rule":               {"id": fakeID, "version": 1, "name": "Parity"},
		"archive_rule":              {"id": fakeID, "version": 1},
		"unarchive_rule":            {"id": fakeID, "version": 1},
		"delete_rule":               {"id": fakeID, "version": 1},
		"evaluate_rule":             {"expression": "true"},

		"list_bank_applications":              nil,
		"list_bank_institutions":              {"application": "fake-app", "country": "FI"},
		"list_bank_connections":               nil,
		"get_bank_connection":                 {"id": fakeID},
		"list_bank_accounts":                  nil,
		"get_bank_account":                    {"id": fakeID},
		"set_bank_account_purpose":            {"id": fakeID, "purpose": "savings"},
		"list_bank_account_purposes":          nil,
		"set_bank_account_purpose_counting":   {"purpose": "savings", "counts_toward_balance": true},
		"reset_bank_account_purpose":          {"id": fakeID, "version": 1},
		"reset_bank_account_purpose_counting": {"purpose": "savings", "version": 1},
		"list_bank_account_balances":          {"id": fakeID},
		"list_bank_transactions":              nil,
		"count_bank_transactions":             nil,
		"get_bank_transaction":                {"id": fakeID},
		"get_cash_flow":                       nil,
		"get_spending":                        nil,
		"list_budgets":                        nil,
		"create_budget":                       {"category_id": fakeID, "amount": map[string]any{"amount": "1.00", "currency": "EUR"}},
		"set_budget":                          {"id": fakeID, "version": 1, "amount": nil},
		"delete_budget":                       {"id": fakeID, "version": 1},
		"get_recurring_costs":                 nil,
		"get_commitment_contract":             {"id": fakeID},
		"set_commitment_contract":             {"id": fakeID, "kind": "loan"},
		"list_commitment_proposals":           nil,
		"list_sorting_rules":                  nil,
		"get_sorting_rule":                    {"id": fakeID},
		"preview_sorting_rules":               {"rules": []any{map[string]any{"match": map[string]any{"words": "kiosk"}, "set": map[string]any{"title": "Kiosk"}}}},
		"create_sorting_rule":                 {"match": map[string]any{"words": "kiosk"}, "set": map[string]any{"title": "Kiosk"}},
		"update_sorting_rule":                 {"id": fakeID, "version": 1, "enabled": false},
		"delete_sorting_rule":                 {"id": fakeID, "version": 1},
		"list_sorting_runs":                   nil,
		"get_sorting_run":                     {"id": fakeID},
		"list_sorting_run_changes":            {"id": fakeID},
		"get_transaction_transfer_mark":       {"id": fakeID},
		"set_transaction_transfer_mark":       {"id": fakeID, "mark": "own_transfer"},
		"set_transaction_detail":              {"id": fakeID, "field": "title", "value": "Parity"},
		"reset_transaction_detail":            {"id": fakeID, "field": "title"},
		"set_transaction_fee_of":              {"id": fakeID, "payment_id": nil},
		"clear_transaction_transfer_mark":     {"id": fakeID, "version": 1},
		"refresh_bank_connection":             {"id": fakeID},

		"list_exchange_rates":      nil,
		"get_exchange_rate_status": nil,

		"list_categories":         nil,
		"get_category":            {"id": fakeID},
		"create_category":         {"name": "Parity"},
		"update_category":         {"id": fakeID, "version": 1, "name": "Parity 2"},
		"archive_category":        {"id": fakeID, "version": 1},
		"unarchive_category":      {"id": fakeID, "version": 1},
		"delete_category":         {"id": fakeID, "version": 1},
		"list_labels":             nil,
		"get_label":               {"id": fakeID},
		"create_label":            {"name": "Parity"},
		"update_label":            {"id": fakeID, "version": 1, "name": "Parity 2"},
		"archive_label":           {"id": fakeID, "version": 1},
		"unarchive_label":         {"id": fakeID, "version": 1},
		"delete_label":            {"id": fakeID, "version": 1},
		"list_buckets":            nil,
		"get_bucket":              {"id": fakeID},
		"create_bucket":           {"name": "Parity"},
		"update_bucket":           {"id": fakeID, "version": 1, "name": "Parity 2"},
		"archive_bucket":          {"id": fakeID, "version": 1},
		"unarchive_bucket":        {"id": fakeID, "version": 1},
		"delete_bucket":           {"id": fakeID, "version": 1},
		"list_bucket_members":     {"id": fakeID},
		"add_bucket_member":       {"id": fakeID, "object_type": "commitment", "object_id": fakeID},
		"remove_bucket_member":    {"id": fakeID, "object_type": "commitment", "object_id": fakeID},
		"list_suggestions":        nil,
		"get_suggestion":          {"id": fakeID},
		"accept_suggestion":       {"id": fakeID},
		"correct_suggestion":      {"id": fakeID, "category_id": nil},
		"reject_suggestion":       {"id": fakeID},
		"revert_suggestion":       {"id": fakeID},
		"list_jobs":               nil,
		"get_job":                 {"job": "alerts"},
		"list_job_runs":           {"job": "alerts"},
		"get_job_run":             {"id": fakeID},
		"list_job_run_lines":      {"id": fakeID},
		"list_alert_kinds":        nil,
		"list_alerts":             nil,
		"get_alert":               {"id": fakeID},
		"dismiss_alert":           {"id": fakeID},
		"get_object_organisation": {"object_type": "transaction", "object_id": fakeID},
		"set_object_category":     {"object_type": "transaction", "object_id": fakeID, "category_id": nil},
		"reset_object_category":   {"object_type": "transaction", "object_id": fakeID},
		"add_object_label":        {"object_type": "transaction", "object_id": fakeID, "label_id": fakeID},
		"remove_object_label":     {"object_type": "transaction", "object_id": fakeID, "label_id": fakeID},
	}
	subjects := []struct {
		name   string
		owner  users.User
		grants []string
	}{
		{"commitments:read", f.admin, []string{"commitments:read"}},
		{"commitments:write", f.admin, []string{"commitments:write"}},
		{"income:read", f.admin, []string{"income:read"}},
		{"income:write", f.admin, []string{"income:write"}},
		{"income:read and commitments:read", f.admin, []string{"income:read", "commitments:read"}},
		{"income:read and commitments:write", f.admin, []string{"income:read", "commitments:write"}},
		{"users:read only", f.admin, []string{"users:read"}},
		{"banking:read only", f.admin, []string{"banking:read"}},
		{"audit:read only", f.admin, []string{"audit:read"}},
		{"connections:read", f.admin, []string{"connections:read"}},
		{"connections:write", f.admin, []string{"connections:write"}},
		{"rates:read", f.admin, []string{"rates:read"}},
		{"organisation:read", f.admin, []string{"organisation:read"}},
		{"organisation:write", f.admin, []string{"organisation:write"}},
		{"settings:read", f.admin, []string{"settings:read"}},
		{"settings:write", f.admin, []string{"settings:write"}},
		{"integrations:read", f.admin, []string{"integrations:read"}},
		{"integrations:write", f.admin, []string{"integrations:write"}},
		{"rules:read", f.admin, []string{"rules:read"}},
		{"jobs:read", f.admin, []string{"jobs:read"}},
		{"rules:write", f.admin, []string{"rules:write"}},
		{"merchants:read", f.admin, []string{"merchants:read"}},
		{"merchants:write", f.admin, []string{"merchants:write"}},
		{"read grant of a read-only owner", f.ro, []string{"commitments:read"}},
	}
	for _, sub := range subjects {
		secret, _ := f.token(t, sub.owner, sub.grants...)
		cs := f.connect(t, secret)
		for _, tl := range mcpserver.Tools() {
			method, path, body := httpReq[tl.Name]()
			req, _ := http.NewRequest(method, f.ts.URL+"/api/v1"+path, strings.NewReader(body))
			req.Header.Set("Authorization", "Bearer "+secret)
			if body != "" {
				req.Header.Set("Content-Type", "application/json")
			}
			if method == "DELETE" {
				req.Header.Set("If-Match", `"1"`)
			}
			resp, err := http.DefaultClient.Do(req)
			if err != nil {
				t.Fatal(err)
			}
			_, _ = io.Copy(io.Discard, resp.Body)
			_ = resp.Body.Close()
			httpDenied := resp.StatusCode == 403
			res := call(t, cs, tl.Name, mcpArgs[tl.Name])
			mcpDenied := res.IsError && strings.Contains(resultText(res), "permission denied") && containsAny(resultText(res), sortedGrants(tl.Grants()))
			if httpDenied != mcpDenied {
				t.Errorf("%s / %s: HTTP status %d but MCP result isError=%v %q", sub.name, tl.Name, resp.StatusCode, res.IsError, resultText(res))
			}
			// A read of an object that does not exist (a sample id) is allowed: the grant passed, the object is missing.
			if !mcpDenied && res.IsError && tl.Kind == mcpserver.KindRead && !strings.Contains(resultText(res), "(HTTP 404, not_found)") {
				t.Errorf("%s / %s: allowed read failed: %s", sub.name, tl.Name, resultText(res))
			}
		}
	}
}

// TestMCPStdioServesTheSameToolsThroughTheAPI: ledger mcp stdio is a client of
// the server's API, so the server's grants and audit apply to it too.
func TestMCPStdioServesTheSameToolsThroughTheAPI(t *testing.T) {
	f := newMCPFixture(t, mcpOpts{})
	reader, _ := f.token(t, f.admin, "commitments:read")
	writer, writerID := f.token(t, f.admin, "commitments:write")

	run := func(secret string) *mcp.ClientSession {
		ct, st := mcp.NewInMemoryTransports()
		ctx, cancel := context.WithCancel(context.Background())
		done := make(chan int, 1)
		var stderr bytes.Buffer
		env := mcpEnv{Transport: st, mgmtEnv: mgmtEnv{Getenv: func(k string) string {
			if k == "LEDGER_TOKEN" {
				return secret
			}
			if k == "LEDGER_URL" {
				return f.ts.URL
			}
			return ""
		}, ReadFile: func(string) ([]byte, error) { return nil, io.EOF }}}
		go func() { done <- runMCP(ctx, []string{"stdio", "--insecure"}, io.Discard, &stderr, env) }()
		cs, err := mcp.NewClient(&mcp.Implementation{Name: "test", Version: "1"}, nil).Connect(ctx, ct, nil)
		if err != nil {
			t.Fatal(err, stderr.String())
		}
		t.Cleanup(func() {
			_ = cs.Close()
			cancel()
			<-done
			if strings.Contains(stderr.String(), secret) {
				t.Error("the token reached stderr")
			}
		})
		return cs
	}

	rs := run(reader)
	lt, err := rs.ListTools(context.Background(), nil)
	if err != nil || len(lt.Tools) != len(mcpserver.Tools()) {
		t.Fatalf("stdio tools: %v %v", lt, err)
	}
	if r := call(t, rs, "list_commitments", nil); r.IsError {
		t.Fatalf("stdio read: %s", resultText(r))
	}
	if r := call(t, rs, "create_commitment", newCommitmentArgs("Denied")); !r.IsError || !strings.Contains(resultText(r), "commitments:write") || !strings.Contains(resultText(r), "permission denied") {
		t.Fatalf("stdio missing grant: %q", resultText(r))
	}
	ws := run(writer)
	if r := call(t, ws, "create_commitment", newCommitmentArgs("Via stdio")); r.IsError {
		t.Fatalf("stdio write: %s", resultText(r))
	}
	w := f.auditEntries(t, audit.TokenWriteUsed)
	if len(w) != 1 || w[0].Actor.TokenID != writerID {
		t.Fatalf("a stdio write is audited by the server as a token write: %+v", w)
	}
	// The tool is also recorded, as asserted by the client: "requested".
	if m := f.auditEntries(t, audit.MCPToolCalled); len(m) != 1 || m[0].Actor.TokenID != writerID ||
		m[0].Details["tool"] != "create_commitment" || m[0].Details["outcome"] != "requested" {
		t.Fatalf("a stdio write records mcp.tool_called (requested): %+v", m)
	}
	if me, err := ws.ReadResource(context.Background(), &mcp.ReadResourceParams{URI: "ledger://me"}); err != nil || strings.Contains(me.Contents[0].Text, writer) {
		t.Fatalf("stdio resource: %v %v", me, err)
	}
	if got := runMCP(context.Background(), nil, io.Discard, io.Discard, mcpEnv{}); got != 2 {
		t.Errorf("no subcommand: exit %d, want 2", got)
	}
	if got := runMCP(context.Background(), []string{"stdio"}, io.Discard, io.Discard, mcpEnv{mgmtEnv: mgmtEnv{Getenv: func(string) string { return "" }, ReadFile: func(string) ([]byte, error) { return nil, io.EOF }}}); got != 2 {
		t.Errorf("no token: exit %d, want 2", got)
	}
}
