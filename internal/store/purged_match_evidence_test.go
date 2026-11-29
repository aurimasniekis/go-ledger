package store

import (
	"context"
	"database/sql"
	"testing"
)

// checkPurgedEvidenceUpgrade is the fixture check of migration 0039.
func checkPurgedEvidenceUpgrade(t *testing.T, db *DB) {
	t.Helper()
	err := db.ReadTx(context.Background(), func(ctx context.Context, tx *sql.Tx) error {
		if n := queryInt(t, tx, "SELECT count(*) FROM payment_matches"); n != 2 {
			t.Errorf("%d payment matches after the migration, want the fixture's 2", n)
		}
		if n := queryInt(t, tx, "SELECT count(*) FROM payment_matches WHERE transaction_id IS NULL OR evidence_purged_at IS NOT NULL"+
			" OR evidence_amount IS NOT NULL OR evidence_currency IS NOT NULL OR evidence_booking_date IS NOT NULL OR evidence_provider IS NOT NULL OR evidence_counted IS NOT NULL"); n != 0 {
			t.Errorf("%d matches lost their transaction or gained a snapshot, want none", n)
		}
		for _, q := range []struct{ query, want string }{
			{"SELECT transaction_id || '/' || state || '/' || amount || '/' || version FROM payment_matches WHERE id = '01JZ0000000000000000000170'", "01JZ0000000000000000000013/confirmed/12.50/"},
			{"SELECT transaction_id || '/' || state || '/' || origin FROM payment_matches WHERE id = '01JZ0000000000000000000172'", "01JZ0000000000000000000014/suggested/"},
			{"SELECT rule_id FROM payment_match_rules WHERE match_id = '01JZ0000000000000000000172'", "01JZ0000000000000000000180"},
		} {
			var got string
			if err := tx.QueryRowContext(ctx, q.query).Scan(&got); err != nil {
				t.Errorf("%s: %v", q.query, err)
				continue
			}
			if len(got) < len(q.want) || got[:len(q.want)] != q.want {
				t.Errorf("%s = %q, want prefix %q", q.query, got, q.want)
			}
		}
		if n := queryInt(t, tx, "SELECT count(*) FROM payment_match_events WHERE match_id IN (SELECT id FROM payment_matches)"); n < 3 {
			t.Errorf("%d history entries of the fixture's matches, want at least 3", n)
		}
		// Every trigger on the table, and every trigger of another table that
		// names it, exists after the rebuild.
		for _, name := range []string{
			"payment_matches_identity_immutable", "payment_matches_transaction_detach_only", "payment_matches_purge_detaches_only",
			"payment_matches_evidence_purged_final", "payment_matches_insert_transaction", "payment_matches_currency_insert",
			"payment_matches_debit_only", "payment_matches_insert_state", "payment_matches_confirm_booked_insert",
			"payment_matches_confirm_booked_update", "payment_matches_currency_confirm", "payment_matches_history_kept",
			"payment_matches_not_on_cancelled", "payment_matches_tolerance_insert", "payment_matches_tolerance_update",
			"payment_matches_created_via_immutable", "payment_matches_transitions", "payment_matches_suggested_undecided",
			"commitment_occurrences_drop_open_suggestions", "payment_match_events_currency", "payment_match_events_history_kept",
			"manual_payment_replacements_target", "manual_payment_replacements_open_match",
		} {
			if n := queryInt(t, tx, "SELECT count(*) FROM sqlite_schema WHERE type = 'trigger' AND name = '"+name+"'"); n != 1 {
				t.Errorf("trigger %s missing after migration 0039", name)
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}
