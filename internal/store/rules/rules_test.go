package rules_test

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
	"github.com/aurimasniekis/go-ledger/internal/domain/rules"
	"github.com/aurimasniekis/go-ledger/internal/store"
	rulestore "github.com/aurimasniekis/go-ledger/internal/store/rules"
)

type recorder struct {
	mu     sync.Mutex
	events []audit.Event
}

func (r *recorder) WriteAudit(_ context.Context, tx *sql.Tx, e audit.Event) error {
	if tx == nil {
		return errors.New("no transaction")
	}
	if err := audit.Validate(e); err != nil {
		return err
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	r.events = append(r.events, e)
	return nil
}

var (
	alice = audit.Actor{Kind: audit.ActorUser, UserID: "01JD3Y4C8V9M2Q7W5R6T0XZBNA"}
	t0    = time.Date(2026, 11, 1, 9, 0, 0, 0, time.UTC)
)

type fixture struct {
	t   *testing.T
	ctx context.Context
	db  *store.DB
	rec *recorder
	rs  *rulestore.Store
}

func open(t *testing.T) *fixture {
	t.Helper()
	ctx := context.Background()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "ledger.db"), store.Options{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	rec := &recorder{}
	n := 0
	return &fixture{t: t, ctx: ctx, db: db, rec: rec, rs: rulestore.New(db, rec, func() time.Time { n++; return t0.Add(time.Duration(n) * time.Minute) }, nil)}
}

// exec runs raw SQL in a write transaction (to store what the API refuses).
func (f *fixture) exec(q string, args ...any) (sql.Result, error) {
	var res sql.Result
	err := f.db.WriteTx(f.ctx, func(ctx context.Context, tx *sql.Tx) (err error) {
		res, err = tx.ExecContext(ctx, q, args...)
		return err
	})
	return res, err
}

func (f *fixture) actions() string {
	var out []string
	for _, e := range f.rec.events {
		out = append(out, string(e.Action)+" "+e.Details["confirming"])
	}
	return strings.Join(out, ", ")
}

func fields(name, expr string) rules.Fields {
	return rules.Fields{Name: name, Expression: expr, Purpose: rules.PurposeMatching, Priority: 100, Enabled: true}
}

func TestCreateGetAndAudit(t *testing.T) {
	f := open(t)
	r, err := f.rs.Create(f.ctx, alice, fields("  Netflix   bill ", " tx.currency == 'EUR' "))
	if err != nil {
		t.Fatal(err)
	}
	if r.Version != 1 || r.Name != "Netflix bill" || r.Expression != "tx.currency == 'EUR'" || !r.Enabled || r.Confirming || r.Archived() || !resource.ValidID(r.ID) {
		t.Fatalf("created %+v", r)
	}
	got, err := f.rs.Get(f.ctx, r.ID)
	if err != nil || got.ID != r.ID || got.Name != r.Name || !got.CreatedAt.Equal(r.CreatedAt) {
		t.Fatalf("Get = %+v, %v", got, err)
	}
	if _, err := f.rs.Get(f.ctx, resource.NewID()); !errors.Is(err, resource.ErrNotFound) {
		t.Fatalf("missing: %v", err)
	}
	if f.actions() != "rule.created false" {
		t.Fatalf("audit %q", f.actions())
	}
	// The audit event names the rule's identifier and the confirming flag,
	// never the expression, the name or a value.
	e := f.rec.events[0]
	if e.TargetType != "rule" || e.TargetID != r.ID {
		t.Errorf("target %s %s", e.TargetType, e.TargetID)
	}
	for k, v := range e.Details {
		if strings.Contains(v, "EUR") || strings.Contains(v, "Netflix") {
			t.Errorf("detail %s=%s holds rule content", k, v)
		}
	}
}

func TestCreateValidation(t *testing.T) {
	f := open(t)
	cases := []struct {
		name string
		f    rules.Fields
		want string
	}{
		{"no name", fields("", "true"), "name"},
		{"bad syntax", fields("a", "tx.currency =="), "expression"},
		{"float", fields("a", "1.5 > 1"), "expression"},
		{"builtin", fields("a", "len(tx.description) > 1"), "expression"},
		{"purpose", rules.Fields{Name: "a", Expression: "true", Purpose: "categorisation", Enabled: true}, "purpose"},
		{"priority", rules.Fields{Name: "a", Expression: "true", Priority: 1001, Enabled: true}, "priority"},
	}
	for _, c := range cases {
		_, err := f.rs.Create(f.ctx, alice, c.f)
		var ve *commitments.ValidationError
		if !errors.As(err, &ve) || ve.Errors[0].Field != c.want && !slices.ContainsFunc(ve.Errors, func(e commitments.FieldError) bool { return e.Field == c.want }) {
			t.Errorf("%s: %v", c.name, err)
		}
	}
	if len(f.rec.events) != 0 {
		t.Errorf("a refused create was audited: %v", f.rec.events)
	}
}

func TestNamesAreUniqueIgnoringCase(t *testing.T) {
	f := open(t)
	a, err := f.rs.Create(f.ctx, alice, fields("Rent", "true"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.rs.Create(f.ctx, alice, fields(" rent ", "true")); !errors.Is(err, rules.ErrDuplicateName) {
		t.Fatalf("duplicate: %v", err)
	}
	b, err := f.rs.Create(f.ctx, alice, fields("Other", "true"))
	if err != nil {
		t.Fatal(err)
	}
	next := b.Fields
	next.Name = "RENT"
	if _, err := f.rs.Update(f.ctx, alice, b.ID, 1, next); !errors.Is(err, rules.ErrDuplicateName) {
		t.Fatalf("rename onto another: %v", err)
	}
	// An archived rule keeps its name until it is renamed.
	if _, err := f.rs.SetArchived(f.ctx, alice, a.ID, 1, true); err != nil {
		t.Fatal(err)
	}
	if _, err := f.rs.Create(f.ctx, alice, fields("rent", "true")); !errors.Is(err, rules.ErrDuplicateName) {
		t.Fatalf("archived name: %v", err)
	}
}

func TestUpdateVersionsAndAudit(t *testing.T) {
	f := open(t)
	r, _ := f.rs.Create(f.ctx, alice, fields("Rent", "true"))
	next := r.Fields
	next.Expression = "tx.currency == 'EUR'"
	next.Confirming = true
	next.Priority = 5
	u, err := f.rs.Update(f.ctx, alice, r.ID, 1, next)
	if err != nil || u.Version != 2 || !u.Confirming || u.Priority != 5 || u.Expression != next.Expression {
		t.Fatalf("Update = %+v, %v", u, err)
	}
	last := f.rec.events[len(f.rec.events)-1]
	if last.Action != audit.RuleUpdated || last.Details["fields"] != "confirming,expression,priority" || last.Details["confirming"] != "true" {
		t.Errorf("update audit %+v", last)
	}
	// Nothing changed: no new version, no audit entry.
	n := len(f.rec.events)
	same, err := f.rs.Update(f.ctx, alice, r.ID, 2, u.Fields)
	if err != nil || same.Version != 2 || len(f.rec.events) != n {
		t.Fatalf("no-op: %+v %v %d", same, err, len(f.rec.events))
	}
	var vc *resource.VersionConflictError
	if _, err := f.rs.Update(f.ctx, alice, r.ID, 1, next); !errors.As(err, &vc) || vc.Current != 2 {
		t.Fatalf("stale: %v", err)
	}
	if _, err := f.rs.Update(f.ctx, alice, resource.NewID(), 1, next); !errors.Is(err, resource.ErrNotFound) {
		t.Fatalf("missing: %v", err)
	}
	bad := next
	bad.Expression = "1.5 > 1"
	if _, err := f.rs.Update(f.ctx, alice, r.ID, 2, bad); err == nil {
		t.Fatal("an expression that breaks the policy was stored")
	}
}

func TestArchiveAndDelete(t *testing.T) {
	f := open(t)
	r, _ := f.rs.Create(f.ctx, alice, fields("Rent", "true"))
	a, err := f.rs.SetArchived(f.ctx, alice, r.ID, 1, true)
	if err != nil || !a.Archived() || a.Version != 2 {
		t.Fatalf("archive: %+v %v", a, err)
	}
	n := len(f.rec.events)
	if again, err := f.rs.SetArchived(f.ctx, alice, r.ID, 2, true); err != nil || again.Version != 2 || len(f.rec.events) != n {
		t.Fatalf("archive again: %+v %v", again, err)
	}
	u, err := f.rs.SetArchived(f.ctx, alice, r.ID, 2, false)
	if err != nil || u.Archived() || u.Version != 3 {
		t.Fatalf("unarchive: %+v %v", u, err)
	}
	var vc *resource.VersionConflictError
	if err := f.rs.Delete(f.ctx, alice, r.ID, 1); !errors.As(err, &vc) {
		t.Fatalf("stale delete: %v", err)
	}
	if err := f.rs.Delete(f.ctx, alice, r.ID, 3); err != nil {
		t.Fatal(err)
	}
	if err := f.rs.Delete(f.ctx, alice, r.ID, 3); !errors.Is(err, resource.ErrNotFound) {
		t.Fatalf("second delete: %v", err)
	}
	if got := f.actions(); got != "rule.created false, rule.archived false, rule.unarchived false, rule.deleted false" {
		t.Errorf("audit %q", got)
	}
}

func TestListFiltersAndPaging(t *testing.T) {
	f := open(t)
	var ids []string
	for i, name := range []string{"Alpha", "Alpine", "Beta", "Gamma"} {
		fl := fields(name, "true")
		fl.Confirming = i == 2
		fl.Enabled = i != 3
		r, err := f.rs.Create(f.ctx, alice, fl)
		if err != nil {
			t.Fatal(err)
		}
		ids = append(ids, r.ID)
	}
	if _, err := f.rs.SetArchived(f.ctx, alice, ids[1], 1, true); err != nil {
		t.Fatal(err)
	}
	flag := func(v bool) *bool { return &v }
	names := func(f2 rules.ListFilter) string {
		t.Helper()
		out, err := f.rs.List(f.ctx, f2)
		if err != nil {
			t.Fatal(err)
		}
		var ns []string
		for _, r := range out {
			ns = append(ns, r.Name)
		}
		return strings.Join(ns, ",")
	}
	for _, c := range []struct {
		f    rules.ListFilter
		want string
	}{
		{rules.ListFilter{}, "Alpha,Alpine,Beta,Gamma"},
		{rules.ListFilter{Archived: flag(true)}, "Alpine"},
		{rules.ListFilter{Archived: flag(false)}, "Alpha,Beta,Gamma"},
		{rules.ListFilter{Enabled: flag(false)}, "Gamma"},
		{rules.ListFilter{Confirming: flag(true)}, "Beta"},
		{rules.ListFilter{NamePrefix: "AL"}, "Alpha,Alpine"},
		{rules.ListFilter{NamePrefix: "al_"}, ""},
		{rules.ListFilter{Purpose: rules.PurposeMatching, Limit: 2}, "Alpha,Alpine,Beta"},
		{rules.ListFilter{After: ids[1]}, "Beta,Gamma"},
	} {
		if got := names(c.f); got != c.want {
			t.Errorf("%+v: %q, want %q", c.f, got, c.want)
		}
	}
}

func TestActiveOrdersByPriorityAndSkipsInactive(t *testing.T) {
	f := open(t)
	mk := func(name string, priority int, enabled, confirming bool) rules.Rule {
		fl := fields(name, "tx.currency == 'EUR'")
		fl.Priority, fl.Enabled, fl.Confirming = priority, enabled, confirming
		r, err := f.rs.Create(f.ctx, alice, fl)
		if err != nil {
			t.Fatal(err)
		}
		return r
	}
	late := mk("late", 50, true, false)
	first := mk("first", 5, true, true)
	mk("disabled", 1, false, false)
	gone := mk("archived", 2, true, false)
	if _, err := f.rs.SetArchived(f.ctx, alice, gone.ID, 1, true); err != nil {
		t.Fatal(err)
	}
	// A stored expression that no longer compiles (written under an older
	// policy) is skipped and named, never evaluated.
	old := resource.NewID()
	if _, err := f.exec("INSERT INTO matching_rules (id, name, name_key, expression, created_at, updated_at) VALUES (?, 'old', 'old', '1.5 > 1', ?, ?)",
		old, "2026-11-01T09:00:00.000000000Z", "2026-11-01T09:00:00.000000000Z"); err != nil {
		t.Fatal(err)
	}
	out, skipped, err := f.rs.Active(f.ctx)
	if err != nil || !slices.Equal(skipped, []rules.Ref{{ID: old, Version: 1}}) || len(out) != 2 {
		t.Fatalf("Active = %d rules, %v skipped, %v", len(out), skipped, err)
	}
	if out[0].ID != first.ID || !out[0].Confirming || out[1].ID != late.ID || out[0].Program == nil || out[0].Version != first.Version {
		t.Errorf("order %+v", out)
	}
}

func TestSchemaRefusesWhatTheDomainRefuses(t *testing.T) {
	f := open(t)
	const ts = "2026-11-01T09:00:00.000000000Z"
	for i, q := range []string{
		"INSERT INTO matching_rules (id, name, name_key, expression, purpose, created_at, updated_at) VALUES (?, 'a', 'a', 'true', 'categorisation', ?, ?)",
		"INSERT INTO matching_rules (id, name, name_key, expression, priority, created_at, updated_at) VALUES (?, 'a', 'a', 'true', 1001, ?, ?)",
		"INSERT INTO matching_rules (id, name, name_key, expression, confirming, created_at, updated_at) VALUES (?, 'a', 'a', 'true', 2, ?, ?)",
		fmt.Sprintf("INSERT INTO matching_rules (id, name, name_key, expression, created_at, updated_at) VALUES (?, 'a', 'a', '%s', ?, ?)", strings.Repeat("x", 1001)),
		"INSERT INTO matching_rules (id, name, name_key, expression, created_at, updated_at) VALUES (?, 'a', 'a', '', ?, ?)",
	} {
		if _, err := f.exec(q, resource.NewID(), ts, ts); err == nil {
			t.Errorf("case %d accepted", i)
		}
	}
}

// A rule has no last run until one is recorded; a record replaces the earlier
// one, keeps the rule's version and audits nothing, survives reopening the
// database, is ignored for a rule deleted meanwhile and goes with its rule.
func TestRecordRunsLastRun(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "ledger.db")
	db, err := store.Open(ctx, path, store.Options{})
	if err != nil {
		t.Fatal(err)
	}
	rec := &recorder{}
	rs := rulestore.New(db, rec, func() time.Time { return t0 }, nil)
	a, err := rs.Create(ctx, alice, fields("a", "tx.currency == 'EUR'"))
	if err != nil {
		t.Fatal(err)
	}
	b, err := rs.Create(ctx, alice, fields("b", "tx.currency == 'EUR'"))
	if err != nil {
		t.Fatal(err)
	}
	if got, _ := rs.Get(ctx, a.ID); got.LastRun != nil {
		t.Fatalf("never run: %+v", got.LastRun)
	}
	audited := len(rec.events)

	at := t0.Add(time.Hour)
	runs := []rules.RunRecord{
		{RuleID: a.ID, LastRun: rules.LastRun{At: at, RuleVersion: 1, Outcome: rules.RunIncomplete, Counts: &rules.RunCounts{Evaluated: 7, Matched: 2, Errors: 1},
			Reasons: []string{"evaluation_errors"}}},
		{RuleID: b.ID, LastRun: rules.LastRun{At: at, RuleVersion: 1, Outcome: rules.RunFailed, Reasons: []string{rules.ReasonRunFailed}}},
		{RuleID: resource.NewID(), LastRun: rules.LastRun{At: at, RuleVersion: 1, Outcome: rules.RunComplete, Counts: &rules.RunCounts{}}}, // deleted meanwhile
	}
	if err := rs.RecordRuns(ctx, runs); err != nil {
		t.Fatal(err)
	}
	if len(rec.events) != audited {
		t.Errorf("recording a run audited %d events", len(rec.events)-audited)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}

	// A restart: a new store on the same file.
	db, err = store.Open(ctx, path, store.Options{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	rs = rulestore.New(db, rec, func() time.Time { return t0 }, nil)
	got, err := rs.Get(ctx, a.ID)
	if err != nil {
		t.Fatal(err)
	}
	want := rules.LastRun{At: at, RuleVersion: 1, Outcome: rules.RunIncomplete, Counts: &rules.RunCounts{Evaluated: 7, Matched: 2, Errors: 1}, Reasons: []string{"evaluation_errors"}}
	if lr := got.LastRun; lr == nil || !lr.At.Equal(want.At) || lr.RuleVersion != 1 || lr.Outcome != want.Outcome || *lr.Counts != *want.Counts || !slices.Equal(lr.Reasons, want.Reasons) {
		t.Fatalf("after reopening: %+v", lr)
	}
	if got.Version != a.Version {
		t.Errorf("recording changed the rule's version: %d, want %d", got.Version, a.Version)
	}
	list, err := rs.List(ctx, rules.ListFilter{})
	if err != nil || len(list) != 2 {
		t.Fatalf("list %v %v", list, err)
	}
	for _, r := range list {
		if r.ID == b.ID && (r.LastRun == nil || r.LastRun.Outcome != rules.RunFailed || r.LastRun.Counts != nil || !slices.Equal(r.LastRun.Reasons, []string{rules.ReasonRunFailed})) {
			t.Errorf("failed run in the list: %+v", r.LastRun)
		}
	}
	var n int
	if err := db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "SELECT count(*) FROM matching_rule_runs").Scan(&n)
	}); err != nil || n != 2 {
		t.Fatalf("rows %d %v: the record of a deleted rule must be ignored", n, err)
	}

	// A later run replaces the outcome.
	later := at.Add(time.Hour)
	if err := rs.RecordRuns(ctx, []rules.RunRecord{{RuleID: a.ID, LastRun: rules.LastRun{At: later, RuleVersion: 1, Outcome: rules.RunComplete, Counts: &rules.RunCounts{Evaluated: 3}}}}); err != nil {
		t.Fatal(err)
	}
	if got, _ := rs.Get(ctx, a.ID); got.LastRun == nil || got.LastRun.Outcome != rules.RunComplete || !got.LastRun.At.Equal(later) || len(got.LastRun.Reasons) != 0 || got.LastRun.Reasons == nil {
		t.Errorf("replaced: %+v", got.LastRun)
	}

	// Refused before writing: an unknown outcome, counts on a failure, none
	// on a success.
	for i, r := range []rules.LastRun{
		{At: later, RuleVersion: 1, Outcome: "odd", Counts: &rules.RunCounts{}},
		{At: later, RuleVersion: 1, Outcome: rules.RunFailed, Counts: &rules.RunCounts{}, Reasons: []string{rules.ReasonRunFailed}},
		{At: later, RuleVersion: 1, Outcome: rules.RunComplete},
	} {
		if err := rs.RecordRuns(ctx, []rules.RunRecord{{RuleID: a.ID, LastRun: r}}); err == nil {
			t.Errorf("case %d accepted", i)
		}
	}

	// Deleting the rule removes its run.
	if err := rs.Delete(ctx, alice, a.ID, a.Version); err != nil {
		t.Fatal(err)
	}
	if err := db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "SELECT count(*) FROM matching_rule_runs WHERE rule_id = ?", a.ID).Scan(&n)
	}); err != nil || n != 0 {
		t.Errorf("run rows of a deleted rule: %d %v", n, err)
	}
}

// The schema holds a run to its shape: counts exactly when not failed,
// reasons exactly when not complete, matched and errors within evaluated.
func TestSchemaRefusesMalformedRuns(t *testing.T) {
	f := open(t)
	r, err := f.rs.Create(f.ctx, alice, fields("a", "true"))
	if err != nil {
		t.Fatal(err)
	}
	const ts = "2026-11-01T09:00:00.000000000Z"
	ins := "INSERT INTO matching_rule_runs (rule_id, rule_version, ran_at, outcome, evaluated, matched, errors, reasons) VALUES (?, 1, ?, "
	for i, q := range []string{
		"'failed', 1, 0, 0, '[\"run_failed\"]')",
		"'complete', NULL, NULL, NULL, '[]')",
		"'complete', 1, 0, 0, '[\"x\"]')",
		"'incomplete', 1, 0, 0, '[]')",
		"'complete', 1, 2, 0, '[]')",
		"'complete', 1, 0, 2, '[]')",
		"'complete', 1, NULL, 0, '[]')",
		"'done', 1, 0, 0, '[]')",
		"'complete', 1, 0, 0, '{}')",
	} {
		if _, err := f.exec(ins+q, r.ID, ts); err == nil {
			t.Errorf("case %d accepted", i)
		}
	}
	if _, err := f.exec(ins+"'incomplete', 3, 1, 1, '[\"evaluation_errors\"]')", r.ID, ts); err != nil {
		t.Errorf("a well-formed run: %v", err)
	}
}
