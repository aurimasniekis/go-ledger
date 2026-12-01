package ledgerclient

import (
	"context"
	"net/http"
	"testing"
)

// TestAttentionAndReviewFilters checks GetAttention decodes null members as
// nil (not zero) and that the new list filters reach the query string.
func TestAttentionAndReviewFilters(t *testing.T) {
	var seen []string
	c := newTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		seen = append(seen, r.Method+" "+r.URL.RequestURI())
		if r.URL.Path == "/api/v1/attention" {
			_, _ = w.Write([]byte(`{"as_of":"2026-11-15","matches":{"suggested":3,"needs_review":1},"suggestions_pending":null,"alerts_open":null,
				"connections":null,"unmatched_outgoing":null,"overdue":[{"currency":"EUR","count":2,"amount":{"amount":"25.00","currency":"EUR"}}]}`))
			return
		}
		writeJSON(w, 200, map[string]any{"items": []any{}, "next_cursor": nil})
	})
	ctx := context.Background()
	a, err := c.GetAttention(ctx)
	if err != nil || a.Matches == nil || a.Matches.Suggested != 3 || a.Matches.NeedsReview != 1 {
		t.Fatalf("attention: %+v %v", a, err)
	}
	if a.SuggestionsPending != nil || a.AlertsOpen != nil || a.Connections != nil || a.UnmatchedOutgoing != nil {
		t.Errorf("members without a grant must be nil: %+v", a)
	}
	if a.Overdue == nil || len(*a.Overdue) != 1 || (*a.Overdue)[0].Amount.Amount != "25.00" {
		t.Errorf("overdue: %+v", a.Overdue)
	}
	yes := true
	if _, err := c.ListPaymentMatches(ctx, PaymentMatchFilter{NeedsReview: &yes}); err != nil {
		t.Fatal(err)
	}
	if _, err := c.ListBankTransactions(ctx, BankTransactionFilter{Direction: "out"}); err != nil {
		t.Fatal(err)
	}
	want := []string{"GET /api/v1/attention", "GET /api/v1/payment-matches?needs_review=true", "GET /api/v1/transactions?direction=out"}
	if len(seen) != len(want) {
		t.Fatalf("requests %v", seen)
	}
	for i := range want {
		if seen[i] != want[i] {
			t.Errorf("request %d: %s, want %s", i, seen[i], want[i])
		}
	}
}
