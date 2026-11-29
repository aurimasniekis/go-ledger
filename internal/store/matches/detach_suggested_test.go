package matches_test

import (
	"strings"
	"testing"
)

// The purge closes suggestions before detaching, so a detached match is never
// a suggestion: the trigger refuses the detach of a suggested match even in
// raw SQL (ADR-0082).
func TestDetachOfASuggestedMatchIsRefused(t *testing.T) {
	f := newFixture(t)
	m, _ := f.suggestion()
	err := f.exec("UPDATE payment_matches SET transaction_id = NULL, evidence_purged_at = '2026-11-02T09:00:00.000000000Z', evidence_amount = '12.99', evidence_currency = 'EUR', evidence_booking_date = '2026-10-05', evidence_provider = 'example', evidence_counted = 1 WHERE id = ?", m.ID)
	if err == nil || !strings.Contains(err.Error(), "cannot change what it links") {
		t.Fatalf("detaching a suggested match: %v", err)
	}
	if n := f.count("SELECT count(*) FROM payment_matches WHERE id = ? AND transaction_id IS NOT NULL AND state = 'suggested'", m.ID); n != 1 {
		t.Fatalf("the suggested match changed: %d", n)
	}
}
