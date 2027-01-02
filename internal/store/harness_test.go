package store

import (
	"context"
	"database/sql"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"testing"
)

// The migration test harness. A fixture is a SQL script that recreates a
// database exactly as an earlier binary left it at schema version NNNN
// (file name NNNN_description.sql): its tables, its schema_migrations rows
// with the checksums of that time, and representative synthetic rows. The
// harness loads each fixture into a fresh file without the migration runner,
// opens it with the current migrations, and checks that the upgrade reaches
// the latest version with history, integrity and foreign keys intact.
//
// When a migration is added, add a fixture for the version before it (the
// coverage test below fails until there is one), and register a check in
// fixtureChecks if the migration moves data.

var fixtureName = regexp.MustCompile(`^(\d{4})_[a-z0-9_]+\.sql$`)

type fixture struct {
	version int
	name    string
	path    string
}

func loadFixtures(t *testing.T, dir string) []fixture {
	t.Helper()
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	var out []fixture
	for _, e := range entries {
		m := fixtureName.FindStringSubmatch(e.Name())
		if m == nil {
			t.Fatalf("fixture %s is not named NNNN_description.sql", e.Name())
		}
		v, _ := strconv.Atoi(m[1])
		out = append(out, fixture{version: v, name: e.Name(), path: filepath.Join(dir, e.Name())})
	}
	return out
}

// upgradeFixture runs one fixture through the harness and returns the opened,
// upgraded database for fixture-specific checks.
func upgradeFixture(t *testing.T, fx fixture, known []Migration) *DB {
	t.Helper()
	ctx := context.Background()
	script, err := os.ReadFile(fx.path)
	if err != nil {
		t.Fatal(err)
	}
	path := tempPath(t)
	raw := rawDB(t, path)
	mustExec(t, raw, string(script))
	before, err := readApplied(ctx, raw)
	if err != nil {
		t.Fatalf("fixture %s: %v", fx.name, err)
	}
	if len(before) != fx.version {
		t.Fatalf("fixture %s records %d migrations, its name says version %d", fx.name, len(before), fx.version)
	}
	if err := checkApplied(before, known); err != nil {
		t.Fatalf("fixture %s does not match the migrations it claims: %v", fx.name, err)
	}
	var appliedAtBefore []string
	if fx.version > 0 {
		rows, err := raw.QueryContext(ctx, "SELECT applied_at FROM schema_migrations ORDER BY version")
		if err != nil {
			t.Fatal(err)
		}
		for rows.Next() {
			var s string
			if err := rows.Scan(&s); err != nil {
				t.Fatal(err)
			}
			appliedAtBefore = append(appliedAtBefore, s)
		}
		_ = rows.Close()
	}
	if err := raw.Close(); err != nil {
		t.Fatal(err)
	}

	db := openTest(t, path, Options{Migrations: known})
	if got := db.SchemaVersion(); got != len(known) {
		t.Fatalf("fixture %s upgraded to version %d, want %d", fx.name, got, len(known))
	}
	err = db.ReadTx(ctx, func(_ context.Context, tx *sql.Tx) error {
		var integrity string
		if err := tx.QueryRowContext(ctx, "PRAGMA integrity_check").Scan(&integrity); err != nil {
			return err
		}
		if integrity != "ok" {
			t.Errorf("fixture %s: integrity_check = %q", fx.name, integrity)
		}
		if err := foreignKeyCheck(ctx, tx); err != nil {
			t.Errorf("fixture %s: %v", fx.name, err)
		}
		after, err := readApplied(ctx, tx)
		if err != nil {
			return err
		}
		if len(after) != len(known) {
			t.Errorf("fixture %s: %d migrations recorded, want %d", fx.name, len(after), len(known))
		}
		for i, want := range appliedAtBefore {
			var got string
			if err := tx.QueryRowContext(ctx, "SELECT applied_at FROM schema_migrations WHERE version = ?", i+1).Scan(&got); err != nil {
				return err
			}
			if got != want {
				t.Errorf("fixture %s: applied_at of version %d changed from %s to %s", fx.name, i+1, want, got)
			}
		}
		return nil
	})
	if err != nil {
		t.Fatalf("fixture %s: %v", fx.name, err)
	}
	return db
}

// fixtureChecks holds data assertions for fixtures of the real schema, by
// fixture file name. Add one whenever a migration moves or reshapes data.
var fixtureChecks = map[string]func(t *testing.T, db *DB){
	// Migration 0048 gives existing categories and labels a color in turn and
	// rebuilds the merchant aliases: each is still there, and nothing is said
	// about any transaction yet. Migration 0051 rebuilds the alerts.
	"0047_purge_reference_indexes.sql": func(t *testing.T, db *DB) {
		err := db.ReadTx(context.Background(), func(ctx context.Context, tx *sql.Tx) error {
			for q, want := range map[string]int{
				"SELECT count(*) FROM categories WHERE icon IS NULL AND color <> 'slate'": 2,
				"SELECT count(DISTINCT color) FROM categories":                            2,
				"SELECT count(*) FROM labels WHERE color = 'red'":                         1,
				"SELECT count(*) FROM merchant_aliases WHERE origin = 'upgrade'":          3,
				"SELECT count(*) FROM transaction_details":                                0,
				"SELECT count(*) FROM alerts WHERE state = 'open' AND version = 1":        1,
			} {
				if n := queryInt(t, tx, q); n != want {
					t.Errorf("%s = %d after the migrations, want %d", q, n, want)
				}
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
	},
	// Migration 0047 indexes the references to a bank transaction: the filed
	// transaction keeps its category.
	"0046_removed_versions.sql": func(t *testing.T, db *DB) {
		err := db.ReadTx(context.Background(), func(ctx context.Context, tx *sql.Tx) error {
			if n := queryInt(t, tx, "SELECT count(*) FROM category_assignments WHERE transaction_id IS NOT NULL"); n != 1 {
				t.Errorf("%d transaction categories after the migration, want 1", n)
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
	},
	// Migration 0046 keeps the last version of a removed record: a mark made
	// before it is kept, and made again after a removal it does not restart.
	"0045_balance_latest_index.sql": func(t *testing.T, db *DB) {
		err := db.WriteTx(context.Background(), func(ctx context.Context, tx *sql.Tx) error {
			const id = "01JZ0000000000000000000013"
			for _, q := range []string{
				"CREATE TEMP TABLE kept AS SELECT * FROM transaction_transfer_marks",
				"DELETE FROM transaction_transfer_marks",
				"INSERT INTO transaction_transfer_marks (transaction_id, mark, decided_kind, decided_user, decided_via, decided_at) SELECT transaction_id, mark, decided_kind, decided_user, decided_via, decided_at FROM kept",
				"DROP TABLE kept",
			} {
				if _, err := tx.ExecContext(ctx, q); err != nil {
					return err
				}
			}
			if v := queryInt(t, tx, "SELECT version FROM transaction_transfer_marks WHERE transaction_id = '"+id+"'"); v != 3 {
				t.Errorf("version of the mark set again is %d, want 3", v)
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
	},
	// Migration 0045 adds the index of the latest balance snapshot per type:
	// every snapshot is still there.
	"0044_matching_rule_runs.sql": func(t *testing.T, db *DB) {
		err := db.ReadTx(context.Background(), func(ctx context.Context, tx *sql.Tx) error {
			if n := queryInt(t, tx, "SELECT count(*) FROM bank_balance_snapshots"); n == 0 {
				t.Error("the fixture has no balance snapshots to check")
			}
			if n := queryInt(t, tx, "SELECT count(*) FROM matching_rule_runs"); n != 1 {
				t.Errorf("%d rule runs after the migration, want 1", n)
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
	},
	// Migration 0040 adds transfer marks (ADR-0088): every bank transaction
	// is still there and none is marked.
	"0039_purged_match_evidence.sql": func(t *testing.T, db *DB) {
		err := db.ReadTx(context.Background(), func(ctx context.Context, tx *sql.Tx) error {
			if n := queryInt(t, tx, "SELECT count(*) FROM bank_transactions"); n == 0 {
				t.Error("the fixture has no bank transactions to check")
			}
			if n := queryInt(t, tx, "SELECT count(*) FROM transaction_transfer_marks"); n != 0 {
				t.Errorf("%d transfer marks after the migration, want none", n)
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
	},
	// Migration 0044 adds each matching rule's last run (ADR-0106): existing
	// rules are kept and none has a recorded run.
	"0043_match_unreject.sql": func(t *testing.T, db *DB) {
		err := db.ReadTx(context.Background(), func(ctx context.Context, tx *sql.Tx) error {
			if n := queryInt(t, tx, "SELECT count(*) FROM matching_rules"); n == 0 {
				t.Error("the fixture has no matching rules to check")
			}
			if n := queryInt(t, tx, "SELECT count(*) FROM matching_rule_runs"); n != 0 {
				t.Errorf("%d rule runs after the migration, want none", n)
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
	},
	// Migration 0042 repairs untyped accounts (ADR-0093 point 10): an account
	// with no provider type and the default 'other' becomes 'day_to_day'. An
	// unmapped present code stays 'other', a NULL default (not read yet) stays
	// NULL, a mapped code is unchanged, and a person's choice is untouched.
	"0041_account_purpose.sql": func(t *testing.T, db *DB) {
		err := db.ReadTx(context.Background(), func(ctx context.Context, tx *sql.Tx) error {
			for id, want := range map[string]string{
				"01JZ0000000000000000000011": "NULL",
				"01JZ0000000000000000000012": "day_to_day",
				"01JZ0000000000000000000013": "other",
				"01JZ0000000000000000000014": "day_to_day",
				"01JZ0000000000000000000015": "day_to_day",
			} {
				var got string
				if err := tx.QueryRowContext(ctx, "SELECT coalesce(default_purpose, 'NULL') FROM bank_accounts WHERE id = ?", id).Scan(&got); err != nil {
					t.Fatalf("account %s: %v", id, err)
				}
				if got != want {
					t.Errorf("account %s: default purpose %s after the migration, want %s", id, got, want)
				}
			}
			var choice string
			var version int
			if err := tx.QueryRowContext(ctx, "SELECT purpose, version FROM bank_account_purposes WHERE account_id = '01JZ0000000000000000000014'").Scan(&choice, &version); err != nil || choice != "other" || version != 1 {
				t.Errorf("the person's choice after the migration: %q v%d (%v), want other v1", choice, version, err)
			}
			if n := queryInt(t, tx, "SELECT count(*) FROM bank_account_purposes"); n != 1 {
				t.Errorf("%d purpose choices after the migration, want 1", n)
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
	},
	// Migration 0041 adds the account purpose (B8a): existing accounts have no
	// stored provider code and read not_read (no default purpose stored) until their next refresh, and no
	// account carries a person's correction.
	"0040_transaction_transfer_marks.sql": func(t *testing.T, db *DB) {
		err := db.ReadTx(context.Background(), func(ctx context.Context, tx *sql.Tx) error {
			if n := queryInt(t, tx, "SELECT count(*) FROM bank_accounts"); n == 0 {
				t.Error("the fixture has no bank accounts to check")
			}
			if n := queryInt(t, tx, "SELECT count(*) FROM bank_accounts WHERE provider_account_type IS NOT NULL OR default_purpose IS NOT NULL"); n != 0 {
				t.Errorf("%d accounts have a purpose after the migration, want none (not read) until the next refresh", n)
			}
			if n := queryInt(t, tx, "SELECT count(*) FROM bank_account_purposes"); n != 0 {
				t.Errorf("%d purpose choices after the migration, want none", n)
			}
			if n := queryInt(t, tx, "SELECT count(*) FROM account_purpose_settings"); n != 0 {
				t.Errorf("%d purpose settings after the migration, want none (the defaults apply)", n)
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
	},
	// Migration 0039 rebuilds payment_matches (nullable transaction reference
	// and evidence snapshot, ADR-0082): every match keeps its transaction, its
	// history, its rule link and its manual payment replacements, and none has
	// a snapshot.
	"0038_matching_rules.sql": checkPurgedEvidenceUpgrade,
	// Migration 0036 adds consent attestations: consents granted before it
	// attested nothing, and the list order (granted_at, rowid) is unchanged.
	"0035_session_auth_method.sql": checkConsentAttestationsUpgrade,
	// Migration 0027 adds commitment leeway: existing commitments have
	// recorded none, which is not the same as "unknown" or "none".
	"0026_merchants.sql": func(t *testing.T, db *DB) {
		err := db.ReadTx(context.Background(), func(ctx context.Context, tx *sql.Tx) error {
			if n := queryInt(t, tx, "SELECT count(*) FROM commitments"); n == 0 {
				t.Error("the fixture has no commitments to check")
			}
			if n := queryInt(t, tx, "SELECT count(*) FROM commitments WHERE leeway_kind IS NOT NULL OR leeway_days IS NOT NULL OR leeway_until IS NOT NULL"); n != 0 {
				t.Errorf("%d commitments have leeway after the migration, want none", n)
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
	},
	// Migration 0021 adds the tolerance a match was confirmed within:
	// existing matches were confirmed within none.
	"0020_commitment_match_tolerance.sql": func(t *testing.T, db *DB) {
		err := db.ReadTx(context.Background(), func(ctx context.Context, tx *sql.Tx) error {
			if n := queryInt(t, tx, "SELECT count(*) FROM payment_matches"); n == 0 {
				t.Error("the fixture has no payment matches to check")
			}
			if n := queryInt(t, tx, "SELECT count(*) FROM payment_matches WHERE tolerance_amount IS NOT NULL OR tolerance_currency IS NOT NULL"); n != 0 {
				t.Errorf("%d matches have a recorded tolerance after the migration, want none", n)
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
	},
	// Migration 0018 adds the token parent: existing tokens have none.
	"0017_payment_matches.sql": func(t *testing.T, db *DB) {
		err := db.ReadTx(context.Background(), func(ctx context.Context, tx *sql.Tx) error {
			if n := queryInt(t, tx, "SELECT count(*) FROM api_tokens"); n == 0 {
				t.Error("the fixture has no API tokens to check")
			}
			if n := queryInt(t, tx, "SELECT count(*) FROM api_tokens WHERE parent_token_id IS NOT NULL"); n != 0 {
				t.Errorf("%d tokens have a parent after the migration, want none", n)
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
	},
	// Migration 0051 rebuilds the alerts table: an alert from before it is kept
	// as it was, and a kind the old table refused can now be stored.
	"0050_spending.sql": func(t *testing.T, db *DB) {
		err := db.WriteTx(context.Background(), func(ctx context.Context, tx *sql.Tx) error {
			const kept = "SELECT count(*) FROM alerts WHERE id = '01JD3Y4C8V9M2Q7W5R6T0XZC09' AND kind = 'unmatched_overdue' AND state = 'open'" +
				" AND facts = '{\"due_date\":\"2026-02-01\"}' AND created_at = '2026-02-04T03:04:05.000000000Z'"
			if n := queryInt(t, tx, kept); n != 1 {
				t.Errorf("the alert from before the migration: found %d, want it unchanged", n)
			}
			_, err := tx.ExecContext(ctx, "INSERT INTO alerts (id, kind, object_type, object_id, dedupe_key, facts, message, state, created_at)"+
				" VALUES ('01JD3Y4C8V9M2Q7W5R6T0XZC0B', 'job_failing', 'job', 'alerts', 'job_failing:alerts', '{}', 'A job keeps failing.', 'open', '2026-02-05T00:00:00.000000000Z')")
			return err
		})
		if err != nil {
			t.Fatal(err)
		}
	},
	// Migration 0052 adds the budget's alerts switch: every budget tells.
	"0051_jobs_and_alerts.sql": func(t *testing.T, db *DB) {
		err := db.ReadTx(context.Background(), func(ctx context.Context, tx *sql.Tx) error {
			if n := queryInt(t, tx, "SELECT count(*) FROM budgets WHERE notify = 1"); n != 1 {
				t.Errorf("budgets that tell: %d, want the one of the fixture", n)
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
	},
	// Migration 0053 adds expected income: tables only, all empty, and every
	// row there was stays.
	"0052_budget_notify.sql": func(t *testing.T, db *DB) {
		script, err := os.ReadFile(filepath.Join("testdata", "fixtures", "0052_budget_notify.sql"))
		if err != nil {
			t.Fatal(err)
		}
		before := rawDB(t, tempPath(t))
		mustExec(t, before, string(script))
		err = db.ReadTx(context.Background(), func(ctx context.Context, tx *sql.Tx) error {
			for _, table := range []string{"bank_accounts", "bank_transactions", "commitments", "commitment_occurrences", "payment_matches", "budgets", "commitment_contracts", "audit_log", "alerts"} {
				var want int
				if err := before.QueryRowContext(ctx, "SELECT count(*) FROM "+table).Scan(&want); err != nil {
					return err
				}
				if got := queryInt(t, tx, "SELECT count(*) FROM "+table); got != want || want == 0 {
					t.Errorf("%s: %d rows after the migration, %d before; want the same and some", table, got, want)
				}
			}
			for _, table := range []string{"expected_incomes", "expected_income_days", "expected_income_arrivals", "expected_income_dismissals", "commitment_paid_from", "occurrence_paid_from"} {
				if n := queryInt(t, tx, "SELECT count(*) FROM "+table); n != 0 {
					t.Errorf("%s: %d rows, want none", table, n)
				}
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
	},
	// Migration 0056 adds the history of amounts changed by hand: empty, and
	// no occurrence changes.
	"0055_confirm_pending_payment.sql": func(t *testing.T, db *DB) {
		err := db.ReadTx(context.Background(), func(ctx context.Context, tx *sql.Tx) error {
			if n := queryInt(t, tx, "SELECT count(*) FROM occurrence_amount_changes"); n != 0 {
				t.Errorf("%d amount changes, want none", n)
			}
			if n := queryInt(t, tx, "SELECT count(*) FROM commitment_occurrences"); n == 0 {
				t.Error("the fixture has no occurrences")
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
	},
	// Migration 0054 lets a salary be split: an income there was is no part of
	// one, and its day, link and choices stay.
	"0053_expected_income.sql": func(t *testing.T, db *DB) {
		err := db.ReadTx(context.Background(), func(ctx context.Context, tx *sql.Tx) error {
			for what, q := range map[string]string{
				"the income, unsplit": "SELECT count(*) FROM expected_incomes WHERE amount = '1100.00' AND version = 2 AND split_id IS NULL AND part IS NULL AND share IS NULL AND percent IS NULL",
				"its day":             "SELECT count(*) FROM expected_income_days WHERE version = 2",
				"its arrival":         "SELECT count(*) FROM expected_income_arrivals WHERE transaction_id IS NOT NULL AND state = 'confirmed'",
				"the dismissal":       "SELECT count(*) FROM expected_income_dismissals",
				"every time":          "SELECT count(*) FROM commitment_paid_from",
				"once":                "SELECT count(*) FROM occurrence_paid_from",
			} {
				if n := queryInt(t, tx, q); n != 1 {
					t.Errorf("%s: %d rows, want 1", what, n)
				}
			}
			if n := queryInt(t, tx, "SELECT count(*) FROM expected_income_splits"); n != 0 {
				t.Errorf("%d split salaries, want none", n)
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
	},
}

func TestMigrationHarness(t *testing.T) {
	known, err := EmbeddedMigrations()
	if err != nil {
		t.Fatal(err)
	}
	for _, fx := range loadFixtures(t, filepath.Join("testdata", "fixtures")) {
		t.Run(fx.name, func(t *testing.T) {
			db := upgradeFixture(t, fx, known)
			if check := fixtureChecks[fx.name]; check != nil {
				check(t, db)
			}
		})
	}
}

// TestFixtureCoverage requires a fixture for every schema version a released
// database can be at, below the latest one.
func TestFixtureCoverage(t *testing.T) {
	known, err := EmbeddedMigrations()
	if err != nil {
		t.Fatal(err)
	}
	have := map[int]bool{}
	for _, fx := range loadFixtures(t, filepath.Join("testdata", "fixtures")) {
		if fx.version >= len(known) {
			t.Errorf("fixture %s is at version %d; fixtures hold prior versions only (latest is %d)", fx.name, fx.version, len(known))
		}
		have[fx.version] = true
	}
	for v := 0; v < len(known); v++ {
		if !have[v] {
			t.Errorf("no fixture for schema version %04d in testdata/fixtures; add a representative one before migration %04d", v, v+1)
		}
	}
}

// TestMigrationHarnessExample drives the harness through a synthetic
// three-step schema with data, including a table rebuild with foreign keys
// off, so the harness is exercised beyond the current one-migration schema.
func TestMigrationHarnessExample(t *testing.T) {
	dir := filepath.Join("testdata", "harness-example")
	known := dirMigrations(t, filepath.Join(dir, "migrations"))
	ctx := context.Background()
	checks := map[string]func(t *testing.T, db *DB){
		"0002_accounts_with_entries.sql": func(t *testing.T, db *DB) {
			err := db.ReadTx(ctx, func(_ context.Context, tx *sql.Tx) error {
				if n := queryInt(t, tx, "SELECT count(*) FROM entries"); n != 3 {
					t.Errorf("entries = %d after the accounts rebuild, want 3 (a cascade deleted them?)", n)
				}
				if n := queryInt(t, tx, "SELECT count(*) FROM accounts WHERE currency = 'EUR'"); n != 2 {
					t.Errorf("accounts with the default currency = %d, want 2", n)
				}
				var created string
				if err := tx.QueryRowContext(ctx, "SELECT created_at FROM accounts WHERE id = 2").Scan(&created); err != nil {
					return err
				}
				if created != "2026-02-03T04:05:06.123456789Z" {
					t.Errorf("created_at = %s, want it carried over exactly", created)
				}
				return nil
			})
			if err != nil {
				t.Fatal(err)
			}
		},
	}
	fixtures := loadFixtures(t, filepath.Join(dir, "fixtures"))
	if len(fixtures) < 2 {
		t.Fatalf("harness example has %d fixtures, want at least 2", len(fixtures))
	}
	for _, fx := range fixtures {
		t.Run(fx.name, func(t *testing.T) {
			db := upgradeFixture(t, fx, known)
			if check := checks[fx.name]; check != nil {
				check(t, db)
			}
		})
	}
}
