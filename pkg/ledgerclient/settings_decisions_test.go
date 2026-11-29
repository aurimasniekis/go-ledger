package ledgerclient

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"
)

func TestDecisionSettingsMethods(t *testing.T) {
	var got []string
	c := newTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		got = append(got, r.Method+" "+r.URL.Path+" if-match="+r.Header.Get("If-Match")+" ct="+r.Header.Get("Content-Type")+" body="+string(b))
		switch {
		case r.Method == http.MethodGet && (r.URL.Path == "/api/v1/decision-providers" || r.URL.Path == "/api/v1/decision-tasks"):
			writeJSON(w, 200, map[string]any{"items": []map[string]any{{"name": "openai", "version": 2, "updated_at": nil, "pinned": false, "apply_state": map[string]any{"state": "failed", "code": "provider_unavailable"}}}, "next_cursor": nil})
		case r.Method == http.MethodPatch && strings.HasSuffix(r.URL.Path, "/typesafe"):
			writeJSON(w, 409, map[string]any{"code": "setting_pinned", "message": "settings: pinned by the configuration: decisions.providers.typesafe.api_key (set by environment)", "field": "decisions.providers.typesafe.api_key", "request_id": "r"})
		default:
			writeJSON(w, 200, map[string]any{"api_key_set": true, "api_key_source": "api", "version": 3, "updated_at": "2026-11-22T10:00:00Z", "sources": map[string]string{"api_key": "api"}, "pinned": []string{}, "apply_state": map[string]any{"state": "applied"}})
		}
	})
	ctx := context.Background()
	for _, list := range []func(context.Context) ([]DecisionObjectSummary, error){c.ListDecisionProviders, c.ListDecisionTasks} {
		items, err := list(ctx)
		if err != nil || len(items) != 1 || items[0].Name != "openai" || items[0].ApplyState.Code != "provider_unavailable" {
			t.Fatalf("list = %+v, %v", items, err)
		}
	}
	g, err := c.GetDecisionProvider(ctx, "openai")
	if err != nil || g.Version != 3 || string(g.Values["api_key_set"]) != "true" || g.Sources["api_key"] != "api" {
		t.Fatalf("GetDecisionProvider = %+v, %v", g, err)
	}
	if _, err := c.GetDecisionTask(ctx, "alerts"); err != nil {
		t.Fatal(err)
	}
	if _, err := c.UpdateDecisionProvider(ctx, "openai", 2, MergePatch{"api_key": "k"}); err != nil {
		t.Fatal(err)
	}
	if _, err := c.UpdateDecisionTask(ctx, "alerts", 1, MergePatch{"enabled": false}); err != nil {
		t.Fatal(err)
	}
	if _, err := c.ResetDecisionProvider(ctx, "openai", 3); err != nil {
		t.Fatal(err)
	}
	if _, err := c.ResetDecisionTask(ctx, "alerts", 2); err != nil {
		t.Fatal(err)
	}
	if _, err := c.UpdateDecisionProvider(ctx, "typesafe", 1, MergePatch{"api_key": nil}); !IsSettingPinned(err) {
		t.Fatalf("pinned write: %v", err)
	}
	want := []string{
		"GET /api/v1/decision-providers if-match= ct= body=",
		"GET /api/v1/decision-tasks if-match= ct= body=",
		"GET /api/v1/decision-providers/openai if-match= ct= body=",
		"GET /api/v1/decision-tasks/alerts if-match= ct= body=",
		`PATCH /api/v1/decision-providers/openai if-match="2" ct=application/merge-patch+json body={"api_key":"k"}`,
		`PATCH /api/v1/decision-tasks/alerts if-match="1" ct=application/merge-patch+json body={"enabled":false}`,
		`DELETE /api/v1/decision-providers/openai if-match="3" ct= body=`,
		`DELETE /api/v1/decision-tasks/alerts if-match="2" ct= body=`,
		`PATCH /api/v1/decision-providers/typesafe if-match="1" ct=application/merge-patch+json body={"api_key":null}`,
	}
	for i, w := range want {
		if i >= len(got) || got[i] != w {
			t.Errorf("call %d = %q, want %q", i, got[i], w)
		}
	}
}

func TestSettingsGroupEffectiveFields(t *testing.T) {
	var g SettingsGroup
	if err := json.Unmarshal([]byte(`{"version":1,"provider":"typesafe","effective_fields":["description","merchant_name"]}`), &g); err != nil {
		t.Fatal(err)
	}
	if got := g.EffectiveFields(); len(got) != 2 || got[0] != "description" || got[1] != "merchant_name" {
		t.Errorf("EffectiveFields = %v", got)
	}
	if err := json.Unmarshal([]byte(`{"version":1,"effective_fields_by_route":[{"route":"typesafe:s","fields":["description"]},{"route":"openai:m","fields":["description","amount"]}]}`), &g); err != nil {
		t.Fatal(err)
	}
	if got := g.EffectiveFieldsByRoute(); len(got) != 2 || got[0].Route != "typesafe:s" || got[1].Fields[1] != "amount" {
		t.Errorf("EffectiveFieldsByRoute = %v", got)
	}
	if (&SettingsGroup{}).EffectiveFieldsByRoute() != nil {
		t.Error("a group without the member has routes")
	}
	if (&SettingsGroup{}).EffectiveFields() != nil {
		t.Error("a group without the member has effective fields")
	}
}
