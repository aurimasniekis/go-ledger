package main

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/aurimasniekis/go-ledger/internal/domain/estimate"
	"github.com/aurimasniekis/go-ledger/internal/mcpserver"
)

const fakeOfferKey = "0123456789abcdef01234567-m1-15"

func createIncomeArgs() map[string]any {
	return map[string]any{
		"name": "Salary", "amount": map[string]any{"amount": "1000.00", "currency": "EUR"}, "amount_kind": "exact",
		"schedule": map[string]any{"kind": "day_of_month", "every": 1, "day": 25, "weekend": "same"}, "start_date": "2026-11-01",
	}
}

func calculateSplitArgs() map[string]any {
	return map[string]any{"amount": map[string]any{"amount": "2500.00", "currency": "EUR"},
		"parts": []any{map[string]any{"share": "percent", "percent": "40"}, map[string]any{"share": "rest"}}}
}

func createSplitArgs() map[string]any {
	month := func(day int) map[string]any {
		return map[string]any{"kind": "day_of_month", "every": 1, "day": day, "weekend": "same"}
	}
	return map[string]any{
		"name": "Parted salary", "amount": map[string]any{"amount": "2500.00", "currency": "EUR"}, "amount_kind": "exact", "start_date": "2026-11-01",
		"parts": []any{map[string]any{"share": "percent", "percent": "40", "schedule": month(14)}, map[string]any{"share": "rest", "schedule": month(28)}},
	}
}

// Expected income, the estimate and "paid from" through the MCP tools.
func TestMCPIncomeJourney(t *testing.T) {
	f := newMCPFixture(t, mcpOpts{})
	secret, _ := f.token(t, f.admin, "income:write", "commitments:write")
	cs := f.connect(t, secret)
	do := func(tool string, args map[string]any) map[string]any {
		t.Helper()
		res := call(t, cs, tool, args)
		if res.IsError {
			t.Fatalf("%s: %s", tool, resultText(res))
		}
		var out map[string]any
		if text := resultText(res); strings.HasPrefix(text, "{") {
			if err := json.Unmarshal([]byte(text), &out); err != nil {
				t.Fatalf("%s: %v: %s", tool, err, text)
			}
		}
		return out
	}
	id := do("create_expected_income", createIncomeArgs())["id"].(string)
	do("set_expected_income", map[string]any{"id": id, "version": 1, "amount": map[string]any{"amount": "1100.00", "currency": "EUR"}, "account_id": nil})
	if got := do("get_expected_income", map[string]any{"id": id}); got["version"] != 2.0 {
		t.Errorf("changed: %v", got)
	}
	days := do("list_expected_income_days", map[string]any{"from": "2026-11-01", "to": "2026-11-30", "income_id": id})["items"].([]any)
	if len(days) != 1 {
		t.Fatalf("days: %v", days)
	}
	on := map[string]any{"id": id, "scheduled_date": "2026-11-25"}
	day := do("set_expected_income_day_decision", map[string]any{"id": id, "scheduled_date": "2026-11-25", "decision": "skipped"})
	if day["state"] != "skipped" {
		t.Errorf("skipped: %v", day)
	}
	on["version"] = day["version"]
	if day = do("clear_expected_income_day_decision", on); day["state"] == "skipped" {
		t.Errorf("opened: %v", day)
	}

	rent := do("create_commitment", newCommitmentArgs("Rent"))["id"].(string)
	do("set_commitment_paid_from", map[string]any{"id": rent, "income_id": id, "pick": "after"})
	if got := do("get_commitment_paid_from", map[string]any{"id": rent}); got["income_id"] != id {
		t.Errorf("paid from: %v", got)
	}
	do("clear_commitment_paid_from", map[string]any{"id": rent})
	items := do("list_outlook_items", nil)["items"].([]any)
	occ := items[0].(map[string]any)["occurrence_id"].(string)
	do("set_occurrence_paid_from", map[string]any{"id": occ, "income_id": id, "scheduled_date": "2026-11-25"})
	do("clear_occurrence_paid_from", map[string]any{"id": occ})

	// The estimate carries the sentence in its description and in its answer,
	// and what is booked ahead, so that its sum adds up.
	tool, ok := mcpserver.ToolByName("get_estimate")
	if !ok || !strings.Contains(tool.Description, estimate.Notice) {
		t.Errorf("get_estimate: %q", tool.Description)
	}
	got := do("get_estimate", nil)
	if got["notice"] != estimate.Notice {
		t.Errorf("notice: %v", got["notice"])
	}
	for _, c := range got["currencies"].([]any) {
		for _, member := range []string{"booked_ahead_in", "booked_ahead_out"} {
			if _, ok := c.(map[string]any)[member]; !ok {
				t.Errorf("no %s: %v", member, c)
			}
		}
	}
	do("delete_expected_income", map[string]any{"id": id, "version": 2})

	if got := do("calculate_expected_income_split", calculateSplitArgs())["amounts"].([]any); got[1].(map[string]any)["amount"] != "1500.00" {
		t.Errorf("calculated: %v", got)
	}
	split := do("create_expected_income_split", createSplitArgs())
	of := split["id"].(string)
	part := split["parts"].([]any)[0].(map[string]any)["income_id"].(string)
	if res := call(t, cs, "delete_expected_income", map[string]any{"id": part, "version": 1}); !res.IsError {
		t.Error("a part was deleted alone")
	}
	changed := do("set_expected_income_split", map[string]any{"id": of, "version": 1, "amount": map[string]any{"amount": "3000.00", "currency": "EUR"}})
	if first := changed["parts"].([]any)[0].(map[string]any)["amount"].(map[string]any); first["amount"] != "1200.00" {
		t.Errorf("40 %% of the new whole: %v", first)
	}
	if got := do("get_expected_income_split", map[string]any{"id": of}); got["version"] != 2.0 {
		t.Errorf("split: %v", got)
	}
	if got := do("list_expected_income_splits", nil)["items"].([]any); len(got) != 1 {
		t.Errorf("splits: %v", got)
	}
	do("delete_expected_income_split", map[string]any{"id": of, "version": 2})
}
