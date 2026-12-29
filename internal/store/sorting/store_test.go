package sorting

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/merchants"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/organisation"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
	"github.com/aurimasniekis/go-ledger/internal/domain/sorting"
	"github.com/aurimasniekis/go-ledger/internal/store"
)

var (
	alice = audit.Actor{Kind: audit.ActorUser, UserID: "01JD3Y4C8V9M2Q7W5R6T0XZBNA"}
	t0    = time.Date(2026, 12, 1, 9, 0, 0, 0, time.UTC)
)

// recorder refuses an audit event the log would refuse.
type recorder struct{ actions []string }

func (r *recorder) WriteAudit(_ context.Context, tx *sql.Tx, e audit.Event) error {
	if tx == nil {
		return errors.New("no transaction")
	}
	r.actions = append(r.actions, string(e.Action))
	return audit.Validate(e)
}

type fixture struct {
	*testing.T
	ctx context.Context
	db  *store.DB
	s   *Store
	rec *recorder
	now time.Time
	n   int
}

const (
	accountID = "01JZ0000000000000000000011"
	otherID   = "01JZ0000000000000000000012"
)

func open(t *testing.T) *fixture {
	t.Helper()
	f := &fixture{T: t, ctx: t.Context(), now: t0, rec: &recorder{}}
	var err error
	if f.db, err = store.Open(f.ctx, filepath.Join(t.TempDir(), "ledger.db"), store.Options{}); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = f.db.Close() })
	f.s = New(f.db, f.rec, func() time.Time { return f.now }, nil)
	f.exec("INSERT INTO bank_connections VALUES('01JZ0000000000000000000010','fake','fake-app','app','sandbox','all','Fake Bank','Fake Bank','FI','active',NULL,'fake-session-1','2026-07-01T00:00:00.000000000Z','2026-01-05T03:04:05.000000000Z','','','2026-01-05T03:04:05.000000000Z','2026-01-05T03:04:05.000000000Z',2,NULL,'')")
	for _, id := range []string{accountID, otherID} {
		f.exec("INSERT INTO bank_accounts (id, connection_id, provider, external_id, currency, first_seen_at, last_seen_at) VALUES (?, '01JZ0000000000000000000010', 'fake', ?, 'EUR', '2026-01-05T03:04:05.000000000Z', '2026-01-05T03:04:05.000000000Z')", id, id)
	}
	return f
}

func (f *fixture) ok(err error) {
	f.Helper()
	if err != nil {
		f.Fatal(err)
	}
}

func (f *fixture) exec(q string, args ...any) {
	f.Helper()
	f.ok(f.db.WriteTx(f.ctx, func(ctx context.Context, tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, q, args...)
		return err
	}))
}

func (f *fixture) count(q string, args ...any) int {
	f.Helper()
	var n int
	f.ok(f.db.ReadTx(f.ctx, func(ctx context.Context, tx *sql.Tx) (err error) {
		n, err = count(ctx, tx, q, args...)
		return err
	}))
	return n
}

// pay stores a transaction in EUR and returns its ID.
func (f *fixture) pay(text, amount, date string) string {
	f.Helper()
	return f.payTo(accountID, text, "", amount, date)
}

func (f *fixture) payTo(account, text, party, amount, date string) string {
	f.Helper()
	f.n++
	id, ref := resource.NewID(), fmt.Sprintf("ref-%d", f.n)
	f.exec("INSERT INTO bank_transactions (id, account_id, provider, dedupe_key, key_kind, entry_reference, booking_status, provider_status, source_amount, source_currency, booking_date, raw_description, counterparty_name, imported_at, last_seen_at)"+
		" VALUES (?, ?, 'fake', ?, 'entry_reference', ?, 'booked', 'BOOK', ?, 'EUR', ?, ?, ?, ?, ?)", id, account, "ref:"+ref+"#1", ref, amount, date, text, party, ts(f.now), ts(f.now))
	return id
}

func (f *fixture) category(name string) string {
	f.Helper()
	d, err := f.s.org.CreateDefinition(f.ctx, alice, organisation.KindCategory, organisation.Fields{Name: name})
	f.ok(err)
	return d.ID
}

func (f *fixture) label(name string) string {
	f.Helper()
	d, err := f.s.org.CreateDefinition(f.ctx, alice, organisation.KindLabel, organisation.Fields{Name: name})
	f.ok(err)
	return d.ID
}

func (f *fixture) merchant(name string) string {
	f.Helper()
	e, err := f.s.merchants.CreateEntity(f.ctx, alice, name, nil)
	f.ok(err)
	return e.ID
}

// looked records that a lookup named the merchant.
func (f *fixture) looked(id, name string) {
	f.Helper()
	_, err := f.s.merchants.RecordAnswer(f.ctx, banking.TransactionID(id), merchants.Answer{Status: merchants.StatusIdentified, Name: name, Source: "curated", Confidence: 900})
	f.ok(err)
}

func (f *fixture) choose(id, category string) {
	f.Helper()
	_, err := f.s.org.SetCategory(f.ctx, alice, organisation.ObjectRef{Type: organisation.ObjectTransaction, ID: id}, &category)
	f.ok(err)
}

func (f *fixture) held(id string) sorting.Stored {
	f.Helper()
	var out sorting.Stored
	f.ok(f.db.ReadTx(f.ctx, func(ctx context.Context, tx *sql.Tx) error {
		got, err := f.s.load(ctx, tx, []string{id})
		if err == nil && got[id] == nil {
			err = errors.New("no such transaction")
		}
		if err == nil {
			out = *got[id]
		}
		return err
	}))
	return out
}

func eur(s string) *money.Money { m := money.MustParse(s, "EUR"); return &m }

func (f *fixture) rule(m sorting.Match, set sorting.Set) sorting.Rule {
	f.Helper()
	rs, err := f.s.SaveRules(f.ctx, alice, []sorting.Fields{{Match: m, Set: set, Enabled: true}}, sorting.MadeByPerson, nil)
	f.ok(err)
	return rs[0]
}

// run applies rules as a person who confirmed the count.
func (f *fixture) run(scope sorting.Scope) (sorting.Run, []string) {
	f.Helper()
	ids, err := f.s.Plan(f.ctx, scope)
	f.ok(err)
	r, err := f.s.StartRun(f.ctx, alice, sorting.RunRules, sorting.TriggerPerson, len(ids))
	f.ok(err)
	f.ok(f.s.ApplyRules(f.ctx, r, scope, ids))
	r, err = f.s.EndRun(f.ctx, alice, r.ID, sorting.RunFinished, "")
	f.ok(err)
	return r, ids
}

func TestRules(t *testing.T) {
	f := open(t)
	fuel, snacks, trip := f.category("Fuel"), f.category("Snacks"), f.label("trip")
	voltra := f.merchant("Voltra")

	below := f.rule(sorting.Match{MerchantID: voltra, AmountBelow: eur("15.00")}, sorting.Set{CategoryID: snacks, LabelIDs: []string{trip}})
	from := f.rule(sorting.Match{MerchantID: voltra, AmountFrom: eur("15.00"), Direction: sorting.DirectionOut}, sorting.Set{CategoryID: fuel, Title: "Fuel at Voltra"})
	words := f.rule(sorting.Match{Words: "VOLTRA  Riverside"}, sorting.Set{MerchantID: voltra})
	got, err := f.s.Rule(f.ctx, below.ID)
	if err != nil || got.Match.AmountBelow.String() != eur("15.00").String() || got.Match.AmountFrom != nil || !slices.Equal(got.Set.LabelIDs, []string{trip}) || got.MerchantName != "Voltra" || got.MadeBy != sorting.MadeByPerson {
		t.Fatalf("%+v %v", got, err)
	}
	if words.Match.Words != "voltra riverside" || words.SetMerchantName != "Voltra" || from.Set.Title != "Fuel at Voltra" {
		t.Errorf("%+v", words)
	}

	// A contradiction names the other rule, also on a change.
	var conflict *sorting.ConflictError
	_, err = f.s.SaveRules(f.ctx, alice, []sorting.Fields{{Match: sorting.Match{MerchantID: voltra, AmountBelow: eur("10")}, Set: sorting.Set{CategoryID: fuel}, Enabled: true}}, sorting.MadeByPerson, nil)
	if !errors.As(err, &conflict) || conflict.Rule.ID != below.ID {
		t.Errorf("no conflict: %v", err)
	}
	if n := f.count("SELECT count(*) FROM sorting_rules"); n != 3 {
		t.Errorf("%d rules after a refused one", n)
	}

	var invalid *commitments.ValidationError
	for name, fields := range map[string]sorting.Fields{
		"unknown category": {Match: sorting.Match{MerchantID: voltra}, Set: sorting.Set{CategoryID: resource.NewID()}},
		"unknown merchant": {Match: sorting.Match{MerchantID: resource.NewID()}, Set: sorting.Set{CategoryID: fuel}},
		"unknown label":    {Match: sorting.Match{MerchantID: voltra}, Set: sorting.Set{LabelIDs: []string{resource.NewID()}}},
		"nothing":          {Match: sorting.Match{MerchantID: voltra}},
	} {
		if _, err := f.s.SaveRules(f.ctx, alice, []sorting.Fields{fields}, sorting.MadeByPerson, nil); !errors.As(err, &invalid) {
			t.Errorf("%s: %v", name, err)
		}
	}

	changed, err := f.s.UpdateRule(f.ctx, alice, below.ID, below.Version, func(x sorting.Fields) sorting.Fields { x.Set.LabelIDs = nil; return x })
	if err != nil || changed.Version != 2 || len(changed.Set.LabelIDs) != 0 {
		t.Errorf("%+v %v", changed, err)
	}
	var stale *resource.VersionConflictError
	if err := f.s.DeleteRule(f.ctx, alice, below.ID, 1); !errors.As(err, &stale) {
		t.Errorf("deleted a changed rule: %v", err)
	}
	f.ok(f.s.DeleteRule(f.ctx, alice, below.ID, 2))
	if _, err := f.s.Rule(f.ctx, below.ID); !errors.Is(err, resource.ErrNotFound) {
		t.Errorf("still there: %v", err)
	}
}

func TestReplacedDefinitionsTakeTheirRulesAlong(t *testing.T) {
	f := open(t)
	fuel, petrol, trip, travel := f.category("Fuel"), f.category("Petrol"), f.label("trip"), f.label("travel")
	voltra, kiosk := f.merchant("Voltra"), f.merchant("Kiosk")
	del := func(k organisation.Kind, id, to string) (organisation.DeleteResult, error) {
		return f.s.org.DeleteDefinition(f.ctx, alice, k, id, 1, to)
	}
	first := f.rule(sorting.Match{MerchantID: voltra}, sorting.Set{CategoryID: fuel, LabelIDs: []string{trip}})
	double := f.rule(sorting.Match{Words: "voltra"}, sorting.Set{LabelIDs: []string{trip}})
	other := f.rule(sorting.Match{Words: "voltra"}, sorting.Set{LabelIDs: []string{travel}})

	var used *organisation.InUseError
	if _, err := del(organisation.KindLabel, trip, ""); !errors.As(err, &used) || !slices.Equal(used.RuleIDs, []string{first.ID, double.ID}) ||
		err.Error() != "the definition is used by 2 sorting rules: archive it instead, or name a replacement (reassign_to)" {
		t.Errorf("a label in use: %v", err)
	}
	if r, err := del(organisation.KindLabel, trip, travel); err != nil || r.Rules != 2 {
		t.Errorf("%+v %v", r, err)
	}
	if r, err := del(organisation.KindCategory, fuel, petrol); err != nil || r.Rules != 1 {
		t.Errorf("%+v %v", r, err)
	}
	rules, err := f.s.Rules(f.ctx)
	if err != nil || len(rules) != 2 || rules[0].ID != first.ID || rules[1].ID != other.ID {
		t.Fatalf("the equal rule is not removed: %+v %v", rules, err)
	}
	if r := rules[0]; r.Set.CategoryID != petrol || !slices.Equal(r.Set.LabelIDs, []string{travel}) || r.Version != 3 {
		t.Errorf("not moved: %+v", r)
	}

	// Saving never lets two rules contradict each other, so this pair is made
	// by hand: nothing changes then.
	coffee, drinks := f.category("Coffee"), f.category("Drinks")
	a := f.rule(sorting.Match{MerchantID: kiosk}, sorting.Set{CategoryID: coffee, Title: "Kiosk"})
	b := f.rule(sorting.Match{MerchantID: kiosk}, sorting.Set{CategoryID: coffee})
	f.exec("UPDATE sorting_rules SET set_title = 'Another title' WHERE id = ?", b.ID)
	var conflict *sorting.ConflictError
	if _, err := del(organisation.KindCategory, coffee, drinks); !errors.As(err, &conflict) || conflict.Rule.ID != b.ID {
		t.Errorf("no conflict: %v", err)
	}
	if r, err := f.s.Rule(f.ctx, a.ID); err != nil || r.Set.CategoryID != coffee || r.Version != 1 {
		t.Errorf("changed by a refused delete: %+v %v", r, err)
	}
}

func TestRulesRunAndUndo(t *testing.T) {
	f := open(t)
	fuel, snacks, misc, trip := f.category("Fuel"), f.category("Snacks"), f.category("Misc"), f.label("trip")
	voltra := f.merchant("Voltra")
	tank := f.pay("CARD 1 Voltra Riverside", "-58.20", "2026-11-20")
	limit := f.pay("CARD 2 Voltra Harbour", "-15.00", "2026-11-21")
	snack := f.pay("CARD 3 Voltra Harbour", "-14.99", "2026-11-22")
	mine := f.pay("CARD 4 Voltra Harbour", "-3.00", "2026-11-23")
	other := f.pay("CARD 5 Greenbasket", "-9.00", "2026-11-24")
	back := f.pay("CARD 6 Voltra Harbour refund", "3.00", "2026-11-25")
	for _, id := range []string{tank, limit, snack, mine, back} {
		f.looked(id, "Voltra")
	}
	f.choose(mine, misc)
	_, err := f.s.org.ApplyAutomatic(f.ctx, audit.System, organisation.ObjectRef{Type: organisation.ObjectTransaction, ID: snack}, organisation.Automatic{Origin: organisation.OriginModel, Source: "earlier", CategoryID: &fuel})
	f.ok(err)
	f.now = f.now.Add(time.Hour)
	f.rule(sorting.Match{MerchantID: voltra, AmountBelow: eur("15.00"), Direction: sorting.DirectionOut}, sorting.Set{CategoryID: snacks, LabelIDs: []string{trip}})
	f.rule(sorting.Match{MerchantID: voltra, AmountFrom: eur("15.00"), Direction: sorting.DirectionOut}, sorting.Set{CategoryID: fuel, Title: "Fuel at Voltra"})

	// Old payments wait for the person: the pass after a refresh leaves them.
	if ids, err := f.s.Plan(f.ctx, sorting.Scope{New: true}); err != nil || len(ids) != 0 {
		t.Errorf("a refresh would change %v %v", ids, err)
	}
	later := f.pay("CARD 7 Voltra Riverside", "-61.00", "2026-12-01")
	f.looked(later, "Voltra")
	if ids, err := f.s.Plan(f.ctx, sorting.Scope{New: true}); err != nil || !slices.Equal(ids, []string{later}) {
		t.Errorf("new payments: %v %v", ids, err)
	}

	r, ids := f.run(sorting.Scope{})
	if want := []string{later, mine, snack, limit, tank}; !slices.Equal(ids, want) {
		t.Fatalf("plan %v, want %v", ids, want)
	}
	if r.Done != 5 || r.Changed != 5 || r.State != sorting.RunFinished || r.EndedAt == nil {
		t.Errorf("%+v", r)
	}
	for id, want := range map[string]string{tank: fuel, limit: fuel, snack: snacks, mine: misc, later: fuel, other: "", back: ""} {
		if got := f.held(id).Category.Value; got != want {
			t.Errorf("%s has category %q, want %q", f.held(id).Text, got, want)
		}
	}
	if st := f.held(mine); st.Label(trip).Origin != organisation.OriginRule || st.Category.Origin != organisation.OriginUser {
		t.Errorf("the person's payment: %+v", st)
	}
	if st := f.held(tank); st.Title.Value != "Fuel at Voltra" || st.Title.Origin != organisation.OriginRule {
		t.Errorf("title %+v", st.Title)
	}
	if again, err := f.s.Plan(f.ctx, sorting.Scope{}); err != nil || len(again) != 0 {
		t.Errorf("a second run would change %v %v", again, err)
	}

	changes, err := f.s.Changes(f.ctx, r.ID, "", "", 3)
	if err != nil || len(changes) != 4 {
		t.Fatalf("%d changes, %v", len(changes), err)
	}
	last := changes[2]
	rest, err := f.s.Changes(f.ctx, r.ID, last.TransactionID, string(last.Field), 50)
	f.ok(err)
	all := append(changes[:3:3], rest...)
	if len(all) != 9 {
		t.Errorf("%d changes in two pages", len(all))
	}
	i := slices.IndexFunc(all, func(c sorting.Change) bool { return c.TransactionID == snack && c.Field == sorting.FieldCategory })
	if c := all[i]; len(c.Before) != 1 || c.Before[0].Name != "Fuel" || c.After[0].Name != "Snacks" || !c.Stands {
		t.Errorf("%+v", c)
	}

	// The person changes one value, undoes another one, then all.
	f.choose(limit, misc)
	if by, _, err := f.s.Results(f.ctx, "2026-11-21", "2026-11-22", sorting.ByPerson); err != nil || len(by) != 1 || by[0].Said != fuel || by[0].SaidBy != sorting.ByRule {
		t.Errorf("who said what the person changed: %+v %v", by, err)
	}
	if u, err := f.s.Undo(f.ctx, alice, r.ID, later, sorting.FieldTitle); err != nil || u.Restored != 1 {
		t.Errorf("%+v %v", u, err)
	}
	if _, err := f.s.Undo(f.ctx, alice, r.ID, later, sorting.FieldTitle); !errors.Is(err, sorting.ErrUndone) {
		t.Errorf("undone twice: %v", err)
	}
	if _, err := f.s.Undo(f.ctx, alice, r.ID, limit, sorting.FieldCategory); !errors.Is(err, sorting.ErrChangedSince) {
		t.Errorf("undid a person's value: %v", err)
	}
	if ids, err := f.s.Plan(f.ctx, sorting.Scope{}); err != nil || len(ids) != 0 {
		t.Errorf("an undone value would come back: %v %v", ids, err)
	}
	u, err := f.s.Undo(f.ctx, alice, r.ID, "", "")
	if err != nil || u.Restored != 7 || u.Left != 1 {
		t.Errorf("%+v %v", u, err)
	}
	for id, want := range map[string]string{tank: "", limit: misc, snack: fuel, mine: misc, later: ""} {
		if got := f.held(id).Category.Value; got != want {
			t.Errorf("after the undo %s has category %q, want %q", f.held(id).Text, got, want)
		}
	}
	if st := f.held(snack); st.Category.Origin != organisation.OriginModel || st.Category.Source != "earlier" {
		t.Errorf("not put back as it was: %+v", st.Category)
	}
	if n := f.count("SELECT count(*) FROM label_assignments"); n != 0 {
		t.Errorf("%d labels stay", n)
	}
	if _, err := f.s.Undo(f.ctx, alice, r.ID, "", ""); !errors.Is(err, sorting.ErrUndone) {
		t.Errorf("undone twice: %v", err)
	}
	if ids, err := f.s.Plan(f.ctx, sorting.Scope{}); err != nil || len(ids) != 0 {
		t.Errorf("the undone run would come back: %v %v", ids, err)
	}
}

func TestOneRunAtATime(t *testing.T) {
	f := open(t)
	r, err := f.s.StartRun(f.ctx, alice, sorting.RunRules, sorting.TriggerPerson, 3)
	f.ok(err)
	if _, err := f.s.StartRun(f.ctx, alice, sorting.RunRules, sorting.TriggerRefresh, 3); !errors.Is(err, sorting.ErrRunning) {
		t.Errorf("two runs: %v", err)
	}
	if _, err := f.s.Undo(f.ctx, alice, r.ID, "", ""); !errors.Is(err, sorting.ErrStillRunning) {
		t.Errorf("undone while it runs: %v", err)
	}
	id := f.pay("Voltra", "-1", "2026-12-01")
	fuel := f.category("Fuel")
	f.rule(sorting.Match{Words: "voltra"}, sorting.Set{CategoryID: fuel})
	if _, err := f.s.EndRun(f.ctx, alice, r.ID, sorting.RunStopped, sorting.ReasonPerson); err != nil {
		t.Fatal(err)
	}
	if err := f.s.ApplyRules(f.ctx, r, sorting.Scope{}, []string{id}); !errors.Is(err, sorting.ErrNotRunning) || f.held(id).Category.Value != "" {
		t.Errorf("a stopped run went on: %v", err)
	}
	r, err = f.s.StartRun(f.ctx, alice, sorting.RunRules, sorting.TriggerPerson, 3)
	f.ok(err)
	f.ok(f.s.Recover(f.ctx))
	if r, err = f.s.Run(f.ctx, r.ID); err != nil || r.State != sorting.RunInterrupted {
		t.Errorf("%+v %v", r, err)
	}
	if rs, err := f.s.Runs(f.ctx, sorting.RunRules, "", 1); err != nil || len(rs) != 2 || rs[0].ID != r.ID {
		t.Errorf("%+v %v", rs, err)
	}
}

func TestPendingTransactionsHandOver(t *testing.T) {
	f := open(t)
	fuel, snacks := f.category("Fuel"), f.category("Snacks")
	pending := f.pay("Voltra", "-5", "2026-12-01")
	booked := f.pay("Voltra booked", "-5", "2026-12-02")
	f.looked(booked, "Voltra")
	voltra := f.merchant("Voltra")
	f.looked(booked, "Voltra")
	f.exec("UPDATE bank_transactions SET superseded_by = ? WHERE id = ?", booked, pending)
	f.choose(pending, snacks)
	f.now = f.now.Add(time.Minute)
	f.rule(sorting.Match{MerchantID: voltra}, sorting.Set{CategoryID: fuel})
	if ids, err := f.s.Plan(f.ctx, sorting.Scope{}); err != nil || len(ids) != 0 {
		t.Errorf("the choice on the pending transaction is lost: %v %v", ids, err)
	}
	if st := f.held(booked); st.Category.Value != snacks || !st.Category.Inherited {
		t.Errorf("%+v", st.Category)
	}
}

func TestLearnFromChoices(t *testing.T) {
	f := open(t)
	fuel, snacks := f.category("Fuel"), f.category("Snacks")
	voltra := f.merchant("Voltra")
	pay := func(amount string) string {
		id := f.pay("Voltra", amount, "2026-12-01")
		f.looked(id, "Voltra")
		return id
	}
	first, second, third := pay("-58.20"), pay("-8.40"), pay("-61.00")

	f.choose(first, fuel)
	l, err := f.s.Learn(f.ctx, first)
	if err != nil || l.Make == nil || l.Make.Match.MerchantID != voltra || l.Make.Set.CategoryID != fuel {
		t.Fatalf("%+v %v", l, err)
	}
	made, err := f.s.SaveRules(f.ctx, alice, []sorting.Fields{*l.Make}, sorting.MadeByLearned, l.Replaces)
	f.ok(err)

	f.choose(second, snacks)
	l, err = f.s.Learn(f.ctx, second)
	if err != nil || l.Make != nil || len(l.Propose) != 2 || l.Limit == nil || !slices.Equal(l.Replaces, []string{made[0].ID}) {
		t.Fatalf("%+v %v", l, err)
	}
	p, err := f.s.Try(f.ctx, []sorting.Rule{{ID: "new-1", Fields: l.Propose[0]}, {ID: "new-2", Fields: l.Propose[1]}}, l.Replaces)
	if err != nil || p.Changes != 1 || p.Fits != 2 || len(p.Items) != 3 {
		t.Errorf("%+v %v", p, err)
	}
	if _, err := f.s.SaveRules(f.ctx, alice, l.Propose, sorting.MadeByPerson, l.Replaces); err != nil {
		t.Fatal(err)
	}
	if n := f.count("SELECT count(*) FROM sorting_rules"); n != 2 {
		t.Errorf("%d rules", n)
	}
	if _, ids := f.run(sorting.Scope{}); !slices.Equal(ids, []string{third}) {
		t.Errorf("%v", ids)
	}
	if uses, err := f.s.Uses(f.ctx); err != nil || len(uses) != 1 {
		t.Errorf("%v %v", uses, err)
	}

	// Two choices that agree at another merchant are offered as a rule.
	basket := f.merchant("Greenbasket")
	for range 2 {
		id := f.pay("Greenbasket", "-20", "2026-12-02")
		f.looked(id, "Greenbasket")
		f.choose(id, snacks)
	}
	ready, err := f.s.Proposals(f.ctx)
	if err != nil || len(ready) != 1 || ready[0].Match.MerchantID != basket || ready[0].Choices != 2 || ready[0].MerchantName != "Greenbasket" {
		t.Errorf("%+v %v", ready, err)
	}

	res, m, err := f.s.Results(f.ctx, "2026-12-01", "2027-01-01", "")
	if err != nil || m.Total != 5 || m.Rules != 1 || m.Person != 4 || len(res) != 5 {
		t.Errorf("%+v %+v %v", res, m, err)
	}
	if res, _, err := f.s.Results(f.ctx, "2026-12-01", "2027-01-01", sorting.ByRule); err != nil || len(res) != 1 || res[0].RuleID == "" || res[0].RunID == "" {
		t.Errorf("%+v %v", res, err)
	}
}
