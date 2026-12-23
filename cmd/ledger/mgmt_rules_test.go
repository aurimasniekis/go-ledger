package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// TestCLIRules drives the rules commands (X2c, ADR-0072) against the real API:
// lifecycle with versions, filters and paging, the sensitive-write gate, the
// expression from a file or standard input, and the dry run.
func TestCLIRules(t *testing.T) {
	c := newCLIFixture(t)
	var plain, second ruleResp
	c.json(adminToken, &plain, "rules", "create", "--name", "Streaming", "--expression", "lowercase(tx.description) contains 'netflix'")
	if plain.Purpose != "matching" || plain.Priority != 100 || !plain.Enabled || plain.Confirming || plain.Version != 1 {
		t.Fatalf("defaults: %+v", plain)
	}
	file := filepath.Join(t.TempDir(), "expr.txt")
	if err := os.WriteFile(file, []byte("tx.currency == occ.currency\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	c.json(adminToken, &second, "rules", "create", "--name", "Same currency", "--expression-file", file, "--priority", "5", "--enabled=false")
	if second.Priority != 5 || second.Enabled || second.Expression != "tx.currency == occ.currency" {
		t.Fatalf("file create: %+v", second)
	}
	c.fail(adminToken, 2, "--name is required", "rules", "create", "--expression", "true")
	c.fail(adminToken, 2, "is required", "rules", "create", "--name", "x")
	c.fail(adminToken, 2, "only one of", "rules", "create", "--name", "x", "--expression", "true", "--expression-file", file)
	c.fail(adminToken, 2, "must be true or false", "rules", "create", "--name", "x", "--expression", "true", "--enabled", "maybe")
	c.fail(adminToken, 1, "validation_failed", "rules", "create", "--name", "bad", "--expression", "tx.status ==")
	c.fail(adminToken, 1, "duplicate_name", "rules", "create", "--name", "streaming", "--expression", "true")

	// A compile error names the line and column.
	_, _, errb := c.run(adminToken, "rules", "create", "--name", "bad", "--expression", "tx.status ==")
	if !strings.Contains(errb, "line 1") {
		t.Errorf("compile error position: %s", errb)
	}

	// list: text, filters, paging.
	if rc, out, _ := c.run(adminToken, "rules", "list"); rc != 0 || !strings.Contains(out, "Streaming") || !strings.Contains(out, "Same currency") || strings.Contains(out, "netflix") {
		t.Fatalf("list: %d %s", rc, out)
	}
	if rc, out, _ := c.run(adminToken, "rules", "list", "--enabled", "false"); rc != 0 || strings.Contains(out, "Streaming") || !strings.Contains(out, "Same currency") {
		t.Fatalf("enabled filter: %s", out)
	}
	if rc, out, _ := c.run(adminToken, "rules", "list", "--name-prefix", "Str"); rc != 0 || !strings.Contains(out, "Streaming") || strings.Contains(out, "Same currency") {
		t.Fatalf("name filter: %s", out)
	}
	var page struct {
		Items      []ruleResp `json:"items"`
		NextCursor *string    `json:"next_cursor"`
	}
	c.json(adminToken, &page, "rules", "list", "--limit", "1")
	if len(page.Items) != 1 || page.NextCursor == nil {
		t.Fatalf("page: %+v", page)
	}
	c.json(adminToken, &page, "rules", "list", "--all", "--limit", "1")
	if len(page.Items) != 2 {
		t.Fatalf("all: %+v", page)
	}
	c.fail(adminToken, 2, "--all and --cursor", "rules", "list", "--all", "--cursor", "x")
	c.fail(adminToken, 2, "--archived must be true or false", "rules", "list", "--archived", "x")

	// get shows the expression; update with an implicit and a stale version.
	if rc, out, _ := c.run(adminToken, "rules", "get", plain.ID); rc != 0 || !strings.Contains(out, "netflix") || !strings.Contains(out, "last run:    never") {
		t.Fatalf("get: %s", out)
	}
	var got ruleResp
	c.json(adminToken, &got, "rules", "update", plain.ID, "--name", "Streaming services")
	if got.Name != "Streaming services" || got.Version != 2 {
		t.Fatalf("update: %+v", got)
	}
	c.fail(adminToken, 1, "retry with --version 2", "rules", "update", plain.ID, "--name", "x", "--version", "1")
	c.fail(adminToken, 2, "nothing to change", "rules", "update", plain.ID)

	// Confirming is a sensitive write: a token limited to the rules grants is refused.
	c.fail(rulesTok, 1, "root_token_required", "rules", "update", plain.ID, "--confirming", "true")
	c.json(adminToken, &got, "rules", "update", plain.ID, "--confirming", "true")
	if !got.Confirming {
		t.Fatalf("confirming: %+v", got)
	}
	c.fail(rulesTok, 1, "root_token_required", "rules", "create", "--name", "Sure", "--expression", "true", "--confirming", "true")

	// archive, unarchive (sensitive for a confirming rule), delete.
	c.json(adminToken, &got, "rules", "archive", plain.ID)
	if !got.Archived {
		t.Fatalf("archive: %+v", got)
	}
	if rc, out, _ := c.run(adminToken, "rules", "list", "--archived", "false"); rc != 0 || strings.Contains(out, "Streaming services") {
		t.Fatalf("archived hidden: %s", out)
	}
	c.fail(rulesTok, 1, "root_token_required", "rules", "unarchive", plain.ID)
	c.json(adminToken, &got, "rules", "unarchive", plain.ID)
	if got.Archived {
		t.Fatalf("unarchive: %+v", got)
	}
	c.fail(adminToken, 1, "conflict", "rules", "delete", second.ID, "--version", "9")
	if rc, out, _ := c.run(adminToken, "rules", "delete", second.ID); rc != 0 || !strings.Contains(out, "deleted") {
		t.Fatalf("delete: %s", out)
	}
	c.fail(adminToken, 1, "not_found", "rules", "get", second.ID)

	// Dry run: an expression, a stored rule, a compile error; read-only token refused.
	var ev struct {
		Matched bool    `json:"matched"`
		Error   *string `json:"error"`
	}
	c.json(adminToken, &ev, "rules", "evaluate", "--expression", "lowercase(tx.description) contains 'netflix'", "--tx-description", "NETFLIX.COM")
	if !ev.Matched || ev.Error != nil {
		t.Fatalf("evaluate: %+v", ev)
	}
	c.json(adminToken, &ev, "rules", "evaluate", "--rule", plain.ID, "--tx-description", "other")
	if ev.Matched {
		t.Fatalf("rule evaluate: %+v", ev)
	}
	if rc, out, _ := c.run(adminToken, "rules", "evaluate", "--expression", "true"); rc != 0 || !strings.Contains(out, "matched: true") || !strings.Contains(out, "dry run") {
		t.Fatalf("evaluate text: %s", out)
	}
	c.fail(adminToken, 1, "validation_failed", "rules", "evaluate", "--expression", "len(x)")
	c.fail(adminToken, 2, "exactly one of", "rules", "evaluate")
	c.fail(adminToken, 2, "exactly one of", "rules", "evaluate", "--expression", "true", "--rule", plain.ID)
	c.fail(roToken, 1, "forbidden", "rules", "list")
	c.fail(adminToken, 2, "unknown subcommand", "rules", "nope")
}
