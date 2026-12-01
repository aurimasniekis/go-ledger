package store

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"testing"
)

func init() {
	// Migration 0043 (decision D-REJECT-UNDO) rebuilds the match history
	// table to accept 'unrejected' and lets a rejected match go back to
	// suggested: every history row is kept in its rowid order, a rejected
	// match may become a suggestion again with its decision cleared, and
	// reversed stays final.
	fixtureChecks["0042_repair_untyped_account_purpose.sql"] = func(t *testing.T, db *DB) {
		ctx := context.Background()
		err := db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
			rows, err := tx.QueryContext(ctx, "SELECT id, action FROM payment_match_events ORDER BY rowid")
			if err != nil {
				return err
			}
			defer func() { _ = rows.Close() }()
			var got []string
			for rows.Next() {
				var id, a string
				if err := rows.Scan(&id, &a); err != nil {
					return err
				}
				got = append(got, id[len(id)-3:]+":"+a)
			}
			if want := "171:confirmed,174:suggested,173:corrected,176:suggested,177:rejected"; strings.Join(got, ",") != want {
				t.Errorf("history in rowid order = %v, want %s", got, want)
			}
			if n := queryInt(t, tx, "SELECT count(*) FROM payment_match_events WHERE actor_via IS NOT NULL AND occurrence_version IS NOT NULL"); n != 2 {
				t.Errorf("%d history entries kept their provenance and occurrence version, want 2", n)
			}
			return rows.Err()
		})
		if err != nil {
			t.Fatal(err)
		}
		// An unmatched confirmation is stored as rejected, but its newest
		// history entry is the unmatch: the database refuses to revive it.
		// Rolled back, so the checks below start from the fixture.
		errRollback := errors.New("rollback")
		err = db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
			for _, q := range []string{
				"UPDATE payment_matches SET state = 'rejected' WHERE id = '01JZ0000000000000000000170'",
				"INSERT INTO payment_match_events (id, match_id, action, state, amount, currency, actor_kind, actor_user, reason, at, actor_via, occurrence_version)" +
					" VALUES ('01JZ0000000000000000000180', '01JZ0000000000000000000170', 'unmatched', 'rejected', '12.50', 'EUR', 'user', '01JZ0000000000000000000030', NULL, '2026-01-27T06:00:00.000000000Z', 'session', 2)",
			} {
				if _, err := tx.ExecContext(ctx, q); err != nil {
					t.Fatalf("%s: %v", q, err)
				}
			}
			_, err := tx.ExecContext(ctx, "UPDATE payment_matches SET state = 'suggested', decided_by_kind = NULL, decided_by_user = NULL, decided_by_via = NULL, decided_at = NULL WHERE id = '01JZ0000000000000000000170'")
			if err == nil || !strings.Contains(err.Error(), "payment match state change not allowed") {
				t.Errorf("unmatched -> suggested: %v, want it refused", err)
			}
			return errRollback
		})
		if !errors.Is(err, errRollback) {
			t.Fatal(err)
		}
		err = db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
			for _, q := range []string{
				// A suggestion carries no decision.
				"UPDATE payment_matches SET state = 'suggested' WHERE id = '01JZ0000000000000000000175'",
				// The history is still append-only.
				"UPDATE payment_match_events SET reason = 'x' WHERE id = '01JZ0000000000000000000177'",
				// An unknown action is still refused.
				"INSERT INTO payment_match_events (id, match_id, action, state, amount, currency, actor_kind, actor_user, reason, at, actor_via, occurrence_version)" +
					" VALUES ('01JZ0000000000000000000178', '01JZ0000000000000000000175', 'restored', 'suggested', '12.30', 'EUR', 'user', '01JZ0000000000000000000030', NULL, '2026-01-26T06:00:00.000000000Z', 'session', 2)",
			} {
				if _, err := tx.ExecContext(ctx, q); err == nil {
					t.Errorf("%s succeeded, want it refused", q)
				}
			}
			// Un-rejecting with the decision cleared is allowed, and the
			// history takes the new action.
			if _, err := tx.ExecContext(ctx, "UPDATE payment_matches SET state = 'suggested', decided_by_kind = NULL, decided_by_user = NULL, decided_by_via = NULL, decided_at = NULL WHERE id = '01JZ0000000000000000000175'"); err != nil {
				t.Errorf("rejected -> suggested with the decision cleared: %v", err)
			}
			if _, err := tx.ExecContext(ctx, "INSERT INTO payment_match_events (id, match_id, action, state, amount, currency, actor_kind, actor_user, reason, at, actor_via, occurrence_version)"+
				" VALUES ('01JZ0000000000000000000179', '01JZ0000000000000000000175', 'unrejected', 'suggested', '12.30', 'EUR', 'user', '01JZ0000000000000000000030', NULL, '2026-01-26T06:00:00.000000000Z', 'session', 2)"); err != nil {
				t.Errorf("an unrejected history entry: %v", err)
			}
			// Reversed stays final.
			if _, err := tx.ExecContext(ctx, "UPDATE payment_matches SET state = 'reversed' WHERE id = '01JZ0000000000000000000170'"); err != nil {
				t.Fatalf("confirmed -> reversed: %v", err)
			}
			if _, err := tx.ExecContext(ctx, "UPDATE payment_matches SET state = 'suggested', decided_by_kind = NULL, decided_by_user = NULL, decided_by_via = NULL, decided_at = NULL WHERE id = '01JZ0000000000000000000170'"); err == nil {
				t.Error("reversed -> suggested succeeded, want it refused")
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
	}
}
