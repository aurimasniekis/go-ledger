package main

import (
	"strings"
	"testing"
)

func TestCLISpendingBudgetsAndContracts(t *testing.T) {
	c := newCLIFixture(t)
	type object struct {
		ID      string `json:"id"`
		Version int64  `json:"version"`
		Kind    string `json:"kind"`
	}
	var cat, budget object
	c.json(adminToken, &cat, "categories", "create", "--name", "Groceries")
	c.json(adminToken, &budget, "budgets", "create", "--category", cat.ID, "--amount", "400.00", "--currency", "EUR")
	c.fail(adminToken, 2, "either --amount", "budgets", "set", budget.ID)
	c.json(adminToken, &budget, "budgets", "set", budget.ID, "--amount", "380.00", "--currency", "EUR")
	if budget.Version != 2 {
		t.Fatalf("budget after set: %+v", budget)
	}
	if rc, out, errb := c.run(adminToken, "budgets", "list"); rc != 0 || !strings.Contains(out, "category Groceries") || !strings.Contains(out, "380.00 EUR") {
		t.Fatalf("list: %d %s %s", rc, out, errb)
	}
	if rc, out, errb := c.run(adminToken, "spending", "show"); rc != 0 || !strings.Contains(out, "grouped by") {
		t.Fatalf("spending: %d %s %s", rc, out, errb)
	}
	if rc, out, errb := c.run(adminToken, "proposals", "list"); rc != 0 || !strings.Contains(out, "(none)") {
		t.Fatalf("proposals: %d %s %s", rc, out, errb)
	}
	c.fail(adminToken, 2, "--commitment is required", "proposals", "accept", budget.ID)

	var lease object
	c.json(adminToken, &lease, "commitments", "create", "--name", "Lease", "--kind", "debt_repayment", "--amount", "100.00",
		"--currency", "EUR", "--frequency", "monthly", "--day", "5", "--start-date", "2026-01-05", "--end-date", "2027-12-05")
	var k object
	c.json(adminToken, &k, "contracts", "set", lease.ID, "--kind", "lease", "--currency", "EUR", "--deposit", "500.00")
	c.json(adminToken, &k, "contracts", "set", lease.ID, "--kind", "loan")
	if k.Kind != "loan" || k.Version != 2 {
		t.Fatalf("contract after replacing: %+v", k)
	}
	if rc, out, errb := c.run(adminToken, "contracts", "get", lease.ID); rc != 0 || !strings.Contains(out, "calculated total") {
		t.Fatalf("get: %d %s %s", rc, out, errb)
	}
	if rc, out, errb := c.run(adminToken, "recurring-costs", "show"); rc != 0 || !strings.Contains(out, "Lease") {
		t.Fatalf("recurring: %d %s %s", rc, out, errb)
	}
	for _, args := range [][]string{{"contracts", "delete", lease.ID}, {"budgets", "delete", budget.ID}} {
		if rc, out, errb := c.run(adminToken, args...); rc != 0 {
			t.Fatalf("%v: %d %s %s", args, rc, out, errb)
		}
	}
}
