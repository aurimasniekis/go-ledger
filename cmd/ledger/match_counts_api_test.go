package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/matches"
	moneypkg "github.com/aurimasniekis/go-ledger/internal/domain/money"
	matchstore "github.com/aurimasniekis/go-ledger/internal/store/matches"
)

type matchCountsDoc struct {
	ToReview  int `json:"to_review"`
	Confirmed int `json:"confirmed"`
	Closed    int `json:"closed"`
}

// TestPaymentMatchCountsAPI checks GET /payment-matches/counts (decision
// C-UI-S6-1): gated like GET /payment-matches, no parameters, every state
// counted, and a suggested match whose bank transaction is lost counted once
// in to_review. /attention's matches.to_review and the MCP tool agree.
func TestPaymentMatchCountsAPI(t *testing.T) {
	f := newMCPFixture(t, mcpOpts{})
	ctx := context.Background()
	secret, _ := f.token(t, f.admin, "commitments:read")
	counts := func() matchCountsDoc {
		t.Helper()
		status, raw := f.get(t, secret, "/payment-matches/counts")
		if status != http.StatusOK {
			t.Fatalf("counts: HTTP %d %s", status, raw)
		}
		var keys map[string]json.RawMessage
		if err := json.Unmarshal(raw, &keys); err != nil || len(keys) != 3 {
			t.Fatalf("counts body %s", raw)
		}
		var d matchCountsDoc
		_ = json.Unmarshal(raw, &d)
		return d
	}
	if got := counts(); got != (matchCountsDoc{}) {
		t.Errorf("empty instance: %+v", got)
	}

	// Gated like the list: commitments:read; bank or rate grants alone are 403.
	for grants, want := range map[string]int{
		"commitments:read":  http.StatusOK,
		"commitments:write": http.StatusOK,
		"connections:read":  http.StatusForbidden,
		"rates:read":        http.StatusForbidden,
	} {
		s, _ := f.token(t, f.admin, grants)
		if status, _ := f.get(t, s, "/payment-matches"); status != want {
			t.Errorf("list with %s: HTTP %d, want %d", grants, status, want)
		}
		if status, body := f.get(t, s, "/payment-matches/counts"); status != want {
			t.Errorf("counts with %s: HTTP %d, want %d: %s", grants, status, want, body)
		}
	}
	if status, _ := f.get(t, secret, "/payment-matches/counts?state=confirmed"); status != http.StatusBadRequest {
		t.Errorf("a query parameter: HTTP %d", status)
	}

	// One match per state, on occurrences of one commitment.
	bank := importFakeBankInto(t, f.db)
	writer, _ := f.token(t, f.admin, "commitments:write")
	args := newCommitmentArgs("Counts")
	args["start_date"] = "2026-06-01"
	args["amount"] = map[string]any{"amount": "1000.00", "currency": "EUR"}
	body, _ := json.Marshal(args)
	req, _ := http.NewRequest("POST", f.ts.URL+"/api/v1/commitments", strings.NewReader(string(body)))
	req.Header.Set("Authorization", "Bearer "+writer)
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil || resp.StatusCode != http.StatusCreated {
		t.Fatalf("create commitment: %v %v", resp, err)
	}
	_ = resp.Body.Close()
	occ := func(month string) string {
		t.Helper()
		status, raw := f.get(t, secret, "/occurrences?month="+month)
		var p struct{ Items []struct{ ID string } }
		if err := json.Unmarshal(raw, &p); status != http.StatusOK || err != nil || len(p.Items) != 1 {
			t.Fatalf("occurrences %s: HTTP %d %s", month, status, raw)
		}
		return p.Items[0].ID
	}
	ms := matchstore.New(f.db, f.al, time.Now, nil)
	person := audit.Actor{Kind: audit.ActorUser, UserID: f.admin.ID}
	add := func(tx banking.StoredTransaction, month string, state matches.State) matches.Match {
		t.Helper()
		origin, actor := matches.OriginModel, audit.System
		if state == matches.StateConfirmed {
			origin, actor = matches.OriginUser, person
		}
		ch, err := ms.Create(ctx, actor, matches.New{TransactionID: tx.ID, OccurrenceID: occ(month),
			Amount: moneypkg.MustParse("5.00", "EUR"), Origin: origin, State: state})
		if err != nil {
			t.Fatalf("%s match on %s: %v", state, month, err)
		}
		return ch.Match
	}
	rent, streaming, hotel := bank.tx(t, "RENT 2026-10"), bank.tx(t, "STREAMING SERVICE"), bank.tx(t, "HOTEL HOLD")
	add(rent, "2026-06", matches.StateSuggested)             // to review, and its transaction is lost below
	add(hotel, "2026-07", matches.StateSuggested)            // to review (pending: healthy)
	add(rent, "2026-08", matches.StateConfirmed)             // confirmed and to review (lost below)
	add(streaming, "2026-09", matches.StateConfirmed)        // confirmed, healthy
	rej := add(streaming, "2026-10", matches.StateSuggested) // closed: rejected
	if _, err := ms.Reject(ctx, audit.System, rej.ID, rej.Version, nil); err != nil {
		t.Fatal(err)
	}
	rev := add(streaming, "2026-11", matches.StateConfirmed) // closed: reversed
	if _, err := ms.Reverse(ctx, person, rev.ID, rev.Version, nil); err != nil {
		t.Fatal(err)
	}
	if err := f.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "UPDATE bank_transactions SET no_longer_reported_at = '2026-11-01T09:00:00.000000000Z' WHERE id = ?", string(rent.ID))
		return err
	}); err != nil {
		t.Fatal(err)
	}

	got := counts()
	if got != (matchCountsDoc{ToReview: 3, Confirmed: 2, Closed: 2}) {
		t.Errorf("counts %+v, want to_review 3, confirmed 2, closed 2", got)
	}
	// The list agrees with confirmed and closed.
	listed := func(q string) int {
		t.Helper()
		_, raw := f.get(t, secret, "/payment-matches?"+q)
		var p struct{ Items []json.RawMessage }
		_ = json.Unmarshal(raw, &p)
		return len(p.Items)
	}
	if n := listed("state=confirmed"); n != got.Confirmed {
		t.Errorf("state=confirmed lists %d, counts say %d", n, got.Confirmed)
	}
	if n := listed("state=rejected&state=reversed"); n != got.Closed {
		t.Errorf("rejected and reversed list %d, counts say %d", n, got.Closed)
	}

	// /attention: suggested 2 and needs_review 2 overlap in one match, so
	// their sum (4) double-counts; to_review is 3.
	status, raw := f.get(t, secret, "/attention")
	var a attentionDoc
	if err := json.Unmarshal(raw, &a); status != http.StatusOK || err != nil || a.Matches == nil {
		t.Fatalf("attention: HTTP %d %s", status, raw)
	}
	if a.Matches.Suggested != 2 || a.Matches.NeedsReview != 2 || a.Matches.ToReview != got.ToReview {
		t.Errorf("attention matches %+v, want suggested 2, needs_review 2, to_review %d", *a.Matches, got.ToReview)
	}

	// The MCP tool returns the same document.
	var viaMCP matchCountsDoc
	if err := json.Unmarshal([]byte(resultText(call(t, f.connect(t, secret), "get_payment_match_counts", nil))), &viaMCP); err != nil || viaMCP != got {
		t.Errorf("get_payment_match_counts: %+v %v, want %+v", viaMCP, err, got)
	}
}
