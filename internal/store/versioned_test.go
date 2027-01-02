package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"sort"
	"strings"
	"testing"

	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
)

func versionedDB(t *testing.T) *DB {
	t.Helper()
	db := openTest(t, tempPath(t), Options{})
	mustExec(t, db.writer, "CREATE TABLE things (id TEXT PRIMARY KEY CHECK ("+IDCheck("id")+"), name TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1 CHECK ("+VersionCheck+")) STRICT")
	return db
}

func TestUpdateVersioned(t *testing.T) {
	ctx := context.Background()
	db := versionedDB(t)
	id := resource.NewID()
	mustExec(t, db.writer, "INSERT INTO things (id, name) VALUES (?, 'a')", id)

	update := func(name string, expected int64) (int64, error) {
		var v int64
		err := db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
			var err error
			v, err = UpdateVersioned(ctx, tx, "things", "name = ?", id, expected, name)
			return err
		})
		return v, err
	}
	if v, err := update("b", 1); err != nil || v != 2 {
		t.Fatalf("first update: %d %v", v, err)
	}
	// A second writer that also read version 1 loses.
	_, err := update("c", 1)
	var vc *resource.VersionConflictError
	if !errors.As(err, &vc) || vc.Current != 2 || vc.Expected != 1 {
		t.Fatalf("stale update: %v", err)
	}
	if got := queryInt(t, db.writer, "SELECT version FROM things WHERE id = ?", id); got != 2 {
		t.Fatalf("version after conflict = %d", got)
	}
	var name string
	if err := db.writer.QueryRow("SELECT name FROM things WHERE id = ?", id).Scan(&name); err != nil || name != "b" {
		t.Fatalf("the losing write changed the row: %q %v", name, err)
	}
	err = db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		_, err := UpdateVersioned(ctx, tx, "things", "name = ?", resource.NewID(), 1, "x")
		return err
	})
	if !errors.Is(err, resource.ErrNotFound) {
		t.Fatalf("missing row: %v", err)
	}
	for _, table := range []string{"things; DROP TABLE things", "Things", ""} {
		err := db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
			_, err := UpdateVersioned(ctx, tx, table, "name = 'x'", id, 2)
			return err
		})
		if err == nil || !strings.Contains(err.Error(), "invalid table") {
			t.Errorf("table %q accepted: %v", table, err)
		}
	}
}

// UpdateVersioned must not write id and expected into spare capacity of the
// caller's args slice.
func TestUpdateVersionedDoesNotAliasArgs(t *testing.T) {
	ctx := context.Background()
	db := versionedDB(t)
	id := resource.NewID()
	mustExec(t, db.writer, "INSERT INTO things (id, name) VALUES (?, 'a')", id)
	args := make([]any, 1, 4)
	args[0] = "b"
	err := db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		_, err := UpdateVersioned(ctx, tx, "things", "name = ?", id, 1, args...)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	if spare := args[1:4]; spare[0] != nil || spare[1] != nil || spare[2] != nil {
		t.Fatalf("the caller's args backing array was overwritten: %v", spare)
	}
}

func TestDeleteVersioned(t *testing.T) {
	ctx := context.Background()
	db := versionedDB(t)
	id := resource.NewID()
	mustExec(t, db.writer, "INSERT INTO things (id, name, version) VALUES (?, 'a', 3)", id)
	del := func(expected int64) error {
		return db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
			return DeleteVersioned(ctx, tx, "things", id, expected)
		})
	}
	var vc *resource.VersionConflictError
	if err := del(2); !errors.As(err, &vc) || vc.Current != 3 {
		t.Fatalf("stale delete: %v", err)
	}
	if err := del(3); err != nil {
		t.Fatal(err)
	}
	if err := del(3); !errors.Is(err, resource.ErrNotFound) {
		t.Fatalf("second delete: %v", err)
	}
}

func TestIDCheckMatchesValidID(t *testing.T) {
	db := versionedDB(t)
	good := resource.NewID()
	for _, id := range []string{good, strings.ToLower(good), "8" + good[1:], good[:25] + "U", good[:25], good + "0"} {
		_, err := db.writer.Exec("INSERT INTO things (id, name) VALUES (?, 'x')", id)
		if (err == nil) != resource.ValidID(id) {
			t.Errorf("id %q: insert error %v, ValidID %v", id, err, resource.ValidID(id))
		}
	}
	if _, err := db.writer.Exec("INSERT INTO things (id, name, version) VALUES (?, 'x', 0)", resource.NewID()); err == nil {
		t.Error("version 0 accepted")
	}
}

// unversionedTables are the tables that are not mutable configuration and so
// have no version column, each with the reason. A new table either follows the
// versioned convention or is added here with its reason.
var unversionedTables = map[string]string{
	"schema_migrations":                "the migration runner's own ledger",
	"settings":                         "instance bookkeeping written by the server (reporting zone), not edited through the API",
	"integration_secrets":              "sealed secrets of a settings group or other owner: the owner carries the version and every change through the API bumps it (ADR-0066 point 23)",
	"bank_accounts":                    "provider-owned bank facts (ADR-0013), written only by the import path and never edited through the API",
	"bank_balance_snapshots":           "provider-owned bank facts (ADR-0013), append-only, never edited through the API",
	"bank_transactions":                "provider-owned bank facts (ADR-0013), written only by the import path and never edited through the API",
	"outbox":                           "append-only event queue owned by the server (ADR-0012); rows are never edited through the API",
	"fx_rates":                         "provider-reported currency rates (ADR-0022), written only by the rate service and never edited through the API",
	"bank_refresh_runs":                "refresh history written only by the import engine (ADR-0020); finished runs are immutable, never edited through the API",
	"audit_log":                        "append-only audit log (ADR-0025); triggers refuse any update or delete, so entries are never edited through the API",
	"bank_account_sync":                "per-account refresh bookkeeping written only by the import engine (ADR-0020), never edited through the API",
	"user_passwords":                   "credential hashes (ADR-0026), keyed by user and written only by password changes; never read or edited as an API object",
	"sessions":                         "server-side sign-in sessions (ADR-0026), created by sign-in and deleted when they end; never edited through the API",
	"commitment_occurrence_horizons":   "materialisation bookkeeping written only by the occurrence generator (ADR-0027), never edited through the API",
	"api_tokens":                       "API tokens (ADR-0029): created once, then only revoked (idempotent) or stamped with last use by the server; never edited through the API",
	"user_totp":                        "sealed TOTP secrets (ADR-0030), keyed by user and written only by enrolment, sign-in and disabling; never read or edited as an API object",
	"user_recovery_codes":              "recovery code hashes (ADR-0030), replaced as a set and deleted when used; never read or edited as an API object",
	"oidc_links":                       "single-sign-on links (ADR-0033): created by linking or provisioning, stamped with last use by the server, and deleted to unlink; never edited through the API",
	"recovery_sign_ins":                "one-time recovery sign-in hashes (ADR-0033) issued from the host and deleted when used; never read or edited as an API object",
	"device_cookies":                   "known-browser cookie hashes (ADR-0026 amendment, D23-1b), issued and rotated by sign-in and deleted when replaced, expired or the password changes; never read or edited as an API object",
	"occurrence_amount_changes":        "history of a person's changes to one date's expected amount (ADR-0129); rows only change state, and concurrency is the occurrence's version, which every change increases",
	"occurrence_status_overrides":      "append-only override history (ADR-0031); rows only change state, and concurrency is the occurrence's version, which every override change increases",
	"payment_match_events":             "append-only payment match history (ADR-0035); a trigger refuses updates, and concurrency is the match's version",
	"merchant_enrichments":             "lookup answers of merchant sources (ADR-0051), keyed by transaction and written only by the enrichment path; a later answer replaces an earlier one and never edits it through the API",
	"transaction_transfer_marks":       "one own-transfer mark per transaction (ADR-0088), keyed by transaction like merchant decisions; it carries its own version, checked on replace and clear, and the audit log keeps the history",
	"merchant_reviews":                 "one merchant decision per transaction (ADR-0051), keyed by transaction and set or cleared through the review routes; it carries its own version, and a decision replaces the earlier one",
	"account_purpose_settings":         "one counting setting per account purpose (B8a), keyed by the purpose (a fixed list) like transfer marks; it carries its own version, checked on replace and reset, and the audit log keeps the history",
	"bank_account_purposes":            "the person's purpose choice for an imported account (B8a), keyed by account like transfer marks; it carries its own version, checked on replace and reset, and the audit log keeps the history, and an import never touches it",
	"category_assignments":             "one category (or the person's explicit none) per object (ADR-0053), keyed by object and last-write-wins like merchant decisions; the audit log keeps the history, and definitions carry the versions",
	"label_assignments":                "labels on objects and the person's removals (ADR-0053), keyed by object and label and set or cleared through the assignment routes; definitions carry the versions, the audit log the history",
	"merchant_aliases":                 "alias names of merchant records (ADR-0058): rows are added and deleted (or moved by a merge), never edited; the merchant carries the version, which every alias change increases",
	"bucket_members":                   "membership of commitments and accounts in buckets (ADR-0053): rows are added and deleted, never edited; the bucket carries the version",
	"deferral_plan_events":             "append-only deferral plan history (ADR-0050); triggers refuse updates and deletes, and concurrency is the plan's version",
	"deferral_plan_adjustments":        "explicit fees and charges on a deferral plan (ADR-0050): rows only gain their removal once and are never deleted; concurrency is the plan's version, which every change increases",
	"decision_usage":                   "per-task monthly request counts of the decision providers (ADR-0060), written only by the decision service when it counts an attempt; never edited through the API",
	"decision_suggestion_reversals":    "append-only record that a person took back an auto-applied suggestion (ADR-0065): one row per suggestion, triggers refuse updates and deletes, and the suggestion carries the version",
	"removed_versions":                 "the last version of a removed record that can be made again (ADR-0011), written only by triggers and never edited through the API",
	"matching_rule_runs":               "each matching rule's outcome in the latest matching run (ADR-0106), keyed by rule and replaced only by the matching engine; run state, not configuration: the rule carries the version and a run never changes it",
	"payment_match_rules":              "which rule created a payment match (ADR-0072): written with the match and unlinked when the rule is deleted; the match carries the version, and the rule is edited through its own versioned row",
	"transaction_details":              "what Ledger shows for a transaction instead of the bank's text (ADR-0121), keyed by transaction and field and last-write-wins like category_assignments; the audit log keeps the history",
	"transaction_fee_links":            "the payment a bank fee was charged for (ADR-0121), keyed by the fee and last-write-wins like transaction_details; the audit log keeps the history",
	"merchant_logos":                   "a fetched logo or the remembered outcome of looking for one (ADR-0121), keyed by merchant and replaced only by the logo service; the merchant carries the version",
	"sorting_rule_labels":              "the labels a sorting rule sets (ADR-0123): replaced as a set with their rule, which carries the version",
	"sorting_runs":                     "history of sorting runs (ADR-0122), written only by the run itself, its stop and its undo; never edited through the API",
	"sorting_changes":                  "what a sorting run changed (ADR-0122): written by the run and only marked undone once",
	"sorting_created":                  "what a sorting run created (ADR-0122): written by the run and only read by its undo",
	"assistant_consents":               "append-only consents (ADR-0122): a row only gains its revocation once",
	"assistant_sessions":               "usage of each assistant session (ADR-0122), written only by the session; never edited through the API",
	"assistant_answers":                "what the assistant made of a transaction (ADR-0122), keyed by transaction and replaced only by a later reading or the person's answer",
	"expected_income_dismissals":       "a found income the person does not want offered again (ADR-0126): a key only, added and deleted, never edited",
	"commitment_paid_from":             "the salary a commitment is paid from (ADR-0127): one choice per commitment, the last one wins; the audit log keeps the history",
	"occurrence_paid_from":             "the same for one occurrence (ADR-0127): one choice per occurrence, the last one wins; the audit log keeps the history",
	"budget_amounts":                   "a budget's amounts by month (ADR-0124): the budget carries the version, which every change increases",
	"commitment_contracts":             "what a contract adds to a commitment (ADR-0124), keyed by the commitment like a purpose choice; it carries its own version, checked on replace and delete",
	"commitment_contract_amounts":      "a contract's amounts (ADR-0124): the contract carries the version, which every change increases",
	"commitment_proposal_transactions": "the payments a proposal was seen in (ADR-0124): written and removed with their proposal, which carries the version",
	"job_runs":                         "history of background work (ADR-0125), written only by the job runner; never edited through the API",
	"job_run_lines":                    "the log lines of a job run (ADR-0125), append-only and deleted with their run",
	"manual_payment_replacements":      "replacement history of manual payments (ADR-0049): rows only gain their restoration once and are never deleted; concurrency is the match's and the occurrence's version, which every change increases",
}

// versionProblems checks the optimistic-concurrency convention: every table
// not in exempt has an id TEXT PRIMARY KEY with IDCheck and a version INTEGER
// NOT NULL DEFAULT 1 with VersionCheck.
func versionProblems(ctx context.Context, tx *sql.Tx, exempt map[string]string) ([]string, error) {
	rows, err := tx.QueryContext(ctx, "SELECT name FROM pragma_table_list WHERE schema = 'main' AND type = 'table' AND name NOT LIKE 'sqlite_%'")
	if err != nil {
		return nil, err
	}
	var tables []string
	for rows.Next() {
		var n string
		if err := rows.Scan(&n); err != nil {
			return nil, err
		}
		tables = append(tables, n)
	}
	if err := rows.Close(); err != nil {
		return nil, err
	}
	sort.Strings(tables)
	var problems []string
	for _, table := range tables {
		if _, ok := exempt[table]; ok {
			continue
		}
		var ddl string
		if err := tx.QueryRowContext(ctx, "SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = ?", table).Scan(&ddl); err != nil {
			return nil, err
		}
		type col struct {
			typ     string
			notNull bool
			dflt    sql.NullString
			pk      int
		}
		cols := map[string]col{}
		cr, err := tx.QueryContext(ctx, "SELECT name, type, \"notnull\", dflt_value, pk FROM pragma_table_info(?)", table)
		if err != nil {
			return nil, err
		}
		for cr.Next() {
			var name string
			var c col
			if err := cr.Scan(&name, &c.typ, &c.notNull, &c.dflt, &c.pk); err != nil {
				return nil, err
			}
			cols[name] = c
		}
		if err := cr.Close(); err != nil {
			return nil, err
		}
		if c, ok := cols["id"]; !ok || c.typ != "TEXT" || c.pk != 1 || !strings.Contains(ddl, IDCheck("id")) {
			problems = append(problems, fmt.Sprintf("%s: needs id TEXT PRIMARY KEY CHECK (IDCheck(\"id\")), or an entry in unversionedTables", table))
		}
		if c, ok := cols["version"]; !ok || c.typ != "INTEGER" || !c.notNull || c.dflt.String != "1" || !strings.Contains(ddl, VersionCheck) {
			problems = append(problems, fmt.Sprintf("%s: needs version INTEGER NOT NULL DEFAULT 1 CHECK (%s), or an entry in unversionedTables", table, VersionCheck))
		}
	}
	return problems, nil
}

func TestMutableTablesAreVersioned(t *testing.T) {
	ctx := context.Background()
	db := openTest(t, tempPath(t), Options{})
	err := db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		problems, err := versionProblems(ctx, tx, unversionedTables)
		for _, p := range problems {
			t.Error(p)
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
}

func TestVersionConventionCatchesViolations(t *testing.T) {
	ctx := context.Background()
	db := openTest(t, tempPath(t), Options{})
	mustExec(t, db.writer, "CREATE TABLE good (id TEXT PRIMARY KEY CHECK ("+IDCheck("id")+"), version INTEGER NOT NULL DEFAULT 1 CHECK ("+VersionCheck+")) STRICT")
	mustExec(t, db.writer, "CREATE TABLE no_version (id TEXT PRIMARY KEY CHECK ("+IDCheck("id")+")) STRICT")
	mustExec(t, db.writer, "CREATE TABLE int_id (id INTEGER PRIMARY KEY, version INTEGER NOT NULL DEFAULT 1 CHECK ("+VersionCheck+")) STRICT")
	mustExec(t, db.writer, "CREATE TABLE nullable_version (id TEXT PRIMARY KEY CHECK ("+IDCheck("id")+"), version INTEGER DEFAULT 1) STRICT")
	err := db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		problems, err := versionProblems(ctx, tx, unversionedTables)
		got := strings.Join(problems, "\n")
		for _, want := range []string{"no_version: needs version", "int_id: needs id", "nullable_version: needs version"} {
			if !strings.Contains(got, want) {
				t.Errorf("missing problem %q in:\n%s", want, got)
			}
		}
		if strings.Contains(got, "good:") {
			t.Errorf("the conforming table was flagged:\n%s", got)
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
}
