package config

import (
	"os"
	"regexp"
	"testing"
)

var opsDocsKey = regexp.MustCompile("`((?:http|database|banking|rates|decisions|alerts|mcp|auth|events|reporting)\\.[a-z0-9_.<>]+)`")

// TestOperationsDocsMatchConfig keeps docs/operations.md honest: every
// LEDGER_ variable it names must be a variable of the configuration
// definition, and every dotted key it names must be a configuration key (a
// <task> placeholder stands for any decision task).
func TestOperationsDocsMatchConfig(t *testing.T) {
	raw, err := os.ReadFile("../../docs/operations.md")
	if err != nil {
		t.Fatal(err)
	}
	page := string(raw)

	vars := map[string]bool{}
	for _, v := range Variables() {
		vars[v.Name] = true
	}
	names := docsEnvName.FindAllString(page, -1)
	if len(names) == 0 {
		t.Fatal("docs/operations.md names no LEDGER_ variables; the check would pass vacuously")
	}
	for _, n := range names {
		if !vars[n] {
			t.Errorf("docs/operations.md names %s, which is not a variable in the configuration definition", n)
		}
	}

	keys := map[string]bool{}
	for _, f := range Fields() {
		keys[f.Path] = true
	}
	found := 0
	for _, m := range opsDocsKey.FindAllStringSubmatch(page, -1) {
		found++
		k := m[1]
		if keys[k] {
			continue
		}
		// decisions.tasks.<task>.timeout: check against the payment_matching task.
		if alt := regexp.MustCompile("<task>").ReplaceAllString(k, "payment_matching"); keys[alt] {
			continue
		}
		// ".monthly_requests" style fragments are not matched (no group prefix).
		t.Errorf("docs/operations.md names the key %s, which is not in the configuration definition", k)
	}
	if found == 0 {
		t.Fatal("docs/operations.md names no configuration keys; the check would pass vacuously")
	}
}
