package main

import (
	"strings"
	"testing"
)

func TestCLISortingAndAssistant(t *testing.T) {
	c := newCLIFixture(t)
	type object struct {
		ID      string `json:"id"`
		Version int64  `json:"version"`
		Enabled bool   `json:"enabled"`
	}
	want := func(text string, args ...string) {
		t.Helper()
		if rc, out, errb := c.run(adminToken, args...); rc != 0 || !strings.Contains(out, text) {
			t.Fatalf("%v: %d %s %s, want %q", args, rc, out, errb, text)
		}
	}
	var cat, rule object
	c.json(adminToken, &cat, "categories", "create", "--name", "Snacks")
	c.json(adminToken, &rule, "sorting-rules", "create", "--words", "Kiosk", "--below", "20", "--currency", "EUR", "--category", cat.ID)
	want("below 20 EUR", "sorting-rules", "list", "--all")
	want("would change", "sorting-rules", "preview", "--words", "station", "--title", "Station")
	c.json(adminToken, &rule, "sorting-rules", "disable", rule.ID)
	if rule.Enabled || rule.Version != 2 {
		t.Fatalf("the rule after disable: %+v", rule)
	}
	want("transactions", "sorting-runs", "start", "--kind", "rules")
	want("(none)", "sorting-runs", "list")
	want("deleted sorting rule", "sorting-rules", "delete", rule.ID)
	want("MERCHANT", "sorting-rules", "proposals")
	want("off", "assistant", "show")
	want("Nobody agreed", "assistant", "sends")
	want("(none)", "assistant", "questions")
	c.fail(adminToken, 2, "--option is required", "assistant", "answer", rule.ID)
}
