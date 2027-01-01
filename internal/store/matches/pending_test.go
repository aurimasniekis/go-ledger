package matches_test

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/bankimport"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking/bankingtest"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/estimate"
	"github.com/aurimasniekis/go-ledger/internal/domain/income"
	"github.com/aurimasniekis/go-ledger/internal/domain/matches"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/monthview"
	"github.com/aurimasniekis/go-ledger/internal/domain/occurrences"
	"github.com/aurimasniekis/go-ledger/internal/domain/outlook"
	"github.com/aurimasniekis/go-ledger/internal/store/bankfacts"
	cashflowstore "github.com/aurimasniekis/go-ledger/internal/store/cashflow"
	"github.com/aurimasniekis/go-ledger/internal/store/storetest"
)

// Payments a person confirms while they are pending at the bank (ADR-0128).
// Every case proves the payment state, the outlook and the estimate together:
// the money is in exactly one of still due, pending and out of the balance.
//
// The fake bank has a pending purchase of 45.00 dated 2026-10-29 with an entry
// reference (BOOKSHOP), one of 70.00 dated 2026-10-30 without (HOTEL HOLD) and
// a booked balance of 1250.40 of 2026-10-31.

const (
	bookshop = "CARD PURCHASE BOOKSHOP"
	hotel    = "HOTEL HOLD"
)

// once is the only occurrence of a commitment that applies in October 2026.
func (f *fixture) once(name, amount string, day int) occurrences.Occurrence {
	f.t.Helper()
	end := d("2026-10-31")
	c, err := f.cs.Create(f.ctx, alice, commitments.Fields{Name: name, Kind: commitments.KindService, Amount: money.MustParse(amount, "EUR"),
		Schedule: commitments.Schedule{Version: 1, Frequency: commitments.FrequencyMonthly, Interval: 1, Day: day}, StartDate: d("2026-10-01"), EndDate: &end})
	if err != nil {
		f.t.Fatal(err)
	}
	return f.occurrence(c.ID, "2026-10")
}

type noIncome struct{}

func (noIncome) Snapshot(context.Context, calendar.Date, calendar.Date) (income.Snapshot, error) {
	return income.Snapshot{}, nil
}

// figures builds the outlook and the estimate.
func (f *fixture) figures() (outlook.Outlook, estimate.Estimate) {
	f.t.Helper()
	today := func() (calendar.Date, error) { return calendar.MustLoadZone("UTC").Today(f.clock.Now()) }
	ol := outlook.Service{Months: monthview.Service{Occurrences: f.cs.Occurrences(), Payments: f.ps}, Commitments: f.cs, Banks: f.facts, Pending: f.ps, Purposes: f.facts,
		Today: today, Now: f.clock.Now}
	o, err := ol.Build(f.ctx, outlook.Request{Balances: true, Currency: money.MustParseCurrency("EUR")})
	if err != nil {
		f.t.Fatal(err)
	}
	est, err := estimate.Service{Outlook: ol, Income: noIncome{}, Choices: func(context.Context) (income.Choices, error) { return income.Choices{}, nil },
		Facts: cashflowstore.New(f.db, f.rec, f.clock.Now), Waiting: func(context.Context) (map[string]bool, error) { return nil, nil }, Today: today}.Build(f.ctx, estimate.Request{Balances: true})
	if err != nil {
		f.t.Fatal(err)
	}
	return o, est
}

// leftOnce is what the outlook and the estimate say is left in EUR: the
// outlook less the payments it names as recorded after the balance, and the
// end of the estimate.
func (f *fixture) leftOnce() string {
	f.t.Helper()
	o, est := f.figures()
	l := o.Currencies[slices.IndexFunc(o.Currencies, func(x outlook.CurrencyLine) bool { return x.Currency.Code() == "EUR" })]
	e := est.Lines[slices.IndexFunc(est.Lines, func(x estimate.Line) bool { return x.Currency == l.Currency })]
	left, err := l.BalanceLessStillDue.Sub(l.PaymentsAfterBalance.Amount)
	if err != nil {
		f.t.Fatal(err)
	}
	return left.Amount().String() + " " + e.End.Amount.Amount().String()
}

// money describes what the outlook and the estimate make of the EUR accounts.
func (f *fixture) money() string {
	f.t.Helper()
	o, est := f.figures()
	for i, l := range o.Currencies {
		if l.Currency.Code() != "EUR" {
			continue
		}
		e := est.Lines[slices.IndexFunc(est.Lines, func(x estimate.Line) bool { return x.Currency == l.Currency })]
		if l.Balance == nil {
			return fmt.Sprintf("due %s, no balance", l.StillDue.Amount())
		}
		if i == 0 && (o.Converted.PendingPayments.String() != l.PendingPayments.Amount.String() || o.Converted.BalanceLessStillDue.String() != l.BalanceLessStillDue.String()) {
			f.t.Errorf("converted %+v, line %+v", o.Converted, l)
		}
		if e.Start.Pending.String() != l.PendingPayments.Amount.String() {
			f.t.Errorf("pending: estimate %s, outlook %s", e.Start.Pending, l.PendingPayments.Amount)
		}
		return fmt.Sprintf("balance %s due %s pending %s left %s; estimate %s to %s", l.Balance.Amount(), l.StillDue.Amount(), l.PendingPayments.Amount.Amount(), l.BalanceLessStillDue.Amount(),
			e.Start.Amount().Amount(), e.End.Amount.Amount())
	}
	f.t.Fatal("no EUR line")
	return ""
}

func (f *fixture) wantMoney(step, want string) {
	f.t.Helper()
	if got := f.money(); got != want {
		f.t.Errorf("%s:\n got %s\nwant %s", step, got, want)
	}
}

// pay describes an occurrence's payment state.
func (f *fixture) pay(o occurrences.Occurrence) string {
	s := f.state(o)
	out := fmt.Sprintf("%s paid %s open %s", s.Status, s.Paid.Amount(), s.Outstanding.Amount())
	if s.PendingEvidenceCount > 0 {
		out += fmt.Sprintf(" pending %s (%d)", s.Pending.Amount(), s.PendingEvidenceCount)
	}
	if s.PurgedPendingCount > 0 {
		out += " purged while pending"
	}
	return out
}

func (f *fixture) wantPay(step string, o occurrences.Occurrence, want string) {
	f.t.Helper()
	if got := f.pay(o); got != want {
		f.t.Errorf("%s: %s, want %s", step, got, want)
	}
}

// bank changes the fake bank's EUR account, sets its booked balance and
// refreshes an hour later.
func (f *fixture) bank(balance string, fn func(txs []banking.Transaction) []banking.Transaction) {
	f.t.Helper()
	f.p.Mutate(func(ds *bankingtest.Dataset) {
		a := &ds.Accounts[0]
		if fn != nil {
			a.Transactions = fn(a.Transactions)
		}
		a.Balances[0].Amount = money.MustParse(balance, "EUR")
	})
	f.clock.set(f.clock.Now().Add(time.Hour))
	f.refresh()
}

// rebook replaces the transaction with the description by one booked on
// 2026-10-31 with another amount text: the stored pending row is superseded.
func rebook(description, amount string) func([]banking.Transaction) []banking.Transaction {
	return func(txs []banking.Transaction) []banking.Transaction {
		for i, t := range txs {
			if t.Description == description {
				on := d("2026-10-31")
				t.Status, t.ProviderStatus, t.BookingDate, t.ValueDate, t.Amount = banking.StatusBooked, "BOOK", on, on, money.MustParse(amount, "EUR")
				txs[i] = t
			}
		}
		return txs
	}
}

func drop(description string) func([]banking.Transaction) []banking.Transaction {
	return func(txs []banking.Transaction) []banking.Transaction {
		return slices.DeleteFunc(txs, func(t banking.Transaction) bool { return t.Description == description })
	}
}

// historyOf is the match's history as actions with who made them.
func historyOf(m matches.Match) string {
	var out []string
	for _, e := range m.History {
		out = append(out, string(e.Action)+"/"+string(e.By.Kind))
	}
	return strings.Join(out, " ")
}

func (f *fixture) wantHistory(m matches.Match, want string) {
	f.t.Helper()
	if got := historyOf(m); got != want {
		f.t.Errorf("history %q, want %q", got, want)
	}
}

// TestOnlyAPersonConfirmsAPendingPayment: a session, a token and MCP can;
// the system, a rule and a model cannot, with a suggestion or without.
func TestOnlyAPersonConfirmsAPendingPayment(t *testing.T) {
	for name, by := range map[string]audit.Actor{"session": alice, "token": aliceAPI, "mcp": aliceMCP} {
		t.Run(name, func(t *testing.T) {
			f := newFixture(t)
			o := f.once("Books", "45.00", 29)
			h := f.once("Hotel", "70.00", 30)
			s := f.suggest(f.tx(bookshop), o, "45.00", matches.OriginModel)
			ch, err := f.ms.Confirm(f.ctx, by, s.ID, s.Version, false, nil)
			if err != nil {
				t.Fatal(err)
			}
			if m := ch.Match; m.State != matches.StateConfirmed || !m.CountsAsEvidence() || !m.Pending() || m.NeedsReview() || m.BankState != matches.BankPending {
				t.Errorf("confirmed: %+v", m)
			}
			if _, err := f.ms.Create(f.ctx, by, matches.New{TransactionID: f.tx(hotel).ID, OccurrenceID: h.ID, Amount: money.MustParse("70.00", "EUR"), Origin: matches.OriginUser, State: matches.StateConfirmed}); err != nil {
				t.Error(err)
			}
			f.wantPay("suggestion confirmed", o, "paid paid 45.00 open 0.00 pending 45.00 (1)")
			f.wantPay("created", h, "paid paid 70.00 open 0.00 pending 70.00 (1)")
		})
	}
	f := newFixture(t)
	o := f.once("Books", "45.00", 29)
	tx := f.tx(bookshop)
	for _, origin := range []matches.Origin{matches.OriginAutoRule, matches.OriginUser, matches.OriginModel} {
		_, err := f.ms.Create(f.ctx, audit.System, matches.New{TransactionID: tx.ID, OccurrenceID: o.ID, Amount: money.MustParse("45.00", "EUR"), Origin: origin, State: matches.StateConfirmed})
		if err == nil || (origin == matches.OriginAutoRule && !errors.Is(err, matches.ErrNotCountable)) {
			t.Errorf("the system confirmed a pending payment as %s: %v", origin, err)
		}
	}
	s := f.suggest(tx, o, "45.00", matches.OriginAutoRule)
	if _, err := f.ms.Confirm(f.ctx, audit.System, s.ID, s.Version, false, nil); err == nil {
		t.Error("the system confirmed a suggestion for a pending payment")
	}
	if _, err := f.ms.ConfirmAuto(f.ctx, s.ID, s.Version, nil); !errors.Is(err, matches.ErrNotCountable) {
		t.Errorf("automation confirmed a pending payment: %v", err)
	}
	if res := f.run(f.matcher()); res.Confirmed != 0 {
		t.Errorf("the engine confirmed: %+v", res)
	}
	for _, kind := range []string{"system", "anonymous"} {
		if err := f.exec("UPDATE payment_matches SET state = 'confirmed', bank_state = 'pending', decided_by_kind = ?, decided_at = updated_at WHERE id = ?", kind, s.ID); err == nil {
			t.Errorf("the database let %s confirm a pending payment", kind)
		}
	}
	f.wantPay("automation", o, "overdue paid 0.00 open 45.00")
}

// TestPendingPaymentBooksInPlace: the bank books the same row. The money moves
// from still due to pending, then out of the balance, and is never in two
// places or none; the payment becomes an ordinary one by itself.
func TestPendingPaymentBooksInPlace(t *testing.T) {
	f := newFixture(t)
	o := f.once("Books", "45.00", 29)
	f.wantPay("before", o, "overdue paid 0.00 open 45.00")
	f.wantMoney("before", "balance 1250.40 due 45.00 pending 0.00 left 1205.40; estimate 1250.40 to 1205.40")
	m := f.mustMatch(f.tx(bookshop), o, "45.00")
	f.wantPay("confirmed", o, "paid paid 45.00 open 0.00 pending 45.00 (1)")
	f.wantMoney("confirmed", "balance 1250.40 due 0.00 pending 45.00 left 1205.40; estimate 1205.40 to 1205.40")
	// A refresh that changes nothing writes nothing.
	f.bank("1250.40", nil)
	if got := f.get(m.ID); got.Version != m.Version || got.BankState != matches.BankPending {
		t.Errorf("a refresh without a change: %+v", got)
	}
	before := f.occurrence(o.CommitmentID, "2026-10").Version
	// The balance has the booking already.
	f.bank("1205.40", rebook(bookshop, "-45.00"))
	got := f.get(m.ID)
	if got.TransactionID != m.TransactionID || got.BankState != "" || got.Pending() || got.NeedsReview() || !got.CountsAsEvidence() || got.Version != m.Version+1 {
		t.Errorf("booked: %+v", got)
	}
	if v := f.occurrence(o.CommitmentID, "2026-10").Version; v != before+1 {
		t.Errorf("occurrence version %d, want %d", v, before+1)
	}
	f.wantHistory(got, "confirmed/user booked/system")
	if ev := f.auditOf(audit.PaymentMatchBooked); len(ev) != 1 || ev[0].TargetID != m.ID || ev[0].Actor.Kind != audit.ActorSystem {
		t.Errorf("audit %+v", ev)
	}
	f.wantPay("booked", o, "paid paid 45.00 open 0.00")
	f.wantMoney("booked", "balance 1205.40 due 0.00 pending 0.00 left 1205.40; estimate 1205.40 to 1205.40")
	f.bank("1205.40", nil)
	if again := f.get(m.ID); again.Version != got.Version {
		t.Errorf("settled twice: %+v", again)
	}
	f.integrity()
}

// TestPendingConfirmedDuringARefresh: a person confirms while a refresh that
// began before is reading the bank. What the bank did comes after it.
func TestPendingConfirmedDuringARefresh(t *testing.T) {
	f := newFixture(t)
	o := f.once("Books", "45.00", 29)
	f.clock.set(t0.Add(2 * time.Hour))
	m := f.mustMatch(f.tx(bookshop), o, "45.00")
	f.clock.set(t0)
	f.bank("1205.40", rebook(bookshop, "-45.00"))
	got := f.get(m.ID)
	f.wantHistory(got, "confirmed/user booked/system")
	if got.UpdatedAt.Before(m.UpdatedAt) {
		t.Errorf("updated at %v, was %v", got.UpdatedAt, m.UpdatedAt)
	}
}

// TestPendingPaymentBookedAfterTheBalance: the bank books the payment a day
// after the date of its balance. Both figures keep it off, once, until a balance
// of that day or later arrives.
func TestPendingPaymentBookedAfterTheBalance(t *testing.T) {
	f := newFixture(t)
	o := f.once("Books", "45.00", 29)
	f.mustMatch(f.tx(bookshop), o, "45.00")
	f.bank("1250.40", func(txs []banking.Transaction) []banking.Transaction {
		txs = rebook(bookshop, "-45.00")(txs)
		for i := range txs {
			if txs[i].Description == bookshop {
				txs[i].BookingDate, txs[i].ValueDate = d("2026-11-01"), d("2026-11-01")
			}
		}
		return txs
	})
	f.wantPay("booked", o, "paid paid 45.00 open 0.00")
	f.wantMoney("booked", "balance 1250.40 due 0.00 pending 45.00 left 1205.40; estimate 1205.40 to 1205.40")
	if o, _ := f.figures(); o.Currencies[0].PaymentsAfterBalance.Count != 0 {
		t.Errorf("named a second time: %+v", o.Currencies[0].PaymentsAfterBalance)
	}
	f.p.Mutate(func(ds *bankingtest.Dataset) { ds.Accounts[0].Balances[0].ReferenceDate = d("2026-11-01") })
	f.bank("1205.40", nil)
	f.wantMoney("the next balance", "balance 1205.40 due 0.00 pending 0.00 left 1205.40; estimate 1205.40 to 1205.40")
}

// TestPendingPaymentBooksAsANewRow: the booked payment arrives as a new row
// with the same amount, in the same refresh or after the pending one vanished.
func TestPendingPaymentBooksAsANewRow(t *testing.T) {
	for name, late := range map[string]bool{"same refresh": false, "late": true} {
		t.Run(name, func(t *testing.T) {
			f := newFixture(t)
			o := f.once("Books", "45.00", 29)
			m := f.mustMatch(f.tx(bookshop), o, "45.00")
			var kept banking.Transaction
			history := "confirmed/user booked/system"
			if late {
				f.bank("1250.40", func(txs []banking.Transaction) []banking.Transaction {
					kept = txs[slices.IndexFunc(txs, func(t banking.Transaction) bool { return t.Description == bookshop })]
					return drop(bookshop)(txs)
				})
				f.wantPay("vanished", o, "overdue paid 0.00 open 45.00")
				history = "confirmed/user dropped/system booked/system"
			}
			// The same amount in another notation is another row (ADR-0013).
			f.bank("1205.40", func(txs []banking.Transaction) []banking.Transaction {
				if late {
					txs = append(txs, kept)
				}
				return rebook(bookshop, "-45.0")(txs)
			})
			got := f.get(m.ID)
			if got.TransactionID == m.TransactionID || got.Transaction.Status != banking.StatusBooked || got.BankState != "" || got.NeedsReview() || got.Amount.String() != "45.00 EUR" {
				t.Errorf("moved: %+v", got)
			}
			f.wantHistory(got, history)
			f.wantPay("booked", o, "paid paid 45.00 open 0.00")
			f.wantMoney("booked", "balance 1205.40 due 0.00 pending 0.00 left 1205.40; estimate 1205.40 to 1205.40")
			f.integrity()
		})
	}
}

// TestPendingPaymentBooksWithAnotherAmount: it counts as far as the booked
// amount reaches and asks; accepting it ends the review.
func TestPendingPaymentBooksWithAnotherAmount(t *testing.T) {
	for _, c := range []struct{ name, booked, balance, allocated, pay, money string }{
		{"less", "-40.00", "1210.40", "40.00 EUR", "partially_paid paid 40.00 open 5.00", "balance 1210.40 due 5.00 pending 0.00 left 1205.40; estimate 1210.40 to 1205.40"},
		{"more", "-47.50", "1202.90", "45.00 EUR", "paid paid 45.00 open 0.00", "balance 1202.90 due 0.00 pending 0.00 left 1202.90; estimate 1202.90 to 1202.90"},
	} {
		t.Run(c.name, func(t *testing.T) {
			f := newFixture(t)
			o := f.once("Books", "45.00", 29)
			m := f.mustMatch(f.tx(bookshop), o, "45.00")
			f.bank(c.balance, rebook(bookshop, c.booked))
			got := f.get(m.ID)
			if got.BankState != matches.BankAmountChanged || got.ReviewReason() != matches.ReviewAmountChanged || !got.CountsAsEvidence() || got.Amount.String() != c.allocated {
				t.Errorf("changed: %+v", got)
			}
			yes := true
			if list, err := f.ms.List(f.ctx, matches.ListFilter{NeedsReview: &yes}); err != nil || len(list) != 1 || list[0].ID != m.ID {
				t.Errorf("needs review: %+v %v", list, err)
			}
			if n, err := f.ms.Counts(f.ctx); err != nil || n.ToReview != 1 {
				t.Errorf("counts %+v %v", n, err)
			}
			f.wantPay("booked", o, c.pay)
			f.wantMoney("booked", c.money)
			f.bank(c.balance, nil)
			if again := f.get(m.ID); again.Version != got.Version {
				t.Errorf("a later refresh changed it: %+v", again)
			}
			if _, err := f.ms.Confirm(f.ctx, audit.System, m.ID, got.Version, false, nil); err == nil {
				t.Error("the system accepted the changed amount")
			}
			ch, err := f.ms.Confirm(f.ctx, alice, m.ID, got.Version, false, nil)
			if err != nil || ch.Match.NeedsReview() || ch.Match.BankState != "" || ch.Match.Amount.String() != c.allocated {
				t.Errorf("accepted: %+v %v", ch.Match, err)
			}
			f.wantHistory(ch.Match, "confirmed/user booking_changed/system confirmed/user")
			f.wantPay("accepted", o, c.pay)
			f.wantMoney("accepted", c.money)
			if _, err := f.ms.Confirm(f.ctx, alice, m.ID, ch.Match.Version, false, nil); !errors.Is(err, matches.ErrTransition) {
				t.Errorf("confirmed a third time: %v", err)
			}
			f.integrity()
		})
	}
	// A booked amount within the commitment's tolerance is still asked about:
	// accepting it settles the occurrence as any short payment.
	t.Run("less, within the tolerance", func(t *testing.T) {
		f := newFixture(t)
		o := f.once("Books", "45.00", 29)
		f.mustExec("UPDATE commitments SET match_tolerance_amount = '1.00', match_tolerance_currency = 'EUR'")
		m := f.mustMatch(f.tx(bookshop), o, "45.00")
		f.bank("1205.90", rebook(bookshop, "-44.50"))
		f.wantPay("booked", o, "partially_paid paid 44.50 open 0.50")
		if _, err := f.ms.Confirm(f.ctx, alice, m.ID, f.get(m.ID).Version, false, nil); err != nil {
			t.Fatal(err)
		}
		f.wantPay("accepted", o, "paid paid 44.50 open 0.00")
		f.wantMoney("accepted", "balance 1205.90 due 0.00 pending 0.00 left 1205.90; estimate 1205.90 to 1205.90")
	})
	t.Run("corrected", func(t *testing.T) {
		f := newFixture(t)
		o := f.once("Books", "47.50", 29)
		m := f.mustMatch(f.tx(bookshop), o, "45.00")
		f.wantPay("confirmed in part", o, "partially_paid paid 45.00 open 2.50 pending 45.00 (1)")
		f.wantMoney("confirmed in part", "balance 1250.40 due 2.50 pending 45.00 left 1202.90; estimate 1205.40 to 1202.90")
		f.bank("1202.90", rebook(bookshop, "-47.50"))
		f.wantPay("booked", o, "partially_paid paid 45.00 open 2.50")
		ch, err := f.ms.Correct(f.ctx, alice, m.ID, f.get(m.ID).Version, money.MustParse("47.50", "EUR"), false, nil)
		if err != nil || ch.Match.NeedsReview() {
			t.Fatalf("correct: %+v %v", ch.Match, err)
		}
		f.wantPay("corrected", o, "paid paid 47.50 open 0.00")
		f.wantMoney("corrected", "balance 1202.90 due 0.00 pending 0.00 left 1202.90; estimate 1202.90 to 1202.90")
	})
}

// TestPendingPaymentOfSeveralOccurrences: allocations keep their order of due
// dates when the booked amount cannot hold them all.
func TestPendingPaymentOfSeveralOccurrences(t *testing.T) {
	f := newFixture(t)
	first, second, third := f.once("First", "20.00", 10), f.once("Second", "15.00", 20), f.once("Third", "10.00", 25)
	tx := f.tx(bookshop)
	m3, m1, m2 := f.mustMatch(tx, third, "10.00"), f.mustMatch(tx, first, "20.00"), f.mustMatch(tx, second, "15.00")
	f.wantMoney("confirmed", "balance 1250.40 due 0.00 pending 45.00 left 1205.40; estimate 1205.40 to 1205.40")
	f.bank("1220.40", rebook(bookshop, "-30.00"))
	f.wantPay("first", first, "paid paid 20.00 open 0.00")
	f.wantPay("second", second, "partially_paid paid 10.00 open 5.00")
	f.wantPay("third", third, "overdue paid 0.00 open 10.00")
	for id, want := range map[string]matches.ReviewReason{m1.ID: matches.ReviewAmountChanged, m2.ID: matches.ReviewAmountChanged, m3.ID: matches.ReviewDropped} {
		if got := f.get(id).ReviewReason(); got != want {
			t.Errorf("%s: %q, want %q", id, got, want)
		}
	}
	f.wantMoney("booked", "balance 1220.40 due 15.00 pending 0.00 left 1205.40; estimate 1220.40 to 1205.40")
	// The one left behind waits for the person, not for the next refresh.
	v := f.get(m3.ID).Version
	f.bank("1220.40", nil)
	if got := f.get(m3.ID).Version; got != v {
		t.Errorf("settled again: version %d, was %d", got, v)
	}
	f.integrity()
}

// TestPendingPaymentDropped: the occurrence is due again and asks; the same
// row reported again counts again, pending or booked.
func TestPendingPaymentDropped(t *testing.T) {
	for name, cancel := range map[string]bool{"no longer reported": false, "cancelled": true} {
		t.Run(name, func(t *testing.T) {
			f := newFixture(t)
			o := f.once("Books", "45.00", 29)
			m := f.mustMatch(f.tx(bookshop), o, "45.00")
			var kept banking.Transaction
			f.bank("1250.40", func(txs []banking.Transaction) []banking.Transaction {
				i := slices.IndexFunc(txs, func(t banking.Transaction) bool { return t.Description == bookshop })
				kept = txs[i]
				if cancel {
					txs[i].Status, txs[i].ProviderStatus = banking.StatusCancelled, "CNCL"
					return txs
				}
				return drop(bookshop)(txs)
			})
			got := f.get(m.ID)
			if got.State != matches.StateConfirmed || got.CountsAsEvidence() || got.ReviewReason() != matches.ReviewDropped || got.BankState != matches.BankDropped {
				t.Errorf("dropped: %+v", got)
			}
			f.wantHistory(got, "confirmed/user dropped/system")
			if ev := f.auditOf(audit.PaymentMatchDropped); len(ev) != 1 || ev[0].Actor.Kind != audit.ActorSystem {
				t.Errorf("audit %+v", ev)
			}
			f.wantPay("dropped", o, "overdue paid 0.00 open 45.00")
			f.wantMoney("dropped", "balance 1250.40 due 45.00 pending 0.00 left 1205.40; estimate 1250.40 to 1205.40")
			f.bank("1250.40", nil)
			if again := f.get(m.ID); again.Version != got.Version {
				t.Errorf("dropped twice: %+v", again)
			}
			if cancel {
				return
			}
			f.bank("1250.40", func(txs []banking.Transaction) []banking.Transaction { return append(txs, kept) })
			f.wantHistory(f.get(m.ID), "confirmed/user dropped/system returned/system")
			f.wantPay("returned", o, "paid paid 45.00 open 0.00 pending 45.00 (1)")
			f.wantMoney("returned", "balance 1250.40 due 0.00 pending 45.00 left 1205.40; estimate 1205.40 to 1205.40")
			f.bank("1250.40", drop(bookshop))
			f.bank("1205.40", func(txs []banking.Transaction) []banking.Transaction {
				return rebook(bookshop, "-45.00")(append(txs, kept))
			})
			got = f.get(m.ID)
			f.wantHistory(got, "confirmed/user dropped/system returned/system dropped/system booked/system")
			if got.BankState != "" || got.NeedsReview() {
				t.Errorf("booked after all: %+v", got)
			}
			f.wantPay("booked after all", o, "paid paid 45.00 open 0.00")
			f.wantMoney("booked after all", "balance 1205.40 due 0.00 pending 0.00 left 1205.40; estimate 1205.40 to 1205.40")
			f.integrity()
		})
	}
	t.Run("unmatched", func(t *testing.T) {
		f := newFixture(t)
		o := f.once("Books", "45.00", 29)
		m := f.mustMatch(f.tx(bookshop), o, "45.00")
		f.bank("1250.40", drop(bookshop))
		if _, err := f.ms.Unconfirm(f.ctx, alice, m.ID, f.get(m.ID).Version, nil); err == nil {
			t.Error("unconfirmed after the bank acted")
		}
		if _, err := f.ms.Unmatch(f.ctx, alice, m.ID, f.get(m.ID).Version, nil); err != nil {
			t.Fatal(err)
		}
		if got := f.get(m.ID); got.NeedsReview() || got.BankState != "" {
			t.Errorf("unmatched: %+v", got)
		}
		f.wantPay("unmatched", o, "overdue paid 0.00 open 45.00")
	})
}

// TestBookedPaymentWithoutAReference (C-PENDING-6): the bank gives the booked
// payment no reference, so nothing says that it is the pending one. Ordinary
// matching confirms it when it is certain and closes the dropped match in the
// same write; otherwise it is suggested and named.
func TestBookedPaymentWithoutAReference(t *testing.T) {
	// The booked payment has another text and day: a new payment to Ledger.
	booked := func(amount string, n int) func([]banking.Transaction) []banking.Transaction {
		return func(txs []banking.Transaction) []banking.Transaction {
			txs = drop(hotel)(txs)
			for i := range n {
				txs = append(txs, banking.Transaction{Status: banking.StatusBooked, ProviderStatus: "BOOK", Amount: money.MustParse(amount, "EUR"),
					BookingDate: d("2026-10-31"), ValueDate: d("2026-10-31"), Description: fmt.Sprintf("HOTEL PAID %d", i+1)})
			}
			return txs
		}
	}
	t.Run("certain", func(t *testing.T) {
		f := newFixture(t)
		o := f.once("Hotel", "70.00", 30)
		m := f.mustMatch(f.tx(hotel), o, "70.00")
		f.bank("1180.40", booked("-70.00", 1))
		// Before matching runs the figures are too low, never too high.
		f.wantPay("dropped", o, "overdue paid 0.00 open 70.00")
		f.wantMoney("dropped", "balance 1180.40 due 70.00 pending 0.00 left 1110.40; estimate 1180.40 to 1110.40")
		if res := f.run(f.matcher()); res.Confirmed != 1 {
			t.Fatalf("run: %+v", res)
		}
		all := f.matchesOf(o)
		if len(all) != 2 || all[0].ID != m.ID || all[0].State != matches.StateRejected || all[0].DecidedBy.Kind != audit.ActorSystem || all[1].State != matches.StateConfirmed || all[1].Origin != matches.OriginAutoRule {
			t.Fatalf("matches %+v", all)
		}
		f.wantHistory(all[0], "confirmed/user dropped/system unmatched/system")
		f.wantPay("confirmed", o, "paid paid 70.00 open 0.00")
		f.wantMoney("confirmed", "balance 1180.40 due 0.00 pending 0.00 left 1180.40; estimate 1180.40 to 1180.40")
		f.integrity()
	})
	for _, c := range []struct {
		name, amount, balance, rest string
		n, suggested                int
	}{{"two candidates", "-70.00", "1110.40", "1040.40", 2, 2}, {"another amount", "-68.00", "1182.40", "1112.40", 1, 1}} {
		t.Run(c.name, func(t *testing.T) {
			f := newFixture(t)
			o := f.once("Hotel", "70.00", 30)
			m := f.mustMatch(f.tx(hotel), o, "70.00")
			f.bank(c.balance, booked(c.amount, c.n))
			if res := f.run(f.matcher()); res.Confirmed != 0 || res.Suggested != c.suggested {
				t.Fatalf("run: %+v", res)
			}
			got := f.get(m.ID)
			if got.ReviewReason() != matches.ReviewDropped || len(got.SuggestedInstead) != c.suggested {
				t.Fatalf("names %v: %+v", got.SuggestedInstead, got)
			}
			s := f.get(got.SuggestedInstead[0])
			if s.State != matches.StateSuggested || s.OccurrenceID != o.ID || s.Transaction.Status != banking.StatusBooked {
				t.Errorf("suggested instead: %+v", s)
			}
			f.wantPay("dropped", o, "overdue paid 0.00 open 70.00")
			f.wantMoney("dropped", "balance "+c.balance+" due 70.00 pending 0.00 left "+c.rest+"; estimate "+c.balance+" to "+c.rest)
			// The person confirms it: that closes the dropped one.
			if _, err := f.ms.Confirm(f.ctx, alice, s.ID, s.Version, false, nil); err != nil {
				t.Fatal(err)
			}
			got = f.get(m.ID)
			if got.State != matches.StateRejected || got.DecidedBy.UserID != alice.UserID || got.NeedsReview() {
				t.Errorf("dropped after the decision: %+v", got)
			}
			f.integrity()
		})
	}
}

// TestPendingAndTheBookedRowsOtherMatches: what the booked row already has.
func TestPendingAndTheBookedRowsOtherMatches(t *testing.T) {
	// The two rows are reported side by side, then only the booked one.
	both := func(f *fixture) banking.StoredTransaction {
		f.bank("1205.40", func(txs []banking.Transaction) []banking.Transaction {
			t := txs[slices.IndexFunc(txs, func(t banking.Transaction) bool { return t.Description == bookshop })]
			t.Description = "BOOKSHOP PAID"
			return append(txs, rebook("BOOKSHOP PAID", "-45.000")([]banking.Transaction{t})...)
		})
		return f.tx("BOOKSHOP PAID")
	}
	t.Run("a suggestion", func(t *testing.T) {
		f := newFixture(t)
		o := f.once("Books", "45.00", 29)
		m := f.mustMatch(f.tx(bookshop), o, "45.00")
		s := f.suggest(both(f), o, "45.00", matches.OriginAutoRule)
		f.bank("1205.40", drop(bookshop))
		if got := f.get(s.ID); got.State != matches.StateRejected || got.DecidedBy.Kind != audit.ActorSystem {
			t.Errorf("suggestion: %+v", got)
		}
		if got := f.get(m.ID); got.BankState != "" || got.TransactionID != s.TransactionID {
			t.Errorf("confirmation: %+v", got)
		}
		f.wantPay("booked", o, "paid paid 45.00 open 0.00")
		f.integrity()
	})
	t.Run("a confirmation of the same occurrence", func(t *testing.T) {
		f := newFixture(t)
		o := f.once("Books", "90.00", 29)
		m := f.mustMatch(f.tx(bookshop), o, "45.00")
		other := f.mustMatch(both(f), o, "45.00")
		f.wantPay("both", o, "paid paid 90.00 open 0.00 pending 45.00 (1)")
		f.bank("1205.40", drop(bookshop))
		if got := f.get(m.ID); got.ReviewReason() != matches.ReviewDropped {
			t.Errorf("the pending one: %+v", got)
		}
		if got := f.get(other.ID); got.NeedsReview() {
			t.Errorf("the booked one: %+v", got)
		}
		f.wantPay("one payment", o, "partially_paid paid 45.00 open 45.00")
		f.wantMoney("one payment", "balance 1205.40 due 45.00 pending 0.00 left 1160.40; estimate 1205.40 to 1160.40")
		f.integrity()
	})
	t.Run("a second candidate", func(t *testing.T) {
		f := newFixture(t)
		o := f.once("Books", "45.00", 29)
		f.mustMatch(f.tx(bookshop), o, "45.00")
		if _, err := f.match(f.tx(hotel), o, "45.00", matches.OriginUser, matches.StateConfirmed); !errors.Is(err, matches.ErrOverpaid) {
			t.Errorf("a second payment: %v", err)
		}
		ch, err := f.ms.Create(f.ctx, alice, matches.New{TransactionID: f.tx(hotel).ID, OccurrenceID: o.ID, Amount: money.MustParse("45.00", "EUR"), Origin: matches.OriginUser, State: matches.StateConfirmed, AllowOverpayment: true})
		if err != nil || !ch.Match.Pending() {
			t.Fatalf("allowed: %+v %v", ch.Match, err)
		}
		f.wantPay("overpaid", o, "paid paid 90.00 open 0.00 pending 90.00 (2)")
		f.wantMoney("overpaid", "balance 1250.40 due 0.00 pending 90.00 left 1160.40; estimate 1160.40 to 1160.40")
	})
	t.Run("more than the transaction", func(t *testing.T) {
		f := newFixture(t)
		a, b := f.once("A", "30.00", 29), f.once("B", "30.00", 29)
		f.mustMatch(f.tx(bookshop), a, "30.00")
		if _, err := f.match(f.tx(bookshop), b, "15.01", matches.OriginUser, matches.StateConfirmed); !errors.Is(err, matches.ErrOverAllocated) {
			t.Errorf("over-allocated: %v", err)
		}
	})
}

// TestPendingUndoAndCorrection: undo, correction and the replacement of a
// record work on a pending payment as on a booked one.
func TestPendingUndoAndCorrection(t *testing.T) {
	f := newFixture(t)
	o := f.once("Books", "45.00", 29)
	s := f.suggest(f.tx(bookshop), o, "45.00", matches.OriginAutoRule)
	ch, err := f.ms.Confirm(f.ctx, alice, s.ID, s.Version, false, nil)
	if err != nil {
		t.Fatal(err)
	}
	back, err := f.ms.Unconfirm(f.ctx, alice, s.ID, ch.Match.Version, nil)
	if err != nil || back.Match.State != matches.StateSuggested || back.Match.BankState != "" || back.Match.NeedsReview() {
		t.Fatalf("unconfirm: %+v %v", back.Match, err)
	}
	f.wantMoney("unconfirmed", "balance 1250.40 due 45.00 pending 0.00 left 1205.40; estimate 1250.40 to 1205.40")
	if ch, err = f.ms.Confirm(f.ctx, alice, s.ID, back.Match.Version, false, nil); err != nil {
		t.Fatal(err)
	}
	if ch, err = f.ms.Correct(f.ctx, alice, s.ID, ch.Match.Version, money.MustParse("40.00", "EUR"), false, nil); err != nil || !ch.Match.Pending() {
		t.Fatalf("correct: %+v %v", ch.Match, err)
	}
	f.wantPay("corrected", o, "partially_paid paid 40.00 open 5.00 pending 40.00 (1)")
	f.wantMoney("corrected", "balance 1250.40 due 5.00 pending 40.00 left 1205.40; estimate 1210.40 to 1205.40")

	g := newFixture(t)
	o = g.once("Books", "45.00", 29)
	rec := g.record(o, "45.00")
	s = g.suggest(g.tx(bookshop), o, "45.00", matches.OriginAutoRule)
	if _, err := g.replacing(alice, s, false, rec.ID); err != nil {
		t.Fatal(err)
	}
	g.wantPay("replaced", o, "paid paid 45.00 open 0.00 pending 45.00 (1)")
	g.bank("1250.40", drop(bookshop))
	// The record the payment replaced counts again while it does not.
	g.wantPay("dropped", o, "paid paid 45.00 open 0.00")
	if got := g.get(s.ID); got.ReviewReason() != matches.ReviewDropped {
		t.Errorf("dropped: %+v", got)
	}
}

// secondBank connects another bank with one EUR account of 500.00 and a
// pending payment of 10.00.
func (f *fixture) secondBank() {
	f.t.Helper()
	data := bankingtest.Standard()
	data.Institutions[0].ID, data.Institutions[0].Name = "other-bank", "Other Bank"
	a := data.Accounts[0]
	a.Account.ExternalID, a.Account.Name = "other-everyday", "Other"
	a.Balances = []banking.Balance{{Type: banking.BalanceBooked, ProviderType: "CLBD", Amount: money.MustParse("500.00", "EUR"), ReferenceDate: d("2026-10-31")}}
	a.Transactions = []banking.Transaction{{EntryReference: "other-1", Status: banking.StatusPending, ProviderStatus: "PDNG", Amount: money.MustParse("-10.00", "EUR"), TransactionDate: d("2026-10-30"), Description: "OTHER PENDING"}}
	data.Accounts = []bankingtest.Account{a}
	p := bankingtest.New(bankingtest.Options{Mode: banking.ModeApp, Now: f.clock.Now}, data)
	if _, err := p.StartConsent(f.ctx, banking.ConsentRequest{Institution: data.Institutions[0], RedirectURL: "https://ledger.example/cb", State: "s2", PSUType: banking.PSUPersonal}); err != nil {
		f.t.Fatal(err)
	}
	conn, err := f.facts.CreateConnection(f.ctx, banking.NewConnection{Capabilities: p.Capabilities(), Institution: data.Institutions[0], ConsentState: "s2"}, t0)
	if err != nil {
		f.t.Fatal(err)
	}
	sess, err := p.CompleteConsent(f.ctx, banking.ConsentCompletion{State: "s2", Code: bankingtest.AuthorizationCode("s2")})
	if err != nil {
		f.t.Fatal(err)
	}
	if conn, err = f.facts.ActivateConnection(f.ctx, conn.ID, sess, t0); err != nil {
		f.t.Fatal(err)
	}
	if res, err := f.engine.Refresh(f.ctx, conn.ID, p); err != nil || res.Run.Outcome != banking.RefreshSucceeded {
		f.t.Fatalf("refresh: %v %+v", err, res.Run)
	}
}

// TestPurgedWhilePending (C-PENDING-5): the payment stays paid as history and
// says that its bank data was deleted while it was pending; it is taken off no
// figure, and those of the other accounts do not change.
func TestPurgedWhilePending(t *testing.T) {
	f := newFixture(t)
	f.secondBank()
	o, other := f.once("Books", "45.00", 29), f.once("Other", "10.00", 30)
	m := f.mustMatch(f.tx(bookshop), o, "45.00")
	accs, err := f.facts.Connections(f.ctx)
	if err != nil || len(accs) != 2 {
		t.Fatalf("connections %v %v", accs, err)
	}
	var otherTx banking.StoredTransaction
	for _, c := range accs {
		as, err := f.facts.Accounts(f.ctx, c.ID)
		if err != nil {
			t.Fatal(err)
		}
		for _, a := range as {
			txs, _ := f.facts.Transactions(f.ctx, a.ID)
			for _, x := range txs {
				if x.Description == "OTHER PENDING" {
					otherTx = x
				}
			}
		}
	}
	om := f.mustMatch(otherTx, other, "10.00")
	f.wantMoney("both banks", "balance 1750.40 due 0.00 pending 55.00 left 1695.40; estimate 1695.40 to 1695.40")
	at := f.clock.Now().Add(time.Hour)
	if _, err := f.facts.DisconnectConnection(f.ctx, f.conn.ID, f.conn.Version, at); err != nil {
		t.Fatal(err)
	}
	f.wantPay("disconnected", o, "paid paid 45.00 open 0.00 pending 45.00 (1)")
	f.wantMoney("disconnected", "balance 500.00 due 0.00 pending 10.00 left 490.00; estimate 490.00 to 490.00")
	if _, err := storetest.PurgeConnection(f.ctx, f.db, f.conn.ID, at); err != nil {
		t.Fatal(err)
	}
	f.wantPay("purged", o, "paid paid 45.00 open 0.00 purged while pending")
	f.wantPay("the other bank", other, "paid paid 10.00 open 0.00 pending 10.00 (1)")
	f.wantMoney("purged", "balance 500.00 due 0.00 pending 10.00 left 490.00; estimate 490.00 to 490.00")
	got := f.get(m.ID)
	if got.Purged == nil || !got.Purged.Pending || !got.Purged.Counted || got.Pending() || got.NeedsReview() || !got.CountsAsEvidence() {
		t.Errorf("purged: %+v %+v", got, got.Purged)
	}
	if x := f.get(om.ID); !x.Pending() || x.Version != om.Version {
		t.Errorf("the other bank's match: %+v", x)
	}
	f.integrity()
}

// TestPendingAndTheBalanceInUse: an expected balance already has the pending
// payments the bank knew; an available one may have them, which is not known.
func TestPendingAndTheBalanceInUse(t *testing.T) {
	for _, c := range []struct {
		name string
		b    banking.Balance
		want string
	}{
		{"expected, with it", banking.Balance{Type: banking.BalanceExpected, ProviderType: "XPCD", Amount: money.MustParse("1205.40", "EUR"), ReferenceDate: d("2026-10-31")},
			"balance 1205.40 due 0.00 pending 0.00 left 1205.40; estimate 1205.40 to 1205.40"},
		{"expected, dated before it", banking.Balance{Type: banking.BalanceExpected, ProviderType: "XPCD", Amount: money.MustParse("1250.40", "EUR"), ReferenceDate: d("2026-10-28")},
			"balance 1250.40 due 0.00 pending 45.00 left 1205.40; estimate 1205.40 to 1205.40"},
		{"available", banking.Balance{Type: banking.BalanceAvailable, ProviderType: "ITAV", Amount: money.MustParse("1250.40", "EUR"), ReferenceDate: d("2026-10-31")},
			"balance 1250.40 due 0.00 pending 45.00 left 1205.40; estimate 1205.40 to 1205.40"},
	} {
		t.Run(c.name, func(t *testing.T) {
			f := newFixtureWith(t, func(ds *bankingtest.Dataset) { ds.Accounts[0].Balances = []banking.Balance{c.b} })
			// A second refresh: the payment was stored before this balance.
			f.clock.set(t0.Add(time.Hour))
			f.refresh()
			o := f.once("Books", "45.00", 29)
			f.mustMatch(f.tx(bookshop), o, "45.00")
			f.wantMoney(c.name, c.want)
		})
	}
}

// TestImportNeedsAnAuditWriterToSettle: an import that cannot record what the
// bank did with a confirmed payment changes nothing.
func TestImportNeedsAnAuditWriterToSettle(t *testing.T) {
	f := newFixture(t)
	o := f.once("Books", "45.00", 29)
	m := f.mustMatch(f.tx(bookshop), o, "45.00")
	silent := bankimport.New(f.silentFacts(), bankimport.Options{Now: f.clock.Now, Sleep: func(context.Context, time.Duration) error { return nil }})
	f.p.Mutate(func(ds *bankingtest.Dataset) {
		ds.Accounts[0].Transactions = drop(bookshop)(ds.Accounts[0].Transactions)
	})
	f.clock.set(t0.Add(time.Hour))
	if res, err := silent.Refresh(f.ctx, f.conn.ID, f.p); err == nil && res.Run.Outcome == banking.RefreshSucceeded {
		t.Error("the refresh succeeded")
	}
	if got := f.get(m.ID); got.Version != m.Version || !got.Pending() {
		t.Errorf("changed: %+v", got)
	}
	f.refresh()
	f.wantPay("with one", o, "overdue paid 0.00 open 45.00")
}

// TestPendingSurvivesAReopen: what the bank did is stored, not remembered.
func TestPendingSurvivesAReopen(t *testing.T) {
	f := newFixture(t)
	o := f.once("Books", "45.00", 29)
	m := f.mustMatch(f.tx(bookshop), o, "45.00")
	f.bank("1250.40", drop(bookshop))
	g := open(t, filepath.Clean(f.path), f.clock)
	if got := g.get(m.ID); got.ReviewReason() != matches.ReviewDropped || g.pay(o) != f.pay(o) {
		t.Errorf("after a reopen: %+v", got)
	}
}

// silentFacts is the bank facts store without an audit writer.
func (f *fixture) silentFacts() *bankfacts.Store { return bankfacts.New(f.db, nil) }
