package cashflow_test

import (
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/cashflow"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
)

// TestWindowKeepsAmbiguityAtTheMonthEnd: an out on October 31 (account A), an
// in on November 3 (account B) and a second out on November 5 (account C) of
// the same amount are ambiguous, so they make no pair over all rows. Reading
// only through the period end plus the pair window used to drop the November 5
// row, which made the first two look like an unambiguous pair.
func TestWindowKeepsAmbiguityAtTheMonthEnd(t *testing.T) {
	m, _ := calendar.ParseYearMonth("2026-10")
	today := calendar.MustDate(2026, time.November, 30)
	period, compare, _, err := cashflow.Spans(m, today)
	if err != nil {
		t.Fatal(err)
	}
	win, err := cashflow.Window(period, compare)
	if err != nil {
		t.Fatal(err)
	}
	row := func(id string, acc banking.AccountID, amount string, day time.Month, d int) cashflow.Row {
		return cashflow.Row{ID: banking.TransactionID(id), AccountID: acc, Status: banking.StatusBooked,
			Amount: money.MustParse(amount, "EUR"), Date: calendar.MustDate(2026, day, d)}
	}
	all := []cashflow.Row{
		row("out1", "a", "-50.00", time.October, 31),
		row("in1", "b", "50.00", time.November, 3),
		row("out2", "c", "-50.00", time.November, 5),
	}
	var windowed []cashflow.Row
	for _, r := range all {
		if !r.Date.Before(win.From) && !r.Date.After(win.To) {
			windowed = append(windowed, r)
		}
	}
	if len(windowed) != len(all) {
		t.Fatalf("window %v-%v holds %d of %d rows", win.From, win.To, len(windowed), len(all))
	}
	eur := money.MustParseCurrency("EUR")
	accounts := []cashflow.Account{{ID: "a", Currency: eur}, {ID: "b", Currency: eur}, {ID: "c", Currency: eur}}
	for name, rows := range map[string][]cashflow.Row{"all rows": all, "window rows": windowed} {
		res, err := cashflow.Compute(m, today, cashflow.Facts{Rows: rows}, accounts)
		if err != nil {
			t.Fatal(err)
		}
		pairs := 0
		for _, l := range res.Lines {
			pairs += len(l.Pairs)
		}
		if pairs != 0 {
			t.Errorf("%s: %d pairs, want 0 (ambiguous)", name, pairs)
		}
	}
}
