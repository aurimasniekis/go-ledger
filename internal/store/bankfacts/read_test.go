package bankfacts_test

import (
	"errors"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking/bankingtest"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
)

func imported(t *testing.T) (*env, banking.Connection) {
	t.Helper()
	e := newEnv(t, banking.ModeApp)
	conn, sess := e.connect("state-read")
	e.importAll(conn, sess, bankingtest.October2026())
	return e, conn
}

func walk(t *testing.T, e *env, q banking.TransactionListQuery, size int) []banking.TransactionRecord {
	t.Helper()
	var all []banking.TransactionRecord
	q.Limit = size + 1
	for {
		page, err := e.facts.ListTransactions(e.ctx, q)
		if err != nil {
			t.Fatal(err)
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
		q.AfterDate, q.AfterID = last.Date(), last.ID
	}
}

func TestListTransactionsOrdersPagesAndFilters(t *testing.T) {
	e, conn := imported(t)
	all := walk(t, e, banking.TransactionListQuery{}, 1000)
	if len(all) < 4 {
		t.Fatalf("fixture too small: %d transactions", len(all))
	}
	for i := 1; i < len(all); i++ {
		if all[i-1].Date().Before(all[i].Date()) {
			t.Fatalf("not newest first at %d: %s before %s", i, all[i-1].Date(), all[i].Date())
		}
	}
	for _, r := range all {
		if r.ConnectionID != conn.ID || r.MatchState != banking.MatchStateUnmatched || len(r.Matches) != 0 {
			t.Fatalf("record %s: connection %s, match state %q, %d links", r.ID, r.ConnectionID, r.MatchState, len(r.Matches))
		}
	}

	// Paging one at a time walks exactly the same sequence, in both orders.
	for _, order := range []banking.TransactionOrder{banking.NewestFirst, banking.OldestFirst} {
		full := walk(t, e, banking.TransactionListQuery{Order: order}, 1000)
		paged := walk(t, e, banking.TransactionListQuery{Order: order}, 1)
		if len(full) != len(all) || len(paged) != len(all) {
			t.Fatalf("order %s: %d full, %d paged, want %d", order, len(full), len(paged), len(all))
		}
		for i := range full {
			if full[i].ID != paged[i].ID {
				t.Fatalf("order %s: item %d differs between page sizes", order, i)
			}
		}
	}

	// Date range, inclusive both ends.
	day := all[len(all)/2].Date()
	got := walk(t, e, banking.TransactionListQuery{From: day, To: day}, 1000)
	if len(got) == 0 {
		t.Fatal("a day taken from the data has no transactions")
	}
	for _, r := range got {
		if r.Date() != day {
			t.Fatalf("date %s outside [%s, %s]", r.Date(), day, day)
		}
	}
	next, _ := day.AddDays(1)
	if n := len(walk(t, e, banking.TransactionListQuery{From: next, To: day}, 1000)); n != 0 {
		t.Fatalf("an empty range returned %d", n)
	}

	// Status and no-longer-reported filters.
	booked := walk(t, e, banking.TransactionListQuery{Statuses: []banking.BookingStatus{banking.StatusBooked}}, 1000)
	pending := walk(t, e, banking.TransactionListQuery{Statuses: []banking.BookingStatus{banking.StatusPending}}, 1000)
	if len(booked)+len(pending) > len(all) || len(booked) == 0 {
		t.Fatalf("booked %d, pending %d, all %d", len(booked), len(pending), len(all))
	}
	for _, r := range pending {
		if r.Status != banking.StatusPending {
			t.Fatalf("status %s in a pending list", r.Status)
		}
	}
	gone := true
	if n := len(walk(t, e, banking.TransactionListQuery{NoLongerReported: &gone}, 1000)); n != 0 {
		t.Fatalf("%d no-longer-reported transactions before any disappeared", n)
	}

	// Account filter and match-state filter.
	accs, err := e.facts.Accounts(e.ctx, conn.ID)
	if err != nil || len(accs) == 0 {
		t.Fatalf("accounts: %v", err)
	}
	total := 0
	for _, a := range accs {
		rs := walk(t, e, banking.TransactionListQuery{AccountIDs: []banking.AccountID{a.ID}}, 1000)
		for _, r := range rs {
			if r.AccountID != a.ID {
				t.Fatalf("transaction of %s in the list of %s", r.AccountID, a.ID)
			}
		}
		total += len(rs)
	}
	if total != len(all) {
		t.Fatalf("per-account lists hold %d, all %d", total, len(all))
	}
	if n := len(walk(t, e, banking.TransactionListQuery{MatchStates: []banking.TransactionMatchState{banking.MatchStateUnmatched}}, 1000)); n != len(all) {
		t.Fatalf("unmatched: %d, want %d", n, len(all))
	}
	if n := len(walk(t, e, banking.TransactionListQuery{MatchStates: []banking.TransactionMatchState{banking.MatchStateConfirmed, banking.MatchStateSuggested}}, 1000)); n != 0 {
		t.Fatalf("matched: %d, want 0", n)
	}

	one, err := e.facts.TransactionRecord(e.ctx, all[0].ID)
	if err != nil || one.ID != all[0].ID {
		t.Fatalf("TransactionRecord: %v", err)
	}
	if _, err := e.facts.TransactionRecord(e.ctx, "01ARZ3NDEKTSV4RRFFQ69G5FAV"); !errors.Is(err, banking.ErrNotFound) {
		t.Fatalf("unknown transaction: %v", err)
	}
}

// The latest snapshot of each type is the newest one, also of a type the bank
// reported only in an older fetch; of two fetched at the same time, the first
// stored.
func TestLatestBalances(t *testing.T) {
	e, conn := imported(t)
	acc := e.eurAccount(conn)
	bal := func(typ banking.BalanceType, amount string) banking.Balance {
		return banking.Balance{Type: typ, ProviderType: "X", Amount: money.MustParse(amount, "EUR")}
	}
	add := func(after time.Duration, bals ...banking.Balance) {
		t.Helper()
		if err := e.facts.AddBalances(e.ctx, acc.ID, bals, t0.Add(after)); err != nil {
			t.Fatal(err)
		}
	}
	add(24*time.Hour, bal(banking.BalanceExpected, "1.00"), bal(banking.BalanceBooked, "2.00"))
	add(48*time.Hour, bal(banking.BalanceBooked, "3.00"), bal(banking.BalanceBooked, "4.00"), bal(banking.BalanceOther, "5.00"))
	// Stored later, observed earlier.
	add(36*time.Hour, bal(banking.BalanceBooked, "6.00"), bal(banking.BalanceExpected, "7.00"))

	all, err := e.facts.Balances(e.ctx, acc.ID)
	if err != nil {
		t.Fatal(err)
	}
	want := map[banking.BalanceType]banking.StoredBalance{}
	for _, b := range all {
		if cur, ok := want[b.Type]; !ok || b.ObtainedAt.After(cur.ObtainedAt) {
			want[b.Type] = b
		}
	}
	got, err := e.facts.LatestBalances(e.ctx, acc.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != len(want) || len(got) != 4 {
		t.Fatalf("latest: %d types, want %d", len(got), len(want))
	}
	for _, b := range got {
		if w := want[b.Type]; b.ID != w.ID || b.Amount.String() != w.Amount.String() || !b.ObtainedAt.Equal(w.ObtainedAt) {
			t.Errorf("latest %s: %+v, want %+v", b.Type, b, want[b.Type])
		}
	}
	if got[0].Type != banking.BalanceBooked || got[0].Amount.String() != money.MustParse("3.00", "EUR").String() {
		t.Errorf("first of the same fetch: %s %s", got[0].Type, got[0].Amount)
	}
	if _, err := e.facts.LatestBalances(e.ctx, "01ARZ3NDEKTSV4RRFFQ69G5FAV"); !errors.Is(err, banking.ErrNotFound) {
		t.Errorf("unknown account: %v", err)
	}
}

func TestListBalanceSnapshotsPagesNewestFirst(t *testing.T) {
	e, conn := imported(t)
	e.clock.now = t0.Add(24 * time.Hour)
	accs, err := e.facts.Accounts(e.ctx, conn.ID)
	if err != nil || len(accs) == 0 {
		t.Fatalf("accounts: %v", err)
	}
	acc := accs[0]
	snaps, err := e.facts.Balances(e.ctx, acc.ID)
	if err != nil || len(snaps) == 0 {
		t.Fatalf("balances: %v", err)
	}
	// A second observation a day later.
	if err := e.facts.AddBalances(e.ctx, acc.ID, []banking.Balance{{Type: snaps[0].Type, ProviderType: snaps[0].ProviderType, Amount: snaps[0].Amount}}, e.clock.now); err != nil {
		t.Fatal(err)
	}
	all, err := e.facts.ListBalanceSnapshots(e.ctx, banking.BalanceQuery{AccountID: acc.ID})
	if err != nil || len(all) != len(snaps)+1 {
		t.Fatalf("snapshots: %d, %v, want %d", len(all), err, len(snaps)+1)
	}
	if !all[0].ObtainedAt.Equal(e.clock.now) {
		t.Fatalf("newest first: first obtained %s", all[0].ObtainedAt)
	}
	var walked []banking.StoredBalance
	q := banking.BalanceQuery{AccountID: acc.ID, Limit: 2}
	for {
		p, err := e.facts.ListBalanceSnapshots(e.ctx, q)
		if err != nil {
			t.Fatal(err)
		}
		walked = append(walked, p...)
		if len(p) < 2 {
			break
		}
		q.After = p[len(p)-1].ID
	}
	if len(walked) != len(all) {
		t.Fatalf("paged %d, want %d", len(walked), len(all))
	}
	for i := range all {
		if all[i].ID != walked[i].ID {
			t.Fatalf("item %d differs between page sizes", i)
		}
	}
	oldest, _ := e.facts.ListBalanceSnapshots(e.ctx, banking.BalanceQuery{AccountID: acc.ID, Oldest: true, Limit: 1})
	if len(oldest) != 1 || !oldest[0].ObtainedAt.Equal(t0) {
		t.Fatalf("oldest: %+v", oldest)
	}
	// obtained_at window: From inclusive, To exclusive.
	late, _ := e.facts.ListBalanceSnapshots(e.ctx, banking.BalanceQuery{AccountID: acc.ID, From: e.clock.now})
	early, _ := e.facts.ListBalanceSnapshots(e.ctx, banking.BalanceQuery{AccountID: acc.ID, To: e.clock.now})
	if len(late) != 1 || len(early) != len(snaps) {
		t.Fatalf("window: %d late, %d early", len(late), len(early))
	}
	typed, _ := e.facts.ListBalanceSnapshots(e.ctx, banking.BalanceQuery{AccountID: acc.ID, Types: []banking.BalanceType{"expected"}})
	for _, b := range typed {
		if b.Type != "expected" {
			t.Fatalf("type %s in an expected list", b.Type)
		}
	}
	if _, err := e.facts.ListBalanceSnapshots(e.ctx, banking.BalanceQuery{AccountID: "01ARZ3NDEKTSV4RRFFQ69G5FAV"}); !errors.Is(err, banking.ErrNotFound) {
		t.Fatalf("unknown account: %v", err)
	}
	_ = calendar.Date{}
}

func TestListTransactionsFiltersByDirection(t *testing.T) {
	e, _ := imported(t)
	all := walk(t, e, banking.TransactionListQuery{}, 1000)
	var in, out int
	for _, r := range all {
		if r.Amount.Sign() < 0 {
			out++
		} else {
			in++
		}
	}
	if in == 0 || out == 0 {
		t.Fatalf("fixture needs both directions: %d in, %d out", in, out)
	}
	for dir, want := range map[banking.TransactionDirection]int{banking.DirectionIn: in, banking.DirectionOut: out} {
		// Paging by two keeps the pages full: the filter is part of the query.
		got := walk(t, e, banking.TransactionListQuery{Direction: dir}, 2)
		if len(got) != want {
			t.Errorf("direction %s: %d transactions, want %d", dir, len(got), want)
		}
		for _, r := range got {
			if (dir == banking.DirectionOut) != (r.Amount.Sign() < 0) {
				t.Errorf("direction %s lists %s of %s", dir, r.ID, r.Amount)
			}
		}
	}
}
