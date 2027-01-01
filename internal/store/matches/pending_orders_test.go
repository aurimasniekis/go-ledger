package matches_test

import (
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking/bankingtest"
	"github.com/aurimasniekis/go-ledger/internal/domain/matches"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/occurrences"
	"github.com/aurimasniekis/go-ledger/internal/domain/payments"
)

// The order in which the bank and the person act on a payment confirmed while
// it was pending (ADR-0128 points 4 to 7), and what a refresh whose balance
// call failed leaves behind.

// bankOnly changes the fake bank's transactions and refreshes an hour later,
// but the bank does not answer the balance call: the account keeps the balance
// it had.
func (f *fixture) bankOnly(fn func([]banking.Transaction) []banking.Transaction) {
	f.t.Helper()
	f.p.Mutate(func(ds *bankingtest.Dataset) { ds.Accounts[0].Transactions = fn(ds.Accounts[0].Transactions) })
	f.p.FailNext(bankingtest.OpBalances, bankingtest.Failure(bankingtest.OpBalances, banking.KindPermanent, "", "no_balance", 0))
	f.clock.set(f.clock.Now().Add(time.Hour))
	// Only that call fails: the transactions of the same refresh are stored.
	if res, err := f.engine.Refresh(f.ctx, f.conn.ID, f.p); err == nil || !strings.Contains(err.Error(), "no_balance") || res.Run.Outcome != banking.RefreshPartial {
		f.t.Fatalf("refresh without a balance: %v %+v", err, res.Run)
	}
}

// take removes the transaction with the description from the bank's list and
// keeps it in kept.
func take(description string, kept *banking.Transaction) func([]banking.Transaction) []banking.Transaction {
	return func(txs []banking.Transaction) []banking.Transaction {
		*kept = txs[slices.IndexFunc(txs, func(t banking.Transaction) bool { return t.Description == description })]
		return drop(description)(txs)
	}
}

func give(kept *banking.Transaction) func([]banking.Transaction) []banking.Transaction {
	return func(txs []banking.Transaction) []banking.Transaction { return append(txs, *kept) }
}

// recordOn records a payment of 45.00 by hand, made after the bank's balance.
func (f *fixture) recordOn(o occurrences.Occurrence) payments.ManualPayment {
	f.t.Helper()
	p, _, err := f.ps.RecordManual(f.ctx, alice, o.ID, payments.NewManual{Amount: money.MustParse("45.00", "EUR"), PaidOn: d("2026-11-01")}, d("2026-11-01"))
	if err != nil {
		f.t.Fatal(err)
	}
	return p
}

func expected(amount string) banking.Balance {
	return banking.Balance{Type: banking.BalanceExpected, ProviderType: "XPCD", Amount: money.MustParse(amount, "EUR"), ReferenceDate: d("2026-10-31")}
}

// TestReturnedPaymentIsNotInAnOlderBalance: an expected balance obtained while
// the bank did not report the payment does not have it, although Ledger stored
// the payment long before.
func TestReturnedPaymentIsNotInAnOlderBalance(t *testing.T) {
	f := newFixtureWith(t, func(ds *bankingtest.Dataset) { ds.Accounts[0].Balances = []banking.Balance{expected("1205.40")} })
	o := f.once("Books", "45.00", 29)
	f.mustMatch(f.tx(bookshop), o, "45.00")
	f.wantMoney("confirmed", "balance 1205.40 due 0.00 pending 0.00 left 1205.40; estimate 1205.40 to 1205.40")
	var kept banking.Transaction
	f.bank("1250.40", take(bookshop, &kept))
	f.wantMoney("dropped", "balance 1250.40 due 45.00 pending 0.00 left 1205.40; estimate 1250.40 to 1205.40")
	f.bankOnly(give(&kept))
	f.wantPay("returned", o, "paid paid 45.00 open 0.00 pending 45.00 (1)")
	f.wantMoney("returned", "balance 1250.40 due 0.00 pending 45.00 left 1205.40; estimate 1205.40 to 1205.40")
	f.bank("1205.40", nil)
	f.wantMoney("the next balance", "balance 1205.40 due 0.00 pending 0.00 left 1205.40; estimate 1205.40 to 1205.40")

	// The same when the person confirms only after it came back.
	f = newFixtureWith(t, func(ds *bankingtest.Dataset) { ds.Accounts[0].Balances = []banking.Balance{expected("1205.40")} })
	o = f.once("Books", "45.00", 29)
	f.bank("1250.40", take(bookshop, &kept))
	f.bankOnly(give(&kept))
	f.mustMatch(f.tx(bookshop), o, "45.00")
	f.wantMoney("confirmed after the return", "balance 1250.40 due 0.00 pending 45.00 left 1205.40; estimate 1205.40 to 1205.40")
}

// TestReturnedAfterRecordedByHand: the bank drops the payment, the person
// records it by hand, the bank reports it again. The record stays, the
// returned payment asks, and the money is taken off once.
func TestReturnedAfterRecordedByHand(t *testing.T) {
	for _, c := range []struct {
		name     string
		back     func([]banking.Transaction) []banking.Transaction
		history  string
		returned string
		booked   bool
	}{
		{"pending", nil, "returned/system", "balance 1250.40 due 0.00 pending 45.00 left 1205.40; estimate 1205.40 to 1205.40", false},
		{"booked in place", rebook(bookshop, "-45.00"), "booked/system", "balance 1205.40 due 0.00 pending 0.00 left 1205.40; estimate 1205.40 to 1205.40", true},
		{"booked as a new row", rebook(bookshop, "-45.000"), "booked/system", "balance 1205.40 due 0.00 pending 0.00 left 1205.40; estimate 1205.40 to 1205.40", true},
	} {
		start := func(t *testing.T) (*fixture, occurrences.Occurrence, matches.Match, payments.ManualPayment) {
			t.Helper()
			f := newFixture(t)
			o := f.once("Books", "45.00", 29)
			m := f.mustMatch(f.tx(bookshop), o, "45.00")
			var kept banking.Transaction
			f.bank("1250.40", take(bookshop, &kept))
			p := f.recordOn(o)
			f.wantMoney("recorded", "balance 1250.40 due 0.00 pending 0.00 left 1250.40; estimate 1205.40 to 1205.40")
			balance := "1250.40"
			if c.booked {
				balance = "1205.40"
			}
			f.bank(balance, func(txs []banking.Transaction) []banking.Transaction {
				txs = give(&kept)(txs)
				if c.back != nil {
					txs = c.back(txs)
				}
				return txs
			})
			return f, o, f.get(m.ID), p
		}
		t.Run(c.name, func(t *testing.T) {
			f, o, got, p := start(t)
			if got.ReviewReason() != matches.ReviewAlreadyPaid || got.CountsAsEvidence() || got.Pending() || got.State != matches.StateConfirmed {
				t.Errorf("returned: %+v", got)
			}
			f.wantHistory(got, "confirmed/user dropped/system "+c.history)
			yes := true
			if list, err := f.ms.List(f.ctx, matches.ListFilter{NeedsReview: &yes}); err != nil || len(list) != 1 || list[0].ID != got.ID {
				t.Errorf("needs review: %+v %v", list, err)
			}
			if n, err := f.ms.Counts(f.ctx); err != nil || n.ToReview != 1 {
				t.Errorf("counts %+v %v", n, err)
			}
			if rec := f.manual(o); len(rec) != 1 || rec[p.ID] != "" {
				t.Errorf("the record: %v", rec)
			}
			f.wantPay("returned", o, "paid paid 45.00 open 0.00")
			f.wantMoney("returned", c.returned)
			// It keeps asking, and is not settled again.
			f.bank(map[bool]string{false: "1250.40", true: "1205.40"}[c.booked], nil)
			if again := f.get(got.ID); again.Version != got.Version {
				t.Errorf("a later refresh changed it: %+v", again)
			}
			if _, err := f.ms.Confirm(f.ctx, alice, got.ID, got.Version, false, nil); err == nil {
				t.Error("counted twice without being told to")
			}
			f.integrity()
		})
		pending := map[bool]string{false: " pending 45.00 (1)"}[c.booked]
		t.Run(c.name+", it is the payment I recorded", func(t *testing.T) {
			f, o, got, p := start(t)
			ch, err := f.replacing(alice, got, false, p.ID)
			if err != nil || ch.Match.NeedsReview() || !ch.Match.CountsAsEvidence() {
				t.Fatalf("replacing: %+v %v", ch.Match, err)
			}
			f.wantPay("answered", o, "paid paid 45.00 open 0.00"+pending)
			f.wantMoney("answered", c.returned)
			f.integrity()
		})
		t.Run(c.name+", both were paid", func(t *testing.T) {
			f, o, got, _ := start(t)
			ch, err := f.ms.Confirm(f.ctx, alice, got.ID, got.Version, true, nil)
			if err != nil || ch.Match.NeedsReview() || !ch.Match.CountsAsEvidence() {
				t.Fatalf("both: %+v %v", ch.Match, err)
			}
			f.wantPay("answered", o, "paid paid 90.00 open 0.00"+pending)
			f.wantMoney("answered", map[bool]string{false: "balance 1250.40 due 0.00 pending 45.00 left 1205.40; estimate 1160.40 to 1160.40",
				true: "balance 1205.40 due 0.00 pending 0.00 left 1205.40; estimate 1160.40 to 1160.40"}[c.booked])
			f.integrity()
		})
		t.Run(c.name+", it is not for this", func(t *testing.T) {
			f, o, got, _ := start(t)
			if _, err := f.ms.Unmatch(f.ctx, alice, got.ID, got.Version, nil); err != nil {
				t.Fatal(err)
			}
			if got = f.get(got.ID); got.NeedsReview() {
				t.Errorf("unmatched: %+v", got)
			}
			f.wantPay("answered", o, "paid paid 45.00 open 0.00")
			f.integrity()
		})
		t.Run(c.name+", the record is removed", func(t *testing.T) {
			f, o, got, p := start(t)
			if _, err := f.ps.DeleteManual(f.ctx, alice, o.ID, p.ID, p.Version); err != nil {
				t.Fatal(err)
			}
			f.wantPay("removed", o, "overdue paid 0.00 open 45.00")
			if !c.booked {
				f.wantMoney("removed", "balance 1250.40 due 45.00 pending 0.00 left 1205.40; estimate 1250.40 to 1205.40")
			}
			// Nothing else pays it now: what the person confirmed counts again.
			f.bank(map[bool]string{false: "1250.40", true: "1205.40"}[c.booked], nil)
			if got = f.get(got.ID); got.NeedsReview() || !got.CountsAsEvidence() {
				t.Errorf("after the next refresh: %+v", got)
			}
			f.wantPay("after the next refresh", o, "paid paid 45.00 open 0.00"+pending)
			f.wantMoney("after the next refresh", c.returned)
			f.integrity()
		})
	}
	t.Run("recorded in part", func(t *testing.T) {
		f := newFixture(t)
		o := f.once("Books", "45.00", 29)
		m := f.mustMatch(f.tx(bookshop), o, "45.00")
		var kept banking.Transaction
		f.bank("1250.40", take(bookshop, &kept))
		f.record(o, "20.00")
		f.bank("1250.40", give(&kept))
		if got := f.get(m.ID); got.ReviewReason() != matches.ReviewAlreadyPaid {
			t.Errorf("returned: %+v", got)
		}
		// 25.00 is still due; only the rest of the pending 45.00 is apart.
		f.wantPay("returned", o, "partially_paid paid 20.00 open 25.00")
		f.wantMoney("returned", "balance 1250.40 due 25.00 pending 20.00 left 1205.40; estimate 1230.40 to 1205.40")
	})
}

// TestBookedPaymentStaysOffUntilTheBalanceHasIt (C-PENDING-3): the bank books
// the payment and does not answer the balance call. The balance in use is from
// before the booking, whatever its date says.
func TestBookedPaymentStaysOffUntilTheBalanceHasIt(t *testing.T) {
	for name, amount := range map[string]string{"the same row": "-45.00", "a new row": "-45.0"} {
		t.Run(name, func(t *testing.T) {
			f := newFixture(t)
			o := f.once("Books", "45.00", 29)
			f.mustMatch(f.tx(bookshop), o, "45.00")
			f.bankOnly(rebook(bookshop, amount))
			f.wantPay("booked", o, "paid paid 45.00 open 0.00")
			f.wantMoney("booked", "balance 1250.40 due 0.00 pending 45.00 left 1205.40; estimate 1205.40 to 1205.40")
			f.bank("1205.40", nil)
			f.wantMoney("the next balance", "balance 1205.40 due 0.00 pending 0.00 left 1205.40; estimate 1205.40 to 1205.40")
		})
	}
	// A payment that was booked before it was confirmed keeps the ordinary
	// rule: balances are compared by date.
	t.Run("an ordinary booked payment", func(t *testing.T) {
		f := newFixture(t)
		o := f.once("Books", "45.00", 29)
		f.bankOnly(rebook(bookshop, "-45.00"))
		f.mustMatch(f.tx(bookshop), o, "45.00")
		f.wantMoney("confirmed", "balance 1250.40 due 0.00 pending 0.00 left 1250.40; estimate 1250.40 to 1250.40")
	})
	// A balance in use that has the pending payment still has it once booked.
	t.Run("an expected balance that has it", func(t *testing.T) {
		f := newFixtureWith(t, func(ds *bankingtest.Dataset) { ds.Accounts[0].Balances = []banking.Balance{expected("1205.40")} })
		o := f.once("Books", "45.00", 29)
		f.mustMatch(f.tx(bookshop), o, "45.00")
		f.bankOnly(rebook(bookshop, "-45.0"))
		f.wantMoney("booked", "balance 1205.40 due 0.00 pending 0.00 left 1205.40; estimate 1205.40 to 1205.40")
	})
	// What the bank booked beyond the confirmed amount is an ordinary booking.
	t.Run("more than confirmed, after the balance", func(t *testing.T) {
		f := newFixture(t)
		o := f.once("Books", "45.00", 29)
		f.mustMatch(f.tx(bookshop), o, "45.00")
		f.bankOnly(func(txs []banking.Transaction) []banking.Transaction {
			txs = rebook(bookshop, "-47.50")(txs)
			for i := range txs {
				if txs[i].Description == bookshop {
					txs[i].BookingDate, txs[i].ValueDate = d("2026-11-01"), d("2026-11-01")
				}
			}
			return txs
		})
		f.wantMoney("booked", "balance 1250.40 due 0.00 pending 45.00 left 1205.40; estimate 1202.90 to 1202.90")
	})
	// The booking itself vanishes and returns: a balance from between has it not.
	t.Run("the booking returns", func(t *testing.T) {
		f := newFixture(t)
		o := f.once("Books", "45.00", 29)
		m := f.mustMatch(f.tx(bookshop), o, "45.00")
		f.bank("1205.40", rebook(bookshop, "-45.00"))
		var kept banking.Transaction
		f.bank("1250.40", take(bookshop, &kept))
		if got := f.get(m.ID); got.ReviewReason() != matches.ReviewTransaction {
			t.Errorf("gone: %+v", got)
		}
		f.wantMoney("gone", "balance 1250.40 due 45.00 pending 0.00 left 1205.40; estimate 1250.40 to 1205.40")
		f.bankOnly(give(&kept))
		f.wantMoney("back", "balance 1250.40 due 0.00 pending 45.00 left 1205.40; estimate 1205.40 to 1205.40")
	})
	// Undoing the booked match makes it due and ordinary again.
	t.Run("unmatched", func(t *testing.T) {
		f := newFixture(t)
		o := f.once("Books", "45.00", 29)
		m := f.mustMatch(f.tx(bookshop), o, "45.00")
		f.bankOnly(rebook(bookshop, "-45.00"))
		if _, err := f.ms.Unmatch(f.ctx, alice, m.ID, f.get(m.ID).Version, nil); err != nil {
			t.Fatal(err)
		}
		f.wantMoney("unmatched", "balance 1250.40 due 45.00 pending 0.00 left 1205.40; estimate 1250.40 to 1205.40")
	})
}

// TestPendingPaymentInEveryOrder walks every order of up to three events, and of
// four with a payment recorded by hand among them: the
// bank drops the payment, reports it again, books it in place or as a new row,
// each with and without an answer to the balance call, and the person records
// it by hand while it is gone. It is one payment of 45.00 for one occurrence of
// 45.00, so whatever happened 1205.40 is left, in the outlook (less what it
// says was recorded after the balance) and in the estimate. The occurrence is
// never paid twice, and never by a payment that is not there.
func TestPendingPaymentInEveryOrder(t *testing.T) {
	type state struct{ gone, recorded, booked bool }
	var orders [][]string
	var walk func(order []string, s state)
	walk = func(order []string, s state) {
		if s.booked || len(order) == 4 || (len(order) == 3 && !s.recorded) {
			orders = append(orders, order)
			return
		}
		next := func(event string, s state) { walk(append(slices.Clone(order), event), s) }
		for _, call := range []string{"", ", no balance"} {
			if s.gone {
				next("returned"+call, state{recorded: s.recorded})
			} else {
				next("dropped"+call, state{gone: true, recorded: s.recorded})
			}
			next("booked"+call, state{recorded: s.recorded, booked: true})
			next("rebooked"+call, state{recorded: s.recorded, booked: true})
		}
		if s.gone && !s.recorded {
			next("recorded", state{gone: true, recorded: true})
		}
	}
	walk(nil, state{})
	for _, typ := range []banking.BalanceType{banking.BalanceBooked, banking.BalanceExpected} {
		// What the bank answers: an expected balance has a pending payment.
		answer := func(s state) string {
			if s.booked || (typ == banking.BalanceExpected && !s.gone) {
				return "1205.40"
			}
			return "1250.40"
		}
		for _, order := range orders {
			t.Run(string(typ)+": "+strings.Join(order, "; "), func(t *testing.T) {
				t.Parallel()
				var s state
				balance := answer(s)
				f := newFixtureWith(t, func(ds *bankingtest.Dataset) {
					b := expected(balance)
					if typ == banking.BalanceBooked {
						b.Type, b.ProviderType = typ, "CLBD"
					}
					ds.Accounts[0].Balances = []banking.Balance{b}
				})
				o := f.once("Books", "45.00", 29)
				m := f.mustMatch(f.tx(bookshop), o, "45.00")
				var kept banking.Transaction
				check := func(step string) {
					t.Helper()
					left := "1205.40"
					if s.gone && balance == "1205.40" {
						// The balance in use still has a payment the bank has
						// dropped since: too low until the next balance, as
						// for any payment nobody confirmed.
						left = "1160.40"
					}
					if got, want := f.leftOnce(), left+" "+left; got != want {
						t.Errorf("%s: left %s, want %s (%s)", step, got, want, f.money())
					}
					got := f.get(m.ID)
					wantPay, reason := "paid paid 45.00 open 0.00", matches.ReviewReason("")
					switch {
					case s.gone:
						reason = matches.ReviewDropped
						if !s.recorded {
							wantPay = "overdue paid 0.00 open 45.00"
						}
					case s.recorded:
						reason = matches.ReviewAlreadyPaid
					case !s.booked:
						wantPay += " pending 45.00 (1)"
					}
					f.wantPay(step, o, wantPay)
					if got.ReviewReason() != reason || got.CountsAsEvidence() != (reason == "") {
						t.Errorf("%s: review %q counts %v, want %q", step, got.ReviewReason(), got.CountsAsEvidence(), reason)
					}
				}
				check("confirmed")
				for i, event := range order {
					what, failed := strings.CutSuffix(event, ", no balance")
					fn := func(txs []banking.Transaction) []banking.Transaction { return txs }
					was := s
					switch what {
					case "recorded":
						s.recorded = true
						f.recordOn(o)
					case "dropped":
						s.gone, fn = true, take(bookshop, &kept)
					case "returned":
						s.gone, fn = false, give(&kept)
					case "booked", "rebooked":
						s.gone, s.booked = false, true
						amount := map[string]string{"booked": "-45.00", "rebooked": "-45.0"}[what]
						fn = func(txs []banking.Transaction) []banking.Transaction {
							if was.gone {
								txs = give(&kept)(txs)
							}
							return rebook(bookshop, amount)(txs)
						}
					}
					switch {
					case what == "recorded":
					case failed:
						f.bankOnly(fn)
					default:
						balance = answer(s)
						f.bank(balance, fn)
					}
					check(fmt.Sprintf("%d %s", i+1, event))
				}
				balance = answer(s)
				f.bank(balance, nil)
				check("the next refresh")
				f.integrity()
			})
		}
	}
}

// TestARejectionFollowsTheBooking: a person said that a pending payment does
// not pay the occurrence. The booked row the bank replaces it with is the same
// payment, so matching does not bring the pair back.
func TestARejectionFollowsTheBooking(t *testing.T) {
	for _, name := range []string{"rejected", "unmatched"} {
		t.Run(name, func(t *testing.T) {
			f := newFixture(t)
			o := f.once("Bookshop", "45.00", 29)
			if name == "rejected" {
				s := f.suggest(f.tx(bookshop), o, "45.00", matches.OriginAutoRule)
				if _, err := f.ms.Reject(f.ctx, alice, s.ID, s.Version, nil); err != nil {
					t.Fatal(err)
				}
			} else {
				m := f.mustMatch(f.tx(bookshop), o, "45.00")
				if _, err := f.ms.Unmatch(f.ctx, alice, m.ID, m.Version, nil); err != nil {
					t.Fatal(err)
				}
			}
			f.bank("1205.40", rebook(bookshop, "-45.0"))
			if res := f.run(f.matcher()); res.Confirmed != 0 || res.Suggested != 0 {
				t.Errorf("run: %+v", res)
			}
			if ms := f.matchesOf(o); len(ms) != 1 {
				t.Errorf("matches: %s", states(ms))
			}
			f.wantPay("booked", o, "overdue paid 0.00 open 45.00")
		})
	}
}
