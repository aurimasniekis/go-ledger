package cashflow_test

import (
	"context"
	"database/sql"
	"errors"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/bankimport"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking/bankingtest"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/cashflow"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
	"github.com/aurimasniekis/go-ledger/internal/store"
	"github.com/aurimasniekis/go-ledger/internal/store/bankfacts"
	cashflowstore "github.com/aurimasniekis/go-ledger/internal/store/cashflow"
	"github.com/aurimasniekis/go-ledger/internal/store/storetest"
)

func TestMain(m *testing.M) { os.Exit(storetest.RunSeeded(m)) }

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

var alice = audit.Actor{Kind: audit.ActorUser, UserID: "01JD3Y4C8V9M2Q7W5R6T0XZBNA", Via: audit.ViaSession}

var t0 = time.Date(2026, 11, 1, 9, 0, 0, 0, time.UTC)

// accountSavingsEUR is a second EUR account the transfer pair lands in.
const accountSavingsEUR = "fake-hash-eur-0009"

// dataset is the standard fake data plus a transfer of 100.00 EUR from the
// everyday account to a second EUR account a day later.
func dataset() bankingtest.Dataset {
	d := bankingtest.Standard()
	d.Accounts[0].Transactions = append(d.Accounts[0].Transactions, banking.Transaction{EntryReference: "fake-ref-transfer-out", Status: banking.StatusBooked, ProviderStatus: "BOOK",
		Amount: money.MustParse("-100.00", "EUR"), BookingDate: calendar.MustDate(2026, time.October, 20), Description: "TRANSFER TO SAVINGS"})
	d.Accounts = append(d.Accounts, bankingtest.Account{Linked: true,
		Account: banking.Account{ExternalID: accountSavingsEUR, Name: "Rainy day", Product: "Savings account", Currency: money.MustParseCurrency("EUR")},
		Transactions: []banking.Transaction{{EntryReference: "fake-ref-transfer-in", Status: banking.StatusBooked, ProviderStatus: "BOOK",
			Amount: money.MustParse("100.00", "EUR"), BookingDate: calendar.MustDate(2026, time.October, 21), Description: "TRANSFER FROM EVERYDAY"}}})
	return d
}

type fixture struct {
	t     *testing.T
	ctx   context.Context
	db    *store.DB
	facts *bankfacts.Store
	cs    *cashflowstore.Store
	rec   *recorder
	conn  banking.Connection
	now   time.Time
}

// newFixture imports the dataset through the fake provider in mode.
func newFixture(t *testing.T, mode banking.Mode) *fixture {
	t.Helper()
	ctx := context.Background()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "ledger.db"), store.Options{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	f := &fixture{t: t, ctx: ctx, db: db, rec: &recorder{}, facts: bankfacts.New(db, nil), now: t0}
	clock := func() time.Time { return f.now }
	f.cs = cashflowstore.New(db, f.rec, clock)
	p := bankingtest.New(bankingtest.Options{Mode: mode, Now: clock, PageSize: 3}, dataset())
	engine := bankimport.New(f.facts, bankimport.Options{Now: clock, Sleep: func(context.Context, time.Duration) error { return nil },
		Jitter: func(d time.Duration) time.Duration { return d }})
	inst := bankingtest.Standard().Institutions[0]
	if _, err := p.StartConsent(ctx, banking.ConsentRequest{Institution: inst, RedirectURL: "https://ledger.example/cb", State: "s", PSUType: banking.PSUPersonal}); err != nil {
		t.Fatal(err)
	}
	conn, err := f.facts.CreateConnection(ctx, banking.NewConnection{Capabilities: p.Capabilities(), Institution: inst, ConsentState: "s"}, t0)
	if err != nil {
		t.Fatal(err)
	}
	sess, err := p.CompleteConsent(ctx, banking.ConsentCompletion{State: "s", Code: bankingtest.AuthorizationCode("s")})
	if err != nil {
		t.Fatal(err)
	}
	if f.conn, err = f.facts.ActivateConnection(ctx, conn.ID, sess, t0); err != nil {
		t.Fatal(err)
	}
	if res, err := engine.Refresh(ctx, f.conn.ID, p); err != nil || res.Run.Outcome != banking.RefreshSucceeded {
		t.Fatalf("refresh: %v %+v", err, res.Run)
	}
	return f
}

func (f *fixture) tx(description string) banking.StoredTransaction {
	f.t.Helper()
	accs, err := f.facts.Accounts(f.ctx, f.conn.ID)
	if err != nil {
		f.t.Fatal(err)
	}
	for _, a := range accs {
		txs, err := f.facts.Transactions(f.ctx, a.ID)
		if err != nil {
			f.t.Fatal(err)
		}
		for _, t := range txs {
			if t.Description == description {
				return t
			}
		}
	}
	f.t.Fatalf("no transaction %q", description)
	return banking.StoredTransaction{}
}

// october computes October 2026 as of November 1 from the stored facts.
func (f *fixture) october() cashflow.Result {
	f.t.Helper()
	m, _ := calendar.ParseYearMonth("2026-10")
	today := calendar.MustDate(2026, time.November, 1)
	period, compare, _, err := cashflow.Spans(m, today)
	if err != nil {
		f.t.Fatal(err)
	}
	win, err := cashflow.Window(period, compare)
	if err != nil {
		f.t.Fatal(err)
	}
	facts, err := f.cs.Facts(f.ctx, win.From, win.To)
	if err != nil {
		f.t.Fatal(err)
	}
	accs, err := f.facts.Accounts(f.ctx, f.conn.ID)
	if err != nil {
		f.t.Fatal(err)
	}
	var accounts []cashflow.Account
	for _, a := range accs {
		accounts = append(accounts, cashflow.Account{ID: a.ID, Currency: a.Currency})
	}
	res, err := cashflow.Compute(m, today, facts, accounts)
	if err != nil {
		f.t.Fatal(err)
	}
	return res
}

func line(t *testing.T, res cashflow.Result, cur string) *cashflow.Line {
	t.Helper()
	for i := range res.Lines {
		if res.Lines[i].Currency.Code() == cur {
			return &res.Lines[i]
		}
	}
	return nil
}

func amounts(f cashflow.Flow) [3]string {
	return [3]string{string(rune('0' + f.Count)), f.In.Amount().String(), f.Out.Amount().String()}
}

// TestCashFlowFromImportedFacts runs the stored facts of the fake bank in
// both Enable Banking modes through the cash flow: pending rows are excluded
// and counted, the transfer between the two EUR accounts is a possible
// transfer that still counts, and marking both sides leaves them out. In
// developer mode the unlinked GBP account is not imported, so there is no
// GBP line at all.
func TestCashFlowFromImportedFacts(t *testing.T) {
	for _, mode := range []banking.Mode{banking.ModeApp, banking.ModeDeveloper} {
		t.Run(string(mode), func(t *testing.T) {
			f := newFixture(t, mode)
			res := f.october()
			eur := line(t, res, "EUR")
			if eur == nil {
				t.Fatalf("no EUR line: %+v", res.Lines)
			}
			// Booked: 2500.00 in, 800.00 + 12.99 + 3.50 + 3.50 + 23.17 + 100.00 out
			// on the everyday account, 100.00 in on the savings account.
			if got := amounts(eur.Counted); got != [3]string{"8", "2600.00", "943.16"} {
				t.Errorf("EUR counted = %v", got)
			}
			if eur.Excluded.Pending != 2 || eur.Excluded.Cancelled+eur.Excluded.Superseded+eur.Excluded.NoLongerReported+eur.Excluded.Other != 0 {
				t.Errorf("EUR excluded = %+v", eur.Excluded)
			}
			if len(eur.Pairs) != 1 || eur.Pairs[0].Out.TransactionID != f.tx("TRANSFER TO SAVINGS").ID || eur.Pairs[0].In.TransactionID != f.tx("TRANSFER FROM EVERYDAY").ID {
				t.Fatalf("pairs = %+v", eur.Pairs)
			}
			if got := amounts(eur.Possible); got != [3]string{"2", "100.00", "100.00"} {
				t.Errorf("EUR possible = %v", got)
			}
			// History starts October 1 at the latest: the month is covered; the
			// September comparison is not.
			if eur.Coverage.Accounts != 2 || eur.Coverage.WithoutCounterpartyIDs != 2 || eur.Coverage.HistoryStartsAfterPeriodStart != 1 || eur.Coverage.HistoryStartsAfterCompareStart != 2 {
				t.Errorf("EUR coverage = %+v", eur.Coverage)
			}
			gbp := line(t, res, "GBP")
			switch {
			case mode == banking.ModeDeveloper && gbp != nil:
				t.Errorf("developer mode: a GBP line from an unlinked account: %+v", gbp)
			case mode == banking.ModeApp && (gbp == nil || amounts(gbp.Counted) != [3]string{"1", "0.25", "0.00"}):
				t.Errorf("app mode GBP = %+v", gbp)
			}

			for _, d := range []string{"TRANSFER TO SAVINGS", "TRANSFER FROM EVERYDAY"} {
				if _, err := f.cs.SetMark(f.ctx, alice, f.tx(d).ID, cashflow.MarkOwnTransfer, 0); err != nil {
					t.Fatal(err)
				}
			}
			eur = line(t, f.october(), "EUR")
			if got := amounts(eur.Counted); got != [3]string{"6", "2500.00", "843.16"} {
				t.Errorf("EUR counted after marking = %v", got)
			}
			if got := amounts(eur.OwnTransfers); got != [3]string{"2", "100.00", "100.00"} {
				t.Errorf("EUR own transfers = %v", got)
			}
			if len(eur.Pairs) != 0 || eur.Possible.Count != 0 {
				t.Errorf("marked rows are still offered as a pair: %+v", eur.Pairs)
			}
		})
	}
}

// TestTransferMarkLifecycle: set, replace with the version, refuse a stale or
// missing version, clear; only booked transactions can be marked; every
// change is audited without amounts or bank text.
func TestTransferMarkLifecycle(t *testing.T) {
	f := newFixture(t, banking.ModeApp)
	id := f.tx("STREAMING SERVICE").ID
	if _, err := f.cs.Mark(f.ctx, id); !errors.Is(err, cashflow.ErrNoMark) {
		t.Fatalf("no mark yet: %v", err)
	}
	if _, err := f.cs.Mark(f.ctx, "01JZ0000000000000000000999"); !errors.Is(err, resource.ErrNotFound) {
		t.Errorf("unknown transaction: %v", err)
	}
	if _, err := f.cs.SetMark(f.ctx, alice, "01JZ0000000000000000000999", cashflow.MarkOwnTransfer, 0); !errors.Is(err, resource.ErrNotFound) {
		t.Errorf("marking an unknown transaction: %v", err)
	}
	if _, err := f.cs.SetMark(f.ctx, alice, f.tx("HOTEL HOLD").ID, cashflow.MarkOwnTransfer, 0); !errors.Is(err, cashflow.ErrNotBooked) {
		t.Errorf("marking a pending transaction: %v", err)
	}
	var vc *resource.VersionConflictError
	if _, err := f.cs.SetMark(f.ctx, alice, id, cashflow.MarkOwnTransfer, 3); !errors.As(err, &vc) || vc.Current != 0 {
		t.Errorf("replacing a mark that does not exist: %v", err)
	}
	f.now = t0.Add(time.Hour)
	m, err := f.cs.SetMark(f.ctx, alice, id, cashflow.MarkOwnTransfer, 0)
	if err != nil {
		t.Fatal(err)
	}
	if m.Mark != cashflow.MarkOwnTransfer || m.Version != 1 || m.DecidedKind != audit.ActorUser || m.DecidedUser != alice.UserID || m.DecidedVia != audit.ViaSession || !m.DecidedAt.Equal(f.now) {
		t.Errorf("mark = %+v", m)
	}
	if _, err := f.cs.SetMark(f.ctx, alice, id, cashflow.MarkNotOwnTransfer, 0); !errors.As(err, &vc) || vc.Current != 1 || vc.Expected != 0 {
		t.Errorf("replacing without the version: %v", err)
	}
	if m, err = f.cs.SetMark(f.ctx, alice, id, cashflow.MarkNotOwnTransfer, 1); err != nil || m.Version != 2 || m.Mark != cashflow.MarkNotOwnTransfer {
		t.Fatalf("replace: %+v %v", m, err)
	}
	if err := f.cs.ClearMark(f.ctx, alice, id, 1); !errors.As(err, &vc) || vc.Current != 2 {
		t.Errorf("stale clear: %v", err)
	}
	if err := f.cs.ClearMark(f.ctx, alice, id, 2); err != nil {
		t.Fatal(err)
	}
	if err := f.cs.ClearMark(f.ctx, alice, id, 2); !errors.Is(err, cashflow.ErrNoMark) {
		t.Errorf("clearing twice: %v", err)
	}
	// The bank fact is untouched.
	if got := f.tx("STREAMING SERVICE"); got.Amount.Amount().String() != "-12.99" || got.Status != banking.StatusBooked {
		t.Errorf("the transaction changed: %+v", got)
	}
	want := []struct {
		action  audit.Action
		details map[string]string
	}{
		{audit.TransactionTransferMarkSet, map[string]string{"mark": "own_transfer", "previous": "none", "via": "session"}},
		{audit.TransactionTransferMarkSet, map[string]string{"mark": "not_own_transfer", "previous": "own_transfer", "via": "session"}},
		{audit.TransactionTransferMarkCleared, map[string]string{"previous": "not_own_transfer", "via": "session"}},
	}
	if len(f.rec.events) != len(want) {
		t.Fatalf("audit events = %+v", f.rec.events)
	}
	for i, w := range want {
		e := f.rec.events[i]
		if e.Action != w.action || e.TargetType != "transaction" || e.TargetID != string(id) || len(e.Details) != len(w.details) {
			t.Errorf("event %d = %+v", i, e)
		}
		for k, v := range w.details {
			if e.Details[k] != v {
				t.Errorf("event %d %s = %q, want %q", i, k, e.Details[k], v)
			}
		}
	}
}

// TestPurgeRemovesTransferMarks: a mark on a purged transaction goes with it
// and is counted (ADR-0082, ADR-0088).
func TestPurgeRemovesTransferMarks(t *testing.T) {
	f := newFixture(t, banking.ModeApp)
	if _, err := f.cs.SetMark(f.ctx, alice, f.tx("TRANSFER TO SAVINGS").ID, cashflow.MarkOwnTransfer, 0); err != nil {
		t.Fatal(err)
	}
	plan, err := storetest.PurgeConnection(f.ctx, f.db, f.conn.ID, time.Date(2026, 11, 2, 9, 0, 0, 0, time.UTC))
	if err != nil {
		t.Fatalf("purge with a transfer mark: %v", err)
	}
	if plan.Removed.TransferMarks != 1 || plan.Removed.Total() != 1 {
		t.Errorf("removed %+v, want one transfer mark", plan.Removed)
	}
	err = f.db.ReadTx(f.ctx, func(ctx context.Context, tx *sql.Tx) error {
		var n int
		if err := tx.QueryRowContext(ctx, "SELECT count(*) FROM transaction_transfer_marks").Scan(&n); err != nil {
			return err
		}
		if n != 0 {
			t.Errorf("%d marks left after the purge", n)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}
