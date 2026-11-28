package main

import (
	"io"
	"net/http"
	"strings"
	"testing"
	"time"
)

// patchSettings sends a PATCH of a settings group with a bearer token.
func (f *mcpFixture) patchSettings(t *testing.T, secret, group, version, body string) (int, string) {
	t.Helper()
	req, _ := http.NewRequest("PATCH", f.ts.URL+"/api/v1/settings/"+group, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/merge-patch+json")
	req.Header.Set("If-Match", `"`+version+`"`)
	req.Header.Set("Authorization", "Bearer "+secret)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()
	b, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, string(b)
}

// The mcp group is live (ADR-0066 point 16): rate, burst, request size and the
// endpoint switch change with a PATCH, without a restart.
func TestMCPSettingsAreLive(t *testing.T) {
	now := time.Unix(1000, 0)
	f := newMCPFixture(t, mcpOpts{live: true, now: func() time.Time { return now }})
	admin, _ := f.token(t, f.admin, "settings:read", "settings:write")
	a, _ := f.token(t, f.admin, "commitments:read")
	b, _ := f.token(t, f.admin, "commitments:read")
	if got := f.post(t, a, initBody, nil).StatusCode; got != 200 {
		t.Fatalf("default settings: %d", got)
	}

	// A smaller burst caps what the token has left; the next request over it is a 429.
	code, body := f.patchSettings(t, admin, "mcp", "1", `{"burst":1,"requests_per_minute":60}`)
	if code != 200 || !strings.Contains(body, `"state":"applied"`) {
		t.Fatalf("patch: %d %s", code, body)
	}
	if got := f.post(t, a, initBody, nil).StatusCode; got != 200 {
		t.Errorf("first request under burst 1: %d", got)
	}
	resp := f.post(t, a, initBody, nil)
	if resp.StatusCode != 429 || resp.Header.Get("Retry-After") == "" {
		t.Errorf("second request under burst 1: %d (Retry-After %q), want 429", resp.StatusCode, resp.Header.Get("Retry-After"))
	}
	// A faster rate refills the same bucket from the next request on.
	if code, body = f.patchSettings(t, admin, "mcp", "2", `{"requests_per_minute":6000,"burst":5}`); code != 200 {
		t.Fatalf("patch rate: %d %s", code, body)
	}
	now = now.Add(time.Second)
	if got := f.post(t, a, initBody, nil).StatusCode; got != 200 {
		t.Errorf("after the rate rose: %d", got)
	}

	// The request size limit applies from the next request.
	big := `{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{"pad":"` + strings.Repeat("x", 4096) + `"}}`
	if code, body = f.patchSettings(t, admin, "mcp", "3", `{"max_request_bytes":2048}`); code != 200 {
		t.Fatalf("patch size: %d %s", code, body)
	}
	if got := f.post(t, b, big, nil).StatusCode; got != 413 {
		t.Errorf("oversized body: %d, want 413", got)
	}

	// The switch: off answers 404 (an API token still authenticates first), on serves again.
	if code, body = f.patchSettings(t, admin, "mcp", "4", `{"enabled":false}`); code != 200 {
		t.Fatalf("patch off: %d %s", code, body)
	}
	resp = f.post(t, b, initBody, nil)
	raw, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != 404 || !strings.Contains(string(raw), "turned off") || f.endpoint.Enabled() {
		t.Errorf("disabled: %d %s", resp.StatusCode, raw)
	}
	if got := f.post(t, "", initBody, nil).StatusCode; got != 401 {
		t.Errorf("disabled without a token: %d, want 401", got)
	}
	if code, body = f.patchSettings(t, admin, "mcp", "5", `{"enabled":null}`); code != 200 {
		t.Fatalf("patch on: %d %s", code, body)
	}
	if got := f.post(t, b, initBody, nil).StatusCode; got != 200 {
		t.Errorf("re-enabled: %d", got)
	}

	// An invalid value is refused and changes nothing.
	if code, _ = f.patchSettings(t, admin, "mcp", "6", `{"burst":0}`); code != 400 {
		t.Errorf("burst 0: %d, want 400", code)
	}
}

// The deployment settings view is read-only: writes are 405 with Allow: GET,
// not a 404 (ADR-0066 point 2).
func TestSettingsDeploymentWritesAreNotAllowed(t *testing.T) {
	f := newAPIFixture(t)
	for _, m := range []string{"PATCH", "DELETE"} {
		rec := f.do(m, "/api/v1/settings/deployment", `{}`, map[string]string{"X-Test-User": f.ids["alice"], "If-Match": `"1"`})
		if rec.Code != 405 || rec.Header().Get("Allow") != "GET" {
			t.Errorf("%s: %d Allow=%q %s", m, rec.Code, rec.Header().Get("Allow"), rec.Body.String())
		}
	}
	if rec := f.do("GET", "/api/v1/settings/deployment", "", map[string]string{"X-Test-User": f.ids["alice"]}); rec.Code != 200 {
		t.Errorf("GET: %d", rec.Code)
	}
}
