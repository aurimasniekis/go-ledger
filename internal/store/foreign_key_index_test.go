package store

import (
	"context"
	"database/sql"
	"path/filepath"
	"strings"
	"testing"
)

// unindexedReferences are the foreign key columns no index serves, and why
// none is needed. SQLite searches such a column by reading its whole table,
// once for every parent row that is deleted.
var unindexedReferences = map[string]string{
	// A connection has a handful of accounts and a commitment is deleted one
	// at a time, so each costs one read of the table per deletion.
	"bucket_members.account_id":                     "one read per deleted account",
	"bucket_members.commitment_id":                  "one read per deleted commitment",
	"category_assignments.account_id":               "one read per deleted account",
	"category_assignments.commitment_id":            "one read per deleted commitment",
	"label_assignments.account_id":                  "one read per deleted account",
	"label_assignments.commitment_id":               "one read per deleted commitment",
	"deferral_plan_events.adjustment_id":            "adjustments are never deleted",
	"manual_payment_replacements.manual_payment_id": "manual payments are never deleted, only marked so",
	// Purging a bank deletes its derived suggestions and their events, and
	// each event reads this table. A row is written only when a person's
	// manual payment gives way to a match, so it stays small.
	"manual_payment_replacements.replaced_event_id": "the table holds only manual payments a match replaced",
	"manual_payment_replacements.restored_event_id": "the table holds only manual payments a match replaced",
	"occurrence_status_overrides.previous_id":       "one row per status a person set by hand",
}

// TestForeignKeysAreIndexed fails when a migration adds a reference that has
// neither an index nor a reason to have none. A large deletion through such a
// column takes time that grows with the square of its size.
func TestForeignKeysAreIndexed(t *testing.T) {
	db := openTest(t, filepath.Join(t.TempDir(), "ledger.db"), Options{})
	// An index serves a column it starts with: a whole one, or one that
	// leaves out only the rows where the column is null.
	const references = `
		SELECT m.name, f."from", EXISTS (
			SELECT 1 FROM pragma_index_list(m.name) AS i
			JOIN pragma_index_info(i.name) AS c ON c.seqno = 0 AND c.name = f."from"
			WHERE NOT i.partial
			   OR (SELECT sql FROM sqlite_schema WHERE type = 'index' AND name = i.name) LIKE '% WHERE ' || f."from" || ' IS NOT NULL')
		FROM sqlite_schema AS m JOIN pragma_foreign_key_list(m.name) AS f
		WHERE m.type = 'table' ORDER BY m.name, f."from"`
	unindexed := map[string]bool{}
	err := db.ReadTx(context.Background(), func(ctx context.Context, tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, references)
		if err != nil {
			return err
		}
		defer func() { _ = rows.Close() }()
		for rows.Next() {
			var table, column string
			var indexed bool
			if err := rows.Scan(&table, &column, &indexed); err != nil {
				return err
			}
			if !indexed {
				unindexed[table+"."+column] = true
			}
		}
		return rows.Err()
	})
	if err != nil {
		t.Fatal(err)
	}
	for name := range unindexed {
		if strings.TrimSpace(unindexedReferences[name]) == "" {
			t.Errorf("foreign key %s has no index: add one in a migration, or say in unindexedReferences why it needs none", name)
		}
	}
	for name := range unindexedReferences {
		if !unindexed[name] {
			t.Errorf("unindexedReferences lists %s, which is indexed or no foreign key", name)
		}
	}
}
