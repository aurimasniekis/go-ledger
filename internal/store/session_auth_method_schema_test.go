package store

import (
	"context"
	"database/sql"
	"testing"
)

func init() {
	// Migration 0035 records how each session last authenticated: an existing
	// session last authenticated the way it started (ADR-0066 point 19a).
	fixtureChecks["0034_integration_secrets.sql"] = func(t *testing.T, db *DB) {
		err := db.ReadTx(context.Background(), func(ctx context.Context, tx *sql.Tx) error {
			rows, err := tx.QueryContext(ctx, "SELECT id, method, authenticated_method FROM sessions ORDER BY id")
			if err != nil {
				return err
			}
			defer func() { _ = rows.Close() }()
			want := map[string]string{"01JZ0000000000000000000100": "password", "01JZ0000000000000000000101": "oidc"}
			n := 0
			for rows.Next() {
				var id, method, last string
				if err := rows.Scan(&id, &method, &last); err != nil {
					return err
				}
				n++
				if last != method || want[id] != last {
					t.Errorf("session %s started with %s and last authenticated with %s, want %s", id, method, last, want[id])
				}
			}
			if n != len(want) {
				t.Errorf("%d sessions after the upgrade, want the %d of the fixture", n, len(want))
			}
			return rows.Err()
		})
		if err != nil {
			t.Fatal(err)
		}
	}
}
