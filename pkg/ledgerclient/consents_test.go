package ledgerclient

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"
)

func TestDecisionConsentsRequestShape(t *testing.T) {
	var got []string
	c := newTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		var b map[string]any
		_ = json.NewDecoder(r.Body).Decode(&b)
		raw, _ := json.Marshal(b)
		got = append(got, r.Method+" "+r.URL.Path+" ?"+r.URL.RawQuery+" "+string(raw))
		if r.Method == http.MethodGet && r.URL.Path == "/api/v1/decision-consents" {
			writeJSON(w, 200, map[string]any{"items": []any{}, "next_cursor": nil})
			return
		}
		writeJSON(w, 200, map[string]any{"id": "c1", "state": "active", "attestations": []string{"zdr_only"}, "granted_by": map[string]any{"kind": "user"}})
	})
	ctx := context.Background()
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	_, err := c.ListDecisionConsents(ctx, DecisionConsentFilter{ListOptions: ListOptions{Limit: 5}, Provider: "openrouter", Purpose: "alerts", State: ConsentActive})
	must(err)
	d, err := c.GetDecisionConsent(ctx, "c1")
	must(err)
	if d.ID != "c1" || len(d.Attestations) != 1 || d.GrantedBy.Kind != "user" {
		t.Errorf("decoded %+v", d)
	}
	_, err = c.GrantDecisionConsent(ctx, NewDecisionConsent{Provider: "openrouter", Purpose: "categorisation", Terms: "v1", Fields: []string{"description"}, Attestations: []string{"zdr_only"}})
	must(err)
	_, err = c.GrantDecisionConsent(ctx, NewDecisionConsent{Provider: "openai", Purpose: "alerts", Terms: "v1", Fields: []string{"description"}})
	must(err)
	_, err = c.RevokeDecisionConsent(ctx, "c1")
	must(err)
	want := []string{
		"GET /api/v1/decision-consents ?limit=5&provider=openrouter&purpose=alerts&state=active null",
		"GET /api/v1/decision-consents/c1 ? null",
		`POST /api/v1/decision-consents ? {"attestations":["zdr_only"],"fields":["description"],"provider":"openrouter","purpose":"categorisation","terms":"v1"}`,
		`POST /api/v1/decision-consents ? {"fields":["description"],"provider":"openai","purpose":"alerts","terms":"v1"}`,
		"POST /api/v1/decision-consents/c1/revoke ? {}",
	}
	if len(got) != len(want) {
		t.Fatalf("requests %q", got)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Errorf("request %d:\n got  %s\n want %s", i, got[i], want[i])
		}
	}
}
