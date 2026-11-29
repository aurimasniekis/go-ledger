package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/config"
	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/auth"
	"github.com/aurimasniekis/go-ledger/internal/domain/authz"
	"github.com/aurimasniekis/go-ledger/internal/domain/decisions"
	domsettings "github.com/aurimasniekis/go-ledger/internal/domain/settings"
	"github.com/aurimasniekis/go-ledger/internal/domain/tokens"
	"github.com/aurimasniekis/go-ledger/internal/domain/users"
	"github.com/aurimasniekis/go-ledger/internal/settings"
	"github.com/aurimasniekis/go-ledger/internal/store"
)

// decisionKey stands for the API keys these tests write. It must never appear
// in a response, a log line, an audit entry, the database or a CLI stream.
const decisionKey = "SENTINEL-decision-provider-key-9f8e7d6c5b4a"

// decisionRig binds the decision settings to a settings service as ledger
// serve does, recording every rebuild and the key the adapters saw.
type decisionRig struct {
	mu     sync.Mutex
	builds []decisionBuild
	keys   []string
}

type decisionBuild struct {
	service bool // a decision service was built (some task is enabled)
	err     error
}

func (r *decisionRig) last(t *testing.T) decisionBuild {
	t.Helper()
	r.mu.Lock()
	defer r.mu.Unlock()
	if len(r.builds) == 0 {
		t.Fatal("the decision service was never rebuilt")
	}
	return r.builds[len(r.builds)-1]
}

func (r *decisionRig) count() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return len(r.builds)
}

func bindDecisionRig(t *testing.T, svc *settings.Service, db *store.DB) *decisionRig {
	t.Helper()
	r := &decisionRig{}
	old := decisionAdapters
	t.Cleanup(func() { decisionAdapters = old })
	decisionAdapters = func(cfg config.Decisions) []decisions.Provider {
		r.mu.Lock()
		r.keys = append(r.keys, cfg.APIKey("openai"))
		r.mu.Unlock()
		return old(cfg)
	}
	apply := func(snap *settings.Snapshot) error {
		d, err := buildDecisionsFrom(snap, db, store.NewAuditLog(db), time.Now)
		r.mu.Lock()
		r.builds = append(r.builds, decisionBuild{service: d != nil, err: err})
		r.mu.Unlock()
		return err
	}
	t.Cleanup(bindDecisions(svc, apply, slog.New(slog.NewTextHandler(io.Discard, nil))))
	return r
}

func rootHdr(f *apiFixture) map[string]string {
	return map[string]string{"X-Test-User": f.ids["alice"], "X-Test-Root-Token": "1"}
}

func TestDecisionSettingsOverTheAPI(t *testing.T) {
	withoutBuiltIn(t, "typesafe")
	f := newAPIFixture(t)
	rig := bindDecisionRig(t, f.settings, f.db)
	root := rootHdr(f)
	var all strings.Builder
	call := func(method, path, body, version string) (int, map[string]any) {
		t.Helper()
		code, got, raw := f.settingsCall(method, path, body, version, root)
		all.WriteString(raw)
		return code, got
	}
	field := func(got map[string]any) string {
		if s, _ := got["field"].(string); s != "" {
			return s
		}
		return jsonString(got["errors"])
	}

	// Reading: the objects always exist, version 1, nothing sensitive in them.
	code, list := call("GET", "/api/v1/decision-providers", "", "")
	if code != 200 || len(list["items"].([]any)) != 4 {
		t.Fatalf("list providers: %d %v", code, list)
	}
	if code, list = call("GET", "/api/v1/decision-tasks", "", ""); code != 200 || len(list["items"].([]any)) != 4 {
		t.Fatalf("list tasks: %d %v", code, list)
	}
	code, p := call("GET", "/api/v1/decision-providers/openai", "", "")
	if code != 200 || p["version"] != float64(1) || p["api_key_set"] != false || p["api_key_source"] != nil || p["apply_state"].(map[string]any)["state"] != "applied" {
		t.Fatalf("provider: %d %v", code, p)
	}
	if _, ok := p["api_key"]; ok {
		t.Error("the key is a member of the representation")
	}
	if _, ok := p["allowed_upstreams"]; ok {
		t.Error("openai has no allowed_upstreams")
	}
	if code, p = call("GET", "/api/v1/decision-providers/openrouter", "", ""); code != 200 || p["allowed_upstreams"] == nil {
		t.Errorf("openrouter: %d %v", code, p)
	}
	code, task := call("GET", "/api/v1/decision-tasks/categorisation", "", "")
	if code != 200 || task["enabled"] != false || task["timeout"] != "30s" || task["monthly_requests"] != float64(500) || task["retries"] != float64(2) || task["auto_apply_min_confidence"] != "0.90" {
		t.Fatalf("task: %d %v", code, task)
	}
	for _, path := range []string{"/api/v1/decision-providers/nope", "/api/v1/decision-tasks/nope", "/api/v1/decision-tasks/categorisation.x",
		"/api/v1/settings/decision_tasks.categorisation", "/api/v1/settings/decision_providers.openai"} {
		if code, got := call("GET", path, "", ""); code != 404 {
			t.Errorf("GET %s: %d %v, want 404", path, code, got)
		}
	}

	// ADR-0060 validation, with the configuration keys named.
	enable := `{"enabled":true,"provider":"openai","model":"m"}`
	code, got := call("PATCH", "/api/v1/decision-tasks/categorisation", enable, "1")
	if code != 400 || got["code"] != "validation_failed" || !strings.Contains(field(got), "decisions.providers.openai.api_key") {
		t.Fatalf("enabling without a key: %d %v", code, got)
	}
	for _, c := range []struct{ body, key string }{
		{`{"fields":["iban"]}`, "decisions.tasks.categorisation.fields"},
		{`{"fields":["counterparty_name"]}`, "decisions.tasks.categorisation.fields"},
		{`{"retries":3}`, "decisions.tasks.categorisation.retries"},
		{`{"auto_apply_min_confidence":""}`, "decisions.tasks.categorisation.auto_apply_min_confidence"},
		{`{"auto_apply_min_confidence":"0"}`, "decisions.tasks.categorisation.auto_apply_min_confidence"},
		{`{"auto_apply_min_confidence":"1.01"}`, "decisions.tasks.categorisation.auto_apply_min_confidence"},
		{`{"auto_apply_min_confidence":"-0.5"}`, "decisions.tasks.categorisation.auto_apply_min_confidence"},
		{`{"auto_apply_min_confidence":"high"}`, "decisions.tasks.categorisation.auto_apply_min_confidence"},
		{`{"auto_apply_min_confidence":"9e-1"}`, "decisions.tasks.categorisation.auto_apply_min_confidence"},
		{`{"auto_apply_min_confidence":" 0.9"}`, "decisions.tasks.categorisation.auto_apply_min_confidence"},
		{`{"timeout":"3m"}`, "decisions.tasks.categorisation.timeout"},
		{`{"monthly_requests":0}`, "decisions.tasks.categorisation.monthly_requests"},
		{`{"enabled":true,"provider":"nope","model":"m"}`, "decisions.tasks.categorisation"},
		{`{"fallback":["openai"]}`, "decisions.tasks.categorisation.fallback"},
		{`{"provider":" openai"}`, "decisions.tasks.categorisation.provider"},
		{`{"provider":"openai "}`, "decisions.tasks.categorisation.provider"},
		{`{"fields":["description"," amount"]}`, "decisions.tasks.categorisation.fields"},
		{`{"fields":["description","candidate_names\n"]}`, "decisions.tasks.categorisation.fields"},
	} {
		if code, got := call("PATCH", "/api/v1/decision-tasks/categorisation", c.body, "1"); code != 400 || got["code"] != "validation_failed" || !strings.Contains(field(got), c.key) {
			t.Errorf("%s: %d %v, want 400 naming %s", c.body, code, got, c.key)
		}
	}
	if code, got := call("PATCH", "/api/v1/decision-tasks/categorisation", `{"version":1,"nope":1}`, ""); code != 400 {
		t.Errorf("unknown member: %d %v", code, got)
	}
	if code, got := call("PATCH", "/api/v1/decision-tasks/categorisation", `{"sources":{}}`, "1"); code != 400 {
		t.Errorf("read-only member: %d %v", code, got)
	}
	// effective_fields is computed, never written (S8f): no provider means nothing to send.
	if got, _ := task["effective_fields"].([]any); got == nil || len(got) != 0 {
		t.Errorf("effective_fields with no provider: %v", task["effective_fields"])
	}
	if got, _ := task["effective_fields_by_route"].([]any); got == nil || len(got) != 0 {
		t.Errorf("effective_fields_by_route with no provider: %v", task["effective_fields_by_route"])
	}
	if code, got := call("PATCH", "/api/v1/decision-tasks/categorisation", `{"effective_fields_by_route":[]}`, "1"); code != 400 || !strings.Contains(field(got), "effective_fields_by_route") || !strings.Contains(jsonString(got), "read-only") {
		t.Errorf("write of effective_fields_by_route: %d %v", code, got)
	}
	if code, got := call("PATCH", "/api/v1/decision-tasks/categorisation", `{"effective_fields":["amount"]}`, "1"); code != 400 || !strings.Contains(field(got), "effective_fields") || !strings.Contains(jsonString(got), "read-only") {
		t.Errorf("write of effective_fields: %d %v", code, got)
	}
	if code, got := call("PATCH", "/api/v1/decision-providers/openai", `{"allowed_upstreams":["anthropic"]}`, "1"); code != 400 {
		t.Errorf("allowed_upstreams on openai: %d %v", code, got)
	}
	// Auto-apply is for categorisation only (ADR-0060).
	call("PATCH", "/api/v1/decision-providers/openai", `{"api_key":"`+decisionKey+`"}`, "1")
	if code, got := call("PATCH", "/api/v1/decision-tasks/label_suggestion", `{"enabled":true,"provider":"openai","model":"m","auto_apply":true}`, "1"); code != 400 || !strings.Contains(field(got), "auto_apply") && !strings.Contains(jsonString(got), "auto") {
		t.Errorf("auto_apply on label_suggestion: %d %v", code, got)
	}
	if n := rig.count(); n != 1 {
		t.Errorf("refused writes rebuilt the service: %d rebuilds", n)
	}

	// The key: write-only, shown only as set, sealed, rebuilt live.
	code, p = call("GET", "/api/v1/decision-providers/openai", "", "")
	if code != 200 || p["version"] != float64(2) || p["api_key_set"] != true || p["api_key_source"] != "api" || p["api_key_state"] != "ok" || p["api_key_set_at"] == nil {
		t.Fatalf("after the key write: %d %v", code, p)
	}
	if b := rig.last(t); b.service || b.err != nil {
		t.Errorf("a key with no enabled task: %+v", b)
	}
	// Enabling the task is the live rebuild: the adapter sees the stored key.
	code, task = call("PATCH", "/api/v1/decision-tasks/categorisation", enable, "1")
	if code != 200 || task["enabled"] != true || task["provider"] != "openai" || task["version"] != float64(2) || task["apply_state"].(map[string]any)["state"] != "applied" {
		t.Fatalf("enable: %d %v", code, task)
	}
	if got := jsonString(task["effective_fields"]); got != `["description","amount","currency","booking_date","merchant_name","candidate_names"]` {
		t.Errorf("default effective_fields for openai: %s", got)
	}
	if got := jsonString(task["effective_fields_by_route"]); !strings.Contains(got, `"route":"openai:`) {
		t.Errorf("effective_fields_by_route: %s", got)
	}
	if b := rig.last(t); !b.service || b.err != nil {
		t.Errorf("rebuild after enabling: %+v", b)
	}
	if k := rig.keys[len(rig.keys)-1]; k != decisionKey {
		t.Errorf("the rebuilt adapter did not see the stored key (%d chars)", len(k))
	}
	// A key still in use cannot be cleared; an unused one can.
	if code, got := call("PATCH", "/api/v1/decision-providers/openai", `{"api_key":null}`, "2"); code != 400 || !strings.Contains(field(got), "decisions.providers.openai.api_key") {
		t.Errorf("clearing a key in use: %d %v", code, got)
	}
	// A version conflict carries the current representation, without the key.
	if code, got := call("PATCH", "/api/v1/decision-tasks/categorisation", `{"model":"m2"}`, "1"); code != 409 || got["code"] != "version_conflict" {
		t.Errorf("stale version: %d %v", code, got)
	}
	if code, task = call("PATCH", "/api/v1/decision-tasks/categorisation", `{"model":"m2","fields":["description","candidate_names"],"fallback":[]}`, "2"); code != 200 || task["model"] != "m2" {
		t.Fatalf("model change: %d %v", code, task)
	}
	// An empty patch changes nothing.
	if code, got := call("PATCH", "/api/v1/decision-tasks/categorisation", `{}`, "3"); code != 200 || got["version"] != float64(3) {
		t.Errorf("empty patch: %d %v", code, got)
	}
	// A task naming a provider with no adapter in this build (TypeSafe is
	// taken out of the built-in list for this test, as a build without it)
	// is refused at write time, naming the key; nothing is stored or rebuilt
	// (R201 F1, decision C-S8-adapter-validation). The provider's own key can
	// still be written.
	if code, got := call("PATCH", "/api/v1/decision-providers/typesafe", `{"api_key":"`+decisionKey+`-ts"}`, "1"); code != 200 {
		t.Fatalf("typesafe key: %d %v", code, got)
	}
	builds := rig.count()
	for _, body := range []string{`{"provider":"typesafe","model":"x","fields":null}`, `{"fallback":["typesafe:x"]}`} {
		code, got = call("PATCH", "/api/v1/decision-tasks/categorisation", body, "3")
		want := "decisions.tasks.categorisation.provider"
		if strings.Contains(body, "fallback") {
			want = "decisions.tasks.categorisation.fallback"
		}
		if code != 400 || got["code"] != "validation_failed" || !strings.Contains(field(got), want) || !strings.Contains(jsonString(got), "no adapter in this build") {
			t.Fatalf("no adapter: %d %v", code, got)
		}
	}
	if code, task = call("GET", "/api/v1/decision-tasks/categorisation", "", ""); code != 200 || task["provider"] != "openai" || task["version"] != float64(3) || rig.count() != builds {
		t.Fatalf("a refused write changed something: %d %v builds %d/%d", code, task, builds, rig.count())
	}
	// Writing another valid change applies again.
	code, task = call("PATCH", "/api/v1/decision-tasks/categorisation", `{"provider":"openai","model":"m"}`, "3")
	if as, _ := task["apply_state"].(map[string]any); code != 200 || as["state"] != "applied" || !rig.last(t).service {
		t.Fatalf("recovery: %d %v", code, task)
	}
	// Reset: needs If-Match, returns to the defaults, rebuilds.
	if code, got := call("DELETE", "/api/v1/decision-tasks/categorisation", "", ""); code != 428 {
		t.Errorf("reset without If-Match: %d %v", code, got)
	}
	code, task = call("DELETE", "/api/v1/decision-tasks/categorisation", "", "4")
	if code != 200 || task["enabled"] != false || task["provider"] != "" || rig.last(t).service {
		t.Errorf("reset: %d %v", code, task)
	}
	// With the task off, the key can be cleared; a reset also clears it.
	if code, p = call("PATCH", "/api/v1/decision-providers/openai", `{"api_key":null}`, "2"); code != 200 || p["api_key_set"] != false {
		t.Errorf("clear: %d %v", code, p)
	}
	call("PATCH", "/api/v1/decision-providers/openai", `{"api_key":"`+decisionKey+`"}`, "3")
	if code, p = call("DELETE", "/api/v1/decision-providers/openai", "", "4"); code != 200 || p["api_key_set"] != false {
		t.Errorf("provider reset: %d %v", code, p)
	}

	// OpenRouter's upstreams are a member of the provider, audited as such.
	if code, got := call("PATCH", "/api/v1/decision-providers/openrouter", `{"allowed_upstreams":["anthropic"]}`, "1"); code != 200 || jsonString(got["allowed_upstreams"]) != `["anthropic"]` {
		t.Errorf("allowed_upstreams: %d %v", code, got)
	}
	// Audit: names, never values; the key's owner and name only.
	var actions []string
	for _, l := range auditLines(t, f.log.String()) {
		if a, _ := l["action"].(string); strings.HasPrefix(a, "decision_") || strings.HasPrefix(a, "integration_secret.") || strings.HasPrefix(a, "settings.") {
			actions = append(actions, a)
			if a == "integration_secret.set" && (l["detail_owner_type"] != "decision_provider" || (l["detail_owner"] != "openai" && l["detail_owner"] != "typesafe")) {
				t.Errorf("secret audit details: %v", l)
			}
			if a == "decision_task.updated" && !strings.HasPrefix(l["detail_group"].(string), "decision_tasks.") {
				t.Errorf("task audit details: %v", l)
			}
		}
	}
	joined := strings.Join(actions, " ")
	for _, want := range []string{"decision_provider.updated", "integration_secret.set", "decision_task.updated", "settings.reset", "integration_secret.cleared"} {
		if !strings.Contains(joined, want) {
			t.Errorf("audit lacks %q: %s", want, joined)
		}
	}
	if strings.Contains(joined, "settings.updated") {
		t.Errorf("a keyed write used the generic action: %s", joined)
	}
	recs, err := store.NewAuditLog(f.db).List(context.Background(), audit.Filter{Limit: 500})
	if err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(recs)
	all.Write(b)
	all.WriteString(f.log.String())
	all.WriteString(dumpDatabase(t, f.db))
	if strings.Contains(all.String(), decisionKey) {
		i := strings.Index(all.String(), decisionKey)
		t.Fatalf("a key leaked: ...%s...", all.String()[max(0, i-80):min(all.Len(), i+80)])
	}
	if f.redactor.Text("x "+decisionKey+" y") == "x "+decisionKey+" y" {
		t.Error("the stored key is not registered with the redactor")
	}
}

func TestDecisionSettingsGrantsAreEnforced(t *testing.T) {
	f := newAPIFixture(t)
	bindDecisionRig(t, f.settings, f.db)
	tok := func(grants string) map[string]string {
		return map[string]string{"X-Test-User": f.ids["alice"], "X-Test-Token-Grants": grants}
	}
	patch := `{"api_key":"` + decisionKey + `"}`
	var all strings.Builder
	call := func(method, path, body, version string, hdr map[string]string) (int, map[string]any) {
		code, got, raw := f.settingsCall(method, path, body, version, hdr)
		all.WriteString(raw)
		return code, got
	}
	paths := []string{"/api/v1/decision-providers", "/api/v1/decision-providers/openai", "/api/v1/decision-tasks", "/api/v1/decision-tasks/alerts"}
	// No grant, or only the settings grant, cannot read; a read-only user neither.
	for name, hdr := range map[string]map[string]string{
		"read-only user": {"X-Test-User": f.ids["bob"]}, "settings token": tok("settings:read,settings:write"), "rates token": tok("rates:read"),
	} {
		for _, p := range paths {
			if code, _ := call("GET", p, "", "", hdr); code != 403 {
				t.Errorf("%s GET %s: %d, want 403", name, p, code)
			}
		}
		if code, _ := call("PATCH", "/api/v1/decision-providers/openai", patch, "1", hdr); code != 403 {
			t.Errorf("%s PATCH: %d, want 403", name, code)
		}
	}
	// integrations:read reads and never writes.
	ro := tok("integrations:read")
	for _, p := range paths {
		if code, _ := call("GET", p, "", "", ro); code != 200 {
			t.Errorf("integrations:read GET %s: %d", p, code)
		}
	}
	for _, m := range []string{"PATCH", "DELETE"} {
		if code, _ := call(m, "/api/v1/decision-providers/openai", patch, "1", ro); code != 403 {
			t.Errorf("integrations:read %s: %d, want 403", m, code)
		}
	}
	// An ordinary integrations:write token is not enough: the root token is.
	rw := tok("integrations:read,integrations:write")
	for _, c := range []struct{ method, path, body string }{
		{"PATCH", "/api/v1/decision-providers/openai", patch},
		{"PATCH", "/api/v1/decision-tasks/categorisation", `{"retries":1}`},
		{"DELETE", "/api/v1/decision-tasks/categorisation", ""},
		{"DELETE", "/api/v1/decision-providers/openai", ""},
	} {
		code, got := call(c.method, c.path, c.body, "1", rw)
		if code != 403 || got["code"] != "root_token_required" {
			t.Errorf("ordinary token %s %s: %d %v", c.method, c.path, code, got)
		}
	}
	// The root token writes, but never through MCP.
	mcp := rootHdr(f)
	mcp["X-Ledger-MCP-Tool"] = "update_settings"
	if code, got := call("PATCH", "/api/v1/decision-providers/openai", patch, "1", mcp); code != 403 || got["code"] != "forbidden" || !strings.Contains(jsonString(got), "MCP") {
		t.Errorf("root token through MCP: %d %v", code, got)
	}
	if code, got := call("PATCH", "/api/v1/decision-providers/openai", patch, "1", rootHdr(f)); code != 200 || got["api_key_set"] != true {
		t.Errorf("root token: %d %v", code, got)
	}
	// Nothing a refused request carried was stored or audited.
	if n := len(auditActionsOf(t, f.db, audit.IntegrationSecretSet)); n != 1 {
		t.Errorf("secret writes audited: %d, want 1 (the root token's)", n)
	}
	if strings.Contains(all.String(), decisionKey) || strings.Contains(f.log.String(), decisionKey) {
		t.Error("a key leaked into a response or the log")
	}
}

func auditActionsOf(t *testing.T, db *store.DB, a audit.Action) []audit.Record {
	t.Helper()
	recs, err := store.NewAuditLog(db).List(context.Background(), audit.Filter{Limit: 500})
	if err != nil {
		t.Fatal(err)
	}
	var out []audit.Record
	for _, r := range recs {
		if r.Action == a {
			out = append(out, r)
		}
	}
	return out
}

// A key or a model a configuration layer sets is pinned: writes to it are 409
// setting_pinned, naming the key and the layer, never a value.
func TestDecisionSettingsPinnedByConfiguration(t *testing.T) {
	f := newAPIFixtureEnv(t, calendarUTC(), map[string]string{
		"LEDGER_DECISIONS_PROVIDERS_OPENAI_API_KEY":   decisionKey,
		"LEDGER_DECISIONS_TASKS_CATEGORISATION_MODEL": "pinned-model",
	})
	bindDecisionRig(t, f.settings, f.db)
	root := rootHdr(f)
	code, p, raw := f.settingsCall("GET", "/api/v1/decision-providers/openai", "", "", root)
	if code != 200 || p["api_key_set"] != true || p["api_key_source"] != "environment" || !strings.Contains(jsonString(p["pinned"]), "api_key") || strings.Contains(raw, decisionKey) {
		t.Fatalf("pinned key: %d %s", code, raw)
	}
	code, got, raw := f.settingsCall("PATCH", "/api/v1/decision-providers/openai", `{"api_key":"`+decisionKey+`-other"}`, "1", root)
	if code != 409 || got["code"] != "setting_pinned" || got["field"] != "decisions.providers.openai.api_key" || !strings.Contains(raw, "environment") || strings.Contains(raw, decisionKey) {
		t.Errorf("writing a pinned key: %d %s", code, raw)
	}
	code, got, raw = f.settingsCall("PATCH", "/api/v1/decision-tasks/categorisation", `{"model":"x"}`, "1", root)
	if code != 409 || got["code"] != "setting_pinned" || got["field"] != "decisions.tasks.categorisation.model" || strings.Contains(raw, "pinned-model") {
		t.Errorf("writing a pinned model: %d %s", code, raw)
	}
	// An unpinned member of the same object still changes.
	if code, got, raw = f.settingsCall("PATCH", "/api/v1/decision-tasks/categorisation", `{"retries":1}`, "1", root); code != 200 || got["retries"] != float64(1) {
		t.Errorf("unpinned member: %d %s", code, raw)
	}
	if strings.Contains(f.log.String(), decisionKey) {
		t.Error("the key is in the log")
	}
}

// A stored key that does not open (the key-encryption key changed) does not
// stop the server: the rebuild reports secret_unreadable, naming the key, and
// writing the key again repairs it. Nothing falls back to another source.
func TestDecisionSettingsUnreadableKey(t *testing.T) {
	path := filepath.Join(t.TempDir(), "ledger.db")
	ctx := context.Background()
	withDB(t, path, func(db *store.DB) {
		svc, _ := newSettingsRig(t, db, store.NewAuditLog(db), map[string]string{"LEDGER_KEK_VALUE": "first-" + decisionKey})
		actor := audit.Actor{Kind: audit.ActorSystem}
		if _, err := svc.Update(ctx, actor, "decision_providers.openai", 1, map[string]json.RawMessage{"api_key": json.RawMessage(`"` + decisionKey + `"`)}); err != nil {
			t.Fatal(err)
		}
		if _, err := svc.Update(ctx, actor, "decision_tasks.categorisation", 1, map[string]json.RawMessage{
			"enabled": json.RawMessage("true"), "provider": json.RawMessage(`"openai"`), "model": json.RawMessage(`"m"`)}); err != nil {
			t.Fatal(err)
		}
	})
	withDB(t, path, func(db *store.DB) {
		svc, _ := newSettingsRig(t, db, store.NewAuditLog(db), map[string]string{"LEDGER_KEK_VALUE": "second-" + decisionKey})
		snap := svc.Snapshot()
		d, err := buildDecisionsFrom(snap, db, store.NewAuditLog(db), time.Now)
		var ue *domsettings.SecretUnreadableError
		var ac settings.ApplyCoder
		if d != nil || !errors.As(err, &ue) || ue.Key != "decisions.providers.openai.api_key" || !errors.As(err, &ac) || ac.ApplyCode() != "secret_unreadable" {
			t.Fatalf("unreadable key: %v %v", d, err)
		}
		if strings.Contains(err.Error(), decisionKey) {
			t.Error("the error carries the key")
		}
		if st := svc.ApplyState("decision_providers.openai"); st.State != settings.Failed || st.Code != "secret_unreadable" {
			t.Errorf("apply state at start: %+v", st)
		}
		rig := bindDecisionRig(t, svc, db)
		// A write that needs the key is refused; writing the key repairs it.
		actor := audit.Actor{Kind: audit.ActorSystem}
		// A task write is accepted (the key belongs to the provider), and
		// the rebuild reports the same failure, keeping nothing running.
		if _, err := svc.Update(ctx, actor, "decision_tasks.categorisation", 2, map[string]json.RawMessage{"model": json.RawMessage(`"m2"`)}); err != nil {
			t.Fatalf("task write: %v", err)
		}
		if st := svc.ApplyState("decision_tasks.categorisation"); st.State != settings.Failed || st.Code != "secret_unreadable" {
			t.Errorf("task apply state: %+v", st)
		}
		if b := rig.last(t); b.service || !errors.As(b.err, &ue) {
			t.Errorf("rebuild with an unreadable key: %+v", b)
		}
		if _, err := svc.Update(ctx, actor, "decision_providers.openai", 2, map[string]json.RawMessage{"api_key": json.RawMessage(`"` + decisionKey + `-new"`)}); err != nil {
			t.Fatal(err)
		}
		if b := rig.last(t); !b.service || b.err != nil {
			t.Errorf("after writing the key again: %+v", b)
		}
	})
}

// The decision-providers and decision-tasks commands, with the key read from a
// file or standard input and never shown.
func TestDecisionSettingsCLI(t *testing.T) {
	c := newCLIFixture(t)
	bindDecisionRig(t, c.api.settings, c.api.db)
	keyFile := filepath.Join(t.TempDir(), "key")
	if err := os.WriteFile(keyFile, []byte(decisionKey+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if rc, out, errb := c.run(adminToken, "decision-providers", "list"); rc != 0 || !strings.Contains(out, "openrouter") || !strings.Contains(out, "typesafe") || !strings.Contains(out, "applied") {
		t.Fatalf("list: %d %s %s", rc, out, errb)
	}
	var view struct {
		Version int64          `json:"version"`
		Values  map[string]any `json:"values"`
	}
	c.json(adminToken, &view, "decision-providers", "get", "openai")
	if view.Version != 1 || view.Values["api_key_set"] != false {
		t.Fatalf("get: %+v", view)
	}
	rc, out, errb := c.run(adminToken, "decision-providers", "set", "openai", "--api-key-file", keyFile)
	if rc != 0 || strings.Contains(out+errb, decisionKey) {
		t.Fatalf("set key: %d %s %s", rc, out, errb)
	}
	c.json(adminToken, &view, "decision-providers", "get", "openai")
	if view.Version != 2 || view.Values["api_key_set"] != true || view.Values["api_key_source"] != "api" {
		t.Fatalf("after set: %+v", view)
	}
	rc, out, errb = c.run(adminToken, "decision-tasks", "set", "categorisation", "enabled=true", "provider=openai", "model=m", "fields=description,candidate_names", "retries=1")
	if rc != 0 || !strings.Contains(out, "categorisation") {
		t.Fatalf("set task: %d %s %s", rc, out, errb)
	}
	c.json(adminToken, &view, "decision-tasks", "get", "categorisation")
	if view.Values["enabled"] != true || view.Values["retries"] != float64(1) || jsonString(view.Values["fields"]) != `["description","candidate_names"]` {
		t.Fatalf("task after set: %+v", view)
	}
	// A list member that is currently empty still takes a list.
	c.fail(adminToken, 1, "decisions.tasks.categorisation.fallback", "decision-tasks", "set", "categorisation", "fallback=openai")
	// The key never comes from a command-line value.
	c.fail(adminToken, 1, "secret", "decision-providers", "set", "openai", "api_key="+decisionKey)
	c.fail(adminToken, 2, "flag provided but not defined", "decision-providers", "set", "openai", "--api-key", decisionKey)
	c.fail(adminToken, 1, "not member=value", "decision-providers", "set", "openai", decisionKey)
	c.fail(adminToken, 2, "only one of", "decision-providers", "set", "openai", "--api-key-file", keyFile, "--clear-api-key")
	c.fail(adminToken, 2, "cannot read the API key file", "decision-providers", "set", "openai", "--api-key-file", filepath.Join(t.TempDir(), "missing"))
	// Clearing a key a task uses is refused; with the task off it works.
	c.fail(adminToken, 1, "decisions.providers.openai.api_key", "decision-providers", "set", "openai", "--clear-api-key")
	if rc, _, errb = c.run(adminToken, "decision-tasks", "reset", "categorisation"); rc != 0 {
		t.Fatalf("reset task: %d %s", rc, errb)
	}
	if rc, _, errb = c.run(adminToken, "decision-providers", "set", "openai", "--clear-api-key"); rc != 0 {
		t.Fatalf("clear key: %d %s", rc, errb)
	}
	// A read-only token is refused.
	c.fail(roToken, 1, "forbidden", "decision-providers", "get", "openai")
	if rc, out, _ = c.run(adminToken, "decision-tasks", "list"); rc != 0 || !strings.Contains(out, "payment_matching") {
		t.Errorf("list tasks: %d %s", rc, out)
	}
	if got := c.api.log.String(); strings.Contains(got, decisionKey) {
		t.Error("the key is in the server log")
	}

	// Standard input.
	var so, se bytes.Buffer
	rc = runMgmt([]string{"decision-providers", "set", "openai", "--api-key-stdin", "--url", c.srv.URL, "--token-file", c.tokenFile(adminToken), "--timeout", "10s"},
		&so, &se, mgmtEnv{Stdin: strings.NewReader(decisionKey + "-stdin\n")})
	if rc != 0 || strings.Contains(so.String()+se.String(), decisionKey) {
		t.Fatalf("stdin: %d %s %s", rc, so.String(), se.String())
	}
	c.json(adminToken, &view, "decision-providers", "get", "openai")
	if view.Values["api_key_set"] != true {
		t.Errorf("stdin key not stored: %+v", view)
	}
	for _, in := range []string{"", "\n", strings.Repeat("k", maxAPIKeyBytes+1)} {
		so.Reset()
		se.Reset()
		rc = runMgmt([]string{"decision-providers", "set", "openai", "--api-key-stdin", "--url", c.srv.URL, "--token-file", c.tokenFile(adminToken)}, &so, &se, mgmtEnv{Stdin: strings.NewReader(in)})
		if rc != 2 {
			t.Errorf("stdin %d bytes: exit %d %s", len(in), rc, se.String())
		}
	}
}

// ledger serve builds the decision service from the stored layer, and a stored
// key that does not open does not stop it (ADR-0066 point 12): it starts with
// the tasks off and says how to recover, without the key.
func TestServeAppliesStoredDecisionSettings(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "ledger.db")
	startServe(t, dbPath, nil, hostIs("UTC")).stop(t)
	withDB(t, dbPath, func(db *store.DB) {
		svc, _ := newSettingsRig(t, db, store.NewAuditLog(db), map[string]string{"LEDGER_KEK_VALUE": cmdSentinel})
		ctx := context.Background()
		if _, err := svc.Update(ctx, audit.System, "decision_providers.openai", 1, map[string]json.RawMessage{"api_key": json.RawMessage(`"` + decisionKey + `"`)}); err != nil {
			t.Fatal(err)
		}
		if _, err := svc.Update(ctx, audit.System, "decision_tasks.categorisation", 1, map[string]json.RawMessage{
			"enabled": json.RawMessage("true"), "provider": json.RawMessage(`"openai"`), "model": json.RawMessage(`"m"`)}); err != nil {
			t.Fatal(err)
		}
	})
	s := startServe(t, dbPath, nil, hostIs("UTC"))
	s.stop(t)
	if logs := s.logs.String(); strings.Contains(logs, "decision tasks are off") || strings.Contains(logs, "invalid decision-provider settings") || strings.Contains(logs, decisionKey) {
		t.Errorf("stored decision settings were not applied cleanly:\n%s", logs)
	}
	s = startServe(t, dbPath, map[string]string{"LEDGER_KEK_VALUE": "another-" + cmdSentinel}, hostIs("UTC"))
	s.stop(t)
	if logs := s.logs.String(); !strings.Contains(logs, "decision tasks are off") || !strings.Contains(logs, "decisions.providers.openai.api_key") || strings.Contains(logs, decisionKey) {
		t.Errorf("an unreadable stored key was not reported:\n%s", logs)
	}
}

// A stored decision task that names a provider with no adapter in this build
// (a row written directly, as an older build or a host command could leave
// it) does not stop serve: it warns, starts with the tasks off and never
// shows the key (R201 F1, decision C-S8-adapter-validation).
func TestServeToleratesStoredTaskWithoutAdapter(t *testing.T) {
	withoutBuiltIn(t, "typesafe")
	dbPath := filepath.Join(t.TempDir(), "ledger.db")
	startServe(t, dbPath, nil, hostIs("UTC")).stop(t)
	var tokenSecret string
	withDB(t, dbPath, func(db *store.DB) {
		// No write hook: this is the stored row the write path would refuse.
		svc, _ := newSettingsRigOpts(t, db, store.NewAuditLog(db), map[string]string{"LEDGER_KEK_VALUE": cmdSentinel},
			settings.Options{CheckWrite: func(string, config.Config) []config.Problem { return nil }})
		ctx := context.Background()
		if _, err := svc.Update(ctx, audit.System, "decision_providers.typesafe", 1, map[string]json.RawMessage{"api_key": json.RawMessage(`"` + decisionKey + `"`)}); err != nil {
			t.Fatal(err)
		}
		if _, err := svc.Update(ctx, audit.System, "decision_tasks.categorisation", 1, map[string]json.RawMessage{
			"enabled": json.RawMessage("true"), "provider": json.RawMessage(`"typesafe"`), "model": json.RawMessage(`"m"`)}); err != nil {
			t.Fatal(err)
		}
		// The write path refuses the same patch.
		strict, _ := newSettingsRig(t, db, store.NewAuditLog(db), map[string]string{"LEDGER_KEK_VALUE": cmdSentinel})
		_, err := strict.Update(ctx, audit.System, "decision_tasks.label_suggestion", 1, map[string]json.RawMessage{
			"enabled": json.RawMessage("true"), "provider": json.RawMessage(`"typesafe"`), "model": json.RawMessage(`"m"`)})
		var ve *domsettings.ValidationError
		if !errors.As(err, &ve) || !strings.Contains(err.Error(), "decisions.tasks.label_suggestion.provider") {
			t.Fatalf("the write hook did not refuse: %v", err)
		}
		// Startup marks the stored task failed, with a code and no value.
		snap := strict.Snapshot()
		if groups, stored := storedUnavailableTasks(snap); !stored || len(groups) != 1 || groups[0] != "decision_tasks.categorisation" {
			t.Errorf("stored unavailable tasks: %v %v", groups, stored)
		}
		// An API token for the served process to read the task with.
		al := store.NewAuditLog(db)
		parts, err := buildAPI(db, al, testAuthConfig(), cmdSentinel, auth.NewArgon2id(cheapParams, 4), nil, nil)
		if err != nil {
			t.Fatal(err)
		}
		u, err := parts.users.Create(ctx, audit.System, users.New{Username: "alice", Role: authz.RoleAdministrator})
		if err != nil {
			t.Fatal(err)
		}
		g, err := authz.ParseGrant("integrations:read")
		if err != nil {
			t.Fatal(err)
		}
		iss, err := parts.tokens.Create(ctx, audit.System, authz.UserPrincipal(u.ID, u.Role), tokens.New{Name: "read", Grants: authz.Grants{g}})
		if err != nil {
			t.Fatal(err)
		}
		tokenSecret = iss.Secret
	})
	s := startServe(t, dbPath, nil, hostIs("UTC"))
	// The startup loop in serve.go marked the task failed: the served API says so.
	req, err := http.NewRequest("GET", "http://"+s.addr.String()+"/api/v1/decision-tasks/categorisation", nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer "+tokenSecret)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	var got struct {
		ApplyState struct {
			State string `json:"state"`
			Code  string `json:"code"`
		} `json:"apply_state"`
	}
	if err := json.Unmarshal(body, &got); err != nil || resp.StatusCode != 200 || got.ApplyState.State != "failed" || got.ApplyState.Code != "provider_unavailable" {
		t.Errorf("served task: %d %s", resp.StatusCode, body)
	}
	if strings.Contains(string(body), decisionKey) {
		t.Error("the served task shows the key")
	}
	s.stop(t)
	logs := s.logs.String()
	if !strings.Contains(logs, "decision tasks are off") || !strings.Contains(logs, "no adapter in this build") || !strings.Contains(logs, "decision_tasks.categorisation") ||
		strings.Contains(logs, "invalid decision-provider settings") || strings.Contains(logs, decisionKey) {
		t.Errorf("a stored task without an adapter was not tolerated cleanly:\n%s", logs)
	}
}

// storedUnavailableTasks looks only at the source of the field that is
// unavailable: a built-in provider pinned by the environment does not make an
// unavailable fallback written through the API a deployment choice, and an
// unavailable provider from the environment still does.
func TestStoredUnavailableTasksChecksTheUnavailableField(t *testing.T) {
	withoutBuiltIn(t, "typesafe")
	ctx := context.Background()
	open := func(env map[string]string) *settings.Snapshot {
		db, err := store.Open(ctx, filepath.Join(t.TempDir(), "ledger.db"), store.Options{})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = db.Close() })
		env["LEDGER_DECISIONS_PROVIDERS_OPENROUTER_API_KEY"] = decisionKey
		env["LEDGER_DECISIONS_PROVIDERS_OPENROUTER_ALLOWED_UPSTREAMS"] = "azure"
		env["LEDGER_DECISIONS_PROVIDERS_TYPESAFE_API_KEY"] = decisionKey
		svc, _ := newSettingsRigOpts(t, db, store.NewAuditLog(db), env, settings.Options{CheckWrite: func(string, config.Config) []config.Problem { return nil }})
		if _, err := svc.Update(ctx, audit.System, "decision_tasks.categorisation", 1, map[string]json.RawMessage{
			"enabled": json.RawMessage("true"), "fallback": json.RawMessage(`["typesafe:other"]`)}); err != nil {
			t.Fatal(err)
		}
		return svc.Snapshot()
	}
	// Provider (built in) from the environment; unavailable fallback stored.
	groups, stored := storedUnavailableTasks(open(map[string]string{
		"LEDGER_DECISIONS_TASKS_CATEGORISATION_PROVIDER": "openrouter", "LEDGER_DECISIONS_TASKS_CATEGORISATION_MODEL": "m"}))
	if len(groups) != 1 || !stored {
		t.Errorf("stored fallback with a pinned built-in provider: %v %v", groups, stored)
	}
	// Unavailable provider from the environment: a deployment choice.
	groups, stored = storedUnavailableTasks(open(map[string]string{
		"LEDGER_DECISIONS_TASKS_CATEGORISATION_PROVIDER": "typesafe", "LEDGER_DECISIONS_TASKS_CATEGORISATION_MODEL": "m"}))
	if len(groups) != 1 || stored {
		t.Errorf("provider from the environment: %v %v", groups, stored)
	}
}

// withoutBuiltIn makes the build behave as if the named providers had no
// adapter: the tests of "no adapter in this build" need one provider that is
// unavailable, and every provider Ledger knows now has an adapter.
func withoutBuiltIn(t *testing.T, names ...string) {
	t.Helper()
	old := builtInDecisionProviders
	t.Cleanup(func() { builtInDecisionProviders = old })
	builtInDecisionProviders = slices.DeleteFunc(slices.Clone(old), func(p string) bool { return slices.Contains(names, p) })
	oldAdapters := decisionAdapters
	t.Cleanup(func() { decisionAdapters = oldAdapters })
	decisionAdapters = func(cfg config.Decisions) []decisions.Provider {
		return slices.DeleteFunc(oldAdapters(cfg), func(p decisions.Provider) bool { return slices.Contains(names, p.Descriptor().Name) })
	}
}
