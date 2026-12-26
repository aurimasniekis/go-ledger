package main

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
)

// TestMCPMerchantWrites is the P-MCP3 journey over real MCP and a real API: the grant gate, the merchant
// record lifecycle with versions, aliases, a merge, the person's decision about a bank transaction's
// merchant and its withdrawal, each audited, and the destructive annotation of merge and delete.
func TestMCPMerchantWrites(t *testing.T) {
	f := newMCPFixture(t, mcpOpts{})
	b := importFakeBankInto(t, f.db)
	tx := string(b.tx(t, "COFFEE KIOSK").ID)

	// Without merchants:write every merchant change names the missing grant.
	rs, _ := f.token(t, f.admin, "merchants:read")
	rc := f.connect(t, rs)
	denied := call(t, rc, "create_merchant", map[string]any{"display_name": "X"})
	if !strings.Contains(resultText(denied), "merchants:write") {
		t.Errorf("the refusal must name merchants:write: %q", resultText(denied))
	}

	secret, _ := f.token(t, f.admin, "merchants:write", "merchants:read")
	c := f.connect(t, secret)

	type rec struct {
		ID          string
		DisplayName string `json:"display_name"`
		Version     int64
		Archived    bool
		MergedInto  *string `json:"merged_into"`
		Aliases     []struct{ ID, Name string }
	}
	keep := decodeJSONText[rec](t, call(t, c, "create_merchant", map[string]any{"display_name": "Corner Kiosk", "aliases": []string{"KIOSK 12"}}))
	if keep.ID == "" || len(keep.Aliases) != 2 {
		t.Fatalf("create_merchant: %+v", keep)
	}
	gone := decodeJSONText[rec](t, call(t, c, "create_merchant", map[string]any{"display_name": "Kiosk Duplicate"}))

	ren := decodeJSONText[rec](t, call(t, c, "update_merchant", map[string]any{"id": keep.ID, "version": keep.Version, "display_name": "Corner Kiosk Ltd"}))
	if ren.DisplayName != "Corner Kiosk Ltd" || ren.Version <= keep.Version {
		t.Errorf("update_merchant: %+v", ren)
	}
	if r := call(t, c, "update_merchant", map[string]any{"id": keep.ID, "version": keep.Version, "display_name": "Stale"}); !r.IsError || !strings.Contains(resultText(r), "version_conflict") {
		t.Errorf("a stale version must be a version_conflict: %q", resultText(r))
	}

	al := decodeJSONText[rec](t, call(t, c, "add_merchant_alias", map[string]any{"id": keep.ID, "name": "KIOSK TWELVE"}))
	if len(al.Aliases) != 4 {
		t.Fatalf("add_merchant_alias: %+v", al)
	}
	if r := call(t, c, "add_merchant_alias", map[string]any{"id": gone.ID, "name": "kiosk twelve"}); !r.IsError || !strings.Contains(resultText(r), "merchant_alias_taken") {
		t.Errorf("an alias another merchant has must be refused: %q", resultText(r))
	}
	var aliasID string
	for _, a := range al.Aliases {
		if a.Name == "KIOSK TWELVE" {
			aliasID = a.ID
		}
	}
	if r := call(t, c, "remove_merchant_alias", map[string]any{"id": keep.ID, "alias_id": aliasID}); r.IsError {
		t.Errorf("remove_merchant_alias: %s", resultText(r))
	}

	ar := decodeJSONText[rec](t, call(t, c, "archive_merchant", map[string]any{"id": gone.ID, "version": gone.Version}))
	if !ar.Archived {
		t.Errorf("archive_merchant: %+v", ar)
	}
	un := decodeJSONText[rec](t, call(t, c, "unarchive_merchant", map[string]any{"id": gone.ID, "version": ar.Version}))
	if un.Archived {
		t.Errorf("unarchive_merchant: %+v", un)
	}

	// The person's decision names the duplicate, so the merge below has a decision to move.
	dec := call(t, c, "set_transaction_merchant_decision", map[string]any{"id": tx, "decision": "corrected", "merchant_id": gone.ID})
	if dec.IsError || !strings.Contains(resultText(dec), "corrected") {
		t.Fatalf("set_transaction_merchant_decision: %s", resultText(dec))
	}
	if r := call(t, c, "set_transaction_merchant_decision", map[string]any{"id": tx, "decision": "maybe"}); !r.IsError {
		t.Errorf("an unknown decision must be refused: %q", resultText(r))
	}
	if r := call(t, c, "get_transaction_merchant", map[string]any{"id": tx}); r.IsError || !strings.Contains(resultText(r), "Kiosk Duplicate") {
		t.Errorf("get_transaction_merchant before the merge: %s", resultText(r))
	}

	// Merge: stale version refused, then the duplicate goes into the kept record.
	if r := call(t, c, "merge_merchants", map[string]any{"id": keep.ID, "version": keep.Version, "merchant_id": gone.ID}); !r.IsError || !strings.Contains(resultText(r), "version_conflict") {
		t.Errorf("a stale version on merge must be a version_conflict: %q", resultText(r))
	}
	// The current version, so only the self check can refuse it.
	cur := decodeJSONText[rec](t, call(t, c, "get_merchant", map[string]any{"id": keep.ID}))
	if r := call(t, c, "merge_merchants", map[string]any{"id": keep.ID, "version": cur.Version, "merchant_id": keep.ID}); !r.IsError || !strings.Contains(resultText(r), "validation_failed") || !strings.Contains(resultText(r), "into itself") {
		t.Errorf("merging a merchant into itself must be refused as validation_failed: %q", resultText(r))
	}
	dup := decodeJSONText[rec](t, call(t, c, "get_merchant", map[string]any{"id": gone.ID}))
	if r := call(t, c, "merge_merchants", map[string]any{"id": keep.ID, "version": cur.Version, "merchant_id": gone.ID, "merchant_version": dup.Version + 1}); !r.IsError || !strings.Contains(resultText(r), "version_conflict") {
		t.Errorf("a changed merchant to absorb must be a version_conflict: %q", resultText(r))
	} else if raw, _ := json.Marshal(r.StructuredContent); !strings.Contains(string(raw), `"field":"merchant_version"`) || !strings.Contains(string(raw), `"display_name":"Kiosk Duplicate"`) {
		t.Errorf("the conflict must name merchant_version and show that record: %s", raw)
	}
	if r := call(t, c, "merge_merchants", map[string]any{"id": keep.ID, "version": cur.Version, "merchant_id": gone.ID, "merchant_version": dup.Version}); r.IsError {
		t.Fatalf("merge_merchants: %s", resultText(r))
	}
	if g := decodeJSONText[rec](t, call(t, c, "get_merchant", map[string]any{"id": gone.ID})); g.MergedInto == nil || *g.MergedInto != keep.ID {
		t.Errorf("the merged record must point at the kept one: %+v", g)
	}
	// The merge moved the decision: it now names the kept record, and it is still the person's.
	moved := decodeJSONText[struct {
		MerchantID     *string `json:"merchant_id"`
		Name           *string `json:"name"`
		IdentitySource *string `json:"identity_source"`
	}](t, call(t, c, "get_transaction_merchant", map[string]any{"id": tx}))
	if moved.MerchantID == nil || *moved.MerchantID != keep.ID || moved.IdentitySource == nil || *moved.IdentitySource != "user" || moved.Name == nil || *moved.Name != "Corner Kiosk Ltd" {
		t.Errorf("the decision must move to the kept merchant with identity_source user: %+v", moved)
	}
	if r := call(t, c, "clear_transaction_merchant_decision", map[string]any{"id": tx}); r.IsError {
		t.Errorf("clear_transaction_merchant_decision: %s", resultText(r))
	}
	if r := call(t, c, "clear_transaction_merchant_decision", map[string]any{"id": tx}); !r.IsError || !strings.Contains(resultText(r), "not_found") {
		t.Errorf("nothing left to clear: %q", resultText(r))
	}

	// Delete: an unused record goes; the audit log has each change once.
	extra := decodeJSONText[rec](t, call(t, c, "create_merchant", map[string]any{"display_name": "Delete me"}))
	if r := call(t, c, "delete_merchant", map[string]any{"id": extra.ID, "version": extra.Version}); r.IsError {
		t.Errorf("delete_merchant: %s", resultText(r))
	}
	if r := call(t, c, "get_merchant", map[string]any{"id": extra.ID}); !r.IsError || !strings.Contains(resultText(r), "not_found") {
		t.Errorf("a deleted merchant must be gone: %q", resultText(r))
	}
	for action, want := range map[audit.Action]int{
		audit.MerchantCreated: 3, audit.MerchantUpdated: 1, audit.MerchantAliasAdded: 1, audit.MerchantAliasRemoved: 1,
		audit.MerchantArchived: 1, audit.MerchantUnarchived: 1, audit.MerchantMerged: 1, audit.MerchantDeleted: 1,
		audit.MerchantCorrected: 1, audit.MerchantReviewCleared: 1,
	} {
		if n := len(f.auditEntries(t, action)); n != want {
			t.Errorf("%s audit entries = %d, want %d", action, n, want)
		}
	}

}
