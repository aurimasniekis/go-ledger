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

func TestWeeksTileTheSpanFromMonday(t *testing.T) {
	cases := []struct {
		from, to string
		want     []string // from..to of each week
	}{
		// 2026-11-01 is a Sunday: a one-day first week, then Mondays.
		{"2026-11-01", "2026-11-30", []string{"2026-11-01..2026-11-01", "2026-11-02..2026-11-08", "2026-11-09..2026-11-15", "2026-11-16..2026-11-22", "2026-11-23..2026-11-29", "2026-11-30..2026-11-30"}},
		// A month starting on a Monday and ending on a Sunday: whole weeks.
		{"2026-06-01", "2026-06-28", []string{"2026-06-01..2026-06-07", "2026-06-08..2026-06-14", "2026-06-15..2026-06-21", "2026-06-22..2026-06-28"}},
		// A month so far, cut mid week; and a single day.
		{"2026-10-01", "2026-10-05", []string{"2026-10-01..2026-10-04", "2026-10-05..2026-10-05"}},
		{"2026-11-01", "2026-11-01", []string{"2026-11-01..2026-11-01"}},
		// A leap February across the year's weeks.
		{"2028-02-01", "2028-02-29", []string{"2028-02-01..2028-02-06", "2028-02-07..2028-02-13", "2028-02-14..2028-02-20", "2028-02-21..2028-02-27", "2028-02-28..2028-02-29"}},
	}
	for _, c := range cases {
		ws, err := Weeks(Span{d(c.from), d(c.to)})
		if err != nil {
			t.Fatal(err)
		}
		var got []string
		for _, w := range ws {
			got = append(got, w.From.String()+".."+w.To.String())
		}
		if len(got) != len(c.want) {
			t.Errorf("%s..%s: %v, want %v", c.from, c.to, got, c.want)
			continue
		}
		for i := range got {
			if got[i] != c.want[i] {
				t.Errorf("%s..%s week %d: %s, want %s", c.from, c.to, i, got[i], c.want[i])
			}
		}
	}
}

// sumWeeks adds the weeks of a line per currency: in, out and count.
func sumWeeks(t *testing.T, ws []Week, cur string) Flow {
	t.Helper()
	c := money.MustParseCurrency(cur)
	total := zeroFlow(c)
	for _, w := range ws {
		var err error
		if total.In, err = total.In.Add(w.In); err != nil {
			t.Fatal(err)
		}
		if total.Out, err = total.Out.Add(w.Out); err != nil {
			t.Fatal(err)
		}
		total.Count += w.Count
	}
	return total
}

func TestWeeklySeriesSumToTheTotals(t *testing.T) {
	m, _ := calendar.ParseYearMonth("2026-11")
	facts := Facts{Rows: []Row{
		// Edges of the month so far (as of Sunday the 22nd): the 1st is a Sunday.
		row(accA, "2026-11-01", "100.00", "EUR"),
		row(accA, "2026-11-02", "-10.10", "EUR"),
		row(accA, "2026-11-08", "-0.20", "EUR"),
		row(accA, "2026-11-22", "-5.00", "EUR"),
		// After as_of, before the month, pending, superseded: no week counts them.
		row(accA, "2026-11-23", "-999.00", "EUR"),
		row(accA, "2026-10-31", "-888.00", "EUR"),
		row(accA, "2026-11-10", "-7.00", "EUR", status(banking.StatusPending)),
		row(accA, "2026-11-10", "-8.00", "EUR", superseded),
		row(accA, "2026-11-11", "-9.00", "EUR", gone),
		// Marked own transfers are left out of the weeks, as of the totals.
		row(accA, "2026-11-12", "-200.00", "EUR", marked(MarkOwnTransfer)),
		row(accB, "2026-11-12", "200.00", "EUR", marked(MarkOwnTransfer)),
		// A possible pair still counts, in both.
		row(accA, "2026-11-16", "-50.00", "EUR"),
		row(accB, "2026-11-17", "50.00", "EUR"),
		// Another currency has its own weeks.
		row(accC, "2026-11-04", "-12.5", "GBP"),
		row(accC, "2026-11-20", "3.25", "GBP"),
		// The comparison span: October 1 through 22 (the 1st is a Thursday).
		row(accA, "2026-10-01", "2400.00", "EUR"),
		row(accA, "2026-10-04", "-1.00", "EUR"),
		row(accA, "2026-10-05", "-2.00", "EUR"),
		row(accA, "2026-10-22", "-3.00", "EUR"),
		row(accA, "2026-10-23", "-777.00", "EUR"),
		row(accA, "2026-10-10", "-300.00", "EUR", marked(MarkOwnTransfer)),
	}}
	res, err := Compute(m, d("2026-11-22"), facts, nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, cur := range []string{"EUR", "GBP"} {
		l := lineOf(t, res, cur)
		for _, c := range []struct {
			what  string
			weeks []Week
			total Flow
			span  Span
		}{{"period", l.Weeks, l.Counted, res.Period}, {"compare", l.PreviousWeeks, l.Previous, res.Compare}} {
			got := sumWeeks(t, c.weeks, cur)
			flow(t, cur+" "+c.what+" weeks", got, c.total.Count, c.total.In.Amount().String(), c.total.Out.Amount().String())
			if len(c.weeks) == 0 || c.weeks[0].From != c.span.From || c.weeks[len(c.weeks)-1].To != c.span.To {
				t.Errorf("%s %s weeks do not cover %v: %+v", cur, c.what, c.span, c.weeks)
			}
		}
	}
	eur := lineOf(t, res, "EUR")
	// Weeks: Nov 1 (Sun), 2-8, 9-15, 16-22.
	if len(eur.Weeks) != 4 {
		t.Fatalf("EUR weeks: %+v", eur.Weeks)
	}
	flow(t, "week 1", eur.Weeks[0].Flow, 1, "100.00", "0.00")
	flow(t, "week 2", eur.Weeks[1].Flow, 2, "0.00", "10.30")
	flow(t, "week 3 (own transfer, pending, superseded and gone left out)", eur.Weeks[2].Flow, 0, "0.00", "0.00")
	flow(t, "week 4 (the possible pair counts)", eur.Weeks[3].Flow, 3, "50.00", "55.00")
	// October 1-22 begins on a Thursday: 1-4, 5-11, 12-18, 19-22.
	if len(eur.PreviousWeeks) != 4 {
		t.Fatalf("EUR previous weeks: %+v", eur.PreviousWeeks)
	}
	flow(t, "prev week 1", eur.PreviousWeeks[0].Flow, 2, "2400.00", "1.00")
	flow(t, "prev week 2", eur.PreviousWeeks[1].Flow, 1, "0.00", "2.00")
	flow(t, "prev week 3 (own transfer left out)", eur.PreviousWeeks[2].Flow, 0, "0.00", "0.00")
	flow(t, "prev week 4", eur.PreviousWeeks[3].Flow, 1, "0.00", "3.00")
	gbp := lineOf(t, res, "GBP")
	flow(t, "GBP week 1", gbp.Weeks[0].Flow, 0, "0.00", "0.00")
	flow(t, "GBP week 2", gbp.Weeks[1].Flow, 1, "0.00", "12.50")
}

func TestWeeklySeriesCompletedMonthsAndYearEnd(t *testing.T) {
	// A completed month compares whole months; January compares December.
	m, _ := calendar.ParseYearMonth("2026-01")
	facts := Facts{Rows: []Row{
		row(accA, "2025-12-31", "-4.00", "EUR"), // Wednesday: last day of the comparison
		row(accA, "2026-01-01", "10.00", "EUR"), // Thursday
		row(accA, "2026-01-31", "-1.50", "EUR"), // Saturday: last day of the month
		row(accA, "2026-02-01", "-99.00", "EUR"),
	}}
	res, err := Compute(m, d("2026-03-15"), facts, nil)
	if err != nil {
		t.Fatal(err)
	}
	eur := lineOf(t, res, "EUR")
	got := sumWeeks(t, eur.Weeks, "EUR")
	flow(t, "January weeks", got, eur.Counted.Count, eur.Counted.In.Amount().String(), eur.Counted.Out.Amount().String())
	flow(t, "January weeks value", got, 2, "10.00", "1.50")
	prev := sumWeeks(t, eur.PreviousWeeks, "EUR")
	flow(t, "December weeks", prev, 1, "0.00", "4.00")
	last := eur.Weeks[len(eur.Weeks)-1]
	if last.To != d("2026-01-31") || last.From != d("2026-01-26") {
		t.Errorf("last week = %v", last.Span)
	}
}
