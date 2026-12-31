package income_test

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking/bankingtest"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/income"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
	"github.com/aurimasniekis/go-ledger/internal/store"
	"github.com/aurimasniekis/go-ledger/internal/store/bankfacts"
	incomestore "github.com/aurimasniekis/go-ledger/internal/store/income"
	"github.com/aurimasniekis/go-ledger/internal/store/storetest"
)

func TestMain(m *testing.M) { os.Exit(storetest.RunSeeded(m)) }

var alice = audit.Actor{Kind: audit.ActorUser, UserID: "01JD3Y4C8V9M2Q7W5R6T0XZBNA"}

func date(s string) calendar.Date {
	d, err := calendar.ParseDate(s)
	if err != nil {
		panic(err)
	}
	return d
}

type env struct {
	// paid counts the payments of the split tests.
	paid    int
	t       *testing.T
	ctx     context.Context
	db      *store.DB
	s       *incomestore.Store
	facts   *bankfacts.Store
	conn    banking.Connection
	account banking.AccountID
	now     time.Time
}

func newEnv(t *testing.T) *env {
	t.Helper()
	ctx := context.Background()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "ledger.db"), store.Options{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	e := &env{t: t, ctx: ctx, db: db, facts: bankfacts.New(db, nil), now: time.Date(2027, 1, 11, 9, 0, 0, 0, time.UTC)}
	clock := func() time.Time { return e.now }
	e.s = incomestore.New(db, store.NewAuditLog(db), nil, clock, nil)
	p := bankingtest.New(bankingtest.Options{Mode: banking.ModeApp, Now: clock}, bankingtest.Standard())
	inst := bankingtest.Standard().Institutions[0]
	if _, err := p.StartConsent(ctx, banking.ConsentRequest{Institution: inst, RedirectURL: "https://ledger.example/cb", State: "s", PSUType: banking.PSUPersonal}); err != nil {
		t.Fatal(err)
	}
	conn, err := e.facts.CreateConnection(ctx, banking.NewConnection{Capabilities: p.Capabilities(), Institution: inst, ConsentState: "s"}, e.now)
	if err != nil {
		t.Fatal(err)
	}
	sess, err := p.CompleteConsent(ctx, banking.ConsentCompletion{State: "s", Code: bankingtest.AuthorizationCode("s")})
	if err != nil {
		t.Fatal(err)
	}
	if e.conn, err = e.facts.ActivateConnection(ctx, conn.ID, sess, e.now); err != nil {
		t.Fatal(err)
	}
	accs, err := e.facts.UpsertAccounts(ctx, conn.ID, []banking.Account{{ExternalID: "everyday", Name: "Everyday", Currency: money.MustParseCurrency("EUR")}}, e.now)
	if err != nil {
		t.Fatal(err)
	}
	e.account = accs[0].ID
	return e
}

func (e *env) tx(ref, on, amount, currency string, status banking.BookingStatus) banking.TransactionID {
	e.t.Helper()
	keyed, err := banking.KeyTransactions([]banking.Transaction{{EntryReference: ref, Status: status, ProviderStatus: "BOOK", Amount: money.MustParse(amount, currency),
		BookingDate: date(on), Description: "SALARY " + ref, Counterparty: "ACME LTD"}})
	if err != nil {
		e.t.Fatal(err)
	}
	got, err := e.facts.UpsertTransactions(e.ctx, e.account, keyed, e.now)
	if err != nil {
		e.t.Fatal(err)
	}
	return got[0].ID
}

func (e *env) exec(query string, args ...any) error {
	return e.db.WriteTx(e.ctx, func(ctx context.Context, tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, query, args...)
		return err
	})
}

func (e *env) must(err error) {
	e.t.Helper()
	if err != nil {
		e.t.Fatal(err)
	}
}

func (e *env) fields(day int, amount string) income.Fields {
	return income.Fields{Name: "Salary", Amount: money.MustParse(amount, "EUR"), Kind: income.Exact, AccountID: e.account,
		Schedule: income.Schedule{Kind: income.DayOfMonth, Every: 1, Day: day, Weekend: income.WeekendSame}, Start: date("2026-01-01"), StartsStretch: true}
}

func (e *env) create(f income.Fields) income.Income {
	e.t.Helper()
	i, err := e.s.Create(e.ctx, alice, f)
	e.must(err)
	return i
}

func (e *env) get(id string) income.Income {
	e.t.Helper()
	i, err := e.s.Get(e.ctx, id)
	e.must(err)
	return i
}

// days writes the stored days: date, amount, decision, version and links.
func (e *env) days() string {
	e.t.Helper()
	ds, err := e.s.StoredDays(e.ctx)
	e.must(err)
	var out []string
	for _, d := range ds {
		s := fmt.Sprintf("%s %s", d.Scheduled.String()[5:], d.Amount.Amount())
		if d.Decision != "" {
			s += " " + string(d.Decision)
		}
		for _, a := range d.Arrivals {
			s += fmt.Sprintf(" [%s %s %s %s counts=%v]", a.State, a.Origin, a.Amount.Amount(), a.Date.String()[5:], a.Counts)
		}
		out = append(out, s)
	}
	return strings.Join(out, ", ")
}

func (e *env) want(what, want string) {
	e.t.Helper()
	if got := e.days(); got != want {
		e.t.Errorf("%s:\n got %s\nwant %s", what, got, want)
	}
}

func (e *env) version(id, day string) *int64 {
	e.t.Helper()
	ds, err := e.s.StoredDays(e.ctx)
	e.must(err)
	for _, d := range ds {
		if d.IncomeID == id && d.Scheduled == date(day) {
			return &d.Version
		}
	}
	return nil
}

func (e *env) actions() string {
	e.t.Helper()
	var out []string
	e.must(e.db.ReadTx(e.ctx, func(ctx context.Context, tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT action, details FROM audit_log WHERE action LIKE '%income%' OR action LIKE '%paid_from%' ORDER BY seq")
		if err != nil {
			return err
		}
		defer func() { _ = rows.Close() }()
		for rows.Next() {
			var a string
			var details sql.NullString
			if err := rows.Scan(&a, &details); err != nil {
				return err
			}
			if strings.Contains(details.String, "Salary") || strings.Contains(details.String, "00.00") || strings.Contains(details.String, "ACME") {
				e.t.Errorf("%s says %s", a, details.String)
			}
			_, a, _ = strings.Cut(a, ".")
			out = append(out, a)
		}
		return rows.Err()
	}))
	return strings.Join(out, " ")
}

func TestIncomeAndItsDays(t *testing.T) {
	e := newEnv(t)
	i := e.create(e.fields(11, "1100.00"))
	f := i.Fields
	f.Name, f.PayerKey, f.Notes, f.End = "Second", "acme", "from the board", date("2028-01-01")
	second := e.create(f)
	got := e.get(second.ID)
	if fmt.Sprint(got.Fields) != fmt.Sprint(f) || got.Version != 1 || got.Since != date("2027-01-11") {
		t.Errorf("read back %+v", got)
	}
	e.must(e.s.Delete(e.ctx, alice, second.ID, 1))
	if _, err := e.s.Get(e.ctx, second.ID); !errors.Is(err, resource.ErrNotFound) {
		t.Errorf("after the delete: %v", err)
	}
	e.want("a day from the day it was entered on", "01-11 1100.00")

	e.now = time.Date(2027, 2, 6, 9, 0, 0, 0, time.UTC)
	e.must(e.s.Prepare(e.ctx))
	e.must(e.s.Prepare(e.ctx))
	e.want("a week ahead", "01-11 1100.00, 02-11 1100.00")

	// A raise changes what is still to come and nothing before.
	f = i.Fields
	f.Amount = money.MustParse("1200.00", "EUR")
	if _, err := e.s.Update(e.ctx, alice, i.ID, 9, f); err == nil {
		t.Error("a stale write")
	}
	i, err := e.s.Update(e.ctx, alice, i.ID, 1, f)
	e.must(err)
	e.want("after a raise", "01-11 1100.00, 02-11 1200.00")
	f.Schedule.Day = 12
	i, err = e.s.Update(e.ctx, alice, i.ID, i.Version, f)
	e.must(err)
	e.want("after another day", "01-11 1100.00, 02-12 1200.00")

	// An answered day stays; an end takes away what comes after it.
	e.must(e.s.Decide(e.ctx, alice, i.ID, date("2027-02-12"), e.version(i.ID, "2027-02-12"), income.Skipped))
	f.Amount, f.End = money.MustParse("1300.00", "EUR"), date("2027-02-28")
	i, err = e.s.Update(e.ctx, alice, i.ID, i.Version, f)
	e.must(err)
	e.now = time.Date(2027, 5, 1, 9, 0, 0, 0, time.UTC)
	e.must(e.s.Prepare(e.ctx))
	e.want("after its end", "01-11 1100.00, 02-12 1200.00 skipped")

	// An edit months later first stores what was expected until then.
	f.End = calendar.Date{}
	if i, err = e.s.Update(e.ctx, alice, i.ID, i.Version, f); err != nil {
		t.Fatal(err)
	}
	e.now = time.Date(2027, 7, 1, 9, 0, 0, 0, time.UTC)
	f.Amount = money.MustParse("1.00", "EUR")
	_, err = e.s.Update(e.ctx, alice, i.ID, i.Version, f)
	e.must(err)
	e.want("the past under the old terms", "01-11 1100.00, 02-12 1200.00 skipped, 05-12 1300.00, 06-12 1300.00")

	f.AccountID = "01JZ0000000000000000000999"
	if _, err := e.s.Create(e.ctx, alice, f); !errors.Is(err, income.ErrUnknownAccount) {
		t.Errorf("an unknown account: %v", err)
	}
	if got, want := e.actions(), "created created deleted updated updated day_decided updated updated updated"; got != want {
		t.Errorf("audited %s, want %s", got, want)
	}
}

func TestDecisions(t *testing.T) {
	e := newEnv(t)
	i := e.create(e.fields(15, "1100.00"))
	feb := date("2027-02-15")
	for _, day := range []string{"2027-02-14", "2026-12-15"} {
		if err := e.s.Decide(e.ctx, alice, i.ID, date(day), nil, income.Skipped); !errors.Is(err, income.ErrNoDay) {
			t.Errorf("%s: %v", day, err)
		}
	}
	e.must(e.s.Decide(e.ctx, alice, i.ID, feb, nil, income.Skipped))
	e.want("a far day is stored with its answer", "01-15 1100.00, 02-15 1100.00 skipped")
	if err := e.s.Decide(e.ctx, alice, i.ID, feb, nil, income.Complete); !errors.Is(err, income.ErrVersionRequired) {
		t.Errorf("without a version: %v", err)
	}
	stale := int64(7)
	if _, ok := errors.AsType[*resource.VersionConflictError](e.s.Decide(e.ctx, alice, i.ID, feb, &stale, income.Complete)); !ok {
		t.Error("a stale version was taken")
	}
	e.must(e.s.Reopen(e.ctx, alice, i.ID, feb, *e.version(i.ID, "2027-02-15")))
	if err := e.s.Reopen(e.ctx, alice, i.ID, feb, *e.version(i.ID, "2027-02-15")); !errors.Is(err, resource.ErrNotFound) {
		t.Errorf("nothing to take back: %v", err)
	}
	e.want("reopened", "01-15 1100.00, 02-15 1100.00")
}

func TestArrivals(t *testing.T) {
	e := newEnv(t)
	a, b := e.create(e.fields(12, "1100.00")), e.create(e.fields(14, "1100.00"))
	pay := e.tx("1", "2027-01-11", "1100.00", "EUR", banking.StatusBooked)
	twelve, fourteen := date("2027-01-12"), date("2027-01-14")
	link := income.Link{IncomeID: a.ID, Scheduled: twelve, TransactionID: pay}

	n, err := e.s.LinkCertain(e.ctx, []income.Link{link, {IncomeID: b.ID, Scheduled: fourteen, TransactionID: pay}, link})
	if err != nil || n != 1 {
		t.Fatalf("linked %d, %v: one payment is one income", n, err)
	}
	e.want("linked alone", "01-12 1100.00 [confirmed auto 1100.00 01-11 counts=true], 01-14 1100.00")
	if err := e.s.SetArrival(e.ctx, alice, b.ID, fourteen, e.version(b.ID, "2027-01-14"), pay, income.Confirmed, "acme"); !errors.Is(err, income.ErrLinkedElsewhere) {
		t.Errorf("linked twice: %v", err)
	}
	// The database refuses it as well.
	if err := e.exec("INSERT INTO expected_income_arrivals (id, day_id, transaction_id, state, origin, created_at, updated_at) SELECT '01JZ0000000000000000000001', d.id, ?, 'confirmed', 'user', d.created_at, d.created_at FROM expected_income_days d WHERE d.income_id = ?", pay, b.ID); err == nil {
		t.Error("the database took a second link")
	}

	// Refusing the link keeps it away; the other day can have it, which teaches
	// the payer; taking all back lets Ledger decide again.
	e.must(e.s.SetArrival(e.ctx, alice, a.ID, twelve, e.version(a.ID, "2027-01-12"), pay, income.Rejected, "acme"))
	if n, err := e.s.LinkCertain(e.ctx, []income.Link{link}); err != nil || n != 0 {
		t.Errorf("a refused link was made again: %d %v", n, err)
	}
	e.must(e.s.SetArrival(e.ctx, alice, b.ID, fourteen, e.version(b.ID, "2027-01-14"), pay, income.Confirmed, "acme"))
	e.want("turned around", "01-12 1100.00 [rejected user 1100.00 01-11 counts=false], 01-14 1100.00 [confirmed user 1100.00 01-11 counts=true]")
	if x, y := e.get(a.ID), e.get(b.ID); x.PayerKey != "" || y.PayerKey != "acme" || y.Version != 2 || !y.UpdatedAt.Equal(b.UpdatedAt) {
		t.Errorf("payers %q %q", x.PayerKey, y.PayerKey)
	}
	e.must(e.s.ClearArrival(e.ctx, alice, b.ID, fourteen, *e.version(b.ID, "2027-01-14"), pay))
	e.must(e.s.ClearArrival(e.ctx, alice, a.ID, twelve, *e.version(a.ID, "2027-01-12"), pay))
	if err := e.s.ClearArrival(e.ctx, alice, a.ID, twelve, *e.version(a.ID, "2027-01-12"), pay); !errors.Is(err, resource.ErrNotFound) {
		t.Errorf("nothing recorded: %v", err)
	}
	if n, err := e.s.LinkCertain(e.ctx, []income.Link{link}); err != nil || n != 1 {
		t.Errorf("not decided again: %d %v", n, err)
	}

	// Two parts add up; what is no income is refused.
	part := e.tx("2", "2027-01-13", "10.00", "EUR", banking.StatusBooked)
	e.must(e.s.SetArrival(e.ctx, alice, a.ID, twelve, e.version(a.ID, "2027-01-12"), part, income.Confirmed, ""))
	for what, id := range map[string]banking.TransactionID{
		"money out": e.tx("3", "2027-01-12", "-10.00", "EUR", banking.StatusBooked), "another currency": e.tx("4", "2027-01-12", "10.00", "USD", banking.StatusBooked),
		"pending": e.tx("5", "2027-01-12", "10.00", "EUR", banking.StatusPending),
	} {
		if err := e.s.SetArrival(e.ctx, alice, a.ID, twelve, e.version(a.ID, "2027-01-12"), id, income.Confirmed, ""); !errors.Is(err, income.ErrNotIncome) {
			t.Errorf("%s: %v", what, err)
		}
		if n, err := e.s.LinkCertain(e.ctx, []income.Link{{IncomeID: a.ID, Scheduled: twelve, TransactionID: id}}); err != nil || n != 0 {
			t.Errorf("%s, by Ledger: %d %v", what, n, err)
		}
	}
	if err := e.s.SetArrival(e.ctx, alice, a.ID, twelve, e.version(a.ID, "2027-01-12"), "01JZ0000000000000000000999", income.Confirmed, ""); !errors.Is(err, resource.ErrNotFound) {
		t.Errorf("an unknown transaction: %v", err)
	}
	e.want("two parts", "01-12 1100.00 [confirmed auto 1100.00 01-11 counts=true] [confirmed user 10.00 01-13 counts=true], 01-14 1100.00")

	// Withdrawn by the bank: the link stops counting.
	e.must(e.exec("UPDATE bank_transactions SET no_longer_reported_at = '2027-01-12T09:00:00.000000000Z' WHERE id = ?", part))
	e.want("withdrawn", "01-12 1100.00 [confirmed auto 1100.00 01-11 counts=true] [confirmed user 10.00 01-13 counts=false], 01-14 1100.00")

	// A closed day gets nothing more.
	e.must(e.s.Decide(e.ctx, alice, b.ID, fourteen, e.version(b.ID, "2027-01-14"), income.Skipped))
	if n, err := e.s.LinkCertain(e.ctx, []income.Link{{IncomeID: b.ID, Scheduled: fourteen, TransactionID: e.tx("6", "2027-01-14", "1100.00", "EUR", banking.StatusBooked)}}); err != nil || n != 0 {
		t.Errorf("linked to a closed day: %d %v", n, err)
	}
	e.actions()
}

// Deleting a bank's data keeps what arrived as amount and date, removes the
// refusals and leaves the income without its account.
func TestPurge(t *testing.T) {
	e := newEnv(t)
	i := e.create(e.fields(12, "1100.00"))
	twelve := date("2027-01-12")
	pay, no, gone := e.tx("1", "2027-01-11", "1100.00", "EUR", banking.StatusBooked), e.tx("2", "2027-01-12", "700.00", "EUR", banking.StatusBooked), e.tx("3", "2027-01-12", "5.00", "EUR", banking.StatusBooked)
	e.must(e.s.SetArrival(e.ctx, alice, i.ID, twelve, e.version(i.ID, "2027-01-12"), pay, income.Confirmed, ""))
	e.must(e.s.SetArrival(e.ctx, alice, i.ID, twelve, e.version(i.ID, "2027-01-12"), gone, income.Confirmed, ""))
	e.must(e.s.SetArrival(e.ctx, alice, i.ID, twelve, e.version(i.ID, "2027-01-12"), no, income.Rejected, ""))
	e.must(e.exec("UPDATE bank_transactions SET no_longer_reported_at = '2027-01-12T09:00:00.000000000Z' WHERE id = ?", gone))
	before := e.get(i.ID)
	was := *e.version(i.ID, "2027-01-12")

	plan, err := storetest.PurgeConnection(e.ctx, e.db, e.conn.ID, e.now.Add(time.Hour))
	e.must(err)
	if plan.IncomeArrivals != 1 || plan.Removed.IncomeLinks != 2 || plan.IncomesWithoutAccount != 1 || plan.Removed.Total() != 2 {
		t.Errorf("plan %+v", plan)
	}
	e.want("after the purge", "01-12 1100.00 [confirmed user 1100.00 01-11 counts=true]")
	ds, err := e.s.StoredDays(e.ctx)
	e.must(err)
	if a := ds[0].Arrivals[0]; a.TransactionID != "" || a.Text != "" || ds[0].Version != was+1 {
		t.Errorf("bank text or the transaction stayed: %+v", a)
	}
	if got := e.get(i.ID); got.AccountID != "" || got.Version != before.Version+1 || !got.UpdatedAt.Equal(before.UpdatedAt) {
		t.Errorf("the income: %+v", got)
	}
}

func TestDismissals(t *testing.T) {
	e := newEnv(t)
	e.must(e.s.Dismiss(e.ctx, alice, "k"))
	e.must(e.s.Dismiss(e.ctx, alice, "k"))
	if got, err := e.s.Dismissals(e.ctx); err != nil || len(got) != 1 {
		t.Errorf("%v %v", got, err)
	}
	e.must(e.s.Restore(e.ctx, alice, "k"))
	if err := e.s.Restore(e.ctx, alice, "k"); !errors.Is(err, resource.ErrNotFound) {
		t.Errorf("%v", err)
	}
	if got := e.actions(); got != "offer_dismissed offer_dismissed offer_restored" {
		t.Error(got)
	}
}

func TestChoices(t *testing.T) {
	e := newEnv(t)
	const rent, occ, usd = "01JZ0000000000000000000101", "01JZ0000000000000000000102", "01JZ0000000000000000000103"
	const at = "2027-01-01T09:00:00.000000000Z"
	insert := "INSERT INTO commitments (id, name, kind, amount, currency, schedule, start_date, created_at, updated_at) VALUES (?, 'Rent', 'service', '850.00', ?, '{\"version\":1,\"frequency\":\"monthly\",\"interval\":1,\"day\":18}', '2026-01-01', ?, ?)"
	e.must(e.exec(insert, rent, "EUR", at, at))
	e.must(e.exec(insert, usd, "USD", at, at))
	e.must(e.exec("INSERT INTO commitment_occurrences (id, commitment_id, month, due_date, amount, currency, created_at, updated_at) VALUES (?, ?, '2027-01', '2027-01-18', '850.00', 'EUR', ?, ?)", occ, rent, at, at))
	i := e.create(e.fields(15, "1100.00"))

	if _, err := e.s.ChooseForCommitment(e.ctx, alice, usd, i.ID, income.OnOrBefore); !errors.Is(err, income.ErrCurrency) {
		t.Errorf("another currency: %v", err)
	}
	if _, err := e.s.ChooseForCommitment(e.ctx, alice, rent, "01JZ0000000000000000000999", income.OnOrBefore); !errors.Is(err, income.ErrUnknownIncome) {
		t.Errorf("an unknown income: %v", err)
	}
	if _, err := e.s.ChooseForCommitment(e.ctx, alice, occ, i.ID, income.OnOrBefore); !errors.Is(err, resource.ErrNotFound) {
		t.Errorf("an unknown commitment: %v", err)
	}
	if _, err := e.s.ChooseForCommitment(e.ctx, alice, rent, i.ID, income.OnOrBefore); err != nil {
		t.Fatal(err)
	}
	c, err := e.s.ChooseForCommitment(e.ctx, alice, rent, i.ID, income.After)
	if err != nil || c.IncomeName != "Salary" || c.Pick != income.After {
		t.Fatalf("%+v %v", c, err)
	}
	if _, err := e.s.ChooseForOccurrence(e.ctx, alice, occ, i.ID, date("2027-02-16")); !errors.Is(err, income.ErrNoDay) {
		t.Errorf("no such day: %v", err)
	}
	if _, err := e.s.ChooseForOccurrence(e.ctx, alice, occ, i.ID, date("2027-02-15")); err != nil {
		t.Fatal(err)
	}
	all, err := e.s.Choices(e.ctx)
	e.must(err)
	once, every := all.For(rent, occ)
	if once == nil || !once.Once || once.Scheduled != date("2027-02-15") || once.IncomeName != "Salary" || every == nil || every.Pick != income.After {
		t.Errorf("%+v %+v", once, every)
	}
	if _, err := e.s.ChooseForOccurrence(e.ctx, alice, occ, "", calendar.Date{}); err != nil {
		t.Fatal(err)
	}
	all, err = e.s.Choices(e.ctx)
	e.must(err)
	if once, _ := all.For(rent, occ); once == nil || once.IncomeID != "" || !once.Scheduled.IsZero() {
		t.Errorf("by its date: %+v", once)
	}
	e.must(e.s.ClearOccurrence(e.ctx, alice, occ))
	if err := e.s.ClearOccurrence(e.ctx, alice, occ); !errors.Is(err, resource.ErrNotFound) {
		t.Errorf("cleared twice: %v", err)
	}
	// Deleting the income takes its choices along.
	e.must(e.s.Delete(e.ctx, alice, i.ID, i.Version))
	if err := e.s.ClearCommitment(e.ctx, alice, rent); !errors.Is(err, resource.ErrNotFound) {
		t.Errorf("the choice outlived its income: %v", err)
	}
	if got := e.actions(); got != "created paid_from_set paid_from_set paid_from_set paid_from_set paid_from_cleared deleted" {
		t.Error(got)
	}
}

// The job works out its links before it writes them: by then the person may
// have linked something to the day.
func TestTheJobLeavesALinkedDayAlone(t *testing.T) {
	e := newEnv(t)
	i := e.create(e.fields(12, "1000.00"))
	twelve := date("2027-01-12")
	whole, part := e.tx("1", "2027-01-12", "1000.00", "EUR", banking.StatusBooked), e.tx("2", "2027-01-12", "600.00", "EUR", banking.StatusBooked)
	link := []income.Link{{IncomeID: i.ID, Scheduled: twelve, TransactionID: whole}}
	e.must(e.s.SetArrival(e.ctx, alice, i.ID, twelve, e.version(i.ID, "2027-01-12"), part, income.Confirmed, ""))
	if n, err := e.s.LinkCertain(e.ctx, link); err != nil || n != 0 {
		t.Errorf("linked %d, %v", n, err)
	}
	e.want("only the person's", "01-12 1000.00 [confirmed user 600.00 01-12 counts=true]")
	// A link that no longer counts does not keep the day from its salary.
	e.must(e.exec("UPDATE bank_transactions SET no_longer_reported_at = '2027-01-12T09:00:00.000000000Z' WHERE id = ?", part))
	if n, err := e.s.LinkCertain(e.ctx, link); err != nil || n != 1 {
		t.Errorf("after the part was withdrawn: linked %d, %v", n, err)
	}
}

// What the person refused stays refused when the day moves.
func TestARefusalMovesWithTheDay(t *testing.T) {
	e := newEnv(t)
	i := e.create(e.fields(12, "1000.00"))
	no := e.tx("1", "2027-01-12", "1000.00", "EUR", banking.StatusBooked)
	e.now = time.Date(2027, 1, 13, 9, 0, 0, 0, time.UTC)
	e.must(e.s.SetArrival(e.ctx, alice, i.ID, date("2027-01-12"), e.version(i.ID, "2027-01-12"), no, income.Rejected, ""))
	f := i.Fields
	f.Schedule.Day = 14
	i, err := e.s.Update(e.ctx, alice, i.ID, i.Version, f)
	e.must(err)
	e.want("moved", "01-14 1000.00 [rejected user 1000.00 01-12 counts=false]")
	if n, err := e.s.LinkCertain(e.ctx, []income.Link{{IncomeID: i.ID, Scheduled: date("2027-01-14"), TransactionID: no}}); err != nil || n != 0 {
		t.Errorf("a refused payment was linked: %d %v", n, err)
	}
	f.Schedule.Day = 28
	_, err = e.s.Update(e.ctx, alice, i.ID, i.Version, f)
	e.must(err)
	e.want("moved far", "01-28 1000.00 [rejected user 1000.00 01-12 counts=false]")
}
