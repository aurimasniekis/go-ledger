package main

import (
	"context"
	"encoding/json"
	"slices"
	"strings"
	"testing"

	"github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/rules"
	"github.com/aurimasniekis/go-ledger/internal/mcpserver"
)

const mcpSettingsSecret = "SENTINEL-mcp-settings-secret-9876543210"

// The settings read tools cover every group and keyed object and never carry a
// secret value: a sealed provider key and a sentinel written through the
// service must appear nowhere in any answer, the audit log or the logs.
func TestMCPSettingsReadToolsNeverReturnSecrets(t *testing.T) {
	f := newMCPFixture(t, mcpOpts{})
	ctx := context.Background()
	if _, err := f.settings.Update(ctx, audit.System, "decision_providers.openai", 1, map[string]json.RawMessage{"api_key": json.RawMessage(`"` + mcpSettingsSecret + `"`)}); err != nil {
		t.Fatal(err)
	}
	secret, _ := f.token(t, f.admin, "settings:read", "integrations:read", "connections:read", "rules:read")
	cs := f.connect(t, secret)

	var all strings.Builder
	read := func(tool string, args map[string]any) string {
		t.Helper()
		res := call(t, cs, tool, args)
		text := resultText(res)
		all.WriteString(text)
		if res.StructuredContent != nil {
			b, _ := json.Marshal(res.StructuredContent)
			all.Write(b)
		}
		if res.IsError {
			t.Fatalf("%s: %s", tool, text)
		}
		return text
	}
	list := read("list_settings_groups", nil)
	for _, g := range mcpserver.SettingsGroups {
		if !strings.Contains(list, `"group":"`+g+`"`) {
			t.Errorf("list_settings_groups lacks %s", g)
		}
		read("get_settings_group", map[string]any{"group": g})
	}
	read("get_deployment_settings", nil)
	read("list_decision_providers", nil)
	for _, p := range mcpserver.DecisionProviders {
		got := read("get_decision_provider", map[string]any{"provider": p})
		if p == "openai" && !strings.Contains(got, `"api_key_set":true`) {
			t.Errorf("the key is shown only as set: %s", got)
		}
	}
	read("list_decision_tasks", nil)
	for _, task := range mcpserver.DecisionTasks {
		read("get_decision_task", map[string]any{"task": task})
	}
	read("list_decision_consents", nil)
	read("list_rules", nil)
	read("list_bank_applications", nil)

	dump := all.String() + dumpDatabase(t, f.db)
	if strings.Contains(dump, mcpSettingsSecret) {
		t.Fatal("a secret value reached an MCP answer or the database in the clear")
	}
	for _, e := range f.auditEntries(t, audit.DecisionProviderUpdated) {
		b, _ := json.Marshal(e)
		if strings.Contains(string(b), mcpSettingsSecret) {
			t.Fatal("a secret value reached the audit log")
		}
	}
}

// A group of the integrations grant needs that grant besides settings:read,
// and the tool names the missing one.
func TestMCPSettingsGroupNeedsItsOwnGrant(t *testing.T) {
	f := newMCPFixture(t, mcpOpts{})
	only, _ := f.token(t, f.admin, "settings:read")
	both, _ := f.token(t, f.admin, "settings:read", "integrations:read")
	for _, g := range mcpserver.IntegrationGroups {
		r := call(t, f.connect(t, only), "get_settings_group", map[string]any{"group": g})
		if !r.IsError || !strings.Contains(resultText(r), "integrations:read") || !strings.Contains(resultText(r), "permission denied") {
			t.Errorf("%s with settings:read only: %s", g, resultText(r))
		}
		if r := call(t, f.connect(t, both), "get_settings_group", map[string]any{"group": g}); r.IsError {
			t.Errorf("%s with both grants: %s", g, resultText(r))
		}
	}
	if r := call(t, f.connect(t, only), "get_settings_group", map[string]any{"group": "mcp"}); r.IsError {
		t.Errorf("mcp group with settings:read: %s", resultText(r))
	}
	// Decision objects and consents are integrations reads.
	for _, tool := range []string{"list_decision_providers", "list_decision_tasks", "list_decision_consents"} {
		if r := call(t, f.connect(t, only), tool, nil); !r.IsError || !strings.Contains(resultText(r), "integrations:read") {
			t.Errorf("%s with settings:read only: %s", tool, resultText(r))
		}
	}
}

// The settings read tools accept settings:read or integrations:read like the
// route; the group's own grant decides, and a refusal names it.
func TestMCPSettingsReadsAcceptEitherGrant(t *testing.T) {
	f := newMCPFixture(t, mcpOpts{})
	integ, _ := f.token(t, f.admin, "integrations:read")
	cs := f.connect(t, integ)
	if r := call(t, cs, "list_settings_groups", nil); r.IsError {
		t.Fatalf("list with integrations:read: %s", resultText(r))
	}
	for _, g := range mcpserver.SettingsGroups {
		r := call(t, cs, "get_settings_group", map[string]any{"group": g})
		integration := slices.Contains(mcpserver.IntegrationGroups, g)
		if integration == r.IsError {
			t.Errorf("%s with integrations:read only: isError=%v %s", g, r.IsError, resultText(r))
		}
		if !integration && (!strings.Contains(resultText(r), "permission denied") || requiredGrant(r) != "settings:read") {
			t.Errorf("%s refusal must require exactly settings:read, got %q: %s", g, requiredGrant(r), resultText(r))
		}
	}
	none, _ := f.token(t, f.admin, "commitments:read")
	r := call(t, f.connect(t, none), "list_settings_groups", nil)
	if !r.IsError || requiredGrant(r) != "settings:read or integrations:read" {
		t.Errorf("a token with neither grant: %q %s", requiredGrant(r), resultText(r))
	}
	if r := call(t, f.connect(t, integ), "get_deployment_settings", nil); !r.IsError || !strings.Contains(resultText(r), "settings:read") {
		t.Errorf("deployment settings stay settings:read: %s", resultText(r))
	}
}

// requiredGrant is the required_grant of a refused tool call's error detail.
func requiredGrant(r *mcp.CallToolResult) string {
	b, _ := json.Marshal(r.StructuredContent)
	var out struct {
		Error struct {
			Detail struct {
				RequiredGrant string `json:"required_grant"`
			} `json:"detail"`
		} `json:"error"`
	}
	_ = json.Unmarshal(b, &out)
	return out.Error.Detail.RequiredGrant
}

// A tool that accepts either grant says "Needs <grant> when group is ...",
// not "Also needs": the group's grant is the one it needs, not an addition.
func TestMCPAnyGrantsToolsDescribeTheirGrantPerGroup(t *testing.T) {
	for _, tl := range mcpserver.Tools() {
		if len(tl.AnyGrants) == 0 || len(tl.ObjectGrants) == 0 {
			continue
		}
		doc := mcpserver.Doc()
		if !strings.Contains(doc, "- Needs `settings:read` when group is `alerts`") || strings.Contains(doc, "- Also needs `settings:read` when group is") {
			t.Errorf("generated docs for %s must say Needs, not Also needs", tl.Name)
		}
		f := newMCPFixture(t, mcpOpts{})
		tok, _ := f.token(t, f.admin, "settings:read")
		cs := f.connect(t, tok)
		tools, err := cs.ListTools(context.Background(), nil)
		if err != nil {
			t.Fatal(err)
		}
		for _, x := range tools.Tools {
			if x.Name == tl.Name && (!strings.Contains(x.Description, "; settings:read when group is alerts, appearance, auth, banking") || strings.Contains(x.Description, "Also needs")) {
				t.Errorf("%s description ends: %q", tl.Name, x.Description[max(0, len(x.Description)-300):])
			}
		}
	}
}

// evaluate_rule dry-runs an expression: nothing is stored and a compile
// problem is a validation error.
func TestMCPEvaluateRule(t *testing.T) {
	f := newMCPFixture(t, mcpOpts{})
	reader, _ := f.token(t, f.admin, "rules:read")
	writer, _ := f.token(t, f.admin, "rules:write")
	if r := call(t, f.connect(t, reader), "evaluate_rule", map[string]any{"expression": "true"}); !r.IsError || !strings.Contains(resultText(r), "rules:write") {
		t.Fatalf("a read grant must not evaluate: %s", resultText(r))
	}
	wc := f.connect(t, writer)
	args := map[string]any{
		"expression":  `tx.currency == occ.currency`,
		"transaction": map[string]any{"currency": "EUR", "description": "SENTINEL-BANK-TEXT"},
		"occurrence":  map[string]any{"currency": "EUR"},
	}
	r := call(t, wc, "evaluate_rule", args)
	if r.IsError || !strings.Contains(resultText(r), `"matched":true`) {
		t.Fatalf("evaluate: %s", resultText(r))
	}
	args["occurrence"] = map[string]any{"currency": "USD"}
	if r := call(t, wc, "evaluate_rule", args); r.IsError || !strings.Contains(resultText(r), `"matched":false`) {
		t.Fatalf("evaluate (no match): %s", resultText(r))
	}
	if r := call(t, wc, "evaluate_rule", map[string]any{"expression": "("}); !r.IsError || !strings.Contains(resultText(r), "validation") {
		t.Fatalf("compile problem: %s", resultText(r))
	}
	if r := call(t, wc, "evaluate_rule", map[string]any{"expression": "true", "extra": 1}); !r.IsError || !strings.Contains(resultText(r), "invalid arguments") {
		t.Fatalf("unknown member: %s", resultText(r))
	}
	rs, err := f.parts.rules.List(context.Background(), rules.ListFilter{Limit: 10})
	if err != nil || len(rs) != 0 {
		t.Fatalf("a dry run stored a rule: %+v %v", rs, err)
	}
	for _, e := range f.auditEntries(t, audit.MCPToolCalled) {
		b, _ := json.Marshal(e)
		if strings.Contains(string(b), "SENTINEL-BANK-TEXT") {
			t.Errorf("the sample reached the audit log: %s", b)
		}
	}
	if n := len(f.auditEntries(t, audit.MCPToolCalled)); n < 4 {
		t.Errorf("evaluate_rule calls are audited as writes, got %d entries", n)
	}
}

// update_logging_settings changes the log level with the group's version,
// audits field names (never values), and refuses a stale version, a grant that
// is missing and a value the schema does not allow.
func TestMCPUpdateLoggingSettings(t *testing.T) {
	f := newMCPFixture(t, mcpOpts{})
	reader, _ := f.token(t, f.admin, "settings:read")
	writer, _ := f.token(t, f.admin, "settings:write")
	if r := call(t, f.connect(t, reader), "update_logging_settings", map[string]any{"version": 1, "level": "debug"}); !r.IsError || !strings.Contains(resultText(r), "settings:write") {
		t.Fatalf("a read grant must not write: %s", resultText(r))
	}
	wc := f.connect(t, writer)
	if r := call(t, wc, "update_logging_settings", map[string]any{"version": 1, "level": "loud"}); !r.IsError || !strings.Contains(resultText(r), "invalid arguments") {
		t.Fatalf("schema: %s", resultText(r))
	}
	r := call(t, wc, "update_logging_settings", map[string]any{"version": 1, "level": "debug"})
	if r.IsError || !strings.Contains(resultText(r), `"level":"debug"`) {
		t.Fatalf("update: %s", resultText(r))
	}
	if r := call(t, wc, "update_logging_settings", map[string]any{"version": 1, "level": "warn"}); !r.IsError || !strings.Contains(resultText(r), "version_conflict") {
		t.Fatalf("stale version: %s", resultText(r))
	}
	got := call(t, f.connect(t, reader), "get_settings_group", map[string]any{"group": "logging"})
	if !strings.Contains(resultText(got), `"level":"debug"`) || !strings.Contains(resultText(got), `"version":2`) {
		t.Fatalf("read back: %s", resultText(got))
	}
	entries := f.auditEntries(t, audit.SettingsUpdated)
	if len(entries) != 1 {
		t.Fatalf("settings.updated entries = %d, want 1 (only the committed write)", len(entries))
	}
	b, _ := json.Marshal(entries[0])
	if !strings.Contains(string(b), "level") || strings.Contains(string(b), "debug") {
		t.Errorf("audit must name the field and never the value: %s", b)
	}
	if n := len(f.auditEntries(t, audit.MCPToolCalled)); n < 3 {
		t.Errorf("every write call is audited as mcp.tool_called, got %d", n)
	}
}

// The reporting zone cannot be reclassified by accident through MCP.
func TestMCPReportingZoneNeedsReclassify(t *testing.T) {
	f := newMCPFixture(t, mcpOpts{})
	writer, _ := f.token(t, f.admin, "settings:write")
	wc := f.connect(t, writer)
	r := call(t, wc, "update_reporting_settings", map[string]any{"version": 1, "timezone": "Pacific/Auckland"})
	if !r.IsError || !strings.Contains(resultText(r), "reclassification_required") {
		t.Fatalf("a zone change without reclassify: %s", resultText(r))
	}
	if entries := f.auditEntries(t, audit.ReportingTimezoneChanged); len(entries) != 0 {
		t.Errorf("a refused change was audited as done: %+v", entries)
	}
}

// A zone change confirmed with reclassify:true goes through; the flag is never
// stored or shown.
func TestMCPReportingZoneWithReclassify(t *testing.T) {
	f := newMCPFixture(t, mcpOpts{})
	writer, _ := f.token(t, f.admin, "settings:write")
	wc := f.connect(t, writer)
	r := call(t, wc, "update_reporting_settings", map[string]any{"version": 1, "timezone": "Pacific/Auckland", "reclassify": true})
	if r.IsError || !strings.Contains(resultText(r), "Pacific/Auckland") {
		t.Fatalf("a confirmed zone change: %s", resultText(r))
	}
	if strings.Contains(resultText(r), "reclassify") {
		t.Errorf("the write-only flag is shown: %s", resultText(r))
	}
	if entries := f.auditEntries(t, audit.ReportingTimezoneChanged); len(entries) != 1 {
		t.Errorf("reporting.timezone_changed entries = %d, want 1", len(entries))
	}
}

// Sensitive members are not in a write tool's schema, and the server refuses
// them from MCP whatever a client sends.
func TestMCPSensitiveSettingsWritesAreRefused(t *testing.T) {
	f := newMCPFixture(t, mcpOpts{})
	writer, _ := f.token(t, f.admin, "settings:write", "integrations:write")
	wc := f.connect(t, writer)
	for tool, args := range map[string]map[string]any{
		"update_banking_settings": {"version": 1, "redirect_url": "https://evil.example/cb"},
		"update_rates_settings":   {"version": 1, "base_url": "https://evil.example"},
	} {
		if r := call(t, wc, tool, args); !r.IsError || !strings.Contains(resultText(r), "invalid arguments") {
			t.Errorf("%s with a sensitive member: %s", tool, resultText(r))
		}
	}
	for _, tool := range mcpserver.Tools() {
		for _, bad := range []string{"/settings/auth", "/settings/oidc", "/settings/pulse", "/settings/merchant_enrichment", "/settings/alerts", "/settings/mcp", "/decision-providers", "/decision-tasks", "/decision-consents", "/bank-applications"} {
			if tool.Kind != mcpserver.KindRead && strings.HasPrefix(tool.Path, bad) {
				t.Errorf("tool %s writes %s, a sensitive object", tool.Name, bad)
			}
		}
	}
}

// Rules: MCP creates and edits suggesting rules and turns confirming off, but
// every write that makes or changes a confirming rule is refused by the server.
func TestMCPRulesCannotTouchConfirmingRules(t *testing.T) {
	f := newMCPFixture(t, mcpOpts{})
	writer, _ := f.token(t, f.admin, "rules:write")
	reader, _ := f.token(t, f.admin, "rules:read")
	wc := f.connect(t, writer)

	// Creating: confirming is not accepted by the schema.
	if r := call(t, wc, "create_rule", map[string]any{"name": "Sure", "expression": "true", "confirming": true}); !r.IsError || !strings.Contains(resultText(r), "invalid arguments") {
		t.Fatalf("a confirming create: %s", resultText(r))
	}
	r := call(t, wc, "create_rule", map[string]any{"name": "Plain", "expression": "tx.currency == occ.currency"})
	if r.IsError {
		t.Fatalf("create_rule: %s", resultText(r))
	}
	plain := decodeJSONText[struct {
		ID         string
		Version    int64
		Confirming bool
	}](t, r)
	if plain.Confirming {
		t.Fatal("a rule created through MCP must not be confirming")
	}
	if r := call(t, wc, "create_rule", map[string]any{"name": "Broken", "expression": "("}); !r.IsError || !strings.Contains(resultText(r), "validation") {
		t.Errorf("an expression that does not compile: %s", resultText(r))
	}
	r = call(t, wc, "update_rule", map[string]any{"id": plain.ID, "version": plain.Version, "name": "Plain 2", "priority": 5})
	if r.IsError || !strings.Contains(resultText(r), "Plain 2") {
		t.Fatalf("update_rule: %s", resultText(r))
	}
	if r := call(t, wc, "update_rule", map[string]any{"id": plain.ID, "version": plain.Version, "name": "Stale"}); !r.IsError || !strings.Contains(resultText(r), "version_conflict") {
		t.Errorf("stale update: %s", resultText(r))
	}
	// The schema does not take confirming true; the route is the second wall.
	if r := call(t, wc, "update_rule", map[string]any{"id": plain.ID, "version": plain.Version + 1, "confirming": true}); !r.IsError || !strings.Contains(resultText(r), "invalid arguments") {
		t.Errorf("confirming on: %s", resultText(r))
	}

	// A confirming rule exists (made by a person, not through MCP).
	conf, err := f.parts.rules.Create(context.Background(), audit.System, rules.Fields{Name: "Auto", Expression: "true", Purpose: rules.PurposeMatching, Confirming: true, Priority: 50, Enabled: true})
	if err != nil {
		t.Fatal(err)
	}
	for name, args := range map[string]map[string]any{
		"expression": {"id": conf.ID, "version": conf.Version, "expression": "false"},
		"priority":   {"id": conf.ID, "version": conf.Version, "priority": 3},
	} {
		if r := call(t, wc, "update_rule", args); !r.IsError || !strings.Contains(resultText(r), "not available through MCP") {
			t.Errorf("changing %s of a confirming rule: %s", name, resultText(r))
		}
	}
	got, _ := f.parts.rules.Get(context.Background(), conf.ID)
	if got.Expression != "true" || got.Priority != 50 || got.Version != conf.Version {
		t.Fatalf("a refused MCP write changed the confirming rule: %+v", got)
	}
	// Disabling and archiving are the safe direction; enabling or unarchiving a
	// confirming rule is refused.
	if r := call(t, wc, "update_rule", map[string]any{"id": conf.ID, "version": conf.Version, "enabled": false}); r.IsError {
		t.Fatalf("disable: %s", resultText(r))
	}
	if r := call(t, wc, "update_rule", map[string]any{"id": conf.ID, "version": conf.Version + 1, "enabled": true}); !r.IsError || !strings.Contains(resultText(r), "not available through MCP") {
		t.Errorf("enabling a confirming rule: %s", resultText(r))
	}
	if r := call(t, wc, "archive_rule", map[string]any{"id": conf.ID, "version": conf.Version + 1}); r.IsError {
		t.Fatalf("archive: %s", resultText(r))
	}
	if r := call(t, wc, "unarchive_rule", map[string]any{"id": conf.ID, "version": conf.Version + 2}); !r.IsError || !strings.Contains(resultText(r), "not available through MCP") {
		t.Errorf("unarchive of a confirming rule: %s", resultText(r))
	}
	// Turning confirming off is an ordinary write, after which the rule is plain.
	conf2, _ := f.parts.rules.Create(context.Background(), audit.System, rules.Fields{Name: "Auto 2", Expression: "true", Purpose: rules.PurposeMatching, Confirming: true, Priority: 60, Enabled: true})
	if r := call(t, wc, "update_rule", map[string]any{"id": conf2.ID, "version": conf2.Version, "confirming": false}); r.IsError || !strings.Contains(resultText(r), `"confirming":false`) {
		t.Errorf("confirming off: %s", resultText(r))
	}
	if r := call(t, wc, "delete_rule", map[string]any{"id": conf2.ID, "version": conf2.Version + 1}); r.IsError {
		t.Errorf("delete: %s", resultText(r))
	}

	// Reads need rules:read, and a read token cannot write.
	rc := f.connect(t, reader)
	if r := call(t, rc, "list_rules", map[string]any{"confirming": true}); r.IsError || !strings.Contains(resultText(r), conf.ID) {
		t.Errorf("list_rules: %s", resultText(r))
	}
	if r := call(t, rc, "create_rule", map[string]any{"name": "No", "expression": "true"}); !r.IsError || !strings.Contains(resultText(r), "rules:write") {
		t.Errorf("a read token created a rule: %s", resultText(r))
	}
}
