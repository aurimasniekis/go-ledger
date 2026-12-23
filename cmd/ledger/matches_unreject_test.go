package main

import (
	"context"
	"encoding/json"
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
)

// TestPaymentMatchUnrejectAPI: POST /payment-matches/{id}/unreject (decision
// D-REJECT-UNDO, ADR-0045 amendment) through the API. Only the person who
// rejected may take it back, by session here (tokens and MCP:
// TestMCPUnreject); the grant, a missing (428) or stale (409) version are
// checked first; the match is the suggestion it was and the occurrence's
// payment state never moved; a new match of the same pair closes the window;
// an unmatched confirmation stays final.
func TestPaymentMatchUnrejectAPI(t *testing.T) {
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
	with := func(h map[string]string, k, v string) map[string]string {
		out := map[string]string{k: v}
		for a, b := range h {
			out[a] = b
		}
		return out
	}
	decode := func(body []byte) provenanceJSON {
		t.Helper()
		var m provenanceJSON
		if err := json.Unmarshal(body, &m); err != nil {
			t.Fatalf("%v: %s", err, body)
		}
		return m
	}

	bank := importFakeBank(t, f)
	streamID := f.createCommitmentAt(t, earlier, `{"name":"Streaming","kind":"subscription","amount":{"amount":"13.49","currency":"EUR"},"schedule":{"version":1,"frequency":"monthly","interval":1,"day":5},"start_date":"2026-01-01"}`)
	oct := f.occurrences(t, "month=2026-10&commitment_id="+streamID, "alice").Items[0].ID
	ms := matchstore.New(f.db, store.NewAuditLog(f.db), func() time.Time { return f.now }, nil)
	why := "description similarity 80/100 (a hint only)"
	txID := bank.tx(t, "STREAMING SERVICE").ID
	sug, err := ms.Create(ctx, audit.System, matches.New{TransactionID: txID, OccurrenceID: oct, Amount: moneypkg.MustParse("12.99", "EUR"),
		Origin: matches.OriginAutoRule, State: matches.StateSuggested, Reason: &why})
	if err != nil {
		t.Fatal(err)
	}
	before := f.getOccurrence(t, oct).Payment
	base := "/api/v1/payment-matches/" + sug.Match.ID

	// Rejected in a session.
	rec := f.do("POST", base+"/reject", `{"version":1,"reason":"not this one"}`, alice)
	if rec.Code != 200 {
		t.Fatalf("reject: %d %s", rec.Code, rec.Body.String())
	}
	if r := decode(rec.Body.Bytes()); r.State != "rejected" || r.DecidedBy == nil || via(r.DecidedBy.Via) != "session" {
		t.Fatalf("rejected: %s", rec.Body.String())
	}

	// Refusals: no grant, another person, no version, a stale version.
	if rec := f.do("POST", base+"/unreject", `{"version":2}`, reader); rec.Code != 403 || !strings.Contains(rec.Body.String(), `"code":"forbidden"`) {
		t.Errorf("read-only: %d %s", rec.Code, rec.Body.String())
	}
	if rec := f.do("POST", base+"/unreject", `{"version":2}`, other); rec.Code != 403 || !strings.Contains(rec.Body.String(), `"code":"match_undo_not_decider"`) {
		t.Errorf("another administrator: %d %s", rec.Code, rec.Body.String())
	}
	if rec := f.do("POST", base+"/unreject", "", alice); rec.Code != 428 {
		t.Errorf("no version: %d %s", rec.Code, rec.Body.String())
	}
	if rec := f.do("POST", base+"/unreject", "", with(alice, "If-Match", `"1"`)); rec.Code != 409 || !strings.Contains(rec.Body.String(), `"code":"version_conflict"`) ||
		!strings.Contains(rec.Body.String(), `"current_version":2`) {
		t.Errorf("stale version: %d %s", rec.Code, rec.Body.String())
	}

	// The person who rejected may, with If-Match: the suggestion is back.
	rec = f.do("POST", base+"/unreject", `{"reason":"wrong one"}`, with(alice, "If-Match", `"2"`))
	if rec.Code != 200 || rec.Header().Get("ETag") != `"3"` {
		t.Fatalf("unreject: %d %s", rec.Code, rec.Body.String())
	}
	u := decode(rec.Body.Bytes())
	last := u.History[len(u.History)-1]
	if u.State != "suggested" || u.DecidedBy != nil || u.Reason == nil || *u.Reason != why || last.Action != "unrejected" || via(last.By.Via) != "session" || last.By.Kind != "user" ||
		last.Reason == nil || *last.Reason != "wrong one" {
		t.Fatalf("unrejected: %s", rec.Body.String())
	}
	if p := f.getOccurrence(t, oct).Payment; p.Status != before.Status || p.Outstanding.Amount != before.Outstanding.Amount || p.EvidenceCount != before.EvidenceCount {
		t.Errorf("payment state moved: before %+v after %+v", before, p)
	}
	recs, err := store.NewAuditLog(f.db).List(ctx, audit.Filter{Actions: []audit.Action{audit.PaymentMatchUnrejected}, Limit: 10})
	if err != nil || len(recs) != 1 || recs[0].Details["via"] != "session" || recs[0].Details["from"] != "rejected" || recs[0].Actor.Kind != audit.ActorUser {
		t.Errorf("audit: %+v %v", recs, err)
	}
	// Only a rejected match: the suggestion now is not.
	if rec := f.do("POST", base+"/unreject", `{"version":3}`, alice); rec.Code != 409 || !strings.Contains(rec.Body.String(), `"code":"invalid_match_state"`) {
		t.Errorf("unreject of a suggestion: %d %s", rec.Code, rec.Body.String())
	}

	// Rejected again, then the same pair matched by hand: the window closes
	// and the rejection is final.
	if rec := f.do("POST", base+"/reject", `{"version":3}`, alice); rec.Code != 200 {
		t.Fatalf("reject again: %d %s", rec.Code, rec.Body.String())
	}
	rec = f.do("POST", "/api/v1/payment-matches", `{"transaction_id":"`+string(txID)+`","occurrence_id":"`+oct+`","amount":{"amount":"12.99","currency":"EUR"}}`, alice)
	if rec.Code != 201 {
		t.Fatalf("match the pair by hand: %d %s", rec.Code, rec.Body.String())
	}
	own := decode(rec.Body.Bytes())
	if rec := f.do("POST", base+"/unreject", `{"version":4}`, alice); rec.Code != 409 || !strings.Contains(rec.Body.String(), `"code":"match_undo_window_closed"`) {
		t.Errorf("after a new match of the pair: %d %s", rec.Code, rec.Body.String())
	}

	// An unmatched confirmation is also rejected, but final.
	if rec := f.do("POST", "/api/v1/payment-matches/"+own.ID+"/unmatch", `{"version":1}`, alice); rec.Code != 200 {
		t.Fatalf("unmatch: %d %s", rec.Code, rec.Body.String())
	}
	if rec := f.do("POST", "/api/v1/payment-matches/"+own.ID+"/unreject", `{"version":2}`, alice); rec.Code != 409 || !strings.Contains(rec.Body.String(), `"code":"invalid_match_state"`) {
		t.Errorf("unreject of an unmatched confirmation: %d %s", rec.Code, rec.Body.String())
	}
}
