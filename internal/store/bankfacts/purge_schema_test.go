package bankfacts

import (
	"context"
	"database/sql"
	"path/filepath"
	"testing"

	"github.com/aurimasniekis/go-ledger/internal/store"
)

// TestPurgeCoversEveryReferenceToBankFacts: every table with a foreign key to
// a bank table is listed in purgeReferences with what the purge does to it,
// and the list names no table that has gone. A migration that adds a
// reference must decide whether its rows are derived (deleted by the purge)
// or user data (snapshotted or removed), and say so in ADR-0082 terms.
func TestPurgeCoversEveryReferenceToBankFacts(t *testing.T) {
	ctx := context.Background()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "ledger.db"), store.Options{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	found := map[string]bool{}
	err = db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT DISTINCT m.name FROM sqlite_master m, pragma_foreign_key_list(m.name) f WHERE m.type = 'table' AND f."table" IN ('bank_connections', 'bank_accounts', 'bank_transactions')`)
		if err != nil {
			return err
		}
		defer func() { _ = rows.Close() }()
		for rows.Next() {
			var name string
			if err := rows.Scan(&name); err != nil {
				return err
			}
			found[name] = true
		}
		return rows.Err()
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(found) == 0 {
		t.Fatal("no references found: the query is wrong")
	}
	for name := range found {
		if _, ok := purgeReferences[name]; !ok {
			t.Errorf("table %s refers to bank facts but the purge does not say what happens to it (purgeReferences)", name)
		}
	}
	for name := range purgeReferences {
		if !found[name] {
			t.Errorf("purgeReferences lists %s, which no longer refers to bank facts", name)
		}
	}
}
