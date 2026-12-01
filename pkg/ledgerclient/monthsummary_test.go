package ledgerclient

import (
	"context"
	"net/http"
	"slices"
	"testing"
)

// TestMonthSummaryRequestShape checks GetMonthSummary's path and query and
// that the ADR-0096 members decode.
func TestMonthSummaryRequestShape(t *testing.T) {
	var seen []string
	c := newTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		seen = append(seen, r.Method+" "+r.URL.RequestURI())
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"month":"2026-11","as_of":"2026-11-21","items":[{"id":"o1","commitment_kind":"service","paid":{"date":"2026-10-02","kind":"bank_transaction","evidence_id":"m1","by_override":false},
"evidence":[{"kind":"bank_transaction","id":"m1","amount":{"amount":"800.00","currency":"EUR"},"date":"2026-10-02","counted":true,
"bank":{"source":"bank","transaction_id":"t1","booking_date":"2026-10-02","description":null,"bank_text_redacted":true,"purged_at":null}}]}],
"carried_in":[],"totals":[{"currency":"EUR","upcoming":{"amount":"7.50","currency":"EUR"},"upcoming_count":1}],"filter":null}`))
	})
	ctx := context.Background()
	s, err := c.GetMonthSummary(ctx, MonthSummaryOptions{})
	if err != nil {
		t.Fatal(err)
	}
	it := s.Items[0]
	if s.Month != "2026-11" || it.CommitmentKind == nil || *it.CommitmentKind != "service" || it.Paid == nil || it.Paid.Kind != EvidenceBankTransaction ||
		len(it.Evidence) != 1 || it.Evidence[0].Bank == nil || !it.Evidence[0].Bank.BankTextRedacted || it.Evidence[0].Bank.Description != nil ||
		s.Totals[0].Upcoming.Amount != "7.50" || s.Totals[0].UpcomingCount != 1 {
		t.Fatalf("decoded: %+v", s)
	}
	if _, err := c.GetMonthSummary(ctx, MonthSummaryOptions{Month: "2026-10", CategoryIDs: []string{"c1"}, LabelIDs: []string{"l1"}}); err != nil {
		t.Fatal(err)
	}
	want := []string{"GET /api/v1/occurrences/summary", "GET /api/v1/occurrences/summary?category_id=c1&label_id=l1&month=2026-10"}
	if !slices.Equal(seen, want) {
		t.Errorf("requests:\n%q\nwant\n%q", seen, want)
	}
}
