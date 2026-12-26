package main

import (
	"context"
	"database/sql"
	"fmt"
	"net/http"
	"strconv"
	"sync"
	"testing"
	"time"
)

func ifMatchVersion(v int) []string { return []string{"If-Match", strconv.Quote(strconv.Itoa(v))} }

// TestRemovedRecordsKeepTheirVersions drives the records that can be removed
// and made again under the same key (ADR-0011): a transfer mark, an account's
// purpose choice, a purpose's counting setting and a merchant review. A record
// made again continues from the removed one's version, so a write holding the
// old version changes nothing, and removed_version undoes only the last
// removal. The purge of a bank connection takes the remembered versions along.
func TestRemovedRecordsKeepTheirVersions(t *testing.T) {
	f := newAPIFixture(t)
	f.now = time.Date(2026, 11, 21, 12, 0, 0, 0, time.UTC)
	b := importFakeBank(t, f)
	admin := bankCall{t: t, f: f, hdr: f.signIn(t, "alice")}
	rent := b.tx(t, "RENT 2026-10")
	acc := "/api/v1/bank-accounts/" + string(rent.AccountID) + "/purpose"
	mark := "/api/v1/transactions/" + string(rent.ID) + "/transfer-mark"
	review := "/api/v1/transactions/" + string(rent.ID) + "/merchant/review"
	counting := "/api/v1/bank-account-purposes/savings"
	want := func(step string, status int, version any, method, path, body string, extra ...string) map[string]any {
		t.Helper()
		code, out, _ := admin.do(method, path, body, extra...)
		if code != status {
			t.Fatalf("%s: %d %v", step, code, out)
		}
		if version != nil {
			got := out["version"]
			if got == nil {
				got = out["purpose_version"]
			}
			if fmt.Sprint(got) != fmt.Sprint(version) {
				t.Fatalf("%s: version %v, want %v (%v)", step, got, version, out)
			}
		}
		return out
	}

	// The transfer mark: an old Undo of the first mark leaves the second.
	const own = `{"mark":"own_transfer"}`
	want("mark", 200, 1, "PUT", mark, own)
	want("undo", 204, nil, "DELETE", mark, "", ifMatchVersion(1)...)
	want("mark again", 200, 2, "PUT", mark, own)
	want("old undo", 409, nil, "DELETE", mark, "", ifMatchVersion(1)...)
	want("still marked", 200, 2, "GET", mark, "")
	// removed_version undoes only the last removal.
	want("remove", 204, nil, "DELETE", mark, "", ifMatchVersion(2)...)
	old := want("undo of an older removal", 409, nil, "PUT", mark+"?removed_version=1", own)
	if old["code"] != "version_conflict" || old["reconciliation"] != nil || old["message"] != "the transfer mark was set or removed again since this removal, so it was not restored" {
		t.Errorf("superseded: %v", old)
	}
	want("nothing was made", 404, nil, "GET", mark, "")
	want("with a version too", 400, nil, "PUT", mark+"?removed_version=2", `{"mark":"own_transfer","version":2}`)
	for _, q := range []string{"", "0", "x", "02", "2&removed_version=2"} {
		want("bad "+q, 400, nil, "PUT", mark+"?removed_version="+q, own)
	}
	want("undo of the last removal", 200, 3, "PUT", mark+"?removed_version=2", own)
	again := want("the same undo again", 409, nil, "PUT", mark+"?removed_version=2", own)
	if rec, _ := again["reconciliation"].(map[string]any); rec == nil || fmt.Sprint(rec["current_version"]) != "3" {
		t.Errorf("superseded with a mark: %v", again)
	}
	want("never removed", 409, nil, "PUT", "/api/v1/transactions/"+string(b.tx(t, "STREAMING SERVICE").ID)+"/transfer-mark?removed_version=1", own)

	// Two creates at once: one wins, on the next version.
	want("remove for the race", 204, nil, "DELETE", mark, "", ifMatchVersion(3)...)
	var wg sync.WaitGroup
	codes := make([]int, 4)
	for i := range codes {
		wg.Add(1)
		go func() {
			defer wg.Done()
			codes[i], _, _ = admin.do("PUT", mark, own)
		}()
	}
	wg.Wait()
	won := 0
	for _, c := range codes {
		if c == http.StatusOK {
			won++
		}
	}
	if won != 1 {
		t.Errorf("concurrent creates: %v", codes)
	}
	want("after the race", 200, 4, "GET", mark, "")
	// "version": null names no version: the same undo as without it.
	want("remove for a null version", 204, nil, "DELETE", mark, "", ifMatchVersion(4)...)
	want("undo with version null", 200, 5, "PUT", mark+"?removed_version=4", `{"mark":"own_transfer","version":null}`)

	// The account's purpose, with "back to the bank default".
	want("choose", 200, 1, "PUT", acc, `{"purpose":"savings"}`)
	want("default", 200, nil, "DELETE", acc, "", ifMatchVersion(1)...)
	want("choose again", 200, 2, "PUT", acc, `{"purpose":"emergency_fund"}`)
	want("old undo of the first choice", 409, nil, "DELETE", acc, "", ifMatchVersion(1)...)
	want("default again", 200, nil, "DELETE", acc, "", ifMatchVersion(2)...)
	want("undo of the older reset", 409, nil, "PUT", acc+"?removed_version=1", `{"purpose":"savings"}`)
	want("undo of the last reset", 200, 3, "PUT", acc+"?removed_version=2", `{"purpose":"emergency_fund"}`)
	want("again", 409, nil, "PUT", acc+"?removed_version=2", `{"purpose":"emergency_fund"}`)
	want("choose for a null version", 200, 4, "PUT", acc, `{"purpose":"savings"}`, ifMatchVersion(3)...)
	want("default for a null version", 200, nil, "DELETE", acc, "", ifMatchVersion(4)...)
	want("undo with version null", 200, 5, "PUT", acc+"?removed_version=4", `{"purpose":"savings","version":null}`)

	// The counting setting and the merchant review.
	want("count", 200, 1, "PUT", counting, `{"counts_toward_balance":true}`)
	want("reset", 200, nil, "DELETE", counting, "", ifMatchVersion(1)...)
	want("count again", 200, 2, "PUT", counting, `{"counts_toward_balance":true}`)
	want("old undo", 409, nil, "PUT", counting, `{"counts_toward_balance":false}`, ifMatchVersion(1)...)
	const reviewed = `{"decision":"corrected","name":"Landlord"}`
	want("review", 200, nil, "PUT", review, reviewed)
	want("clear", 200, nil, "DELETE", review, "")
	want("review again", 200, nil, "PUT", review, reviewed)
	if n := f.countRows(t, "SELECT version FROM merchant_reviews WHERE transaction_id = ?", string(rent.ID)); n != 2 {
		t.Errorf("merchant review made again: version %d, want 2", n)
	}

	// The purge removes the mark, the choice and the review: nothing is left
	// for their keys. The counting setting stays, and so does its version.
	if n := f.countRows(t, "SELECT count(*) FROM removed_versions"); n != 4 {
		t.Fatalf("remembered versions before the purge: %d, want 4", n)
	}
	disconnectFake(t, b)
	id := string(b.conn.ID)
	if code, out, errOut := purgeRun(t, f, "connection", "--confirm", id, id); code != 0 {
		t.Fatalf("purge: %d %s %s", code, out, errOut)
	}
	if n := f.countRows(t, "SELECT count(*) FROM removed_versions WHERE kind <> 'purpose_counting'"); n != 0 {
		t.Errorf("%d remembered versions outlived their transaction or account", n)
	}
	if n := f.countRows(t, "SELECT count(*) FROM removed_versions WHERE kind = 'purpose_counting'"); n != 1 {
		t.Errorf("counting setting: %d remembered versions, want 1", n)
	}
}

// TestRemovedVersionsThroughMCP removes each record with its MCP tool: the
// version continues as it does after a removal through the API.
func TestRemovedVersionsThroughMCP(t *testing.T) {
	f := newMCPFixture(t, mcpOpts{})
	b := importFakeBankInto(t, f.db)
	secret, _ := f.token(t, f.admin, "connections:read", "connections:write", "settings:read", "settings:write", "merchants:read", "merchants:write")
	cs := f.connect(t, secret)
	rent := b.tx(t, "RENT 2026-10")
	ok := func(tool string, args map[string]any) {
		t.Helper()
		if res := call(t, cs, tool, args); res.IsError {
			t.Fatalf("%s: %s", tool, resultText(res))
		}
	}
	tx, acc := string(rent.ID), string(rent.AccountID)
	for _, step := range []struct {
		set, clear         string
		setArgs, clearArgs map[string]any
		query              string
		args               []any
	}{
		{"set_transaction_transfer_mark", "clear_transaction_transfer_mark",
			map[string]any{"id": tx, "mark": "own_transfer"}, map[string]any{"id": tx, "version": 1},
			"SELECT version FROM transaction_transfer_marks WHERE transaction_id = ?", []any{tx}},
		{"set_bank_account_purpose", "reset_bank_account_purpose",
			map[string]any{"id": acc, "purpose": "savings"}, map[string]any{"id": acc, "version": 1},
			"SELECT version FROM bank_account_purposes WHERE account_id = ?", []any{acc}},
		{"set_bank_account_purpose_counting", "reset_bank_account_purpose_counting",
			map[string]any{"purpose": "savings", "counts_toward_balance": true}, map[string]any{"purpose": "savings", "version": 1},
			"SELECT version FROM account_purpose_settings WHERE purpose = ?", []any{"savings"}},
		{"set_transaction_merchant_decision", "clear_transaction_merchant_decision",
			map[string]any{"id": tx, "decision": "corrected", "name": "Landlord"}, map[string]any{"id": tx},
			"SELECT version FROM merchant_reviews WHERE transaction_id = ?", []any{tx}},
	} {
		ok(step.set, step.setArgs)
		ok(step.clear, step.clearArgs)
		ok(step.set, step.setArgs)
		var v int
		if err := f.db.ReadTx(t.Context(), func(ctx context.Context, q *sql.Tx) error {
			return q.QueryRowContext(ctx, step.query, step.args...).Scan(&v)
		}); err != nil || v != 2 {
			t.Errorf("%s after %s: version %d %v, want 2", step.set, step.clear, v, err)
		}
	}
}
