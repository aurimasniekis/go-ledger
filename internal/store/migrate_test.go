package store

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"testing/fstest"
	"time"
)

func TestEmbeddedMigrationsLoad(t *testing.T) {
	ms, err := EmbeddedMigrations()
	if err != nil {
		t.Fatal(err)
	}
	if ms[0].Version != 1 || ms[0].Name != "schema_migrations" {
		t.Fatalf("first migration is %04d_%s, want 0001_schema_migrations", ms[0].Version, ms[0].Name)
	}
}

func TestLoadMigrationsRejectsMalformedSets(t *testing.T) {
	ok := "CREATE TABLE t (id INTEGER PRIMARY KEY) STRICT;"
	tests := map[string]fstest.MapFS{
		"gap":             {"0001_a.sql": {Data: []byte(ok)}, "0003_c.sql": {Data: []byte(ok)}},
		"duplicate":       {"0001_a.sql": {Data: []byte(ok)}, "0002_b.sql": {Data: []byte(ok)}, "0002_c.sql": {Data: []byte(ok)}},
		"not from one":    {"0002_b.sql": {Data: []byte(ok)}},
		"bad name":        {"0001_a.sql": {Data: []byte(ok)}, "0002-B.sql": {Data: []byte(ok)}},
		"wrong extension": {"0001_a.sql": {Data: []byte(ok)}, "0002_b.SQL": {Data: []byte(ok)}},
		"three digits":    {"001_a.sql": {Data: []byte(ok)}},
		"empty file":      {"0001_a.sql": {Data: []byte(" \n")}},
		"directory":       {"0001_a.sql": {Data: []byte(ok)}, "0002_b/x.sql": {Data: []byte(ok)}},
		"no migrations":   {},
	}
	for name, fsys := range tests {
		t.Run(name, func(t *testing.T) {
			if _, err := LoadMigrations(fsys); !errors.Is(err, ErrInvalidMigrations) {
				t.Fatalf("err = %v, want ErrInvalidMigrations", err)
			}
		})
	}
}

func TestChecksumIgnoresLineEndingConversion(t *testing.T) {
	lf := mapMigrations(t, map[string]string{"0001_a.sql": "SELECT 1;\nSELECT 2;\n"})
	crlf := mapMigrations(t, map[string]string{"0001_a.sql": "SELECT 1;\r\nSELECT 2;\r\n"})
	if lf[0].Checksum != crlf[0].Checksum {
		t.Fatal("a CRLF checkout changes the checksum")
	}
}

// exampleSet returns the first n harness-example migrations.
func exampleSet(t *testing.T, n int) []Migration {
	t.Helper()
	all := dirMigrations(t, filepath.Join("testdata", "harness-example", "migrations"))
	return all[:n]
}

func TestMigrateAppliesInOrderAndRecordsUTC(t *testing.T) {
	plus3 := time.FixedZone("UTC+3", 3*60*60)
	db := openTest(t, tempPath(t), Options{
		Migrations: exampleSet(t, 3),
		Now:        func() time.Time { return time.Date(2026, 11, 20, 1, 0, 0, 0, plus3) },
	})
	if db.SchemaVersion() != 3 {
		t.Fatalf("version %d, want 3", db.SchemaVersion())
	}
	rows, err := db.readers.Query("SELECT version, applied_at FROM schema_migrations ORDER BY version")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = rows.Close() }()
	want := 1
	for rows.Next() {
		var v int
		var at string
		if err := rows.Scan(&v, &at); err != nil {
			t.Fatal(err)
		}
		if v != want {
			t.Errorf("version %d recorded where %d was expected", v, want)
		}
		if at != "2026-11-19T22:00:00.000000000Z" {
			t.Errorf("applied_at = %s, want the UTC instant", at)
		}
		want++
	}
}

func TestMigrateUpgradesStepByStep(t *testing.T) {
	path := tempPath(t)
	db := openTest(t, path, Options{Migrations: exampleSet(t, 2)})
	mustExec(t, db.writer, "INSERT INTO accounts (id, name, created_at) VALUES (1, 'Everyday', ?)", Timestamp{time.Now()})
	mustExec(t, db.writer, "INSERT INTO entries (id, account_id, memo) VALUES (1, 1, 'rent')")
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	db = openTest(t, path, Options{Migrations: exampleSet(t, 3)})
	if db.SchemaVersion() != 3 {
		t.Fatalf("version %d, want 3", db.SchemaVersion())
	}
	if n := queryInt(t, db.readers, "SELECT count(*) FROM entries"); n != 1 {
		t.Fatalf("entries = %d after the rebuild, want 1", n)
	}
}

func TestMigrateRefusesToRunBackwards(t *testing.T) {
	path := tempPath(t)
	db := openTest(t, path, Options{Migrations: exampleSet(t, 3)})
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	_, err := Open(context.Background(), path, Options{Migrations: exampleSet(t, 2)})
	if !errors.Is(err, ErrDatabaseNewer) {
		t.Fatalf("err = %v, want ErrDatabaseNewer", err)
	}
	if n := queryInt(t, rawDB(t, path), "SELECT count(*) FROM schema_migrations"); n != 3 {
		t.Fatalf("schema_migrations has %d rows after the refusal, want 3 (untouched)", n)
	}
}

func TestMigrateRefusesOutOfOrder(t *testing.T) {
	ctx := context.Background()
	m1 := embeddedSQL(t, "0001_schema_migrations.sql")
	t.Run("gap in applied versions", func(t *testing.T) {
		path := tempPath(t)
		db := openTest(t, path, Options{Migrations: exampleSet(t, 1)})
		_ = db.Close()
		// A database that claims 0001 and 0003 but not 0002.
		known := exampleSet(t, 3)
		mustExec(t, rawDB(t, path), "INSERT INTO schema_migrations VALUES (3, ?, ?, ?)", known[2].Name, known[2].Checksum, Timestamp{time.Now()})
		_, err := Open(ctx, path, Options{Migrations: known})
		if !errors.Is(err, ErrOutOfOrder) {
			t.Fatalf("err = %v, want ErrOutOfOrder", err)
		}
	})
	t.Run("lower-numbered migration added after a higher one ran", func(t *testing.T) {
		path := tempPath(t)
		old := mapMigrations(t, map[string]string{
			"0001_schema_migrations.sql": m1,
			"0002_b.sql":                 "CREATE TABLE b (id INTEGER PRIMARY KEY) STRICT;",
		})
		db := openTest(t, path, Options{Migrations: old})
		_ = db.Close()
		renumbered := mapMigrations(t, map[string]string{
			"0001_schema_migrations.sql": m1,
			"0002_a.sql":                 "CREATE TABLE a (id INTEGER PRIMARY KEY) STRICT;",
			"0003_b.sql":                 "CREATE TABLE b (id INTEGER PRIMARY KEY) STRICT;",
		})
		_, err := Open(ctx, path, Options{Migrations: renumbered})
		if !errors.Is(err, ErrChecksumMismatch) {
			t.Fatalf("err = %v, want ErrChecksumMismatch", err)
		}
	})
}

func TestMigrateRefusesEditedMigration(t *testing.T) {
	path := tempPath(t)
	m1 := embeddedSQL(t, "0001_schema_migrations.sql")
	db := openTest(t, path, Options{Migrations: mapMigrations(t, map[string]string{
		"0001_schema_migrations.sql": m1,
		"0002_a.sql":                 "CREATE TABLE a (id INTEGER PRIMARY KEY) STRICT;",
	})})
	_ = db.Close()
	_, err := Open(context.Background(), path, Options{Migrations: mapMigrations(t, map[string]string{
		"0001_schema_migrations.sql": m1,
		"0002_a.sql":                 "CREATE TABLE a (id INTEGER PRIMARY KEY, x TEXT) STRICT;",
	})})
	if !errors.Is(err, ErrChecksumMismatch) {
		t.Fatalf("err = %v, want ErrChecksumMismatch", err)
	}
}

func TestFailedMigrationRollsBackCompletely(t *testing.T) {
	path := tempPath(t)
	m1 := embeddedSQL(t, "0001_schema_migrations.sql")
	_, err := Open(context.Background(), path, Options{Migrations: mapMigrations(t, map[string]string{
		"0001_schema_migrations.sql": m1,
		"0002_half.sql":              "CREATE TABLE half (id INTEGER PRIMARY KEY) STRICT;\nINSERT INTO missing_table VALUES (1);",
	})})
	if err == nil || !strings.Contains(err.Error(), "0002_half failed and was rolled back") {
		t.Fatalf("err = %v, want a rolled-back 0002_half", err)
	}
	raw := rawDB(t, path)
	if n := queryInt(t, raw, "SELECT count(*) FROM sqlite_schema WHERE name = 'half'"); n != 0 {
		t.Error("table from the failed migration's first statement survived")
	}
	if n := queryInt(t, raw, "SELECT max(version) FROM schema_migrations"); n != 1 {
		t.Errorf("version = %d, want 1", n)
	}
}

func TestForeignKeysOffMigrationMustLeaveNoViolations(t *testing.T) {
	path := tempPath(t)
	db := openTest(t, path, Options{Migrations: exampleSet(t, 2)})
	_ = db.Close()
	m := exampleSet(t, 2)
	files := map[string]string{
		"0001_schema_migrations.sql": m[0].SQL,
		"0002_accounts.sql":          m[1].SQL,
		"0003_orphan.sql":            foreignKeysOffDirective + "\nINSERT INTO entries (id, account_id, memo) VALUES (1, 42, 'orphan');",
	}
	_, err := Open(context.Background(), path, Options{Migrations: mapMigrations(t, files)})
	if !errors.Is(err, ErrForeignKeyViolation) {
		t.Fatalf("err = %v, want ErrForeignKeyViolation", err)
	}
	if n := queryInt(t, rawDB(t, path), "SELECT count(*) FROM entries"); n != 0 {
		t.Fatalf("orphan row kept: %d", n)
	}
}

func TestOpenRefusesUnversionedDatabase(t *testing.T) {
	path := tempPath(t)
	mustExec(t, rawDB(t, path), "CREATE TABLE something_else (id INTEGER PRIMARY KEY)")
	if _, err := Open(context.Background(), path, Options{}); !errors.Is(err, ErrUnversioned) {
		t.Fatalf("err = %v, want ErrUnversioned", err)
	}
}

// TestConcurrentOpenMigratesOnce opens the same fresh file from several
// goroutines, each with its own pools, as separate processes would.
func TestConcurrentOpenMigratesOnce(t *testing.T) {
	path := tempPath(t)
	known := exampleSet(t, 3)
	var wg sync.WaitGroup
	errs := make(chan error, 6)
	for range 6 {
		wg.Go(func() {
			db, err := Open(context.Background(), path, Options{Migrations: known})
			if err == nil {
				err = db.Close()
			}
			errs <- err
		})
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			t.Fatal(err)
		}
	}
	raw := rawDB(t, path)
	if n := queryInt(t, raw, "SELECT count(*) FROM schema_migrations"); n != 3 {
		t.Fatalf("schema_migrations rows = %d, want 3", n)
	}
}

// withMigrateHook returns a context whose migrate call runs hook after its
// first, unlocked read of the schema version.
func withMigrateHook(hook func()) context.Context {
	return context.WithValue(context.Background(), migrateHookKey{}, hook)
}

// backupVersions maps each pre-migration backup of path to the schema version
// it holds (max of its schema_migrations) and checks that its name gives that
// version.
func backupVersions(t *testing.T, path string) map[string]int {
	t.Helper()
	out := map[string]int{}
	for _, b := range backups(t, path) {
		v := queryInt(t, rawDB(t, b), "SELECT max(version) FROM schema_migrations")
		if want := fmt.Sprintf(".pre-v%04d-", v); !strings.Contains(b, want) {
			t.Errorf("backup %s holds version %d, its name does not say %s", b, v, want)
		}
		out[filepath.Base(b)] = v
	}
	return out
}

// TestStaleOpenerDoesNotBackUp is finding 1 of the ST1 review: opener X reads
// version 1 without the lock, then opener Y migrates to 3 before X takes the
// lock. Only Y backs up (the version 1 it leaves); X applies nothing and must
// not write a copy of version 3 named after version 1.
func TestStaleOpenerDoesNotBackUp(t *testing.T) {
	path := tempPath(t)
	db := openTest(t, path, Options{Migrations: exampleSet(t, 1)})
	_ = db.Close()
	known := exampleSet(t, 3)
	ctx := withMigrateHook(func() {
		y, err := Open(context.Background(), path, Options{Migrations: known})
		if err != nil {
			t.Errorf("opener Y: %v", err)
			return
		}
		_ = y.Close()
	})
	x, err := Open(ctx, path, Options{Migrations: known})
	if err != nil {
		t.Fatalf("opener X: %v", err)
	}
	_ = x.Close()
	got := backupVersions(t, path)
	if len(got) != 1 {
		t.Fatalf("backups = %v, want exactly one", got)
	}
	for name, v := range got {
		if v != 1 {
			t.Fatalf("backup %s holds version %d, want 1", name, v)
		}
	}
}

// TestStaleOpenerBacksUpTheVersionItLeaves is the reverse interleaving: X reads
// version 1, Y applies only 0002 (backing up version 1), then X applies 0003.
// X must back up version 2, the state it actually changes, not version 1.
func TestStaleOpenerBacksUpTheVersionItLeaves(t *testing.T) {
	path := tempPath(t)
	db := openTest(t, path, Options{Migrations: exampleSet(t, 1)})
	_ = db.Close()
	ctx := withMigrateHook(func() {
		y, err := Open(context.Background(), path, Options{Migrations: exampleSet(t, 2)})
		if err != nil {
			t.Errorf("opener Y: %v", err)
			return
		}
		_ = y.Close()
	})
	x, err := Open(ctx, path, Options{Migrations: exampleSet(t, 3)})
	if err != nil {
		t.Fatalf("opener X: %v", err)
	}
	if x.SchemaVersion() != 3 {
		t.Fatalf("version %d, want 3", x.SchemaVersion())
	}
	_ = x.Close()
	got := backupVersions(t, path)
	versions := map[int]int{}
	for _, v := range got {
		versions[v]++
	}
	if len(got) != 2 || versions[1] != 1 || versions[2] != 1 {
		t.Fatalf("backups = %v, want one of version 1 (by Y) and one of version 2 (by X)", got)
	}
}

// TestConcurrentOpenBacksUpOnlyStatesBeingLeft races several openers on a
// database at version 1. However they interleave, every backup must hold the
// version its name gives, no version is backed up twice, and version 1 (the
// state the first migration leaves) is backed up.
func TestConcurrentOpenBacksUpOnlyStatesBeingLeft(t *testing.T) {
	path := tempPath(t)
	db := openTest(t, path, Options{Migrations: exampleSet(t, 1)})
	_ = db.Close()
	known := exampleSet(t, 3)
	var wg sync.WaitGroup
	errs := make(chan error, 6)
	for range 6 {
		wg.Go(func() {
			db, err := Open(context.Background(), path, Options{Migrations: known})
			if err == nil {
				err = db.Close()
			}
			errs <- err
		})
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			t.Fatal(err)
		}
	}
	got := backupVersions(t, path)
	seen := map[int]bool{}
	for name, v := range got {
		if seen[v] {
			t.Fatalf("version %d backed up twice: %v", v, got)
		}
		seen[v] = true
		if v != 1 && v != 2 {
			t.Fatalf("backup %s holds version %d, want 1 or 2", name, v)
		}
	}
	if !seen[1] {
		t.Fatalf("backups = %v, want one of version 1", got)
	}
}

func backups(t *testing.T, path string) []string {
	t.Helper()
	m, err := filepath.Glob(path + ".pre-v*.bak")
	if err != nil {
		t.Fatal(err)
	}
	return m
}

func TestPreMigrationBackup(t *testing.T) {
	ctx := context.Background()
	t.Run("new database is not backed up", func(t *testing.T) {
		path := tempPath(t)
		openTest(t, path, Options{Migrations: exampleSet(t, 2)})
		if b := backups(t, path); len(b) != 0 {
			t.Fatalf("backups of a new database: %v", b)
		}
	})
	t.Run("upgrade copies the old version first", func(t *testing.T) {
		path := tempPath(t)
		db := openTest(t, path, Options{Migrations: exampleSet(t, 2)})
		_ = db.Close()
		upgraded := openTest(t, path, Options{Migrations: exampleSet(t, 3)})
		if upgraded.SchemaVersion() != 3 {
			t.Fatalf("version %d, want 3", upgraded.SchemaVersion())
		}
		b := backups(t, path)
		if len(b) != 1 || !strings.Contains(b[0], ".pre-v0002-") {
			t.Fatalf("backups = %v, want one .pre-v0002- file", b)
		}
		if fi, err := os.Stat(b[0]); err != nil || fi.Mode().Perm() != 0o600 {
			t.Fatalf("backup stat = %v, %v; want mode 0600", fi, err)
		}
		if n := queryInt(t, rawDB(t, b[0]), "SELECT count(*) FROM schema_migrations"); n != 2 {
			t.Fatalf("backup has %d migrations, want 2", n)
		}
	})
	t.Run("up-to-date database is not backed up", func(t *testing.T) {
		path := tempPath(t)
		db := openTest(t, path, Options{Migrations: exampleSet(t, 2)})
		_ = db.Close()
		openTest(t, path, Options{Migrations: exampleSet(t, 2)})
		if b := backups(t, path); len(b) != 0 {
			t.Fatalf("backups: %v", b)
		}
	})
	t.Run("failed backup stops the migration", func(t *testing.T) {
		path := tempPath(t)
		db := openTest(t, path, Options{Migrations: exampleSet(t, 2)})
		_ = db.Close()
		// A directory where the backup file must go makes VACUUM INTO fail.
		fixed := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
		dest := fmt.Sprintf("%s.pre-v0002-%s.bak", path, fixed.Format("20060102T150405.000000000Z"))
		if err := os.Mkdir(dest, 0o700); err != nil {
			t.Fatal(err)
		}
		_, err := Open(ctx, path, Options{Migrations: exampleSet(t, 3), Now: func() time.Time { return fixed }})
		if err == nil || !strings.Contains(err.Error(), "pre-migration backup") {
			t.Fatalf("Open = %v, want a pre-migration backup error", err)
		}
		raw := rawDB(t, path)
		if n := queryInt(t, raw, "SELECT count(*) FROM schema_migrations"); n != 2 {
			t.Fatalf("schema_migrations has %d rows, want 2 (migration must not run)", n)
		}
		if n := queryInt(t, raw, "SELECT count(*) FROM pragma_table_info('accounts') WHERE name = 'currency'"); n != 0 {
			t.Fatal("0003 changed accounts although its backup failed")
		}
		if b := backups(t, path); len(b) != 1 || b[0] != dest {
			t.Fatalf("backups = %v, want only the directory in the way", b)
		}
		if err := os.Remove(dest); err != nil {
			t.Fatal(err)
		}
		// The failed transaction released the write lock: a later Open with
		// another clock reading backs up and migrates.
		later := fixed.Add(time.Second)
		upgraded := openTest(t, path, Options{Migrations: exampleSet(t, 3), Now: func() time.Time { return later }})
		if upgraded.SchemaVersion() != 3 {
			t.Fatalf("version %d, want 3", upgraded.SchemaVersion())
		}
		if got := backupVersions(t, path); len(got) != 1 {
			t.Fatalf("backups = %v, want one", got)
		}
	})
}
