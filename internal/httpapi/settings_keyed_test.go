package httpapi

import (
	"context"
	"encoding/json"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"go.yaml.in/yaml/v3"

	"github.com/aurimasniekis/go-ledger/internal/config"
	"github.com/aurimasniekis/go-ledger/internal/domain/decisions"
	"github.com/aurimasniekis/go-ledger/internal/domain/decisions/decisionstest"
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
		case strings.HasPrefix(g.Name, reg.AlertKindPrefix):
			schema = get("#/components/schemas/SettingsAlertKind")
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
			if _, ok := g.Member(k); ok || ((k == effectiveFieldsMember || k == effectiveFieldsByRouteMember) && strings.HasPrefix(g.Name, decisionTaskPrefix)) {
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

// effectiveCase configures a task of the decisions configuration for the
// tests of effective_fields.
type effectiveCase struct {
	name     string
	task     decisions.TaskName
	provider string
	fields   []string
	fallback []string
	want     []string
	routes   []routeFieldsJSON
}

func (c effectiveCase) config() config.Decisions {
	var d config.Decisions
	tc := &d.Tasks.Categorisation
	switch c.task {
	case decisions.TaskAlerts:
		tc = &d.Tasks.Alerts
	}
	tc.Enabled, tc.Provider, tc.Model = c.provider != "", c.provider, "m"
	tc.Timeout, tc.MonthlyRequests, tc.Retries = 5*time.Second, 100, 0
	tc.Fields, tc.Fallback = c.fields, c.fallback
	for _, t := range []*config.DecisionTask{&d.Tasks.Categorisation, &d.Tasks.LabelSuggestion, &d.Tasks.Alerts, &d.Tasks.PaymentMatching} {
		t.AutoApplyMinConfidence = decisions.DefaultAutoApplyFloor
	}
	return d
}

func effectiveCases() []effectiveCase {
	str := func(fs ...string) []string { return fs }
	all := str("description", "amount", "currency", "booking_date", "merchant_name", "candidate_names")
	cat, alerts := decisions.TaskCategorisation, decisions.TaskAlerts
	return []effectiveCase{
		{name: "explicit", task: cat, provider: "openai", fields: str("description", "amount", "candidate_names"), want: str("description", "amount", "candidate_names")},
		{name: "explicit is put in permitted order", task: cat, provider: "openai", fields: str("candidate_names", "amount", "description"), want: str("description", "amount", "candidate_names")},
		{name: "empty means the default", task: cat, provider: "openai", fields: []string{}, want: all},
		{name: "default openai", task: cat, provider: "openai", want: all},
		{name: "default anthropic", task: cat, provider: "anthropic", want: all},
		{name: "typesafe is narrower", task: cat, provider: "typesafe", want: str("description", "merchant_name", "candidate_names")},
		{name: "generate task drops candidate_names by default", task: alerts, provider: "openai", want: str("description", "amount", "currency", "booking_date", "merchant_name")},
		{name: "generate task drops an explicit candidate_names", task: alerts, provider: "openai", fields: str("description", "candidate_names"), want: str("description")},
		{name: "duplicates and whitespace", task: cat, provider: "openai", fields: str("amount", "description", "amount", " description ", "candidate_names"), want: str("description", "amount", "candidate_names")},
		{name: "no provider", task: alerts, want: str()},
		{name: "fallbacks use their provider's defaults", task: cat, provider: "openai", fields: str("description", "candidate_names"), fallback: str("typesafe:s1", "anthropic:m2"),
			want: str("description", "candidate_names"),
			routes: []routeFieldsJSON{{"openai:m", str("description", "candidate_names")},
				{"typesafe:s1", str("description", "merchant_name", "candidate_names")}, {"anthropic:m2", all}}},
		{name: "fallback on the same provider", task: cat, provider: "openai", fields: str("description", "candidate_names"), fallback: str("openai:m2"),
			want:   str("description", "candidate_names"),
			routes: []routeFieldsJSON{{"openai:m", str("description", "candidate_names")}, {"openai:m2", all}}},
	}
}

func TestEffectiveFields(t *testing.T) {
	for _, c := range effectiveCases() {
		t.Run(c.name, func(t *testing.T) {
			dc, _ := c.config().Domain()
			got, routes := effectiveFields(dc, decisionTaskPrefix+string(c.task))
			if !slices.Equal(got, c.want) {
				t.Errorf("effective_fields %v, want %v", got, c.want)
			}
			if c.routes != nil && !reflect.DeepEqual(routes, c.routes) {
				t.Errorf("by route %v, want %v", routes, c.routes)
			}
			if c.provider == "" && len(routes) != 0 || c.provider != "" && (len(routes) == 0 || !slices.Equal(routes[0].Fields, got)) {
				t.Errorf("by route %v is not led by the main list %v", routes, got)
			}
		})
	}
}

// TestEffectiveFieldsMatchWhatIsSent runs every case through the decision
// service with a fake provider per route and compares what it received (the
// fields, and the options for candidate_names) with the reported lists.
func TestEffectiveFieldsMatchWhatIsSent(t *testing.T) {
	for _, c := range effectiveCases() {
		if c.provider == "" {
			continue
		}
		t.Run(c.name, func(t *testing.T) {
			dc, ps := c.config().Domain()
			if len(ps) > 0 {
				t.Fatal(ps)
			}
			_, routes := effectiveFields(dc, decisionTaskPrefix+string(c.task))
			consents := &decisionstest.Consents{}
			providers := map[string]*decisionstest.Provider{}
			var list []decisions.Provider
			fail := &decisions.ProviderError{Kind: decisions.KindUnavailable}
			tc := dc.Tasks[c.task]
			for _, r := range append([]decisions.Route{tc.Route}, tc.Fallback...) {
				consents.Grant(r.Provider, c.task, decisions.Permitted()...)
				p := providers[r.Provider]
				if p == nil {
					p = decisionstest.NewProvider(r.Provider)
					providers[r.Provider] = p
					list = append(list, p)
				}
				// Every route but the last has an outage, so each one is asked.
				p.Script(decisionstest.Reply{Err: fail})
			}
			svc, err := decisions.New(dc, list, decisions.Deps{Consents: consents, Usage: &decisionstest.Usage{}, Suggestions: &decisionstest.Suggestions{},
				Now:   func() time.Time { return time.Date(2026, 11, 20, 0, 0, 0, 0, time.UTC) },
				Sleep: func(ctx context.Context, _ time.Duration) error { return ctx.Err() }})
			if err != nil {
				t.Fatal(err)
			}
			in := decisions.Input{Object: decisions.ObjectRef{Type: "transaction", ID: "t1"}, Candidates: []decisions.Candidate{{ID: "x1", Name: "Groceries"}, {ID: "x2", Name: "Rent"}},
				Values: map[decisions.Field]string{decisions.FieldDescription: "d", decisions.FieldAmount: "-1.00", decisions.FieldCurrency: "EUR",
					decisions.FieldBookingDate: "2026-11-20", decisions.FieldMerchantName: "m"}}
			if c.task == decisions.TaskAlerts {
				in.Candidates = nil
			}
			if _, err := svc.Run(context.Background(), c.task, in); err != nil {
				t.Fatal(err)
			}
			// Routes are asked in order, so the requests a provider receives
			// line up with its routes in that order, one per route.
			next := map[string]int{}
			for i, r := range routes {
				name := strings.SplitN(r.Route, ":", 2)[0]
				calls := providers[name].Sent()
				if next[name] >= len(calls) {
					t.Fatalf("route %s received no request", r.Route)
				}
				raw := calls[next[name]]
				next[name]++
				var req struct {
					Fields []struct {
						Field string `json:"field"`
					} `json:"fields"`
					Options []json.RawMessage `json:"options"`
				}
				if err := json.Unmarshal(raw, &req); err != nil {
					t.Fatal(err)
				}
				got := []string{}
				for _, f := range req.Fields {
					got = append(got, f.Field)
				}
				if len(req.Options) > 0 {
					got = append(got, "candidate_names")
				}
				if !slices.Equal(got, r.Fields) {
					t.Errorf("route %d %s received %v, effective_fields_by_route says %v", i, r.Route, got, r.Fields)
				}
			}
		})
	}
}
