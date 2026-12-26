// Package demo_test guards the demo tooling in this folder, which is not part
// of the released program.
package demo_test

import (
	"context"
	"database/sql"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"github.com/aurimasniekis/go-ledger/internal/store"
)

// A new table must be listed in tables.json as kept or left out, so that
// build.mjs never drops sign-in data or carries old data over unnoticed.
func TestEveryTableIsKeptOrLeftOut(t *testing.T) {
	data, err := os.ReadFile("tables.json")
	if err != nil {
		t.Fatal(err)
	}
	var lists struct{ Kept, LeftOut []string }
	if err := json.Unmarshal(data, &lists); err != nil {
		t.Fatal(err)
	}
	listed := slices.Concat(lists.Kept, lists.LeftOut)
	slices.Sort(listed)
	if n := len(slices.Compact(slices.Clone(listed))); n != len(listed) {
		t.Fatalf("tables.json lists a table twice")
	}

	ctx := context.Background()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "ledger.db"), store.Options{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	var have []string
	err = db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name")
		if err != nil {
			return err
		}
		defer func() { _ = rows.Close() }()
		for rows.Next() {
			var name string
			if err := rows.Scan(&name); err != nil {
				return err
			}
			have = append(have, name)
		}
		return rows.Err()
	})
	if err != nil {
		t.Fatal(err)
	}

	for _, name := range have {
		if !slices.Contains(listed, name) {
			t.Errorf("table %s is in neither list of tables.json: decide whether the demo database keeps it", name)
		}
	}
	for _, name := range listed {
		if !slices.Contains(have, name) {
			t.Errorf("tables.json lists %s, which the database does not have", name)
		}
	}
}
