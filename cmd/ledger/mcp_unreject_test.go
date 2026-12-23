package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strconv"
	"strings"
	"testing"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/authz"
	"github.com/aurimasniekis/go-ledger/internal/domain/users"
	"github.com/aurimasniekis/go-ledger/internal/httpapi"
)

// TestMCPUnreject (decision D-REJECT-UNDO): a token counts as its owner, so
// the person who rejected a suggestion may take the rejection back over MCP
// or with the token directly; another administrator's token may not, and a
// stale version is refused. Every event records how it came, and the
// un-rejected match is the pair's live suggestion: the next matching run
// neither suggests the pair again nor drops it.
func TestMCPUnreject(t *testing.T) {
	f := newMCPFixture(t, mcpOpts{})
	importFakeBankInto(t, f.db)
	secret, _ := f.token(t, f.admin, "commitments:write")
	c := f.connect(t, secret)
	carol, err := f.parts.users.Create(context.Background(), audit.System, users.New{Username: "carol", Role: authz.RoleAdministrator})
	if err != nil {
		t.Fatal(err)
	}
	carolSecret, _ := f.token(t, carol, "commitments:write")
	cc := f.connect(t, carolSecret)

	args := map[string]any{}
	if err := json.Unmarshal([]byte(`{"name":"Streaming","kind":"subscription","amount":{"amount":"13.49","currency":"EUR"},"schedule":{"version":1,"frequency":"monthly","interval":1,"day":5},"start_date":"2026-01-01"}`), &args); err != nil {
		t.Fatal(err)
	}
	if r := call(t, c, "create_commitment", args); r.IsError {
		t.Fatal(resultText(r))
	}
	if r := call(t, c, "run_payment_matching", nil); r.IsError {
		t.Fatal(resultText(r))
	}
	queue := decodeJSONText[struct{ Items []viaMatch }](t, call(t, c, "list_payment_matches", map[string]any{"state": []string{"suggested"}}))
	if len(queue.Items) != 1 {
		t.Fatalf("queue: %+v", queue)
	}
	s := queue.Items[0]

	rejected := decodeJSONText[viaMatch](t, call(t, c, "reject_payment_match", map[string]any{"id": s.ID, "version": s.Version}))
	if rejected.State != "rejected" || rejected.DecidedBy == nil || rejected.DecidedBy.Kind != "token" || via(rejected.DecidedBy.Via) != "mcp" {
		t.Fatalf("rejected over MCP: %+v", rejected)
	}
	if r := call(t, cc, "unreject_payment_match", map[string]any{"id": s.ID, "version": rejected.Version}); !r.IsError || !strings.Contains(resultText(r), "match_undo_not_decider") {
		t.Errorf("another person's token: %q", resultText(r))
	}
	if r := call(t, c, "unreject_payment_match", map[string]any{"id": s.ID, "version": rejected.Version - 1}); !r.IsError || !strings.Contains(resultText(r), "version_conflict") {
		t.Errorf("stale version: %q", resultText(r))
	}
	u := decodeJSONText[viaMatch](t, call(t, c, "unreject_payment_match", map[string]any{"id": s.ID, "version": rejected.Version, "reason": "rejected the wrong one"}))
	if u.State != "suggested" || u.DecidedBy != nil || u.History[len(u.History)-1].Action != "unrejected" || u.lastVia() != "mcp" {
		t.Fatalf("unrejected over MCP: %+v", u)
	}
	// The pair's live suggestion: a run leaves it as it is.
	if r := call(t, c, "run_payment_matching", nil); r.IsError {
		t.Fatal(resultText(r))
	}
	queue = decodeJSONText[struct{ Items []viaMatch }](t, call(t, c, "list_payment_matches", map[string]any{"state": []string{"suggested"}}))
	if len(queue.Items) != 1 || queue.Items[0].ID != s.ID || queue.Items[0].Version != u.Version {
		t.Fatalf("queue after a run: %+v", queue)
	}

	// The token directly, then as 'ledger mcp stdio' would call.
	api := func(path, body string, hdr map[string]string) viaMatch {
		t.Helper()
		req, err := http.NewRequest("POST", f.ts.URL+"/api/v1"+path, strings.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Authorization", "Bearer "+secret)
		req.Header.Set("Content-Type", "application/json")
		for k, v := range hdr {
			req.Header.Set(k, v)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = resp.Body.Close() }()
		b, _ := io.ReadAll(resp.Body)
		if resp.StatusCode != 200 {
			t.Fatalf("%s: %d %s", path, resp.StatusCode, b)
		}
		var m viaMatch
		if err := json.Unmarshal(b, &m); err != nil {
			t.Fatal(err)
		}
		return m
	}
	byToken := api("/payment-matches/"+s.ID+"/reject", `{"version":`+strconv.FormatInt(u.Version, 10)+`}`, nil)
	if via(byToken.DecidedBy.Via) != "token" || byToken.lastVia() != "token" {
		t.Errorf("rejected with the token directly: %+v", byToken)
	}
	stdio := api("/payment-matches/"+s.ID+"/unreject", `{"version":`+strconv.FormatInt(byToken.Version, 10)+`}`, map[string]string{httpapi.MCPToolHeader: "unreject_payment_match"})
	if stdio.State != "suggested" || stdio.lastVia() != "mcp" {
		t.Errorf("unrejected as the stdio server calls: %+v", stdio)
	}

	vias := []string{}
	for _, e := range f.auditEntries(t, audit.PaymentMatchUnrejected) {
		vias = append(vias, e.Details["via"])
	}
	if strings.Join(vias, ",") != "mcp,mcp" {
		t.Errorf("payment_match.unrejected vias: %v", vias)
	}
	tools := 0
	for _, e := range f.auditEntries(t, audit.MCPToolCalled) {
		if e.Details["tool"] == "unreject_payment_match" {
			tools++
		}
	}
	if tools < 2 {
		t.Errorf("mcp.tool_called entries for unreject_payment_match: %d", tools)
	}
}
