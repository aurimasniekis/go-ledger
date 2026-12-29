package spending_test

import (
	"math/rand/v2"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/cashflow"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/spending"
)

func date(s string) calendar.Date {
	d, err := calendar.ParseDate(s)
	if err != nil {
		panic(err)
	}
	return d
}

func month(s string) calendar.YearMonth {
	m, err := calendar.ParseYearMonth(s)
	if err != nil {
		panic(err)
	}
	return m
}

func row(id, on, amount, currency string) cashflow.Row {
	return cashflow.Row{ID: banking.TransactionID(id), AccountID: "a1", Status: banking.StatusBooked,
		Amount: money.MustParse(amount, currency), Date: date(on)}
}

func compute(t *testing.T, q spending.Query, today string, rows []cashflow.Row, info map[banking.TransactionID]spending.Info, parents map[string]string) spending.Result {
	t.Helper()
	res, err := spending.Compute(spending.Input{Query: q, Today: date(today), Info: info, Parents: parents,
		Facts: cashflow.Facts{Rows: rows, Earliest: map[banking.AccountID]calendar.Date{"a1": date("2026-01-01")}}})
	if err != nil {
		t.Fatal(err)
	}
	return res
}

func line(t *testing.T, ls []spending.Line, key string) spending.Line {
	t.Helper()
	for _, l := range ls {
		if l.Key == key {
			return l
		}
	}
	t.Fatalf("no line %q", key)
	return spending.Line{}
}

func want(t *testing.T, what string, got money.Money, amount string) {
	t.Helper()
	if got.Amount().String() != amount {
		t.Errorf("%s = %s, want %s", what, got.Amount(), amount)
	}
}

func TestOnlyARefundComesBack(t *testing.T) {
	rows := []cashflow.Row{
		row("pay", "2026-11-01", "-40.00", "EUR"),
		row("salary", "2026-11-02", "5595.00", "EUR"),
		row("unknown", "2026-11-03", "12.00", "EUR"),
		row("refund", "2026-11-04", "8.50", "EUR"),
	}
	info := map[banking.TransactionID]spending.Info{"salary": {Kind: "income"}, "refund": {Kind: "refund"}}
	res := compute(t, spending.Query{From: month("2026-11"), To: month("2026-11"), GroupBy: spending.ByCategory}, "2026-12-20", rows, info, nil)
	eur := res.Currencies[0]
	want(t, "out", eur.Total.Out, "40.00")
	want(t, "back", eur.Total.Back, "8.50")
	want(t, "month back", eur.Months[0].Back, "8.50")
}

func TestByCategory(t *testing.T) {
	superseded := row("t6", "2026-11-10", "-99.00", "EUR")
	superseded.Superseded = true
	pending := row("t7", "2026-11-11", "-99.00", "EUR")
	pending.Status = banking.StatusPending
	gone := row("t8", "2026-11-11", "-99.00", "EUR")
	gone.NoLongerReported = true
	marked := row("t9", "2026-11-12", "-500.00", "EUR")
	marked.Mark = cashflow.MarkOwnTransfer
	rows := []cashflow.Row{
		row("t1", "2026-11-01", "-10.10", "EUR"),
		row("t2", "2026-11-30", "-0.20", "EUR"),
		row("t3", "2026-11-15", "3.05", "EUR"), // a refund
		row("t4", "2026-11-15", "-50.00", "EUR"),
		row("t5", "2026-11-15", "-7.00", "USD"),
		superseded, pending, gone, marked,
		row("o1", "2026-10-31", "-1.00", "EUR"),
		row("d1", "2026-12-01", "-1.00", "EUR"),
	}
	info := map[banking.TransactionID]spending.Info{
		"t1": {CategoryID: "bread"}, "t2": {CategoryID: "food"}, "t3": {CategoryID: "bread", Kind: "refund"},
		"t4": {Kind: spending.KindCash, CategoryID: "food"},
	}
	res := compute(t, spending.Query{From: month("2026-11"), To: month("2026-11"), GroupBy: spending.ByCategory}, "2026-12-20", rows, info, map[string]string{"bread": "food"})
	if len(res.Currencies) != 2 || res.Currencies[0].Currency.Code() != "EUR" {
		t.Fatalf("currencies %v", res.Currencies)
	}
	eur := res.Currencies[0]
	want(t, "total out", eur.Total.Out, "60.30")
	want(t, "total back", eur.Total.Back, "3.05")
	food := line(t, eur.Lines, "food")
	want(t, "food out, child included", food.Out, "10.30")
	want(t, "food back", food.Back, "3.05")
	if food.Count != 3 {
		t.Errorf("food count %d", food.Count)
	}
	bread := line(t, eur.Lines, "bread")
	want(t, "bread net", bread.Net(), "7.05")
	if bread.ParentID != "food" {
		t.Errorf("parent %q", bread.ParentID)
	}
	if len(eur.SetApart) != 1 {
		t.Fatalf("set apart %v", eur.SetApart)
	}
	want(t, "cash", eur.SetApart[0].Out, "50.00")
	want(t, "previous month", eur.Previous.Out, "1.00")
	if len(eur.Days) != 30 {
		t.Errorf("days %d", len(eur.Days))
	}
}

func TestPreviousToSameDayAndMonthEnds(t *testing.T) {
	rows := []cashflow.Row{
		row("a", "2026-02-28", "-5.00", "EUR"),
		row("b", "2026-03-31", "-1.00", "EUR"),
	}
	q := spending.Query{From: month("2026-03"), To: month("2026-03"), GroupBy: spending.ByCategory}
	// 31 March is compared with all of February.
	res := compute(t, q, "2026-03-31", rows, nil, nil)
	want(t, "to same day", res.Currencies[0].Previous.ToSameDay, "5.00")
	res = compute(t, q, "2026-03-27", rows, nil, nil)
	want(t, "to 27", res.Currencies[0].Previous.ToSameDay, "0.00")
	if res.Through != date("2026-03-27") {
		t.Errorf("through %v", res.Through)
	}
}

// The month of today is compared to the same day of the month before, on its
// last day too: what a longer month paid after that day is not in it.
func TestPreviousToSameDayOnTheLastDay(t *testing.T) {
	for _, c := range []struct{ today, month, sameDay, after string }{
		{"2026-02-28", "2026-02", "2026-01-28", "2026-01-29"},
		{"2028-02-29", "2028-02", "2028-01-29", "2028-01-30"},
		{"2026-11-30", "2026-11", "2026-10-30", "2026-10-31"},
		{"2026-03-31", "2026-03", "2026-02-28", ""},
		{"2026-12-31", "2026-12", "2026-11-30", ""},
		// A month that is over is compared with the whole month before.
		{"2026-12-05", "2026-11", "2026-10-31", ""},
	} {
		var rows []cashflow.Row
		for _, cur := range []string{"EUR", "USD"} {
			rows = append(rows, row("now"+cur, c.month+"-10", "-150.00", cur), row("a"+cur, c.sameDay, "-100.00", cur))
			if c.after != "" {
				rows = append(rows, row("b"+cur, c.after, "-500.00", cur))
			}
		}
		res := compute(t, spending.Query{From: month(c.month), To: month(c.month), GroupBy: spending.ByCategory}, c.today, rows, nil, nil)
		if len(res.Currencies) != 2 {
			t.Fatalf("%s: %v", c.today, res.Currencies)
		}
		for _, cur := range res.Currencies {
			p := cur.Previous
			want(t, c.today+" "+cur.Currency.Code()+" to the same day", p.ToSameDay, "100.00")
			if p.Change.Direction != spending.ChangeMore {
				t.Errorf("%s %s: %s", c.today, cur.Currency.Code(), p.Change.Direction)
			}
		}
	}
}

func TestByLabelOverlaps(t *testing.T) {
	rows := []cashflow.Row{row("t1", "2026-11-01", "-10.00", "EUR"), row("t2", "2026-11-02", "-4.00", "EUR")}
	info := map[banking.TransactionID]spending.Info{"t1": {LabelIDs: []string{"trip", "shared"}}, "t2": {Kind: spending.KindCash, LabelIDs: []string{"trip"}}}
	res := compute(t, spending.Query{From: month("2026-11"), To: month("2026-11"), GroupBy: spending.ByLabel}, "2026-11-30", rows, info, nil)
	eur := res.Currencies[0]
	if !res.Overlapping || len(eur.SetApart) != 0 {
		t.Fatalf("overlapping %v set apart %v", res.Overlapping, eur.SetApart)
	}
	want(t, "trip", line(t, eur.Lines, "trip").Out, "14.00")
	want(t, "shared", line(t, eur.Lines, "shared").Out, "10.00")
}

func TestUsual(t *testing.T) {
	var rows []cashflow.Row
	for i, m := range []string{"2026-05", "2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"} {
		rows = append(rows, row(m, m+"-05", []string{"-10", "-20", "-30", "-10", "-20", "-30", "-99"}[i], "EUR"))
	}
	res := compute(t, spending.Query{From: month("2025-12"), To: month("2026-11"), GroupBy: spending.ByCategory}, "2026-11-30", rows, nil, nil)
	usual := res.Currencies[0].None.Usual
	if usual == nil {
		t.Fatal("no usual figure")
	}
	want(t, "usual", *usual, "20.00")
}

func TestQueryBounds(t *testing.T) {
	today := date("2026-12-28")
	for _, c := range []struct {
		from, to string
		ok       bool
	}{{"2025-01", "2026-12", true}, {"2024-12", "2026-12", false}, {"2026-12", "2026-11", false}, {"2027-01", "2027-01", false}} {
		err := spending.Query{From: month(c.from), To: month(c.to)}.Check(today)
		if (err == nil) != c.ok {
			t.Errorf("%s..%s: %v", c.from, c.to, err)
		}
	}
}

// TestLinesEqualCashFlow is the invariant of ADR-0124: over generated data the
// top category lines, "no category" and the lines set apart add up to the cash
// flow's money out, month by month and currency by currency.
func TestLinesEqualCashFlow(t *testing.T) {
	today := date("2026-12-28")
	parents := map[string]string{"b": "a", "c": "b"}
	statuses := []banking.BookingStatus{banking.StatusBooked, banking.StatusBooked, banking.StatusBooked, banking.StatusPending, banking.StatusCancelled}
	for seed := range uint64(40) {
		r := rand.New(rand.NewPCG(seed, 1))
		var rows []cashflow.Row
		info := map[banking.TransactionID]spending.Info{}
		for i := range 200 {
			d := calendar.MustDate(2026, time.Month(9+r.IntN(4)), 1+r.IntN(28))
			amount := money.NewDecimal(r.Int64N(200000)-150000, int32(2+r.IntN(2)))
			cur := []string{"EUR", "USD"}[r.IntN(2)]
			m, err := money.New(amount, money.MustParseCurrency(cur))
			if err != nil {
				t.Fatal(err)
			}
			id := banking.TransactionID(d.String() + "-" + string(rune('A'+i%26)) + string(rune('0'+i/26)))
			x := cashflow.Row{ID: id, AccountID: banking.AccountID([]string{"a1", "a2"}[r.IntN(2)]), Status: statuses[r.IntN(len(statuses))],
				Amount: m, Date: d, Superseded: r.IntN(15) == 0, NoLongerReported: r.IntN(15) == 0}
			if r.IntN(10) == 0 {
				x.Mark = cashflow.MarkOwnTransfer
			}
			kind := []string{"", "purchase", spending.KindCash, "own_transfer"}[r.IntN(4)]
			x.Kind, x.KindOrigin = kind, "model"
			// Some amounts repeat, so that pairs exist.
			if r.IntN(3) == 0 {
				sign := int64(1 - 2*r.IntN(2))
				if x.Amount, err = money.New(money.NewDecimal(sign*5000, 2), money.MustParseCurrency(cur)); err != nil {
					t.Fatal(err)
				}
			}
			rows = append(rows, x)
			info[id] = spending.Info{CategoryID: []string{"", "a", "b", "c", "d"}[r.IntN(5)], Kind: kind,
				MerchantID: []string{"", "m1", "m2"}[r.IntN(3)]}
		}
		facts := cashflow.Facts{Rows: rows}
		for _, g := range []spending.GroupBy{spending.ByCategory, spending.ByMerchant} {
			res := compute(t, spending.Query{From: month("2026-09"), To: month("2026-12"), GroupBy: g}, "2026-12-28", rows, info, parents)
			for i, m := range res.Currencies[0].Months {
				flow, err := cashflow.Compute(m.Month, today, facts, nil)
				if err != nil {
					t.Fatal(err)
				}
				for _, c := range res.Currencies {
					sum := c.None.Months[i].Out
					for _, l := range append(append([]spending.Line{}, c.Lines...), c.SetApart...) {
						if l.ParentID == "" {
							if sum, err = sum.Add(l.Months[i].Out); err != nil {
								t.Fatal(err)
							}
						}
					}
					var flowOut money.Money
					for _, f := range flow.Lines {
						if f.Currency == c.Currency {
							flowOut = f.Counted.Out
						}
					}
					// The cash flow counts the current month through today, as spending does.
					if !sum.Equal(flowOut) || !c.Months[i].Out.Equal(flowOut) {
						t.Fatalf("seed %d %s %s %s: lines %s, total %s, cash flow %s", seed, g, m.Month, c.Currency, sum, c.Months[i].Out, flowOut)
					}
				}
			}
		}
	}
}
