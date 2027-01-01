package store

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"testing"
)

func init() {
	// Migration 0055 (ADR-0128) lets a person confirm a pending payment. Every
	// stored match keeps its state and history and waits for nothing, and the
	// database refuses what the store refuses: automation on a pending payment,
	// and a match moved anywhere but to the row its payment was booked as.
	fixtureChecks["0054_split_salary.sql"] = func(t *testing.T, db *DB) {
		const (
			hold    = "01JZ0000000000000000000172" // a suggestion on a pending transaction
			paid    = "01JZ0000000000000000000170" // confirmed on a booked one
			pending = "01JZ0000000000000000000611"
			booked  = "01JZ0000000000000000000612"
			person  = "01JZ0000000000000000000030"
		)
		ctx := context.Background()
		decide := func(id, kind, user, bank string) string {
			return "UPDATE payment_matches SET state = 'confirmed', decided_by_kind = '" + kind + "', decided_by_user = " + user + ", decided_at = '2027-01-03T00:00:00.000000000Z', bank_state = " + bank + " WHERE id = '" + id + "'"
		}
		errRollback := errors.New("rollback")
		err := db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
			for q, want := range map[string]int{
				"SELECT count(*) FROM payment_matches": 3,
				"SELECT count(*) FROM payment_matches WHERE bank_state IS NOT NULL OR evidence_pending IS NOT NULL OR booked_since IS NOT NULL OR pending_since IS NOT NULL OR pending_on IS NOT NULL": 0,
				"SELECT count(*) FROM bank_transactions WHERE reported_since IS NOT NULL":                                                                                                              0,
				"SELECT count(*) FROM payment_matches WHERE id = '" + paid + "' AND state = 'confirmed' AND amount = '12.50' AND version = 1":                                                          1,
				"SELECT count(*) FROM payment_match_events":   1 + 2 + 2,
				"SELECT count(*) FROM expected_income_splits": 1,
			} {
				if n := queryInt(t, tx, q); n != want {
					t.Errorf("%s = %d after the migration, want %d", q, n, want)
				}
			}
			var order string
			if err := tx.QueryRowContext(ctx, "SELECT group_concat(substr(id, 24) || ':' || action, ',') FROM (SELECT id, action FROM payment_match_events ORDER BY rowid)").Scan(&order); err != nil {
				return err
			}
			if want := "171:confirmed,174:suggested,173:corrected,176:suggested,177:rejected"; order != want {
				t.Errorf("history in rowid order = %s, want %s", order, want)
			}
			refuse := func(name, q, want string) {
				t.Helper()
				if _, err := tx.ExecContext(ctx, q); err == nil || !strings.Contains(err.Error(), want) {
					t.Errorf("%s: %v, want it refused (%s)", name, err, want)
				}
			}
			allow := func(name, q string) {
				t.Helper()
				if _, err := tx.ExecContext(ctx, q); err != nil {
					t.Errorf("%s: %v, want it allowed", name, err)
				}
			}
			const onlyPerson, fixed = "when a person confirms it", "cannot change what it links"
			refuse("the system confirms a pending payment", decide(hold, "system", "NULL", "'pending'"), onlyPerson)
			refuse("a pending confirmation that is not recorded as one", decide(hold, "user", "'"+person+"'", "NULL"), onlyPerson)
			refuse("a suggestion that waits for the bank", "UPDATE payment_matches SET bank_state = 'pending' WHERE id = '"+hold+"'", "CHECK constraint failed")
			allow("a person confirms a pending payment", decide(hold, "user", "'"+person+"'", "'pending'"))
			allow("a payment that came back after the occurrence was paid", "UPDATE payment_matches SET bank_state = 'already_paid' WHERE id = '"+hold+"'")
			refuse("when it was pending without when it was booked", "UPDATE payment_matches SET pending_since = '2027-01-03T00:00:00.000000000Z', pending_on = '2027-01-02' WHERE id = '"+hold+"'", "CHECK constraint failed")
			refuse("a date without since when", "UPDATE payment_matches SET booked_since = '2027-01-03T00:00:00.000000000Z', pending_on = '2027-01-02' WHERE id = '"+hold+"'", "CHECK constraint failed")
			allow("since when it is booked and was pending", "UPDATE payment_matches SET booked_since = '2027-01-03T00:00:00.000000000Z', pending_since = '2027-01-01T00:00:00.000000000Z', pending_on = '2027-01-02' WHERE id = '"+hold+"'")
			refuse("a move to a row the payment was not booked as", "UPDATE payment_matches SET transaction_id = '"+booked+"' WHERE id = '"+hold+"'", fixed)
			refuse("a move of an ordinary match", "UPDATE payment_matches SET transaction_id = '"+booked+"' WHERE id = '"+paid+"'", fixed)
			allow("the bank books the held payment as another row", "UPDATE bank_transactions SET superseded_by = '"+booked+"', no_longer_reported_at = '2027-01-03T00:00:00.000000000Z' WHERE id = '01JZ0000000000000000000014'")
			allow("a move to the booked row", "UPDATE payment_matches SET transaction_id = '"+booked+"', bank_state = NULL WHERE id = '"+hold+"'")
			refuse("a second move", "UPDATE payment_matches SET transaction_id = '"+pending+"' WHERE id = '"+hold+"'", fixed)
			for i, a := range []string{"booked", "booking_changed", "dropped", "returned"} {
				allow("history action "+a, "INSERT INTO payment_match_events (id, match_id, action, state, amount, currency, actor_kind, at, actor_via, occurrence_version)"+
					" VALUES ('01JZ00000000000000000006"+string(rune('2'+i))+"0', '"+hold+"', '"+a+"', 'confirmed', '12.00', 'EUR', 'system', '2027-01-03T00:00:00.000000000Z', 'system', 2)")
			}
			return errRollback
		})
		if !errors.Is(err, errRollback) {
			t.Fatal(err)
		}
	}
}
