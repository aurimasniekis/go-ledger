package cashflow

import (
	"fmt"
	"math/rand/v2"
	"slices"
	"testing"

	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
)

// referencePairs is the pairing rule written the plain way, over every row:
// what the grouped pairs must agree with.
func referencePairs(rows []Row) map[banking.TransactionID]bool {
	ok := func(r Row) bool { return countable(r) && r.Mark == "" && r.Amount.Sign() != 0 }
	cands := func(r Row) []Row {
		var out []Row
		for _, o := range rows {
			if !ok(o) || o.AccountID == r.AccountID || o.Amount.Sign() == r.Amount.Sign() || !sameAmount(o.Amount.Abs(), r.Amount.Abs()) {
				continue
			}
			if d := r.Date.DaysUntil(o.Date); d < -PairWindowDays || d > PairWindowDays {
				continue
			}
			out = append(out, o)
		}
		return out
	}
	set := map[banking.TransactionID]bool{}
	for _, r := range rows {
		if !ok(r) || r.Amount.Sign() > 0 {
			continue
		}
		c := cands(r)
		if len(c) == 1 && len(cands(c[0])) == 1 {
			set[r.ID], set[c[0].ID] = true, true
		}
	}
	return set
}

func randomRows(r *rand.Rand, n int) []Row {
	accounts := []banking.AccountID{accA, accB, accC}
	amounts := []string{"10", "10.00", "25.5", "100", "7.25"}
	start := d("2026-09-01")
	rows := make([]Row, n)
	for i := range rows {
		day, _ := start.AddDays(r.IntN(60))
		amt := amounts[r.IntN(len(amounts))]
		if r.IntN(2) == 0 {
			amt = "-" + amt
		}
		cur := "EUR"
		if r.IntN(6) == 0 {
			cur = "USD"
		}
		row := Row{ID: banking.TransactionID(fmt.Sprintf("T%04d", i)), AccountID: accounts[r.IntN(len(accounts))], Status: banking.StatusBooked,
			Amount: money.MustParse(amt, cur), Date: day}
		switch r.IntN(12) {
		case 0:
			row.Mark = MarkOwnTransfer
		case 1:
			row.Mark = MarkNotOwnTransfer
		case 2:
			row.Status = banking.StatusPending
		case 3:
			row.Superseded = true
		}
		rows[i] = row
	}
	return rows
}

// The grouped pairing finds exactly the pairs of the plain rule, and 1.5 and
// 1.50 are the same amount.
func TestPossibleTransfersMatchThePlainRule(t *testing.T) {
	r := rand.New(rand.NewPCG(7, 11))
	for range 200 {
		rows := randomRows(r, 40)
		got, want := PossibleTransfers(rows), referencePairs(rows)
		if fmt.Sprint(sortedIDs(got)) != fmt.Sprint(sortedIDs(want)) {
			t.Fatalf("got %v, want %v", sortedIDs(got), sortedIDs(want))
		}
	}
	scale := []Row{
		{ID: "o", AccountID: accA, Status: banking.StatusBooked, Amount: money.MustParse("-1.5", "EUR"), Date: d("2026-10-01")},
		{ID: "i", AccountID: accB, Status: banking.StatusBooked, Amount: money.MustParse("1.50", "EUR"), Date: d("2026-10-02")},
	}
	if got := PossibleTransfers(scale); !got["o"] || !got["i"] {
		t.Errorf("1.5 and 1.50 did not pair: %v", got)
	}
}

// Rows covering PairSpan of a span decide every row placed in it exactly as
// the whole history does.
func TestPossibleTransfersOverPairSpanAreExact(t *testing.T) {
	r := rand.New(rand.NewPCG(3, 5))
	span := Span{From: d("2026-09-20"), To: d("2026-10-05")}
	wide, err := PairSpan(span)
	if err != nil {
		t.Fatal(err)
	}
	if wide.From != d("2026-09-14") || wide.To != d("2026-10-11") {
		t.Fatalf("PairSpan = %v", wide)
	}
	for range 200 {
		rows := randomRows(r, 60)
		all := PossibleTransfers(rows)
		var near []Row
		for _, row := range rows {
			if wide.Contains(row.Date) {
				near = append(near, row)
			}
		}
		part := PossibleTransfers(near)
		for _, row := range rows {
			if span.Contains(row.Date) && all[row.ID] != part[row.ID] {
				t.Fatalf("%s on %s: whole history %v, PairSpan rows %v", row.ID, row.Date, all[row.ID], part[row.ID])
			}
		}
	}
	open, err := PairSpan(Span{})
	if err != nil || !open.From.IsZero() || !open.To.IsZero() {
		t.Errorf("an unbounded span: %v %v", open, err)
	}
}

func sortedIDs(m map[banking.TransactionID]bool) []banking.TransactionID {
	var out []banking.TransactionID
	for id := range m {
		out = append(out, id)
	}
	slices.Sort(out)
	return out
}
