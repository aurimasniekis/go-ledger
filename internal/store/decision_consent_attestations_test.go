package store

import (
	"context"
	"database/sql"
	"slices"
	"strings"
	"testing"
)

// Migration 0036 (task S9, ADR-0066 point 23) adds attestations to
// decision_consents and creates the revoke-only trigger again so they are
// frozen. The 0035 fixture holds consents of every shape: active, revoked, and
// two granted at one instant in the opposite order of their identifiers.

// consentOrder is the order the consent list reads: granted_at, then rowid.
const consentOrder = "SELECT id FROM decision_consents ORDER BY granted_at, rowid"

func checkConsentAttestationsUpgrade(t *testing.T, db *DB) {
	t.Helper()
	ctx := context.Background()
	err := db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		if n := queryInt(t, tx, "SELECT count(*) FROM decision_consents"); n != 4 {
			t.Errorf("%d consents after the upgrade, want the fixture's 4", n)
		}
		if n := queryInt(t, tx, "SELECT count(*) FROM decision_consents WHERE attestations <> '[]'"); n != 0 {
			t.Errorf("%d upgraded consents carry attestations, want none: they attested nothing", n)
		}
		if n := queryInt(t, tx, "SELECT count(*) FROM decision_consents WHERE revoked_at IS NOT NULL"); n != 1 {
			t.Errorf("%d revoked consents after the upgrade, want 1", n)
		}
		rows, err := tx.QueryContext(ctx, consentOrder)
		if err != nil {
			return err
		}
		defer func() { _ = rows.Close() }()
		var ids []string
		for rows.Next() {
			var id string
			if err := rows.Scan(&id); err != nil {
				return err
			}
			ids = append(ids, id[len(id)-3:])
		}
		// ...C0E was written before ...C0D at the same instant: rowid keeps it first.
		if want := []string{"C01", "C0C", "C0E", "C0D"}; !slices.Equal(ids, want) {
			t.Errorf("consent order %v, want %v (granted_at, then the order written)", ids, want)
		}
		return rows.Err()
	})
	if err != nil {
		t.Fatal(err)
	}
	// The recreated trigger still allows exactly one revocation of an active
	// consent, and nothing else.
	exec := func(q string, args ...any) error {
		return db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
			_, err := tx.ExecContext(ctx, q, args...)
			return err
		})
	}
	const active = "01JD3Y4C8V9M2Q7W5R6T0XZC01"
	const (
		onlyOnce    = "a decision consent can only be revoked, once"
		noDelete    = "decision consents are revoked, never deleted"
		checkFailed = "CHECK constraint failed"
	)
	for _, c := range []struct{ name, q, want string }{
		{"attestations edit on an active consent", "UPDATE decision_consents SET attestations = '[\"zdr_only\"]' WHERE id = '" + active + "'", onlyOnce},
		{"terms edit", "UPDATE decision_consents SET terms = 'other' WHERE id = '" + active + "'", onlyOnce},
		{"fields edit", "UPDATE decision_consents SET fields = '[\"amount\"]' WHERE id = '" + active + "'", onlyOnce},
		{"edit of a revoked consent", "UPDATE decision_consents SET revoked_at = NULL, revoked_by_kind = NULL, revoked_by_user = NULL WHERE id = '01JD3Y4C8V9M2Q7W5R6T0XZC0C'", onlyOnce},
		{"attestations edit on a revoked consent", "UPDATE decision_consents SET attestations = '[\"zdr_only\"]' WHERE id = '01JD3Y4C8V9M2Q7W5R6T0XZC0C'", onlyOnce},
		{"update that revokes nothing", "UPDATE decision_consents SET version = version + 1 WHERE id = '" + active + "'", onlyOnce},
		{"revocation without a revoking kind", "UPDATE decision_consents SET revoked_at = '2026-02-07T03:04:05.000000000Z' WHERE id = '" + active + "'", onlyOnce},
		{"revocation without a revocation time", "UPDATE decision_consents SET revoked_by_kind = 'user', revoked_by_user = '01JD3Y4C8V9M2Q7W5R6T0XZBNA' WHERE id = '" + active + "'", onlyOnce},
		{"delete", "DELETE FROM decision_consents WHERE id = '" + active + "'", noDelete},
		{"attestations that are not an array", "INSERT INTO decision_consents (id, provider, purpose, terms, fields, attestations, granted_by_kind, granted_at) VALUES ('01JD3Y4C8V9M2Q7W5R6T0XZC0F', 'openai', 'alerts', 't', '[\"description\"]', '{}', 'user', '2026-02-06T03:04:05.000000000Z')", checkFailed},
		{"attestations that are not JSON", "INSERT INTO decision_consents (id, provider, purpose, terms, fields, attestations, granted_by_kind, granted_at) VALUES ('01JD3Y4C8V9M2Q7W5R6T0XZC0F', 'openai', 'alerts', 't', '[\"description\"]', 'zdr', 'user', '2026-02-06T03:04:05.000000000Z')", checkFailed},
	} {
		err := exec(c.q)
		if err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%s: %v, want the error %q", c.name, err, c.want)
		}
	}
	if err := exec("UPDATE decision_consents SET revoked_by_kind = 'user', revoked_by_user = '01JD3Y4C8V9M2Q7W5R6T0XZBNA', revoked_at = '2026-02-07T03:04:05.000000000Z', version = version + 1 WHERE id = '" + active + "'"); err != nil {
		t.Errorf("revoking an active consent: %v", err)
	}
	if err := exec("UPDATE decision_consents SET version = version + 1 WHERE id = '" + active + "'"); err == nil || !strings.Contains(err.Error(), "revoked") {
		t.Errorf("a revoked consent changed again: %v", err)
	}
}
