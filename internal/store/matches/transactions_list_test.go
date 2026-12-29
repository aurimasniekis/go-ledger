package matches_test

import (
	"context"
	"database/sql"
	"fmt"
	"slices"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking/bankingtest"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/cashflow"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	cashflowstore "github.com/aurimasniekis/go-ledger/internal/store/cashflow"
)

// listFixture is the standard bank data plus, on the multi-currency account,
// the incoming side of a transfer of the rent (a possible transfer with it),
// a few USD transactions (amount orders never mix currencies) and a
// counterparty with non-ASCII letters (the search folds case beyond ASCII).
// Streaming is marked own_transfer, one coffee not_own_transfer; streaming
// is confirmed for a commitment and the other coffee suggested.
type listFixture struct {
	*fixture
	all                         []banking.TransactionRecord
	rent, xferIn, streaming     banking.TransactionRecord
	coffeeMarked, coffeeSuggest banking.TransactionRecord
	commitmentID                string
}

func newListFixture(t *testing.T) *listFixture {
	t.Helper()
	oct := func(d int) calendar.Date { return calendar.MustDate(2026, time.October, d) }
	tx := func(ref, amount, cur string, d int, desc, cp string) banking.Transaction {
		return banking.Transaction{EntryReference: ref, Status: banking.StatusBooked, ProviderStatus: "BOOK", Amount: money.MustParse(amount, cur),
			BookingDate: oct(d), ValueDate: oct(d), Description: desc, Counterparty: cp}
	}
	f := newFixtureWith(t, func(d *bankingtest.Dataset) {
		for i := range d.Accounts {
			if d.Accounts[i].Account.ExternalID != bankingtest.AccountMulti {
				continue
			}
			d.Accounts[i].Transactions = append(d.Accounts[i].Transactions,
				tx("fake-ref-xfer-in", "800.00", "EUR", 3, "TRANSFER FROM EVERYDAY", "Own account"),
				tx("fake-ref-usd-1", "-5.00", "USD", 10, "SUBSCRIPTION USD", "Example Service Inc"),
				tx("fake-ref-usd-2", "120.5", "USD", 11, "REFUND USD", "Example Shop Inc"),
				tx("fake-ref-usd-3", "-0.99", "USD", 12, "APP USD", "Example Apps Inc"),
				tx("fake-ref-cafe", "-4.20", "EUR", 20, "CARD PURCHASE", "Café Ąžuolas"))
		}
	})
	lf := &listFixture{fixture: f}
	all, err := f.facts.ListTransactions(f.ctx, banking.TransactionListQuery{})
	if err != nil {
		t.Fatal(err)
	}
	find := func(desc string) []banking.TransactionRecord {
		var out []banking.TransactionRecord
		for _, r := range all {
			if r.Description == desc {
				out = append(out, r)
			}
		}
		return out
	}
	lf.rent, lf.xferIn, lf.streaming = find("RENT 2026-10")[0], find("TRANSFER FROM EVERYDAY")[0], find("STREAMING SERVICE")[0]
	coffees := find("COFFEE KIOSK")
	slices.SortFunc(coffees, func(a, b banking.TransactionRecord) int { return compare(string(a.ID), string(b.ID)) })
	lf.coffeeMarked, lf.coffeeSuggest = coffees[0], coffees[1]

	cs := cashflowstore.New(f.db, f.rec, f.clock.Now)
	if _, err := cs.SetMark(f.ctx, alice, lf.streaming.ID, cashflow.MarkOwnTransfer, 0); err != nil {
		t.Fatal(err)
	}
	if _, err := cs.SetMark(f.ctx, alice, lf.coffeeMarked.ID, cashflow.MarkNotOwnTransfer, 0); err != nil {
		t.Fatal(err)
	}
	c := f.commitment("12.99", "EUR", 5)
	lf.commitmentID = c.ID
	o := f.occurrence(c.ID, "2026-10")
	f.mustMatch(f.tx("STREAMING SERVICE"), o, "12.99")
	f.mustSuggest(f.tx("COFFEE KIOSK"), o, "3.50")
	if lf.all, err = f.facts.ListTransactions(f.ctx, banking.TransactionListQuery{}); err != nil {
		t.Fatal(err)
	}
	return lf
}

func compare(a, b string) int {
	switch {
	case a < b:
		return -1
	case a > b:
		return 1
	}
	return 0
}

// walkList pages through q with pages of size, following each order's
// cursor form.
func (lf *listFixture) walkList(q banking.TransactionListQuery, size int) []banking.TransactionRecord {
	lf.t.Helper()
	var all []banking.TransactionRecord
	q.Limit = size + 1
	for {
		page, err := lf.facts.ListTransactions(lf.ctx, q)
		if err != nil {
			lf.t.Fatal(err)
		}
		more := len(page) > size
		if more {
			page = page[:size]
		}
		all = append(all, page...)
		if !more {
			return all
		}
		last := page[len(page)-1]
		if q.Order.ByAmount() {
			q.AfterAmount, q.AfterID = last.Amount, last.ID
		} else {
			q.AfterDate, q.AfterID = last.Date(), last.ID
		}
	}
}

func idsOf(recs []banking.TransactionRecord) []banking.TransactionID {
	out := make([]banking.TransactionID, len(recs))
	for i, r := range recs {
		out[i] = r.ID
	}
	return out
}

// The list items carry the person's transfer mark, the possible-transfer
// flag and the commitment of each match, all read apart from the bank fact.
func TestTransactionListItemsCarryMarksPossibleAndCommitments(t *testing.T) {
	lf := newListFixture(t)
	for _, r := range lf.all {
		switch r.ID {
		case lf.streaming.ID:
			m := r.TransferMark
			if m == nil || m.Mark != string(cashflow.MarkOwnTransfer) || m.Version != 1 || m.DecidedUser != alice.UserID || m.DecidedAt.IsZero() {
				t.Errorf("streaming mark = %+v", m)
			}
			if len(r.Matches) != 1 || r.Matches[0].CommitmentID != lf.commitmentID || r.Matches[0].CommitmentName != "Commitment 12.99" ||
				r.Matches[0].DueDate != calendar.MustDate(2026, time.October, 5) || r.MatchState != banking.MatchStateConfirmed {
				t.Errorf("streaming matches = %+v (%s)", r.Matches, r.MatchState)
			}
		case lf.coffeeMarked.ID:
			if r.TransferMark == nil || r.TransferMark.Mark != string(cashflow.MarkNotOwnTransfer) {
				t.Errorf("coffee mark = %+v", r.TransferMark)
			}
		default:
			if r.TransferMark != nil {
				t.Errorf("%s (%s) has a mark %+v", r.ID, r.Description, r.TransferMark)
			}
		}
		// Only the rent and its incoming side pair.
		want := r.ID == lf.rent.ID || r.ID == lf.xferIn.ID
		if r.PossibleOwnTransfer != want {
			t.Errorf("%s (%s): possible_own_transfer %v, want %v", r.ID, r.Description, r.PossibleOwnTransfer, want)
		}
	}
	// A one-day page still decides from the rows around it.
	day := lf.walkList(banking.TransactionListQuery{From: lf.rent.Date(), To: lf.rent.Date()}, 50)
	if len(day) != 1 || !day[0].PossibleOwnTransfer {
		t.Errorf("rent alone on its day: %+v", day)
	}
	one, err := lf.facts.TransactionRecord(lf.ctx, lf.xferIn.ID)
	if err != nil || !one.PossibleOwnTransfer {
		t.Errorf("TransactionRecord of the incoming side: %v %v", one.PossibleOwnTransfer, err)
	}
}

// TestAssistantKindAndPairLeaveBothSidesOut: the kind on one side and the
// pair leave both out, in the list, its counts and the cash flow alike; the
// person's mark brings them back and undoing it leaves them out again.
func TestAssistantKindAndPairLeaveBothSidesOut(t *testing.T) {
	lf := newListFixture(t)
	if err := lf.db.WriteTx(lf.ctx, func(ctx context.Context, tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "INSERT INTO transaction_details (transaction_id, field, value, set_by_kind, set_by_via, set_at, origin, source)"+
			" VALUES (?, 'kind', 'own_transfer', 'system', 'system', '2026-11-01T00:00:00.000000000Z', 'model', 'assistant')", string(lf.xferIn.ID))
		return err
	}); err != nil {
		t.Fatal(err)
	}
	cs := cashflowstore.New(lf.db, lf.rec, lf.clock.Now)
	leftBy := func() (rent, in string) {
		t.Helper()
		a, err := lf.facts.TransactionRecord(lf.ctx, lf.rent.ID)
		if err != nil {
			t.Fatal(err)
		}
		b, err := lf.facts.TransactionRecord(lf.ctx, lf.xferIn.ID)
		if err != nil {
			t.Fatal(err)
		}
		return a.LeftOutBy, b.LeftOutBy
	}
	check := func(what, rentBy, inBy string, left int) {
		t.Helper()
		if r, i := leftBy(); r != rentBy || i != inBy {
			t.Errorf("%s: rent %q, incoming %q", what, r, i)
		}
		q := banking.TransactionListQuery{Transfers: []banking.TransferFilter{banking.TransferLeftOut}}
		counts, err := lf.facts.CountTransactions(lf.ctx, banking.TransactionListQuery{})
		if err != nil || counts.LeftOut != left || len(lf.walkList(q, 50)) != left {
			t.Errorf("%s: counts %+v (%v), listed %d, want %d", what, counts, err, len(lf.walkList(q, 50)), left)
		}
		facts, err := cs.Facts(lf.ctx, calendar.MustDate(2026, time.September, 1), calendar.MustDate(2026, time.October, 31))
		if err != nil {
			t.Fatal(err)
		}
		if got := cashflow.FindTransfers(facts.Rows); len(got.LeftOut) != left {
			t.Errorf("%s: the figures leave %d out, want %d", what, len(got.LeftOut), left)
		}
	}
	// Streaming is marked own_transfer in the fixture.
	check("recognised", "assistant", "assistant", 3)
	if _, err := cs.SetMark(lf.ctx, alice, lf.rent.ID, cashflow.MarkNotOwnTransfer, 0); err != nil {
		t.Fatal(err)
	}
	check("not a transfer", "", "", 1)
	if err := cs.ClearMark(lf.ctx, alice, lf.rent.ID, 1); err != nil {
		t.Fatal(err)
	}
	check("undone", "assistant", "assistant", 3)
}

// Every filter keeps exactly what it says, and the counts of a filter equal
// what walking the list with it returns.
func TestTransactionFiltersAndCountsAgree(t *testing.T) {
	lf := newListFixture(t)
	oct := func(d int) calendar.Date { return calendar.MustDate(2026, time.October, d) }
	type tc struct {
		name string
		q    banking.TransactionListQuery
		keep func(banking.TransactionRecord) bool
	}
	cases := []tc{
		{"everything", banking.TransactionListQuery{}, func(banking.TransactionRecord) bool { return true }},
		{"own_transfer", banking.TransactionListQuery{Transfers: []banking.TransferFilter{banking.TransferOwn}},
			func(r banking.TransactionRecord) bool {
				return r.TransferMark != nil && r.TransferMark.Mark == "own_transfer"
			}},
		{"not_own_transfer", banking.TransactionListQuery{Transfers: []banking.TransferFilter{banking.TransferNotOwn}},
			func(r banking.TransactionRecord) bool {
				return r.TransferMark != nil && r.TransferMark.Mark == "not_own_transfer"
			}},
		{"possible", banking.TransactionListQuery{Transfers: []banking.TransferFilter{banking.TransferPossible}},
			func(r banking.TransactionRecord) bool { return r.ID == lf.rent.ID || r.ID == lf.xferIn.ID }},
		{"own or possible", banking.TransactionListQuery{Transfers: []banking.TransferFilter{banking.TransferOwn, banking.TransferPossible}},
			func(r banking.TransactionRecord) bool {
				return r.ID == lf.rent.ID || r.ID == lf.xferIn.ID || r.ID == lf.streaming.ID
			}},
		{"left out", banking.TransactionListQuery{Transfers: []banking.TransferFilter{banking.TransferLeftOut}},
			func(r banking.TransactionRecord) bool { return r.ID == lf.streaming.ID }},
		{"possible on day 3 only", banking.TransactionListQuery{From: oct(3), To: oct(3), Transfers: []banking.TransferFilter{banking.TransferPossible}},
			func(r banking.TransactionRecord) bool { return r.ID == lf.xferIn.ID }},
		{"search ignores case and spacing", banking.TransactionListQuery{Search: "  coffee   KIOSK "},
			func(r banking.TransactionRecord) bool { return r.Description == "COFFEE KIOSK" }},
		{"search counterparty", banking.TransactionListQuery{Search: "landlord"},
			func(r banking.TransactionRecord) bool { return r.Counterparty == "Example Landlord" }},
		{"search beyond ASCII", banking.TransactionListQuery{Search: "CAFÉ ĄŽUOLAS"},
			func(r banking.TransactionRecord) bool { return r.Counterparty == "Café Ąžuolas" }},
		{"search no match", banking.TransactionListQuery{Search: "nothing like this"}, func(banking.TransactionRecord) bool { return false }},
		{"search and transfer", banking.TransactionListQuery{Search: "coffee", Transfers: []banking.TransferFilter{banking.TransferNotOwn}},
			func(r banking.TransactionRecord) bool { return r.ID == lf.coffeeMarked.ID }},
		{"pending", banking.TransactionListQuery{Statuses: []banking.BookingStatus{banking.StatusPending}},
			func(r banking.TransactionRecord) bool { return r.Status == banking.StatusPending }},
		{"suggested", banking.TransactionListQuery{MatchStates: []banking.TransactionMatchState{banking.MatchStateSuggested}},
			func(r banking.TransactionRecord) bool { return r.MatchState == banking.MatchStateSuggested }},
		{"incoming EUR window", banking.TransactionListQuery{From: oct(1), To: oct(15), Direction: banking.DirectionIn},
			func(r banking.TransactionRecord) bool {
				return !r.Date().Before(oct(1)) && !r.Date().After(oct(15)) && r.Amount.Sign() >= 0
			}},
		{"by IDs (a category filter's form)", banking.TransactionListQuery{IDs: []banking.TransactionID{lf.rent.ID, lf.streaming.ID}},
			func(r banking.TransactionRecord) bool { return r.ID == lf.rent.ID || r.ID == lf.streaming.ID }},
	}
	for _, c := range cases {
		var want []banking.TransactionID
		for _, r := range lf.all {
			if c.keep(r) {
				want = append(want, r.ID)
			}
		}
		got := lf.walkList(c.q, 2)
		if fmt.Sprint(idsOf(got)) != fmt.Sprint(want) {
			t.Errorf("%s: list %v, want %v", c.name, idsOf(got), want)
		}
		if len(want) == 0 && c.name != "search no match" {
			t.Errorf("%s: the fixture selects nothing", c.name)
		}
		var exp banking.TransactionCounts
		for _, r := range got {
			exp.Total++
			if r.Status == banking.StatusPending {
				exp.Pending++
			}
			switch r.MatchState {
			case banking.MatchStateSuggested:
				exp.Suggested++
			case banking.MatchStateUnmatched:
				exp.Unmatched++
			}
			if r.TransferMark != nil && r.TransferMark.Mark == "own_transfer" {
				exp.OwnTransfer++
			}
			if r.PossibleOwnTransfer {
				exp.PossibleOwnTransfer++
			}
			if r.LeftOutBy != "" {
				exp.LeftOut++
			}
		}
		counts, err := lf.facts.CountTransactions(lf.ctx, c.q)
		if err != nil {
			t.Fatal(err)
		}
		if counts != exp {
			t.Errorf("%s: counts %+v, list gives %+v", c.name, counts, exp)
		}
	}
	all, err := lf.facts.CountTransactions(lf.ctx, banking.TransactionListQuery{})
	if err != nil || all.Total != len(lf.all) || all.PossibleOwnTransfer != 2 || all.OwnTransfer != 1 || all.Suggested != 1 || all.Pending == 0 {
		t.Errorf("all counts = %+v (%v), %d transactions", all, err, len(lf.all))
	}
}

// The amount orders sort by currency, then by the exact signed amount within
// it, then by ID; paging one at a time walks the same sequence. Amounts of
// different currencies are never compared: each currency is one block.
func TestTransactionAmountOrderNeverComparesCurrencies(t *testing.T) {
	lf := newListFixture(t)
	for _, order := range []banking.TransactionOrder{banking.AmountAscending, banking.AmountDescending} {
		full := lf.walkList(banking.TransactionListQuery{Order: order}, 1000)
		paged := lf.walkList(banking.TransactionListQuery{Order: order}, 1)
		if len(full) != len(lf.all) || fmt.Sprint(idsOf(full)) != fmt.Sprint(idsOf(paged)) {
			t.Fatalf("%s: %d full, %d paged, %d in all; sequences differ: %v", order, len(full), len(paged), len(lf.all), fmt.Sprint(idsOf(full)) != fmt.Sprint(idsOf(paged)))
		}
		var seen []string
		for i, r := range full {
			cur := r.Amount.Currency().Code()
			if len(seen) == 0 || seen[len(seen)-1] != cur {
				if slices.Contains(seen, cur) {
					t.Fatalf("%s: %s appears in two blocks", order, cur)
				}
				seen = append(seen, cur)
			}
			if i == 0 || full[i-1].Amount.Currency() != r.Amount.Currency() {
				continue
			}
			c, err := full[i-1].Amount.Cmp(r.Amount)
			if err != nil {
				t.Fatal(err)
			}
			if order == banking.AmountDescending {
				c = -c
			}
			if c > 0 || (c == 0 && (compare(string(full[i-1].ID), string(r.ID)) > 0) != (order == banking.AmountDescending)) {
				t.Fatalf("%s: %s %s before %s %s", order, full[i-1].Amount, full[i-1].ID, r.Amount, r.ID)
			}
		}
		if !slices.IsSorted(seen) || len(seen) < 3 {
			t.Errorf("%s: currency blocks %v, want sorted and at least EUR, GBP, USD", order, seen)
		}
	}
	asc := lf.walkList(banking.TransactionListQuery{Order: banking.AmountAscending, Search: "usd"}, 1)
	var got []string
	for _, r := range asc {
		got = append(got, r.Amount.Amount().String())
	}
	// 120.5 sorts above -5.00 and -0.99 although its text sorts below.
	if fmt.Sprint(got) != "[-5.00 -0.99 120.5]" {
		t.Errorf("USD ascending = %v", got)
	}
}
