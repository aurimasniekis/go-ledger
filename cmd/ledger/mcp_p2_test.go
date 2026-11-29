package main

import (
	"strings"
	"testing"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
)

// TestMCPCommitmentEditPaymentRecordsAndMerchantReads covers the P-MCP2 tools over real MCP and a real API:
// changing a commitment with its version (stale version refused, the change audited), reading the manual
// payments of an occurrence, the manual status override and its undo, and the merchant reads and their grant.
func TestMCPCommitmentEditPaymentRecordsAndMerchantReads(t *testing.T) {
	f := newMCPFixture(t, mcpOpts{})
	secret, _ := f.token(t, f.admin, "commitments:write")
	c := f.connect(t, secret)

	cm := decodeJSONText[struct {
		ID      string
		Version int64
	}](t, call(t, c, "create_commitment", newCommitmentArgs("Edit me")))

	// update_commitment: a merge patch with the version.
	upd := decodeJSONText[struct {
		Notes   *string
		Version int64
	}](t, call(t, c, "update_commitment", map[string]any{"id": cm.ID, "version": cm.Version, "notes": "changed through MCP"}))
	if upd.Notes == nil || *upd.Notes != "changed through MCP" || upd.Version <= cm.Version {
		t.Errorf("update_commitment: notes %v version %d", upd.Notes, upd.Version)
	}
	stale := call(t, c, "update_commitment", map[string]any{"id": cm.ID, "version": cm.Version, "notes": "again"})
	if !stale.IsError || !strings.Contains(resultText(stale), "version_conflict") {
		t.Errorf("a stale version must be a version_conflict: %q", resultText(stale))
	}
	bad := call(t, c, "update_commitment", map[string]any{"id": cm.ID, "version": upd.Version, "name": nil})
	if !bad.IsError {
		t.Errorf("clearing the name must be refused: %q", resultText(bad))
	}
	var changed int
	for _, e := range f.auditEntries(t, audit.Action("mcp.tool_called")) {
		if e.Details["tool"] == "update_commitment" {
			changed++
		}
	}
	if changed == 0 {
		t.Error("update_commitment left no mcp.tool_called audit entry")
	}

	// Manual payments and the status override of the occurrence of the new commitment.
	occ := decodeJSONText[struct{ Items []struct{ ID string } }](t, call(t, c, "list_occurrences", map[string]any{"month": "2026-11"}))
	if len(occ.Items) == 0 {
		t.Fatal("no occurrence generated")
	}
	oid := occ.Items[0].ID
	pay := decodeJSONText[struct {
		ID      string
		Version int64
	}](t, call(t, c, "record_manual_payment", map[string]any{"id": oid, "amount": map[string]any{"amount": "5.00", "currency": "EUR"}, "paid_on": "2026-11-02"}))
	list := decodeJSONText[struct{ Items []struct{ ID string } }](t, call(t, c, "list_manual_payments", map[string]any{"id": oid}))
	if len(list.Items) != 1 || list.Items[0].ID != pay.ID {
		t.Errorf("list_manual_payments: %+v", list)
	}
	if got := decodeJSONText[struct{ ID string }](t, call(t, c, "get_manual_payment", map[string]any{"id": oid, "payment_id": pay.ID})); got.ID != pay.ID {
		t.Errorf("get_manual_payment: %+v", got)
	}

	o := decodeJSONText[struct{ Version int64 }](t, call(t, c, "get_occurrence", map[string]any{"id": oid}))
	set := call(t, c, "set_occurrence_status_override", map[string]any{"id": oid, "version": o.Version, "status": "unpaid", "reason": "creditor says not received"})
	if set.IsError {
		t.Fatalf("set_occurrence_status_override: %s", resultText(set))
	}
	after := decodeJSONText[struct{ Version int64 }](t, set)
	if r := call(t, c, "set_occurrence_status_override", map[string]any{"id": oid, "version": o.Version, "status": "paid", "reason": "x"}); !r.IsError || !strings.Contains(resultText(r), "version_conflict") {
		t.Errorf("a stale occurrence version must be a version_conflict: %q", resultText(r))
	}
	if r := call(t, c, "undo_occurrence_status_override", map[string]any{"id": oid, "version": after.Version}); r.IsError {
		t.Errorf("undo_occurrence_status_override: %s", resultText(r))
	}

	// Merchant reads need the administrator-only merchants:read grant and name it when it is missing.
	denied := call(t, c, "list_merchants", nil)
	if !denied.IsError || !strings.Contains(resultText(denied), "merchants:read") {
		t.Errorf("list_merchants without the grant: %q", resultText(denied))
	}
	ms, _ := f.token(t, f.admin, "merchants:read")
	mc := f.connect(t, ms)
	if r := call(t, mc, "list_merchants", nil); r.IsError {
		t.Errorf("list_merchants: %s", resultText(r))
	}
	if r := call(t, mc, "list_merchant_sources", nil); r.IsError {
		t.Errorf("list_merchant_sources: %s", resultText(r))
	}
	if r := call(t, mc, "get_merchant", map[string]any{"id": fakeID}); !r.IsError || !strings.Contains(resultText(r), "not_found") {
		t.Errorf("get_merchant of nothing: %q", resultText(r))
	}
}
