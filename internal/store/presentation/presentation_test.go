package presentation_test

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/bankimport"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking/bankingtest"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/merchants"
	"github.com/aurimasniekis/go-ledger/internal/domain/organisation"
	"github.com/aurimasniekis/go-ledger/internal/domain/presentation"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
	"github.com/aurimasniekis/go-ledger/internal/logos"
	"github.com/aurimasniekis/go-ledger/internal/store"
	"github.com/aurimasniekis/go-ledger/internal/store/bankfacts"
	merchantstore "github.com/aurimasniekis/go-ledger/internal/store/merchants"
	presentationstore "github.com/aurimasniekis/go-ledger/internal/store/presentation"
	"github.com/aurimasniekis/go-ledger/internal/store/storetest"
)

func TestMain(m *testing.M) { os.Exit(storetest.RunSeeded(m)) }

type recorder struct{ events []audit.Event }

func (r *recorder) WriteAudit(_ context.Context, tx *sql.Tx, e audit.Event) error {
	if tx == nil {
		return errors.New("no transaction")
	}
	if err := audit.Validate(e); err != nil {
		return err
	}
	r.events = append(r.events, e)
	return nil
}

var (
	alice = audit.Actor{Kind: audit.ActorUser, UserID: "01JD3Y4C8V9M2Q7W5R6T0XZBNA", Via: audit.ViaSession}
	t0    = time.Date(2026, 11, 1, 9, 0, 0, 0, time.UTC)
)

type fixture struct {
	t   *testing.T
	ctx context.Context
	db  *store.DB
	st  *presentationstore.Store
	rec *recorder
	now time.Time
	ids map[string]string // by description
}

func newFixture(t *testing.T) *fixture {
	t.Helper()
	ctx := context.Background()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "ledger.db"), store.Options{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	f := &fixture{t: t, ctx: ctx, db: db, rec: &recorder{}, now: t0, ids: map[string]string{}}
	clock := func() time.Time { return f.now }
	f.st = presentationstore.New(db, f.rec, clock)
	facts := bankfacts.New(db, nil)
	p := bankingtest.New(bankingtest.Options{Mode: banking.ModeApp, Now: clock}, bankingtest.Standard())
	inst := bankingtest.Standard().Institutions[0]
	if _, err := p.StartConsent(ctx, banking.ConsentRequest{Institution: inst, RedirectURL: "https://ledger.example/cb", State: "s", PSUType: banking.PSUPersonal}); err != nil {
		t.Fatal(err)
	}
	conn, err := facts.CreateConnection(ctx, banking.NewConnection{Capabilities: p.Capabilities(), Institution: inst, ConsentState: "s"}, t0)
	if err != nil {
		t.Fatal(err)
	}
	sess, err := p.CompleteConsent(ctx, banking.ConsentCompletion{State: "s", Code: bankingtest.AuthorizationCode("s")})
	if err != nil {
		t.Fatal(err)
	}
	if conn, err = facts.ActivateConnection(ctx, conn.ID, sess, t0); err != nil {
		t.Fatal(err)
	}
	engine := bankimport.New(facts, bankimport.Options{Now: clock})
	if res, err := engine.Refresh(ctx, conn.ID, p); err != nil || res.Run.Outcome != banking.RefreshSucceeded {
		t.Fatalf("refresh: %v %+v", err, res.Run)
	}
	accs, err := facts.Accounts(ctx, conn.ID)
	if err != nil {
		t.Fatal(err)
	}
	for _, a := range accs {
		txs, err := facts.Transactions(ctx, a.ID)
		if err != nil {
			t.Fatal(err)
		}
		for _, x := range txs {
			f.ids[x.Description] = string(x.ID)
		}
	}
	return f
}

func (f *fixture) tx(description string) string {
	f.t.Helper()
	id := f.ids[description]
	if id == "" {
		f.t.Fatalf("no transaction %q in %v", description, f.ids)
	}
	return id
}

func (f *fixture) exec(q string, args ...any) {
	f.t.Helper()
	if err := f.db.WriteTx(f.ctx, func(ctx context.Context, tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, q, args...)
		return err
	}); err != nil {
		f.t.Fatal(err)
	}
}

// link makes old the superseded pending row of booked.
func (f *fixture) link(old, booked string) {
	f.exec("UPDATE bank_transactions SET superseded_by = ? WHERE id = ?", booked, old)
}

func (f *fixture) get(id string) presentation.Details {
	f.t.Helper()
	d, err := f.st.Get(f.ctx, id)
	if err != nil {
		f.t.Fatal(err)
	}
	return d
}

func (f *fixture) must(err error) {
	f.t.Helper()
	if err != nil {
		f.t.Fatal(err)
	}
}

func auto(o organisation.Origin, source, title string) presentation.Automatic {
	return presentation.Automatic{Origin: o, Source: source, Title: &title}
}

func title(d presentation.Details) string {
	if d.Title == nil {
		return "-"
	}
	return fmt.Sprintf("%s/%s/%v", d.Title.Value, d.Title.Origin, d.Title.Inherited)
}

func TestPrecedence(t *testing.T) {
	f := newFixture(t)
	id := f.tx("RENT 2026-10")
	apply := func(a presentation.Automatic, want string, applied bool) {
		t.Helper()
		res, err := f.st.ApplyAutomatic(f.ctx, audit.System, id, a)
		f.must(err)
		if res.Changed() != applied || title(f.get(id)) != want {
			t.Errorf("applied %v, title %s; want %v, %s", res.Changed(), title(f.get(id)), applied, want)
		}
	}
	apply(auto(organisation.OriginModel, "assistant:1", "Rent"), "Rent/model/false", true)
	apply(auto(organisation.OriginModel, "assistant:2", "Rent"), "Rent/model/false", false) // the same value changes nothing
	apply(auto(organisation.OriginRule, "sorting_rule:1", "Flat"), "Flat/rule/false", true)
	apply(auto(organisation.OriginModel, "assistant:3", "Rent"), "Flat/rule/false", false)
	_, err := f.st.Set(f.ctx, alice, id, presentation.FieldTitle, "  Our   flat ")
	f.must(err)
	apply(auto(organisation.OriginRule, "sorting_rule:1", "Flat"), "Our flat/user/false", false)
	n := len(f.rec.events)
	_, err = f.st.Set(f.ctx, alice, id, presentation.FieldTitle, "Our flat")
	f.must(err)
	if len(f.rec.events) != n {
		t.Error("setting the same value again was recorded")
	}
	d, err := f.st.Reset(f.ctx, alice, id, presentation.FieldTitle)
	f.must(err)
	if d.Title != nil {
		t.Errorf("after the reset: %s", title(d))
	}
	if _, err := f.st.Reset(f.ctx, alice, id, presentation.FieldTitle); !errors.Is(err, presentation.ErrNothingStored) {
		t.Errorf("second reset: %v", err)
	}
	for _, e := range f.rec.events {
		for k, v := range e.Details {
			if slices.Contains([]string{"Rent", "Flat", "Our flat"}, v) {
				t.Errorf("the audit detail %s holds the value", k)
			}
		}
	}
	var ve *commitments.ValidationError
	for field, value := range map[presentation.Field]string{"title": "  ", "kind": "party", "colour": "x"} {
		if _, err := f.st.Set(f.ctx, alice, id, field, value); !errors.As(err, &ve) {
			t.Errorf("%s=%q: %v", field, value, err)
		}
	}
	if _, err := f.st.Set(f.ctx, alice, "01JZ0000000000000000000999", presentation.FieldTitle, "x"); !errors.Is(err, resource.ErrNotFound) {
		t.Errorf("unknown transaction: %v", err)
	}
}

// Resetting a person's value brings back what a run had given the field;
// resetting that one too takes it away for good.
func TestResetRestoresTheAutomaticValue(t *testing.T) {
	f := newFixture(t)
	id := f.tx("RENT 2026-10")
	at := store.Timestamp{Time: t0}
	const run = "01JZ0000000000000000000001"
	f.exec("INSERT INTO sorting_runs (id, kind, trigger, state, planned, started_by_kind, started_by_via, started_at, ended_at) VALUES (?, 'assistant', 'refresh', 'finished', 1, 'system', 'system', ?, ?)", run, at, at)
	f.exec("INSERT INTO sorting_changes (run_id, transaction_id, field, after_value, source) VALUES (?, ?, 'title', '[{\"value\":\"Rent\",\"origin\":\"model\",\"source\":\"assistant:1\"}]', 'assistant:1')", run, id)
	_, err := f.st.ApplyAutomatic(f.ctx, audit.System, id, auto(organisation.OriginModel, "assistant:1", "Rent"))
	f.must(err)
	_, err = f.st.Set(f.ctx, alice, id, presentation.FieldTitle, "Our flat")
	f.must(err)
	d, err := f.st.Reset(f.ctx, alice, id, presentation.FieldTitle)
	f.must(err)
	if got := title(d); got != "Rent/model/false" {
		t.Errorf("after the first reset: %s", got)
	}
	d, err = f.st.Reset(f.ctx, alice, id, presentation.FieldTitle)
	f.must(err)
	if d.Title != nil {
		t.Errorf("after the second reset: %s", title(d))
	}
}

func TestInheritance(t *testing.T) {
	f := newFixture(t)
	pending, booked, older := f.tx("CARD PURCHASE BOOKSHOP"), f.tx("CARD PURCHASE LONDON"), f.tx("STREAMING SERVICE")
	_, err := f.st.Set(f.ctx, alice, pending, presentation.FieldTitle, "Books")
	f.must(err)
	_, err = f.st.Set(f.ctx, alice, older, presentation.FieldBranch, "Riverside")
	f.must(err)
	f.link(older, pending)
	f.link(pending, booked)
	d := f.get(booked)
	if title(d) != "Books/user/true" || d.Branch == nil || d.Branch.Value != "Riverside" {
		t.Fatalf("inherited: %s %+v", title(d), d.Branch)
	}
	// A person's word about the pending payment outranks a model's about the
	// booking, whichever came first.
	res, err := f.st.ApplyAutomatic(f.ctx, audit.System, booked, auto(organisation.OriginModel, "assistant:1", "Bookshop"))
	f.must(err)
	if res.Changed() {
		t.Error("a model replaced an inherited value of the person")
	}
	f.exec("INSERT INTO transaction_details (transaction_id, field, value, set_by_kind, set_by_via, set_at, origin, source) VALUES (?, 'title', 'Bookshop', 'system', 'system', ?, 'model', 'assistant:1')",
		booked, store.Timestamp{Time: t0})
	if got := title(f.get(booked)); got != "Books/user/true" {
		t.Errorf("beside an earlier model's row: %s", got)
	}
	f.exec("DELETE FROM transaction_details WHERE transaction_id = ?", booked)
	if _, err := f.st.Reset(f.ctx, alice, booked, presentation.FieldTitle); !errors.Is(err, presentation.ErrInherited) {
		t.Errorf("reset of an inherited value: %v", err)
	}
	_, err = f.st.Set(f.ctx, alice, booked, presentation.FieldTitle, "Novel")
	f.must(err)
	if got := title(f.get(booked)); got != "Novel/user/false" {
		t.Errorf("own value: %s", got)
	}
}

func TestFees(t *testing.T) {
	f := newFixture(t)
	fee, payment, other := f.tx("STREAMING SERVICE"), f.tx("CARD PURCHASE BOOKSHOP"), f.tx("RENT 2026-10")
	d, err := f.st.SetFeeOf(f.ctx, alice, fee, &payment)
	f.must(err)
	if d.FeeOf == nil || *d.FeeOf.PaymentID != payment || !slices.Equal(f.get(payment).Fees, []string{fee}) {
		t.Fatalf("fee %+v, payment %+v", d.FeeOf, f.get(payment))
	}
	if _, err := f.st.SetFeeOf(f.ctx, alice, other, &fee); !errors.Is(err, presentation.ErrFeeOfFee) {
		t.Errorf("a fee of a fee: %v", err)
	}
	if _, err := f.st.SetFeeOf(f.ctx, alice, payment, &other); !errors.Is(err, presentation.ErrFeeOfFee) {
		t.Errorf("a payment with fees as a fee: %v", err)
	}
	var ve *commitments.ValidationError
	for _, bad := range []string{fee, "01JZ0000000000000000000999"} {
		if _, err := f.st.SetFeeOf(f.ctx, alice, fee, &bad); !errors.As(err, &ve) {
			t.Errorf("payment %s: %v", bad, err)
		}
	}
	// The payment is booked: the fee now names the booking.
	booked := f.tx("CARD PURCHASE LONDON")
	f.link(payment, booked)
	if l := f.get(fee).FeeOf; l == nil || *l.PaymentID != booked {
		t.Errorf("after the booking the fee names %+v", l)
	}
	if got := f.get(booked).Fees; !slices.Equal(got, []string{fee}) {
		t.Errorf("fees of the booking: %v", got)
	}
	// "No payment" is an answer that automatic runs keep.
	d, err = f.st.SetFeeOf(f.ctx, alice, fee, nil)
	f.must(err)
	if d.FeeOf == nil || d.FeeOf.PaymentID != nil || len(f.get(booked).Fees) != 0 {
		t.Errorf("no payment: %+v, %v", d.FeeOf, f.get(booked).Fees)
	}
	res, err := f.st.ApplyAutomatic(f.ctx, audit.System, fee, presentation.Automatic{Origin: organisation.OriginModel, Source: "assistant:1", FeeOf: &booked})
	f.must(err)
	if res.Changed() {
		t.Error("a model linked a fee the person said belongs to none")
	}
	d, err = f.st.ResetFeeOf(f.ctx, alice, fee)
	f.must(err)
	if d.FeeOf != nil {
		t.Errorf("after the reset: %+v", d.FeeOf)
	}
	res, err = f.st.ApplyAutomatic(f.ctx, audit.System, fee, presentation.Automatic{Origin: organisation.OriginModel, Source: "assistant:1", FeeOf: &booked})
	f.must(err)
	if !res.FeeOfApplied {
		t.Error("nothing was linked after the reset")
	}
}

func TestBatchAndReadings(t *testing.T) {
	f := newFixture(t)
	a, b, c := f.tx("STREAMING SERVICE"), f.tx("RENT 2026-10"), f.tx("SALARY OCTOBER")
	_, err := f.st.Set(f.ctx, alice, a, presentation.FieldTitle, "Films")
	f.must(err)
	got, err := f.st.Batch(f.ctx, []string{a, b, a})
	f.must(err)
	if len(got) != 1 || title(got[a]) != "Films/user/false" {
		t.Errorf("batch: %+v", got)
	}
	at := store.Timestamp{Time: t0}
	const cat = "01JZ0000000000000000000002"
	f.exec("INSERT INTO categories (id, name, name_key, created_at, updated_at) VALUES (?, 'Snacks', 'snacks', ?, ?)", cat, at, at)
	ask := "INSERT INTO assistant_answers (transaction_id, outcome, question, options, asked_at, resolved_at, answered_at) VALUES (?, 'asked', 'What was it?', ?, ?, ?, ?)"
	options := `[{"category_id":"` + cat + `"},{"text":"Private"}]`
	f.exec(ask, a, options, at, nil, at)
	f.exec(ask, b, options, at, at, at)
	rs, err := f.st.Readings(f.ctx, []string{a, b, c})
	f.must(err)
	if q := rs[a].Question; rs[a].Outcome != banking.ReadingAsked || q == nil || len(q.Options) != 2 || q.Options[0].Name != "Snacks" || q.Options[1].Text != "Private" {
		t.Errorf("open question: %+v", rs[a])
	}
	if rs[b].Outcome != banking.ReadingRead || rs[b].Question != nil {
		t.Errorf("answered question: %+v", rs[b])
	}
	if _, ok := rs[c]; ok {
		t.Error("a transaction nobody read has a reading")
	}
}

func TestLogos(t *testing.T) {
	f := newFixture(t)
	mer := merchantstore.New(f.db, f.rec, func() time.Time { return f.now })
	m, err := mer.CreateEntity(f.ctx, alice, "Fresh Market", nil)
	f.must(err)
	if _, err := f.st.Want(f.ctx, m.ID); !errors.Is(err, logos.ErrNoDomain) {
		t.Errorf("without a website: %v", err)
	}
	set := func(domain string) {
		t.Helper()
		var err error
		m, err = mer.UpdateEntity(f.ctx, alice, m.ID, m.Version, merchants.EntityChange{Domain: &domain})
		f.must(err)
	}
	due := func() []logos.Wanted {
		t.Helper()
		w, err := f.st.Due(f.ctx, f.now.Add(-90*24*time.Hour), f.now.Add(-24*time.Hour), 10)
		f.must(err)
		return w
	}
	set("https://www.market.example/")
	if w := due(); len(w) != 1 || w[0].Domain != "market.example" {
		t.Fatalf("due: %+v", w)
	}
	stored := logos.Logo{MerchantID: m.ID, Status: logos.StatusStored, Domain: "market.example", Source: logos.Source, Image: []byte("png"), ETag: "e1", CheckedAt: f.now}
	f.must(f.st.Save(f.ctx, stored))
	if v, err := f.st.LogoVersions(f.ctx, []string{m.ID}); err != nil || len(v[m.ID]) != 16 || len(due()) != 0 {
		t.Errorf("stored: %v %v, due %v", v, err, due())
	}
	// A failed look keeps the picture; 90 days later it is looked at again.
	// When that check fails, it waits a day, as other failed looks do.
	f.now = f.now.Add(91 * 24 * time.Hour)
	if w := due(); len(w) != 1 || w[0].ETag != "e1" {
		t.Errorf("after 91 days: %+v", w)
	}
	f.must(f.st.Save(f.ctx, logos.Logo{MerchantID: m.ID, Status: logos.StatusFailed, Domain: "market.example", Source: logos.Source, CheckedAt: f.now}))
	if l, err := f.st.Logo(f.ctx, m.ID); err != nil || l.Status != logos.StatusStored {
		t.Errorf("after a failure: %+v %v", l, err)
	}
	for _, wait := range []time.Duration{0, 23 * time.Hour} {
		f.now = f.now.Add(wait)
		if w := due(); len(w) != 0 {
			t.Errorf("%v after a failed check: %+v", wait, w)
		}
	}
	f.now = f.now.Add(2 * time.Hour)
	if w := due(); len(w) != 1 || w[0].ETag != "e1" {
		t.Errorf("a day after a failed check: %+v", w)
	}
	// Removed stays removed until the website changes.
	f.must(f.st.Remove(f.ctx, alice, m.ID))
	if err := f.st.Remove(f.ctx, alice, m.ID); !errors.Is(err, resource.ErrNotFound) {
		t.Errorf("second removal: %v", err)
	}
	f.now = f.now.Add(400 * 24 * time.Hour)
	if w := due(); len(w) != 0 {
		t.Errorf("a removed logo is due: %+v", w)
	}
	set("other.example")
	if w := due(); len(w) != 1 || w[0].ETag != "" {
		t.Errorf("after a new website: %+v", w)
	}
	// An answer about the old website is dropped.
	f.must(f.st.Save(f.ctx, stored))
	if l, _ := f.st.Logo(f.ctx, m.ID); l.Status == logos.StatusStored {
		t.Error("the old website's logo was stored")
	}
}
