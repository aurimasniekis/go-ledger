package httpapi

import (
	"slices"
	"strings"
	"testing"

	"go.yaml.in/yaml/v3"

	reg "github.com/aurimasniekis/go-ledger/internal/domain/settings"
)

// The schemas of the keyed decision objects name exactly the members of the
// registry (plus the read-only members and the secret companions), and their
// name enums are the registry's keys.
func TestKeyedSettingsSchemasMatchTheRegistry(t *testing.T) {
	var doc map[string]any
	if err := yaml.Unmarshal(OpenAPIYAML(), &doc); err != nil {
		t.Fatal(err)
	}
	get := func(ref string) map[string]any {
		v, ok := resolve(doc, ref)
		m, _ := v.(map[string]any)
		if !ok || m == nil {
			t.Fatalf("no %s in openapi.yaml", ref)
		}
		return m
	}
	props := func(schema map[string]any) map[string]any {
		var out map[string]any
		for _, part := range schema["allOf"].([]any) {
			if p, ok := part.(map[string]any)["properties"].(map[string]any); ok {
				out = p
			}
		}
		return out
	}
	enumOf := func(ref string) []string {
		var out []string
		for _, n := range get(ref)["enum"].([]any) {
			out = append(out, n.(string))
		}
		slices.Sort(out)
		return out
	}
	var providers, tasks []string
	for _, g := range reg.Groups() {
		if g.Kind != reg.Keyed {
			continue
		}
		var schema map[string]any
		switch {
		case strings.HasPrefix(g.Name, "decision_providers."):
			providers = append(providers, strings.TrimPrefix(g.Name, "decision_providers."))
			schema = get("#/components/schemas/DecisionProviderSettings")
		case strings.HasPrefix(g.Name, "decision_tasks."):
			tasks = append(tasks, strings.TrimPrefix(g.Name, "decision_tasks."))
			schema = get("#/components/schemas/DecisionTaskSettings")
		default:
			t.Errorf("keyed group %s has no schema", g.Name)
			continue
		}
		p := props(schema)
		for _, m := range g.Members {
			if p[m.Name] == nil {
				t.Errorf("group %s: member %s is not in its schema", g.Name, m.Name)
			}
			if m.Secret {
				if pm, _ := p[m.Name].(map[string]any); pm["writeOnly"] != true {
					t.Errorf("group %s: secret %s is not writeOnly", g.Name, m.Name)
				}
				for _, c := range secretCompanions(m.Name) {
					if p[c] == nil {
						t.Errorf("group %s: companion %s is not in its schema", g.Name, c)
					}
				}
			}
		}
		// Nothing in the schema that no group of the kind has.
		for k := range p {
			if _, ok := g.Member(k); ok || (k == effectiveFieldsMember && strings.HasPrefix(g.Name, decisionTaskPrefix)) {
				continue
			}
			known := false
			for _, o := range reg.Groups() {
				if o.Kind == reg.Keyed && strings.HasPrefix(o.Name, strings.SplitAfter(g.Name, ".")[0]) {
					if _, ok := o.Member(k); ok {
						known = true
					}
					for _, m := range o.Members {
						if c := secretCompanions(m.Name); m.Secret && slices.Contains(c[:], k) {
							known = true
						}
					}
				}
			}
			if !known {
				t.Errorf("schema member %s belongs to no %s group", k, g.Name)
			}
		}
	}
	slices.Sort(providers)
	slices.Sort(tasks)
	if got := enumOf("#/components/schemas/DecisionProviderName"); !slices.Equal(got, providers) {
		t.Errorf("DecisionProviderName enum %v, registry %v", got, providers)
	}
	if got := enumOf("#/components/schemas/DecisionTaskName"); !slices.Equal(got, tasks) {
		t.Errorf("DecisionTaskName enum %v, registry %v", got, tasks)
	}
}

func TestEffectiveFields(t *testing.T) {
	str := func(fs ...string) []string { return fs }
	all := str("description", "amount", "currency", "booking_date", "merchant_name", "candidate_names")
	cases := []struct {
		name   string
		values map[string]any
		want   []string
	}{
		{"decision_tasks.categorisation", map[string]any{"provider": "openai", "fields": []any{"description", "amount"}}, str("description", "amount")},
		{"decision_tasks.categorisation", map[string]any{"provider": "openai", "fields": []any{}}, all},
		{"decision_tasks.categorisation", map[string]any{"provider": "anthropic"}, all},
		{"decision_tasks.categorisation", map[string]any{"provider": "typesafe"}, str("description", "merchant_name", "candidate_names")},
		{"decision_tasks.alerts", map[string]any{"provider": "openai"}, str("description", "amount", "currency", "booking_date", "merchant_name")},
		{"decision_tasks.alerts", map[string]any{"provider": "typesafe"}, str("description", "merchant_name")},
		{"decision_tasks.alerts", map[string]any{}, str()},
	}
	for _, c := range cases {
		if got := effectiveFields(c.name, c.values); !slices.Equal(got, c.want) {
			t.Errorf("%s %v: %v, want %v", c.name, c.values, got, c.want)
		}
	}
}
