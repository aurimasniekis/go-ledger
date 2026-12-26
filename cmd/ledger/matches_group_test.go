package main

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/authz"
	"github.com/aurimasniekis/go-ledger/internal/domain/matches"
	moneypkg "github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/users"
	"github.com/aurimasniekis/go-ledger/internal/store"
	matchstore "github.com/aurimasniekis/go-ledger/internal/store/matches"
	"github.com/aurimasniekis/go-ledger/pkg/ledgerclient"
)

// TestPaymentMatchGroupAPI: reject-group and unreject-group (decision
// D-REJECT-UNDO, ADR-0045 second amendment) and the undo each caller is told:
// it follows the person, their token's grants and the window; undo_matches is
// the body that takes the group back; the refusals name the match and change
// nothing.
func TestPaymentMatchGroupAPI(t *testing.T) {
	f := newAPIFixture(t)
	f.now = time.Date(2026, 11, 21, 12, 0, 0, 0, time.UTC)
	ctx := context.Background()
	erin, err := f.users.Create(ctx, audit.System, users.New{Username: "erin", Role: authz.RoleAdministrator})
	if err != nil {
		t.Fatal(err)
	}
	alice := map[string]string{"X-Test-User": f.ids["alice"]}
	other := map[string]string{"X-Test-User": erin.ID}
	reader := map[string]string{"X-Test-User": f.ids["bob"]}
	token := func(grants string) map[string]string {
		return map[string]string{"X-Test-User": f.ids["alice"], "X-Test-Token-Grants": grants}
	}

	bank := importFakeBank(t, f)
	streamID := f.createCommitmentAt(t, earlier, `{"name":"Streaming","kind":"subscription","amount":{"amount":"13.49","currency":"EUR"},"schedule":{"version":1,"frequency":"monthly","interval":1,"day":5},"start_date":"2026-01-01"}`)
	oct := f.occurrences(t, "month=2026-10&commitment_id="+streamID, "alice").Items[0].ID
	ms := matchstore.New(f.db, store.NewAuditLog(f.db), func() time.Time { return f.now }, nil)
	var ids []string
	for desc, amount := range map[string]string{"STREAMING SERVICE": "12.99", "COFFEE KIOSK": "3.50"} {
		ch, err := ms.Create(ctx, audit.System, matches.New{TransactionID: bank.tx(t, desc).ID, OccurrenceID: oct, Amount: moneypkg.MustParse(amount, "EUR"),
			Origin: matches.OriginAutoRule, State: matches.StateSuggested})
		if err != nil {
			t.Fatal(err)
		}
		ids = append(ids, ch.Match.ID)
	}

	const path = "/api/v1/payment-matches"
	body := func(v0, v1 int) string {
		return fmt.Sprintf(`{"matches":[{"id":%q,"version":%d},{"id":%q,"version":%d}]}`, ids[0], v0, ids[1], v1)
	}
	refused := func(what, action, body string, h map[string]string, status int, want ...string) {
		t.Helper()
		rec := f.do("POST", path+"/"+action, body, h)
		if rec.Code != status {
			t.Errorf("%s: %d %s", what, rec.Code, rec.Body.String())
		}
		for _, w := range want {
			if !strings.Contains(rec.Body.String(), w) {
				t.Errorf("%s: %s, want %s", what, rec.Body.String(), w)
			}
		}
	}
	group := func(action, body string, h map[string]string) ledgerclient.PaymentMatchGroup {
		t.Helper()
		rec := f.do("POST", path+"/"+action, body, h)
		if rec.Code != 200 {
			t.Fatalf("%s: %d %s", action, rec.Code, rec.Body.String())
		}
		var g ledgerclient.PaymentMatchGroup
		if err := json.Unmarshal(rec.Body.Bytes(), &g); err != nil {
			t.Fatal(err)
		}
		return g
	}
	// undos checks what the list and the single read tell the caller.
	undos := func(what string, h map[string]string, want string) {
		t.Helper()
		rec := f.do("GET", path, "", h)
		var page ledgerclient.Page[ledgerclient.PaymentMatch]
		if err := json.Unmarshal(rec.Body.Bytes(), &page); err != nil || len(page.Items) != 2 {
			t.Fatalf("%s: %d %s", what, rec.Code, rec.Body.String())
		}
		for _, m := range page.Items {
			var one ledgerclient.PaymentMatch
			if err := json.Unmarshal(f.do("GET", path+"/"+m.ID, "", h).Body.Bytes(), &one); err != nil {
				t.Fatal(err)
			}
			n := 0
			if want == ledgerclient.UndoUnrejectGroup {
				n = 2
			}
			if m.Undo != want || one.Undo != want || len(m.UndoMatches) != n || len(one.UndoMatches) != n {
				t.Errorf("%s: list says %s %v, get says %s %v, want %s", what, m.Undo, m.UndoMatches, one.Undo, one.UndoMatches, want)
			}
		}
	}

	refused("read-only", "reject-group", body(1, 1), reader, 403, `"code":"forbidden"`)
	refused("no version", "reject-group", fmt.Sprintf(`{"matches":[{"id":%q,"version":1},{"id":%q}]}`, ids[0], ids[1]), alice, 428, `"code":"precondition_required"`, "matches[1].version")
	refused("stale version", "reject-group", body(1, 2), alice, 409, `"code":"version_conflict"`, `"field":"matches[1]"`, `"current_version":1`, ids[1])
	refused("one match", "reject-group", fmt.Sprintf(`{"matches":[{"id":%q,"version":1}]}`, ids[0]), alice, 400, "2 to 20")
	refused("no matches", "reject-group", `{}`, alice, 400, "matches is required")
	refused("unknown member", "reject-group", fmt.Sprintf(`{"matches":[{"id":%q,"version":1,"state":"x"}]}`, ids[0]), alice, 400, `"code":"validation_failed"`)
	refused("unknown match", "reject-group", fmt.Sprintf(`{"matches":[{"id":%q,"version":1},{"id":%q,"version":1}]}`, ids[0], fakeID), alice, 400, "matches[1].id")
	undos("while suggested", alice, "none")

	rej := group("reject-group", body(1, 1), alice)
	if rej.OccurrenceID != oct || len(rej.Matches) != 2 || rej.Matches[0].ID != ids[0] || rej.Matches[0].State != "rejected" || rej.Matches[1].State != "rejected" ||
		rej.Matches[0].Undo != ledgerclient.UndoUnrejectGroup || rej.Matches[0].OccurrenceVersion == nil || *rej.Matches[0].OccurrenceVersion != rej.OccurrenceVersion {
		t.Fatalf("rejected: %+v", rej)
	}
	undos("the person", alice, "unreject_group")
	undos("their token that may write", token("commitments:write"), "unreject_group")
	undos("their token that may only read", token("commitments:read"), "none")
	undos("another administrator", other, "none")
	undos("a reader", reader, "none")

	refused("one of the group alone", ids[0]+"/unreject", `{"version":2}`, alice, 409, `"code":"match_group_mismatch"`,
		"POST "+path+"/unreject-group with this match's undo_matches")
	// A category no transaction carries answers the list from its early return.
	var unused struct{ ID string }
	if rec := f.do("POST", "/api/v1/categories", `{"name":"Unused"}`, alice); rec.Code != 201 || json.Unmarshal(rec.Body.Bytes(), &unused) != nil {
		t.Fatalf("category: %d %s", rec.Code, rec.Body.String())
	}
	for _, p := range []string{path, path + "/counts", path + "/" + ids[0], path + "?category_id=" + unused.ID} {
		if rec := f.do("GET", p, "", alice); rec.Code != 200 || rec.Header().Get("Cache-Control") != "no-store" {
			t.Errorf("GET %s: %d, Cache-Control %q", p, rec.Code, rec.Header().Get("Cache-Control"))
		}
	}
	refused("another administrator", "unreject-group", body(2, 2), other, 403, `"code":"match_undo_not_decider"`)
	refused("read-only undo", "unreject-group", body(2, 2), reader, 403, `"code":"forbidden"`)

	// undo_matches, from either match, is the request that takes it back.
	raw, err := json.Marshal(ledgerclient.MatchGroupDecision{Matches: rej.Matches[1].UndoMatches})
	if err != nil {
		t.Fatal(err)
	}
	back := group("unreject-group", string(raw), alice)
	if back.OccurrenceVersion != rej.OccurrenceVersion+1 || back.Matches[0].State != "suggested" || back.Matches[1].State != "suggested" {
		t.Fatalf("taken back: %+v", back)
	}
	undos("after the undo", alice, "none")
	refused("the undo again", "unreject-group", string(raw), alice, 409, `"code":"version_conflict"`)
	for _, a := range []audit.Action{audit.PaymentMatchRejected, audit.PaymentMatchUnrejected} {
		recs, err := store.NewAuditLog(f.db).List(ctx, audit.Filter{Actions: []audit.Action{a}, Limit: 10})
		if err != nil || len(recs) != 2 || recs[0].TargetID == recs[1].TargetID {
			t.Errorf("%s audit entries: %+v %v", a, recs, err)
		}
	}

	// A confirmation reports unconfirm; a change of the occurrence by somebody
	// else closes the window of a group for the person who rejected it.
	if rec := f.do("POST", path+"/"+ids[0]+"/confirm", `{"version":3,"allow_overpayment":true}`, alice); rec.Code != 200 || !strings.Contains(rec.Body.String(), `"undo":"unconfirm","undo_matches":null`) {
		t.Fatalf("confirm: %d %s", rec.Code, rec.Body.String())
	}
	if rec := f.do("POST", path+"/"+ids[0]+"/unconfirm", `{"version":4}`, alice); rec.Code != 200 {
		t.Fatalf("unconfirm: %d %s", rec.Code, rec.Body.String())
	}
	group("reject-group", body(5, 3), alice)
	if rec := f.do("POST", "/api/v1/occurrences/"+oct+"/manual-payments", `{"amount":{"amount":"1.00","currency":"EUR"},"paid_on":"2026-10-05"}`, other); rec.Code != 201 {
		t.Fatalf("manual payment: %d %s", rec.Code, rec.Body.String())
	}
	undos("after the occurrence changed", alice, "none")
	refused("after the occurrence changed", "unreject-group", body(6, 4), alice, 409, `"code":"match_undo_window_closed"`, `"field":"matches[0]"`)
}

// TestMCPMatchGroup: the group tools map to the group routes; the changes are
// recorded as made through MCP, and undo reflects the token's grants.
func TestMCPMatchGroup(t *testing.T) {
	f := newMCPFixture(t, mcpOpts{})
	importFakeBankInto(t, f.db)
	secret, _ := f.token(t, f.admin, "commitments:write")
	c := f.connect(t, secret)
	readSecret, _ := f.token(t, f.admin, "commitments:read")
	rc := f.connect(t, readSecret)
	args := map[string]any{}
	if err := json.Unmarshal([]byte(`{"name":"Coffee","kind":"subscription","amount":{"amount":"3.50","currency":"EUR"},"schedule":{"version":1,"frequency":"monthly","interval":1,"day":7},"start_date":"2026-01-01"}`), &args); err != nil {
		t.Fatal(err)
	}
	if r := call(t, c, "create_commitment", args); r.IsError {
		t.Fatal(resultText(r))
	}
	// Two equal payments near the due date: ambiguous, so both are suggested.
	if r := call(t, c, "run_payment_matching", nil); r.IsError {
		t.Fatal(resultText(r))
	}
	type page struct{ Items []ledgerclient.PaymentMatch }
	queue := decodeJSONText[page](t, call(t, c, "list_payment_matches", map[string]any{"state": []string{"suggested"}}))
	if len(queue.Items) != 2 || queue.Items[0].OccurrenceID != queue.Items[1].OccurrenceID {
		t.Fatalf("queue: %+v", queue)
	}
	refs := []map[string]any{{"id": queue.Items[0].ID, "version": queue.Items[0].Version}, {"id": queue.Items[1].ID, "version": queue.Items[1].Version}}
	if r := call(t, rc, "reject_payment_match_group", map[string]any{"matches": refs}); !r.IsError {
		t.Error("a read-only token rejected a group")
	}
	rej := decodeJSONText[ledgerclient.PaymentMatchGroup](t, call(t, c, "reject_payment_match_group", map[string]any{"matches": refs, "reason": "neither"}))
	if len(rej.Matches) != 2 || rej.Matches[0].Undo != "unreject_group" || len(rej.Matches[0].UndoMatches) != 2 {
		t.Fatalf("rejected: %+v", rej)
	}
	for _, m := range decodeJSONText[page](t, call(t, rc, "list_payment_matches", map[string]any{"state": []string{"rejected"}})).Items {
		if m.Undo != "none" || m.UndoMatches != nil {
			t.Errorf("undo told to a read-only token: %s %v", m.Undo, m.UndoMatches)
		}
	}
	back := decodeJSONText[ledgerclient.PaymentMatchGroup](t, call(t, c, "unreject_payment_match_group", map[string]any{"matches": rej.Matches[0].UndoMatches}))
	for _, m := range back.Matches {
		if m.State != "suggested" || via(m.History[len(m.History)-1].By.Via) != "mcp" {
			t.Errorf("taken back over MCP: %+v", m)
		}
	}
}
