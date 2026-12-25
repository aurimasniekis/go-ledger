package store

import (
	"context"
	"path/filepath"
	"testing"
	"time"
)

// A backup and its restore keep the remembered versions of removed records
// (migration 0046) and the triggers that keep them.
func TestBackupKeepsRemovedVersions(t *testing.T) {
	ctx := context.Background()
	path := tempPath(t)
	db := openTest(t, path, Options{})
	mustExec(t, db.writer, "INSERT INTO removed_versions (kind, key, last_version) VALUES ('purpose_counting', 'savings', 7)")
	dest := filepath.Join(t.TempDir(), "backup.db")
	if _, err := Backup(ctx, path, dest, time.Second); err != nil {
		t.Fatal(err)
	}
	restored := filepath.Join(t.TempDir(), "restored.db")
	if _, err := Restore(ctx, dest, restored, false, time.Date(2026, 12, 25, 0, 0, 0, 0, time.UTC)); err != nil {
		t.Fatal(err)
	}
	got := openTest(t, restored, Options{})
	mustExec(t, got.writer, "INSERT INTO account_purpose_settings (purpose, counts_toward_balance, set_by_kind, set_by_via, set_at) VALUES ('savings', 1, 'system', 'system', '2026-12-25T00:00:00.000000000Z')")
	if v := queryInt(t, got.writer, "SELECT version FROM account_purpose_settings WHERE purpose = 'savings'"); v != 8 {
		t.Errorf("version after the restore: %d, want 8", v)
	}
}
