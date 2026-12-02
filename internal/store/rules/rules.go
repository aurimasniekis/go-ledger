// Package rules persists the optional matching rules (task X2b, ADR-0072) in
// the matching_rules table of migration 0038_matching_rules, and each rule's
// last run (ADR-0106) in matching_rule_runs of migration 0044. It implements
// [rules.Store]. Every write runs in one transaction with its audit event,
// which names the rule and says whether it is confirming, never what its
// expression says.
package rules

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
	"github.com/aurimasniekis/go-ledger/internal/domain/rules"
	"github.com/aurimasniekis/go-ledger/internal/store"
)

var _ rules.Store = (*Store)(nil)

// Store keeps rules on a [store.DB].
type Store struct {
	db    *store.DB
	audit store.AuditWriter
	now   func() time.Time
	newID func() string
}

// New returns a Store. aw records audit events and is required; now and newID
// default to time.Now and resource.NewID.
func New(db *store.DB, aw store.AuditWriter, now func() time.Time, newID func() string) *Store {
	if aw == nil {
		panic("rules.New: an audit writer is required")
	}
	if now == nil {
		now = time.Now
	}
	if newID == nil {
		newID = resource.NewID
	}
	return &Store{db: db, audit: aw, now: now, newID: newID}
}

// selectRule reads a rule with its last run (migration 0044; no row means no
// run has evaluated it). The rule is r and its run is s: every selected column
// is qualified, so a column the two tables come to share cannot make a read
// ambiguous. The filters below name columns of matching_rules only.
const selectRule = "SELECT r.id, r.name, r.expression, r.purpose, r.confirming, r.priority, r.enabled, r.archived_at, r.version, r.created_at, r.updated_at," +
	" s.rule_version, s.ran_at, s.outcome, s.evaluated, s.matched, s.errors, s.reasons FROM matching_rules r LEFT JOIN matching_rule_runs s ON s.rule_id = r.id"

func scan(row interface{ Scan(...any) error }) (rules.Rule, error) {
	var r rules.Rule
	var purpose string
	var confirming, enabled int64
	var archived sql.Null[store.Timestamp]
	var created, updated store.Timestamp
	var runVersion, evaluated, matched, errs sql.NullInt64
	var ranAt sql.Null[store.Timestamp]
	var outcome, reasons sql.NullString
	if err := row.Scan(&r.ID, &r.Name, &r.Expression, &purpose, &confirming, &r.Priority, &enabled, &archived, &r.Version, &created, &updated,
		&runVersion, &ranAt, &outcome, &evaluated, &matched, &errs, &reasons); err != nil {
		return rules.Rule{}, err
	}
	r.Purpose, r.Confirming, r.Enabled = rules.Purpose(purpose), confirming == 1, enabled == 1
	if archived.Valid {
		t := archived.V.Time
		r.ArchivedAt = &t
	}
	r.CreatedAt, r.UpdatedAt = created.Time, updated.Time
	if ranAt.Valid {
		lr := &rules.LastRun{At: ranAt.V.Time, RuleVersion: runVersion.Int64, Outcome: rules.RunOutcome(outcome.String), Reasons: []string{}}
		if evaluated.Valid {
			lr.Counts = &rules.RunCounts{Evaluated: int(evaluated.Int64), Matched: int(matched.Int64), Errors: int(errs.Int64)}
		}
		if err := json.Unmarshal([]byte(reasons.String), &lr.Reasons); err != nil {
			return rules.Rule{}, fmt.Errorf("rules: last run reasons of %s: %w", r.ID, err)
		}
		r.LastRun = lr
	}
	return r, nil
}

func get(ctx context.Context, tx *sql.Tx, id string) (rules.Rule, error) {
	r, err := scan(tx.QueryRowContext(ctx, selectRule+" WHERE r.id = ?", id))
	if errors.Is(err, sql.ErrNoRows) {
		return rules.Rule{}, resource.ErrNotFound
	}
	return r, err
}

func isUnique(err error) bool {
	return err != nil && strings.Contains(err.Error(), "UNIQUE constraint failed")
}

func b2i(b bool) int64 {
	if b {
		return 1
	}
	return 0
}

func (s *Store) event(ctx context.Context, tx *sql.Tx, a audit.Action, actor audit.Actor, r rules.Rule, at time.Time, extra map[string]string) error {
	via := string(audit.ViaSystem)
	if actor.Kind == audit.ActorUser || actor.Kind == audit.ActorToken {
		via = string(actor.Channel())
	}
	details := map[string]string{"confirming": strconv.FormatBool(r.Confirming), "via": via}
	for k, v := range extra {
		details[k] = v
	}
	return s.audit.WriteAudit(ctx, tx, audit.Event{Action: a, Actor: actor, TargetType: "rule", TargetID: r.ID, At: at, Details: details})
}

// Create stores a rule at version 1. The expression is compiled first.
func (s *Store) Create(ctx context.Context, actor audit.Actor, f rules.Fields) (rules.Rule, error) {
	f = f.Normalized()
	if err := commitments.Validation(f.Validate()); err != nil {
		return rules.Rule{}, err
	}
	now := s.now().UTC()
	r := rules.Rule{ID: s.newID(), Fields: f, Version: 1, CreatedAt: now, UpdatedAt: now}
	err := s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		ts := store.Timestamp{Time: now}
		_, err := tx.ExecContext(ctx, "INSERT INTO matching_rules (id, name, name_key, expression, purpose, confirming, priority, enabled, created_at, updated_at)"+
			" VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", r.ID, f.Name, rules.NameKey(f.Name), f.Expression, string(f.Purpose), b2i(f.Confirming), f.Priority, b2i(f.Enabled), ts, ts)
		if isUnique(err) {
			return rules.ErrDuplicateName
		}
		if err != nil {
			return err
		}
		return s.event(ctx, tx, audit.RuleCreated, actor, r, now, nil)
	})
	if err != nil {
		return rules.Rule{}, err
	}
	return r, nil
}

// Get returns one rule or resource.ErrNotFound.
func (s *Store) Get(ctx context.Context, id string) (rules.Rule, error) {
	var r rules.Rule
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) (err error) {
		r, err = get(ctx, tx, id)
		return err
	})
	return r, err
}

func likeEscape(s string) string {
	return strings.NewReplacer("\\", "\\\\", "%", "\\%", "_", "\\_").Replace(s)
}

// List returns up to f.Limit+1 rules after f.After, in ID order.
func (s *Store) List(ctx context.Context, f rules.ListFilter) ([]rules.Rule, error) {
	where := []string{"r.id > ?"}
	args := []any{f.After}
	flag := func(col string, v *bool) {
		if v != nil {
			where = append(where, "r."+col+" = ?")
			args = append(args, b2i(*v))
		}
	}
	if f.Archived != nil {
		if *f.Archived {
			where = append(where, "r.archived_at IS NOT NULL")
		} else {
			where = append(where, "r.archived_at IS NULL")
		}
	}
	flag("enabled", f.Enabled)
	flag("confirming", f.Confirming)
	if f.Purpose != "" {
		where = append(where, "r.purpose = ?")
		args = append(args, string(f.Purpose))
	}
	if f.NamePrefix != "" {
		where = append(where, "r.name_key LIKE ? ESCAPE '\\'")
		args = append(args, likeEscape(rules.NameKey(f.NamePrefix))+"%")
	}
	q := selectRule + " WHERE " + strings.Join(where, " AND ") + " ORDER BY r.id"
	if f.Limit > 0 {
		q += " LIMIT " + strconv.Itoa(f.Limit+1)
	}
	var out []rules.Rule
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, q, args...)
		if err != nil {
			return err
		}
		defer func() { _ = rows.Close() }()
		for rows.Next() {
			r, err := scan(rows)
			if err != nil {
				return err
			}
			out = append(out, r)
		}
		return rows.Err()
	})
	return out, err
}

// Update replaces the writable members. A change that alters nothing leaves
// the version alone.
func (s *Store) Update(ctx context.Context, actor audit.Actor, id string, expected int64, f rules.Fields) (rules.Rule, error) {
	f = f.Normalized()
	if err := commitments.Validation(f.Validate()); err != nil {
		return rules.Rule{}, err
	}
	now := s.now().UTC()
	var out rules.Rule
	err := s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		before, err := get(ctx, tx, id)
		if err != nil {
			return err
		}
		if before.Version != expected {
			return &resource.VersionConflictError{Expected: expected, Current: before.Version}
		}
		var changed []string
		add := func(name string, differs bool) {
			if differs {
				changed = append(changed, name)
			}
		}
		add("name", f.Name != before.Name)
		add("expression", f.Expression != before.Expression)
		add("purpose", f.Purpose != before.Purpose)
		add("confirming", f.Confirming != before.Confirming)
		add("priority", f.Priority != before.Priority)
		add("enabled", f.Enabled != before.Enabled)
		if len(changed) == 0 {
			out = before
			return nil
		}
		if _, err := store.UpdateVersioned(ctx, tx, "matching_rules",
			"name = ?, name_key = ?, expression = ?, purpose = ?, confirming = ?, priority = ?, enabled = ?, updated_at = ?", id, expected,
			f.Name, rules.NameKey(f.Name), f.Expression, string(f.Purpose), b2i(f.Confirming), f.Priority, b2i(f.Enabled), store.Timestamp{Time: now}); err != nil {
			if isUnique(err) {
				return rules.ErrDuplicateName
			}
			return err
		}
		if out, err = get(ctx, tx, id); err != nil {
			return err
		}
		slices.Sort(changed)
		return s.event(ctx, tx, audit.RuleUpdated, actor, out, now, map[string]string{"fields": strings.Join(changed, ",")})
	})
	return out, err
}

// SetArchived archives or unarchives a rule. An archived rule is never
// evaluated. Asking for the state it already has changes nothing.
func (s *Store) SetArchived(ctx context.Context, actor audit.Actor, id string, expected int64, archived bool) (rules.Rule, error) {
	now := s.now().UTC()
	var out rules.Rule
	err := s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		before, err := get(ctx, tx, id)
		if err != nil {
			return err
		}
		if before.Version != expected {
			return &resource.VersionConflictError{Expected: expected, Current: before.Version}
		}
		if before.Archived() == archived {
			out = before
			return nil
		}
		var at any
		action := audit.RuleUnarchived
		if archived {
			at, action = store.Timestamp{Time: now}, audit.RuleArchived
		}
		if _, err := store.UpdateVersioned(ctx, tx, "matching_rules", "archived_at = ?, updated_at = ?", id, expected, at, store.Timestamp{Time: now}); err != nil {
			return err
		}
		if out, err = get(ctx, tx, id); err != nil {
			return err
		}
		return s.event(ctx, tx, action, actor, out, now, nil)
	})
	return out, err
}

// Delete removes a rule. The suggestions it created stay, unlinked; the
// engine drops them on its next run as stale (they are never confirmed
// automatically).
func (s *Store) Delete(ctx context.Context, actor audit.Actor, id string, expected int64) error {
	now := s.now().UTC()
	return s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		before, err := get(ctx, tx, id)
		if err != nil {
			return err
		}
		if before.Version != expected {
			return &resource.VersionConflictError{Expected: expected, Current: before.Version}
		}
		if err := store.DeleteVersioned(ctx, tx, "matching_rules", id, expected); err != nil {
			return err
		}
		return s.event(ctx, tx, audit.RuleDeleted, actor, before, now, nil)
	})
}

// Active compiles the rules the engine evaluates, lowest priority number
// first, then by ID. A rule that no longer compiles is skipped and named.
func (s *Store) Active(ctx context.Context) ([]rules.Compiled, []rules.Ref, error) {
	var all []rules.Rule
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, selectRule+" WHERE r.enabled = 1 AND r.archived_at IS NULL AND r.purpose = 'matching' ORDER BY r.priority, r.id")
		if err != nil {
			return err
		}
		defer func() { _ = rows.Close() }()
		for rows.Next() {
			r, err := scan(rows)
			if err != nil {
				return err
			}
			all = append(all, r)
		}
		return rows.Err()
	})
	if err != nil {
		return nil, nil, err
	}
	var out []rules.Compiled
	var skipped []rules.Ref
	for _, r := range all {
		p, err := rules.Compile(r.Expression)
		if err != nil {
			skipped = append(skipped, rules.Ref{ID: r.ID, Version: r.Version})
			continue
		}
		out = append(out, rules.Compiled{ID: r.ID, Version: r.Version, Name: r.Name, Confirming: r.Confirming, Priority: r.Priority, Program: p})
	}
	return out, skipped, nil
}

// RecordRuns replaces each rule's last run in one transaction. A record for a
// rule deleted since the run read it is ignored. Nothing is audited: a run
// changes no rule, and its version stays as it is.
func (s *Store) RecordRuns(ctx context.Context, runs []rules.RunRecord) error {
	if len(runs) == 0 {
		return nil
	}
	type row struct {
		id, outcome, reasons string
		version              int64
		at                   store.Timestamp
		evaluated, matched   sql.NullInt64
		errs                 sql.NullInt64
	}
	rows := make([]row, 0, len(runs))
	for _, r := range runs {
		if !r.Outcome.Valid() {
			return fmt.Errorf("rules: run outcome %q of %s is not known", r.Outcome, r.RuleID)
		}
		if (r.Outcome == rules.RunFailed) != (r.Counts == nil) {
			return fmt.Errorf("rules: run of %s: a failed outcome has no counts and every other outcome has them", r.RuleID)
		}
		reasons := r.Reasons
		if reasons == nil {
			reasons = []string{}
		}
		raw, err := json.Marshal(reasons)
		if err != nil {
			return err
		}
		w := row{id: r.RuleID, outcome: string(r.Outcome), reasons: string(raw), version: r.RuleVersion, at: store.Timestamp{Time: r.At.UTC()}}
		if c := r.Counts; c != nil {
			w.evaluated = sql.NullInt64{Int64: int64(c.Evaluated), Valid: true}
			w.matched = sql.NullInt64{Int64: int64(c.Matched), Valid: true}
			w.errs = sql.NullInt64{Int64: int64(c.Errors), Valid: true}
		}
		rows = append(rows, w)
	}
	return s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		for _, w := range rows {
			if _, err := tx.ExecContext(ctx, "INSERT INTO matching_rule_runs (rule_id, rule_version, ran_at, outcome, evaluated, matched, errors, reasons)"+
				" SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM matching_rules WHERE id = ?)"+
				" ON CONFLICT (rule_id) DO UPDATE SET rule_version = excluded.rule_version, ran_at = excluded.ran_at, outcome = excluded.outcome,"+
				" evaluated = excluded.evaluated, matched = excluded.matched, errors = excluded.errors, reasons = excluded.reasons",
				w.id, w.version, w.at, w.outcome, w.evaluated, w.matched, w.errs, w.reasons, w.id); err != nil {
				return err
			}
		}
		return nil
	})
}
