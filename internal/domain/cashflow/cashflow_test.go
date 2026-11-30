package cashflow

import (
	"errors"
	"testing"

	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
)

func d(s string) calendar.Date {
	v, err := calendar.ParseDate(s)
	if err != nil {
		panic(err)
	}
	return v
}

func TestSpans(t *testing.T) {
	cases := []struct {
		month, today         string
		from, to, cFrom, cTo string
		partial              bool
	}{
		// The current month so far, compared with the same days of the last.
		{"2026-11", "2026-11-30", "2026-11-01", "2026-11-30", "2026-10-01", "2026-10-30", true},
		{"2026-11", "2026-11-01", "2026-11-01", "2026-11-01", "2026-10-01", "2026-10-01", true},
		// The day is clamped to the shorter previous month.
		{"2026-03", "2026-03-31", "2026-03-01", "2026-03-31", "2026-02-01", "2026-02-28", true},
		{"2028-03", "2028-03-30", "2028-03-01", "2028-03-30", "2028-02-01", "2028-02-29", true},
		// A completed month compares whole months, across a year end too.
		{"2026-10", "2026-11-15", "2026-10-01", "2026-10-31", "2026-09-01", "2026-09-30", false},
		{"2026-01", "2026-11-15", "2026-01-01", "2026-01-31", "2025-12-01", "2025-12-31", false},
	}
	for _, c := range cases {
		m, _ := calendar.ParseYearMonth(c.month)
		p, cmp, partial, err := Spans(m, d(c.today))
		if err != nil {
			t.Fatalf("%s as of %s: %v", c.month, c.today, err)
		}
		if p != (Span{d(c.from), d(c.to)}) || cmp != (Span{d(c.cFrom), d(c.cTo)}) || partial != c.partial {
			t.Errorf("%s as of %s: period %v compare %v partial %v", c.month, c.today, p, cmp, partial)
		}
	}
	m, _ := calendar.ParseYearMonth("2026-12")
	if _, _, _, err := Spans(m, d("2026-11-30")); !errors.Is(err, ErrFutureMonth) {
		t.Errorf("a future month: %v", err)
	}
}

const (
	accA = banking.AccountID("01JZ00000000000000000000A1")
	accB = banking.AccountID("01JZ00000000000000000000B1")
	accC = banking.AccountID("01JZ00000000000000000000C1")
	accD = banking.AccountID("01JZ00000000000000000000D1")
	accE = banking.AccountID("01JZ00000000000000000000E1")
)

type rowOpt func(*Row)

var n int

func row(acc banking.AccountID, date, amount, cur string, opts ...rowOpt) Row {
	n++
	r := Row{ID: banking.TransactionID("tx" + string(rune('a'+n%26)) + date + amount), AccountID: acc, Status: banking.StatusBooked, Amount: money.MustParse(amount, cur), Date: d(date)}
	for _, o := range opts {
		o(&r)
	}
	return r
}

func status(s banking.BookingStatus) rowOpt { return func(r *Row) { r.Status = s } }
func marked(m Mark) rowOpt                  { return func(r *Row) { r.Mark = m } }
func superseded(r *Row)                     { r.Superseded = true }
func gone(r *Row)                           { r.NoLongerReported = true }

func lineOf(t *testing.T, res Result, cur string) Line {
	t.Helper()
	for _, l := range res.Lines {
		if l.Currency.Code() == cur {
			return l
		}
	}
	t.Fatalf("no %s line in %+v", cur, res.Lines)
	return Line{}
}

func flow(t *testing.T, what string, f Flow, count int, in, out string) {
	t.Helper()
	if f.Count != count || f.In.Amount().String() != in || f.Out.Amount().String() != out {
		t.Errorf("%s = %d in %s out %s, want %d in %s out %s", what, f.Count, f.In, f.Out, count, in, out)
	}
}

func TestComputeCountsBookedPerCurrency(t *testing.T) {
	m, _ := calendar.ParseYearMonth("2026-11")
	facts := Facts{Rows: []Row{
		// November so far (as of the 20th).
		row(accA, "2026-11-02", "2500.00", "EUR"),
		row(accA, "2026-11-03", "-45.10", "EUR"),
		row(accA, "2026-11-04", "-4.90", "EUR"),
		row(accA, "2026-11-05", "0.00", "EUR"),
		row(accC, "2026-11-06", "-12.5", "GBP"),
		// Kept as facts, never counted; counted by reason.
		row(accA, "2026-11-07", "-9.99", "EUR", status(banking.StatusPending)),
		row(accA, "2026-11-07", "-8.00", "EUR", status(banking.StatusPending), superseded),
		row(accA, "2026-11-08", "-7.00", "EUR", status(banking.StatusCancelled)),
		row(accA, "2026-11-08", "-6.00", "EUR", status(banking.StatusOther)),
		row(accA, "2026-11-09", "-5.00", "EUR", gone),
		// After as_of: not in the period (and not in the comparison).
		row(accA, "2026-11-21", "-1000.00", "EUR"),
		// October 1 through 20 is the comparison; the 21st is not.
		row(accA, "2026-10-01", "2400.00", "EUR"),
		row(accA, "2026-10-20", "-100.00", "EUR"),
		row(accA, "2026-10-21", "-999.00", "EUR"),
		row(accA, "2026-10-05", "-1.00", "EUR", status(banking.StatusPending)),
	}, Earliest: map[banking.AccountID]calendar.Date{accA: d("2026-08-04"), accC: d("2026-11-06")}}
	accounts := []Account{{ID: accA, Currency: money.MustParseCurrency("EUR")}, {ID: accC, Currency: money.MustParseCurrency("GBP"), Stale: true},
		{ID: accE, Currency: money.MustParseCurrency("XXX")}}
	res, err := Compute(m, d("2026-11-20"), facts, accounts)
	if err != nil {
		t.Fatal(err)
	}
	if !res.Partial || res.Period != (Span{d("2026-11-01"), d("2026-11-20")}) || res.Compare != (Span{d("2026-10-01"), d("2026-10-20")}) {
		t.Errorf("spans: %+v", res)
	}
	if len(res.Lines) != 2 || res.Lines[0].Currency.Code() != "EUR" || res.Lines[1].Currency.Code() != "GBP" {
		t.Fatalf("lines: %+v (a several-currency account makes no line of its own)", res.Lines)
	}
	eur := lineOf(t, res, "EUR")
	flow(t, "EUR counted", eur.Counted, 4, "2500.00", "50.00")
	flow(t, "EUR previous", eur.Previous, 2, "2400.00", "100.00")
	if eur.Excluded != (Excluded{Pending: 1, Cancelled: 1, Other: 1, Superseded: 1, NoLongerReported: 1}) {
		t.Errorf("EUR excluded = %+v", eur.Excluded)
	}
	if eur.Coverage != (Coverage{Accounts: 1, WithoutCounterpartyIDs: 1}) {
		t.Errorf("EUR coverage = %+v", eur.Coverage)
	}
	gbp := lineOf(t, res, "GBP")
	flow(t, "GBP counted", gbp.Counted, 1, "0.00", "12.50")
	flow(t, "GBP previous", gbp.Previous, 0, "0.00", "0.00")
	// The GBP account is stale and its history starts after both span starts.
	if gbp.Coverage != (Coverage{Accounts: 1, Stale: 1, WithoutCounterpartyIDs: 1, HistoryStartsAfterPeriodStart: 1, HistoryStartsAfterCompareStart: 1}) {
		t.Errorf("GBP coverage = %+v", gbp.Coverage)
	}
}

func TestComputeOwnTransferMarks(t *testing.T) {
	m, _ := calendar.ParseYearMonth("2026-10")
	facts := Facts{Rows: []Row{
		row(accA, "2026-10-03", "1000.00", "EUR"),
		// Both sides marked: left out on both accounts.
		row(accA, "2026-10-10", "-200.00", "EUR", marked(MarkOwnTransfer)),
		row(accB, "2026-10-10", "200.00", "EUR", marked(MarkOwnTransfer)),
		// A cross-currency transfer: each side left out in its own currency.
		row(accA, "2026-10-12", "-117.00", "EUR", marked(MarkOwnTransfer)),
		row(accC, "2026-10-12", "100.00", "GBP", marked(MarkOwnTransfer)),
		// Marked not an own transfer: counts, and is never offered as a pair.
		row(accA, "2026-10-15", "-300.00", "EUR", marked(MarkNotOwnTransfer)),
		row(accB, "2026-10-15", "300.00", "EUR"),
		// A mark in the comparison span leaves it out of the previous figures.
		row(accA, "2026-09-10", "-50.00", "EUR", marked(MarkOwnTransfer)),
		row(accA, "2026-09-11", "-20.00", "EUR"),
	}, Earliest: map[banking.AccountID]calendar.Date{accA: d("2026-08-01"), accB: d("2026-08-01"), accC: d("2026-08-01")}}
	res, err := Compute(m, d("2026-11-20"), facts, nil)
	if err != nil {
		t.Fatal(err)
	}
	if res.Partial {
		t.Error("October as of November 20 is a completed month")
	}
	eur := lineOf(t, res, "EUR")
	flow(t, "EUR counted", eur.Counted, 3, "1300.00", "300.00")
	flow(t, "EUR own transfers", eur.OwnTransfers, 3, "200.00", "317.00")
	flow(t, "EUR previous", eur.Previous, 1, "0.00", "20.00")
	flow(t, "EUR possible", eur.Possible, 0, "0.00", "0.00")
	if len(eur.Pairs) != 0 {
		t.Errorf("a pair with a not-own-transfer side: %+v", eur.Pairs)
	}
	gbp := lineOf(t, res, "GBP")
	flow(t, "GBP counted", gbp.Counted, 0, "0.00", "0.00")
	flow(t, "GBP own transfers", gbp.OwnTransfers, 1, "100.00", "0.00")
}

func TestComputePossibleTransfersAreSuggestionsOnly(t *testing.T) {
	m, _ := calendar.ParseYearMonth("2026-10")
	out := row(accA, "2026-10-05", "-150.00", "EUR")
	in := row(accB, "2026-10-08", "150.0", "EUR") // 3 days later, same amount at another scale
	facts := Facts{Rows: []Row{
		out, in,
		// 4 days apart: not a pair.
		row(accA, "2026-10-10", "-70.00", "EUR"), row(accB, "2026-10-14", "70.00", "EUR"),
		// Same account: not a pair.
		row(accA, "2026-10-16", "-30.00", "EUR"), row(accA, "2026-10-16", "30.00", "EUR"),
		// Two candidates: ambiguous, so no pair.
		row(accA, "2026-10-20", "-40.00", "EUR"), row(accB, "2026-10-20", "40.00", "EUR"), row(accD, "2026-10-21", "40.00", "EUR"),
		// Other currencies never pair.
		row(accA, "2026-10-22", "-60.00", "EUR"), row(accC, "2026-10-22", "60.00", "GBP"),
		// Pending never pairs.
		row(accA, "2026-10-24", "-80.00", "EUR"), row(accB, "2026-10-24", "80.00", "EUR", status(banking.StatusPending)),
		// A pair across the month's end: only its October side counts as possible.
		row(accA, "2026-10-31", "-25.00", "EUR"), row(accB, "2026-11-02", "25.00", "EUR"),
	}}
	res, err := Compute(m, d("2026-11-20"), facts, nil)
	if err != nil {
		t.Fatal(err)
	}
	eur := lineOf(t, res, "EUR")
	if len(eur.Pairs) != 2 {
		t.Fatalf("pairs = %+v, want two", eur.Pairs)
	}
	p := eur.Pairs[0]
	if p.Out.TransactionID != out.ID || p.In.TransactionID != in.ID || p.Amount.Amount().String() != "150.0" || p.Out.AccountID != accA || p.In.AccountID != accB {
		t.Errorf("pair = %+v", p)
	}
	flow(t, "EUR possible", eur.Possible, 3, "150.00", "175.00")
	// Every one of them still counts.
	flow(t, "EUR counted", eur.Counted, 12, "330.00", "455.00")
	flow(t, "EUR own transfers", eur.OwnTransfers, 0, "0.00", "0.00")
}

func TestComputeCoverageHistory(t *testing.T) {
	m, _ := calendar.ParseYearMonth("2026-11")
	accounts := []Account{
		{ID: accA, Currency: money.MustParseCurrency("EUR")}, // history from August
		{ID: accB, Currency: money.MustParseCurrency("EUR")}, // history from mid October
		{ID: accD, Currency: money.MustParseCurrency("EUR")}, // nothing imported
	}
	facts := Facts{Earliest: map[banking.AccountID]calendar.Date{accA: d("2026-08-04"), accB: d("2026-10-15")}}
	res, err := Compute(m, d("2026-11-10"), facts, accounts)
	if err != nil {
		t.Fatal(err)
	}
	eur := lineOf(t, res, "EUR")
	if eur.Coverage != (Coverage{Accounts: 3, WithoutCounterpartyIDs: 3, HistoryStartsAfterPeriodStart: 1, HistoryStartsAfterCompareStart: 2}) {
		t.Errorf("coverage = %+v", eur.Coverage)
	}
	flow(t, "EUR counted", eur.Counted, 0, "0.00", "0.00")
	if res, err := Compute(m, d("2026-11-10"), Facts{}, nil); err != nil || len(res.Lines) != 0 || res.Lines == nil {
		t.Errorf("nothing at all: %+v %v", res, err)
	}
}
