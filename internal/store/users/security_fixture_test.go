package users

import (
	"context"
	"database/sql"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/store"
)

// TestSecurityOnAnUpgradedDatabase upgrades the latest fixture (a database
// from before task B-S10, plus two-factor and sign-in rows such a database
// can hold) to the current schema and checks that the security fields come
// from what the old database recorded, with no migration and no guessed
// dates: a user without a password or a successful sign-in shows null.
func TestSecurityOnAnUpgradedDatabase(t *testing.T) {
	ctx := context.Background()
	script, err := os.ReadFile(filepath.Join("..", "testdata", "fixtures", "0043_match_unreject.sql"))
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "old.db")
	raw, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	const owner, viewer = "01JZ0000000000000000000030", "01JZ0000000000000000000031"
	for _, q := range []string{
		string(script),
		// The owner signed in once and later failed once; the viewer only
		// started a TOTP enrolment.
		"INSERT INTO audit_log (id, action, actor_kind, actor_user_id, target_type, target_id, occurred_at, details) VALUES " +
			"('01JZ00000000000000000009A1', 'auth.signin_succeeded', 'user', '" + owner + "', 'user', '" + owner + "', '2026-01-15T08:00:00.000000000Z', '{\"method\":\"password\"}'), " +
			"('01JZ00000000000000000009A2', 'auth.signin_failed', 'user', '" + owner + "', 'user', '" + owner + "', '2026-01-16T08:00:00.000000000Z', '{\"method\":\"password\",\"reason\":\"invalid_credentials\"}')",
		"INSERT INTO user_totp (user_id, secret, enabled_at, last_step) VALUES ('" + owner + "', 'v1.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', '2026-01-15T07:00:00.000000000Z', 1)",
		"INSERT INTO user_totp (user_id, pending_secret, pending_at) VALUES ('" + viewer + "', 'v1.BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB', '2026-01-15T07:00:00.000000000Z')",
	} {
		if _, err := raw.ExecContext(ctx, q); err != nil {
			t.Fatal(err)
		}
	}
	if err := raw.Close(); err != nil {
		t.Fatal(err)
	}
	db, err := store.Open(ctx, path, store.Options{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	s := New(db, &recorder{}, nil, nil)
	sec, err := s.Security(ctx, []string{owner, viewer})
	if err != nil {
		t.Fatal(err)
	}
	o := sec[owner]
	if !o.TwoFactorEnabled || !o.SSOLinked {
		t.Errorf("owner %+v: want two-factor (active TOTP) and SSO (the fixture's OIDC link)", o)
	}
	if want := time.Date(2026, 1, 15, 8, 0, 0, 0, time.UTC); o.LastSignInAt == nil || !o.LastSignInAt.Equal(want) {
		t.Errorf("owner last sign-in %v, want %v (the success, not the later failure)", o.LastSignInAt, want)
	}
	if want := time.Date(2026, 1, 14, 4, 0, 0, 0, time.UTC); o.PasswordChangedAt == nil || !o.PasswordChangedAt.Equal(want) {
		t.Errorf("owner password changed %v, want %v (user_passwords.changed_at of the fixture)", o.PasswordChangedAt, want)
	}
	if v, ok := sec[viewer]; !ok || v.TwoFactorEnabled || v.SSOLinked || v.LastSignInAt != nil || v.PasswordChangedAt != nil {
		t.Errorf("viewer %+v (present %v): want an entry with nothing recorded", v, ok)
	}
}
