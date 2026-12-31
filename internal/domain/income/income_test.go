package income

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
)

func date(t testing.TB, s string) calendar.Date {
	t.Helper()
	d, err := calendar.ParseDate(s)
	if err != nil {
		t.Fatal(err)
	}
	return d
}

func eur(t testing.TB, s string) money.Money {
	t.Helper()
	m, err := money.Parse(s, "EUR")
	if err != nil {
		t.Fatal(err)
	}
	return m
}

// Worked example J of the plan, and the edges of a schedule.
func TestSchedule(t *testing.T) {
	tests := map[string]struct {
		s                    Schedule
		start, end, from, to string
		want                 string
	}{
		"day 31 before":     {Schedule{DayOfMonth, 1, 31, WeekendBefore}, "2027-01-01", "", "2027-01-01", "2027-02-28", "2027-01-31>2027-01-29 2027-02-28>2027-02-26"},
		"day 31 after":      {Schedule{DayOfMonth, 1, 31, WeekendAfter}, "2027-01-01", "", "2027-01-01", "2027-03-05", "2027-01-31>2027-02-01 2027-02-28>2027-03-01"},
		"day 31 same":       {Schedule{DayOfMonth, 1, 31, WeekendSame}, "2027-01-01", "", "2027-01-01", "2027-02-28", "2027-01-31 2027-02-28"},
		"last working day":  {Schedule{LastWorkingDay, 1, 0, WeekendSame}, "2027-01-01", "", "2027-01-01", "2027-02-28", "2027-01-29 2027-02-26"},
		"every 2 weeks":     {Schedule{EveryWeeks, 2, 0, WeekendSame}, "2027-01-08", "", "2027-01-01", "2027-02-28", "2027-01-08 2027-01-22 2027-02-05 2027-02-19"},
		"weeks, years on":   {Schedule{EveryWeeks, 2, 0, WeekendSame}, "2020-01-03", "", "2027-01-01", "2027-01-20", "2027-01-08"},
		"every 3 months":    {Schedule{DayOfMonth, 3, 10, WeekendSame}, "2026-11-01", "", "2027-01-01", "2027-06-30", "2027-02-10 2027-05-10"},
		"not before start":  {Schedule{DayOfMonth, 1, 10, WeekendSame}, "2027-01-11", "", "2027-01-01", "2027-02-28", "2027-02-10"},
		"not after end":     {Schedule{DayOfMonth, 1, 10, WeekendSame}, "2026-01-01", "2027-02-09", "2027-01-01", "2027-12-31", "2027-01-10"},
		"moved into range":  {Schedule{DayOfMonth, 1, 31, WeekendAfter}, "2027-01-01", "", "2027-02-01", "2027-02-10", "2027-01-31>2027-02-01"},
		"moved out of it":   {Schedule{DayOfMonth, 1, 1, WeekendBefore}, "2027-01-01", "", "2027-04-20", "2027-04-30", "2027-05-01>2027-04-30"},
		"a leap year's end": {Schedule{DayOfMonth, 12, 31, WeekendSame}, "2024-02-01", "", "2024-01-01", "2028-12-31", "2024-02-29 2025-02-28 2026-02-28 2027-02-28 2028-02-29"},
	}
	for name, tt := range tests {
		t.Run(name, func(t *testing.T) {
			var end calendar.Date
			if tt.end != "" {
				end = date(t, tt.end)
			}
			var got []string
			for _, d := range tt.s.Days(date(t, tt.start), end, date(t, tt.from), date(t, tt.to)) {
				s := d.Scheduled.String()
				if d.Expected != d.Scheduled {
					s += ">" + d.Expected.String()
				}
				got = append(got, s)
			}
			if g := strings.Join(got, " "); g != tt.want {
				t.Errorf("got %s, want %s", g, tt.want)
			}
		})
	}
}

func TestValidate(t *testing.T) {
	good := Fields{Name: "Salary", Amount: eur(t, "1.00"), Kind: Exact, Schedule: Schedule{DayOfMonth, 1, 15, WeekendBefore}, Start: date(t, "2027-01-01")}
	if errs := good.Validate(); len(errs) != 0 {
		t.Fatalf("%v", errs)
	}
	for field, change := range map[string]func(f *Fields){
		"name":             func(f *Fields) { f.Name = " " },
		"amount":           func(f *Fields) { f.Amount = eur(t, "0.00") },
		"amount_kind":      func(f *Fields) { f.Kind = "" },
		"account_id":       func(f *Fields) { f.AccountID = "x" },
		"start_date":       func(f *Fields) { f.Start = calendar.Date{} },
		"end_date":         func(f *Fields) { f.End = date(t, "2026-12-31") },
		"notes":            func(f *Fields) { f.Notes = strings.Repeat("x", MaxNotes+1) },
		"payer_key":        func(f *Fields) { f.PayerKey = strings.Repeat("x", MaxKey+1) },
		"schedule.kind":    func(f *Fields) { f.Schedule.Kind, f.Schedule.Day = "daily", 0 },
		"schedule.every":   func(f *Fields) { f.Schedule.Every = 13 },
		"schedule.day":     func(f *Fields) { f.Schedule.Day = 0 },
		"schedule.weekend": func(f *Fields) { f.Schedule.Weekend = "" },
	} {
		f := good
		change(&f)
		if errs := f.Validate(); len(errs) != 1 || errs[0].Field != field {
			t.Errorf("%s: %v", field, errs)
		}
	}
	weeks := good
	weeks.Schedule = Schedule{EveryWeeks, 52, 0, WeekendSame}
	if errs := weeks.Validate(); len(errs) != 0 {
		t.Errorf("52 weeks: %v", errs)
	}
}

const (
	account = banking.AccountID("01JZEX00000000000000000001")
	acme    = "acme"
	beta    = "beta"
)

// matching is a small world for [Match].
type matching struct {
	t    *testing.T
	days []Day
	txns []Transaction
}

func (m *matching) day(id, on, amount string, k AmountKind, payer string) *matching {
	m.days = append(m.days, Day{IncomeID: id, Name: id, AccountID: account, PayerKey: payer, Scheduled: date(m.t, on), Expected: date(m.t, on), Amount: eur(m.t, amount), Kind: k})
	return m
}

func (m *matching) tx(id, on, amount string, keys ...string) *matching {
	m.txns = append(m.txns, Transaction{ID: banking.TransactionID(id), AccountID: account, Amount: eur(m.t, amount), Date: date(m.t, on), Keys: keys})
	return m
}

// record is what the person said about a day and a transaction.
func (m *matching) record(day int, id string, s LinkState) *matching {
	a := Arrival{TransactionID: banking.TransactionID(id), State: s, Origin: User}
	for _, t := range m.txns {
		if string(t.ID) == id {
			a.Amount, a.Date, a.Counts = t.Amount, t.Date, s == Confirmed
		}
	}
	m.days[day].Arrivals = append(m.days[day].Arrivals, a)
	return m
}

// result writes for each day what is linked, what is asked, and what remains.
func (m *matching) result() string {
	days, _ := Match(m.days, m.txns)
	var out []string
	for _, d := range days {
		s := d.IncomeID + ":"
		for _, a := range d.Arrivals {
			switch {
			case a.State == Rejected:
				s += " no-" + string(a.TransactionID)
			case !a.Counts:
				s += " gone-" + string(a.TransactionID)
			case a.Origin == Auto:
				s += " auto-" + string(a.TransactionID)
			default:
				s += " " + string(a.TransactionID)
			}
		}
		for _, q := range d.Questions {
			s += " ?" + string(q.ID)
		}
		out = append(out, s+" rest "+d.Remaining().Amount().String())
	}
	return strings.Join(out, "; ")
}

// TestMatching is the table "Matching an income" of the plan, with the edges
// of ADR-0126 points 4 to 7, and each undo.
func TestMatching(t *testing.T) {
	tests := []struct {
		name string
		do   func(m *matching)
		want string
	}{
		{"usual amount, day, account, payer", func(m *matching) {
			m.day("A", "2027-01-15", "1100.00", Exact, acme).tx("t", "2027-01-15", "1100.00", acme)
		}, "A: auto-t rest 0.00"},
		{"refusing it undoes it", func(m *matching) {
			m.day("A", "2027-01-15", "1100.00", Exact, acme).tx("t", "2027-01-15", "1100.00", acme).record(0, "t", Rejected)
		}, "A: no-t rest 1100.00"},
		{"exact without a known payer", func(m *matching) { m.day("A", "2027-01-15", "1100.00", Exact, "").tx("t", "2027-01-18", "1100.0") }, "A: auto-t rest 0.00"},
		{"exact from somebody else", func(m *matching) {
			m.day("A", "2027-01-15", "1100.00", Exact, acme).tx("t", "2027-01-15", "1100.00", beta)
		}, "A: ?t rest 1100.00"},
		{"four days away", func(m *matching) {
			m.day("A", "2027-01-15", "1100.00", Exact, acme).tx("t", "2027-01-19", "1100.00", acme)
		}, "A: ?t rest 1100.00"},
		{"eight days away", func(m *matching) {
			m.day("A", "2027-01-15", "1100.00", Exact, acme).tx("t", "2027-01-23", "1100.00", acme)
		}, "A: rest 1100.00"},

		{"first about salary without a payer is asked", func(m *matching) {
			m.day("B", "2027-01-29", "1400.00", About, "").tx("t", "2027-01-29", "1400.00", acme)
		}, "B: ?t rest 1400.00"},
		{"the answer links it", func(m *matching) {
			m.day("B", "2027-01-29", "1400.00", About, "").tx("t", "2027-01-29", "1400.00", acme).record(0, "t", Confirmed)
		}, "B: t rest 0.00"},
		{"with the payer it is linked alone", func(m *matching) {
			m.day("B", "2027-01-29", "1400.00", About, acme).tx("t", "2027-01-27", "1260.00", acme)
		}, "B: auto-t rest 0.00"},
		{"just over 10 % is asked", func(m *matching) {
			m.day("B", "2027-01-29", "1400.00", About, acme).tx("t", "2027-01-29", "1259.99", acme)
		}, "B: ?t rest 1400.00"},

		{"two parts are both asked", func(m *matching) {
			m.day("A", "2027-01-29", "2000.00", Exact, acme).tx("t1", "2027-01-28", "1200.00", acme).tx("t2", "2027-01-29", "800.00", acme)
		}, "A: ?t1 ?t2 rest 2000.00"},
		{"one part linked, the other still asked", func(m *matching) {
			m.day("A", "2027-01-29", "2000.00", Exact, acme).tx("t1", "2027-01-28", "1200.00", acme).tx("t2", "2027-01-29", "800.00", acme).record(0, "t1", Confirmed)
		}, "A: t1 ?t2 rest 800.00"},
		{"both linked add up", func(m *matching) {
			m.day("A", "2027-01-29", "2000.00", Exact, acme).tx("t1", "2027-01-28", "1200.00", acme).tx("t2", "2027-01-29", "800.00", acme).record(0, "t1", Confirmed).record(0, "t2", Confirmed)
		}, "A: t1 t2 rest 0.00"},
		{"a part taken back is asked again", func(m *matching) {
			m.day("A", "2027-01-29", "2000.00", Exact, acme).tx("t1", "2027-01-28", "1200.00", acme)
		}, "A: ?t1 rest 2000.00"},

		{"two payers tell two salaries apart", func(m *matching) {
			m.day("A", "2027-01-28", "1000.00", Exact, acme).day("B", "2027-01-29", "1000.00", Exact, beta).tx("t1", "2027-01-28", "1000.00", acme)
		}, "A: ?t1 rest 1000.00; B: ?t1 rest 1000.00"},
		{"far apart in amount the payer decides", func(m *matching) {
			m.day("A", "2027-01-28", "1000.00", Exact, acme).day("B", "2027-01-29", "3000.00", Exact, beta).tx("t1", "2027-01-28", "1000.00", acme).tx("t2", "2027-01-29", "3000.00", beta)
		}, "A: auto-t1 rest 0.00; B: auto-t2 rest 0.00"},
		{"equal amounts on near days are asked", func(m *matching) {
			m.day("A", "2027-01-28", "1000.00", Exact, "").day("B", "2027-01-29", "1000.00", Exact, "").tx("t1", "2027-01-28", "1000.00", acme).tx("t2", "2027-01-29", "1000.00", beta)
		}, "A: ?t1 ?t2 rest 1000.00; B: ?t1 ?t2 rest 1000.00"},
		{"one answer leaves one sure pair", func(m *matching) {
			m.day("A", "2027-01-28", "1000.00", Exact, "").day("B", "2027-01-29", "1000.00", Exact, "").tx("t1", "2027-01-28", "1000.00", acme).tx("t2", "2027-01-29", "1000.00", beta).record(0, "t1", Confirmed)
		}, "A: t1 rest 0.00; B: auto-t2 rest 0.00"},

		{"one payer, told apart by the day", func(m *matching) {
			m.day("A", "2027-01-15", "1000.00", Exact, acme).day("B", "2027-01-29", "1000.00", Exact, acme).tx("t1", "2027-01-15", "1000.00", acme).tx("t2", "2027-01-29", "1000.00", acme)
		}, "A: auto-t1 rest 0.00; B: auto-t2 rest 0.00"},
		{"one that fits both days is asked", func(m *matching) {
			m.day("A", "2027-01-15", "1000.00", Exact, acme).day("B", "2027-01-20", "1000.00", Exact, acme).tx("t", "2027-01-17", "1000.00", acme)
		}, "A: ?t rest 1000.00; B: ?t rest 1000.00"},

		{"a bonus inside an about salary, up to 10 %", func(m *matching) {
			m.day("B", "2027-01-29", "1400.00", About, acme).tx("t", "2027-01-29", "1540.00", acme)
		}, "B: auto-t rest 0.00"},
		{"above 10 % is asked", func(m *matching) {
			m.day("B", "2027-01-29", "1400.00", About, acme).tx("t", "2027-01-29", "1900.00", acme)
		}, "B: ?t rest 1400.00"},
		{"exact, any difference is asked", func(m *matching) {
			m.day("A", "2027-01-29", "1400.00", Exact, acme).tx("t", "2027-01-29", "1400.01", acme)
		}, "A: ?t rest 1400.00"},
		{"linked, the day has the real amount", func(m *matching) {
			m.day("A", "2027-01-29", "1400.00", Exact, acme).tx("t", "2027-01-29", "1900.00", acme).record(0, "t", Confirmed)
		}, "A: t rest 0.00"},
		{"a bonus of its own is left alone", func(m *matching) {
			m.day("A", "2027-01-29", "1400.00", Exact, acme).tx("t", "2027-01-29", "1400.00", acme).tx("bonus", "2027-01-30", "300.00", acme).record(0, "t", Confirmed)
		}, "A: t rest 0.00"},

		{"withdrawn by the bank, the day waits again", func(m *matching) {
			m.day("A", "2027-01-15", "1100.00", Exact, acme).tx("t2", "2027-01-16", "1100.00", acme)
			m.days[0].Arrivals = []Arrival{{TransactionID: "t1", State: Confirmed, Origin: Auto, Amount: eur(m.t, "1100.00")}}
		}, "A: gone-t1 auto-t2 rest 0.00"},

		{"a closed day gets nothing", func(m *matching) {
			m.day("A", "2027-01-15", "1100.00", Exact, acme).tx("t", "2027-01-15", "1100.00", acme)
			m.days[0].Decision = Skipped
		}, "A: rest 0.00"},
		{"another account", func(m *matching) {
			m.day("A", "2027-01-15", "1100.00", Exact, acme).tx("t", "2027-01-15", "1100.00", acme)
			m.txns[0].AccountID = "savings"
		}, "A: rest 1100.00"},
		{"another currency", func(m *matching) {
			m.day("A", "2027-01-15", "1100.00", Exact, acme).tx("t", "2027-01-15", "1100.00", acme)
			m.txns[0].Amount, _ = money.Parse("1100.00", "USD")
		}, "A: rest 1100.00"},
		{"maybe an own transfer", func(m *matching) {
			m.day("A", "2027-01-15", "1100.00", Exact, acme).tx("t", "2027-01-15", "1100.00", acme)
			m.txns[0].Doubt = true
		}, "A: ?t rest 1100.00"},
		{"pending", func(m *matching) {
			m.day("A", "2027-01-15", "1100.00", Exact, acme).tx("t", "2027-01-15", "1100.00", acme)
			m.txns[0].Pending = true
		}, "A: ?t rest 1100.00"},
		{"less than a tenth of the amount", func(m *matching) {
			m.day("A", "2027-01-15", "1100.00", Exact, acme).tx("t", "2027-01-15", "109.99", acme)
		}, "A: rest 1100.00"},
		{"a stranger's quarter less", func(m *matching) {
			m.day("A", "2027-01-15", "1100.00", Exact, "").tx("t", "2027-01-15", "825.00", beta).tx("u", "2027-01-15", "824.99", beta)
		}, "A: ?t rest 1100.00"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			m := &matching{t: t}
			tt.do(m)
			if got := m.result(); got != tt.want {
				t.Errorf("\n got %s\nwant %s", got, tt.want)
			}
		})
	}
}

// A transaction is never two days' income, whatever is recorded.
func TestNeverCountedTwice(t *testing.T) {
	m := &matching{t: t}
	m.day("A", "2027-01-15", "1000.00", Exact, acme).day("B", "2027-01-16", "1000.00", Exact, acme).tx("t", "2027-01-15", "1000.00", acme).record(0, "t", Confirmed)
	if got := m.result(); got != "A: t rest 0.00; B: rest 1000.00" {
		t.Error(got)
	}
}

func TestStates(t *testing.T) {
	d := Day{Scheduled: date(t, "2027-01-12"), Expected: date(t, "2027-01-12"), Amount: eur(t, "2000.00"), Kind: Exact}
	for _, tt := range []struct {
		today, checked string
		want           State
		on             string
	}{
		{"2027-01-10", "2027-01-10", StateExpected, "2027-01-12"},
		{"2027-01-12", "2027-01-12", StateExpected, "2027-01-12"},
		{"2027-01-13", "2027-01-13", StateExpected, "2027-01-15"},
		{"2027-01-15", "2027-01-15", StateExpected, "2027-01-15"},
		{"2027-01-16", "2027-01-16", StateLate, ""},
		{"2027-01-16", "2027-01-15", StateNotChecked, ""},
	} {
		on, ok := d.CountsOn(date(t, tt.today))
		if got := d.StateOn(date(t, tt.today), date(t, tt.checked)); got != tt.want || ok != (tt.on != "") || ok && on != date(t, tt.on) {
			t.Errorf("%s: %s on %s", tt.today, got, on)
		}
	}
	if d.StateOn(date(t, "2027-01-20"), calendar.Date{}) != StateNotChecked {
		t.Error("an account never read says nothing about late")
	}
}

// An edit never rewrites the past: days come from the schedule only after the
// last change.
func TestDaysOf(t *testing.T) {
	i := Income{ID: "i", Fields: Fields{Name: "Salary", Amount: eur(t, "1200.00"), Kind: Exact, Schedule: Schedule{DayOfMonth, 1, 20, WeekendSame}, Start: date(t, "2026-01-01")}, Since: date(t, "2027-01-11")}
	stored := []Day{{Scheduled: date(t, "2026-12-15"), Expected: date(t, "2026-12-15"), Amount: eur(t, "1100.00"), Version: 1}}
	show := func(ds []Day) string {
		var out []string
		for _, d := range ds {
			out = append(out, fmt.Sprintf("%s %s", d.Scheduled, d.Amount.Amount()))
		}
		return strings.Join(out, ", ")
	}
	if got := show(DaysOf(i, stored, date(t, "2026-10-01"), date(t, "2027-02-28"))); got != "2026-12-15 1100.00, 2027-01-20 1200.00, 2027-02-20 1200.00" {
		t.Error(got)
	}
	i.End = date(t, "2026-12-01")
	if got := show(DaysOf(i, stored, date(t, "2026-10-01"), date(t, "2027-02-28"))); got != "" {
		t.Errorf("after the end: %s", got)
	}
	stored[0].Decision = Skipped
	if got := show(DaysOf(i, stored, date(t, "2026-10-01"), date(t, "2027-02-28"))); got != "2026-12-15 1100.00" {
		t.Errorf("a decided day stays: %s", got)
	}
}

func series(t *testing.T, payer string, pays ...string) []Transaction {
	var out []Transaction
	for n, p := range pays {
		f := strings.Fields(p)
		out = append(out, Transaction{ID: banking.TransactionID(fmt.Sprint(payer, n)), AccountID: account, Date: date(t, f[0]), Amount: eur(t, f[1]), Keys: []string{payer}, Name: payer})
	}
	return out
}

func TestOffers(t *testing.T) {
	today := date(t, "2027-01-11")
	show := func(txns []Transaction) string {
		var out []string
		found, err := Find(t.Context(), txns, today)
		if err != nil {
			t.Fatal(err)
		}
		for _, o := range found {
			s := o.Draft.Schedule
			out = append(out, fmt.Sprintf("%s %s %d %d %s %s %s x%d next %s", o.PayerName, s.Kind, s.Every, s.Day, s.Weekend, o.Draft.Amount.Amount(), o.Draft.Kind, len(o.Payments), o.Next.Expected))
			if !ValidKey(o.Key) || len(o.Draft.Validate()) != 0 {
				t.Errorf("%s: %v", o.Key, o.Draft.Validate())
			}
		}
		return strings.Join(out, "; ")
	}
	tests := []struct {
		name, want string
		txns       []Transaction
	}{
		{"last working day", "acme last_working_day 1 0 same 1400.00 about x4 next 2027-01-29", series(t, acme, "2026-09-30 1400.00", "2026-10-30 1400.00", "2026-11-30 1403.20", "2026-12-31 1380.00")},
		{"a day, the Friday before", "acme day_of_month 1 15 before 1100.00 exact x5 next 2027-01-15", series(t, acme, "2026-08-14 1100.00", "2026-09-15 1100.00", "2026-10-15 1100.00", "2026-11-13 1100.00", "2026-12-15 1100.00")},
		{"every two weeks", "acme every_weeks 2 0 same 700.00 exact x6 next 2027-01-15", series(t, acme, "2026-10-23 700.00", "2026-11-06 700.00", "2026-11-20 700.00", "2026-12-04 700.00", "2026-12-18 700.00", "2027-01-01 700.00")},
		{"twice a month gives two", "acme day_of_month 1 15 before 1000.00 exact x4 next 2027-01-15; acme last_working_day 1 0 same 1000.00 exact x4 next 2027-01-29",
			series(t, acme, "2026-09-15 1000.00", "2026-09-30 1000.00", "2026-10-15 1000.00", "2026-10-30 1000.00", "2026-11-13 1000.00", "2026-11-30 1000.00", "2026-12-15 1000.00", "2026-12-31 1000.00")},
		{"two are too few", "", series(t, acme, "2026-11-30 1400.00", "2026-12-31 1400.00")},
		{"the last one missed", "", series(t, acme, "2026-08-31 1400.00", "2026-09-30 1400.00", "2026-10-30 1400.00")},
		{"amounts too far apart", "", series(t, acme, "2026-10-30 1000.00", "2026-11-30 1400.00", "2026-12-31 700.00")},
		{"no rhythm", "", series(t, acme, "2026-10-03 100.00", "2026-11-19 100.00", "2026-12-01 100.00", "2027-01-10 100.00")},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := show(tt.txns); got != tt.want {
				t.Errorf("\n got %s\nwant %s", got, tt.want)
			}
		})
	}
	// Another account and another payer are other series.
	mixed := series(t, acme, "2026-10-30 1400.00", "2026-11-30 1400.00", "2026-12-31 1400.00")
	mixed[1].AccountID = "savings"
	if got := show(mixed); got != "" {
		t.Error(got)
	}
	a, b := "00112233445566778899aabb-m1-31", "00112233445566778899aabb-m1-2"
	if !SameSeries(a, b) || SameSeries(a, "00112233445566778899aabb-m1-15") || SameSeries(a, "00112233445566778899aabb-w1-2") || ValidKey("x") {
		t.Error("the same series of two keys")
	}
}

// The search is bounded and stops with its caller: these took from half a
// minute to minutes.
func TestOffersAreFoundInTime(t *testing.T) {
	today := date(t, "2027-01-11")
	every := func(days, n int) []Transaction {
		var out []string
		for i := range n {
			// No two amounts are the same.
			out = append(out, fmt.Sprintf("%s %d.%02d", shift(today, -days*(n-1-i)), 20+i%5, (i*37)%100))
		}
		return series(t, acme, out...)
	}
	for name, txns := range map[string][]Transaction{"150 weekly": every(7, 150), "350 small ones": every(3, 350), "400 daily": every(1, 400)} {
		began := time.Now()
		found, err := Find(t.Context(), txns, today)
		if took := time.Since(began); err != nil || took > 10*time.Second || len(found) == 0 || len(found) > maxOffers {
			t.Errorf("%s: %d offers in %s, %v", name, len(found), took, err)
		} else {
			t.Logf("%s: %d offers in %s", name, len(found), took)
		}
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := Find(ctx, every(7, 150), today); !errors.Is(err, context.Canceled) {
		t.Errorf("after the caller left: %v", err)
	}
}
