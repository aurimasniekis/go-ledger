package income

import (
	"fmt"
	"math/rand/v2"
	"slices"
	"strings"
	"testing"

	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
)

// salary is an income with its stored days, changed as the store changes them.
type salary struct {
	t      testing.TB
	i      Income
	stored []Day
	today  calendar.Date
}

func newSalary(t testing.TB, recorded string, s Schedule, start string) *salary {
	on := date(t, recorded)
	x := &salary{t: t, today: on, i: Income{ID: "i", Since: on, Recorded: on, Fields: Fields{Name: "Salary", Amount: eur(t, "1000.00"), Kind: Exact, Schedule: s, Start: date(t, start)}}}
	x.keep(x.i, on)
	return x
}

func (x *salary) put(d ScheduledDay) {
	x.stored = append(x.stored, Day{Scheduled: d.Scheduled, Expected: d.Expected, Amount: x.i.Amount, Kind: Exact, Version: 1, Made: x.today})
}

func (x *salary) keep(i Income, from calendar.Date) {
	for _, d := range Upcoming(i, x.stored, from, shift(x.today, StoreDays)) {
		x.put(d)
	}
}

func (x *salary) on(day string) *salary {
	x.today = date(x.t, day)
	x.keep(x.i, shift(x.i.Since, 1))
	return x
}

func (x *salary) arrived(day, on string) *salary {
	for n, d := range x.stored {
		if d.Scheduled == date(x.t, day) {
			x.stored[n].Arrivals = []Arrival{{State: Confirmed, Origin: Auto, Amount: x.i.Amount, Date: date(x.t, on), Counts: true}}
			return x
		}
	}
	x.t.Fatalf("no day %s in %s", day, x)
	return x
}

func (x *salary) moved(s Schedule) *salary { return x.movedFrom(s, x.i.Start) }

func (x *salary) movedFrom(s Schedule, start calendar.Date) *salary {
	x.keep(x.i, shift(x.i.Since, 1))
	old := x.i
	x.i.Schedule, x.i.Start, x.i.Since = s, start, x.today
	m := MoveDays(old, x.i, x.stored, x.today)
	for _, d := range m.Store {
		x.put(d)
	}
	for _, d := range m.Moved {
		for n := range x.stored {
			if x.stored[n].Scheduled == d.Scheduled {
				x.stored[n].Expected = d.Expected
			}
		}
	}
	x.stored = slices.DeleteFunc(x.stored, func(d Day) bool { _, gone := m.Gone[d.Scheduled]; return gone })
	x.keep(x.i, shift(x.today, 1))
	return x
}

func (x *salary) days(from, to string) []Day {
	out := DaysOf(x.i, x.stored, date(x.t, from), date(x.t, to))
	slices.SortFunc(out, func(a, b Day) int { return a.Expected.Compare(b.Expected) })
	return out
}

// String says what is there from 1 January to 28 February.
func (x *salary) String() string {
	var out []string
	for _, d := range x.days("2027-01-01", "2027-02-28") {
		s := d.Expected.String()[5:]
		switch _, counts := d.CountsOn(x.today); {
		case d.HasArrival():
			s += " arrived"
		case d.Decision != "":
			s += " " + string(d.Decision)
		case !counts:
			s += " late"
		}
		out = append(out, s)
	}
	return strings.Join(out, ", ")
}

func monthly(day int) Schedule { return Schedule{DayOfMonth, 1, day, WeekendSame} }
func weekly(every int) Schedule {
	return Schedule{EveryWeeks, every, 0, WeekendSame}
}

// A changed schedule never expects a salary again that a day already stands
// for, and loses none (ADR-0126 point 3).
func TestMoveDays(t *testing.T) {
	tenth := func() *salary { return newSalary(t, "2026-12-01", monthly(10), "2026-12-01").arrivedInDecember() }
	at := date(t, "2027-01-15")
	for _, tt := range []struct {
		name, want string
		x          *salary
	}{
		{"not here yet, moved on", "01-15, 02-15", tenth().on("2027-01-12").moved(monthly(15))},
		{"moved back again", "01-10, 02-10", tenth().on("2027-01-12").moved(monthly(15)).moved(monthly(10))},
		{"back a day later", "01-10, 02-10", tenth().on("2027-01-12").moved(monthly(15)).on("2027-01-13").moved(monthly(10))},
		{"several moves", "01-20, 02-20", tenth().on("2027-01-12").moved(monthly(15)).moved(monthly(31)).moved(monthly(11)).moved(monthly(20))},
		{"to a day that can still come", "01-11, 02-11", tenth().on("2027-01-12").moved(monthly(11))},
		{"to a day already too late it waits on", "01-10, 02-05", tenth().on("2027-01-12").moved(monthly(5))},
		{"and is moved from there", "01-15, 02-15", tenth().on("2027-01-12").moved(monthly(5)).moved(monthly(15))},
		{"by way of a day too late", "01-05 late, 02-05", tenth().on("2027-01-12").moved(monthly(15)).moved(monthly(5))},
		{"and back", "01-15, 02-15", tenth().on("2027-01-12").moved(monthly(15)).moved(monthly(5)).moved(monthly(15))},
		{"late already", "01-10 late, 01-20, 02-20", tenth().on("2027-01-14").moved(monthly(20))},
		{"far ahead, not stored", "01-28, 02-28", tenth().on("2027-01-02").moved(monthly(28))},

		{"already here", "01-10 arrived, 02-16", tenth().on("2027-01-11").arrived("2027-01-10", "2027-01-10").moved(monthly(16))},
		{"here early", "01-10 arrived, 02-16", tenth().on("2027-01-09").arrived("2027-01-10", "2027-01-08").moved(monthly(16))},
		{"here early, moved twice", "01-10 arrived, 02-12", tenth().on("2027-01-09").arrived("2027-01-10", "2027-01-08").moved(monthly(16)).on("2027-01-11").moved(monthly(12))},
		{"here, to the start of the month", "01-10 arrived, 02-02", tenth().on("2027-01-11").arrived("2027-01-10", "2027-01-10").moved(monthly(2))},

		{"to every 2 weeks", "01-15, 01-29, 02-12, 02-26", tenth().on("2027-01-12").movedFrom(weekly(2), date(t, "2027-01-01"))},
		{"to every 2 weeks from a later day", "01-15, 01-29, 02-12, 02-26", tenth().on("2027-01-12").movedFrom(weekly(2), at)},
		{"to every 2 weeks, once here", "01-10 arrived, 01-29, 02-12, 02-26", tenth().on("2027-01-12").arrived("2027-01-10", "2027-01-11").movedFrom(weekly(2), date(t, "2027-01-01"))},
		{"to every 2 weeks and back", "01-10, 02-10", tenth().on("2027-01-12").movedFrom(weekly(2), date(t, "2027-01-01")).movedFrom(monthly(10), date(t, "2026-12-01"))},
		{"from every week, with some here", "01-01 arrived, 01-08 arrived, 01-28, 02-28",
			newSalary(t, "2027-01-01", weekly(1), "2027-01-01").arrived("2027-01-01", "2027-01-01").on("2027-01-08").arrived("2027-01-08", "2027-01-08").on("2027-01-09").moved(monthly(28))},
		{"and moved again", "01-01 arrived, 01-08 arrived, 01-25, 02-25",
			newSalary(t, "2027-01-01", weekly(1), "2027-01-01").arrived("2027-01-01", "2027-01-01").on("2027-01-08").arrived("2027-01-08", "2027-01-08").on("2027-01-09").moved(monthly(28)).moved(monthly(25))},
		{"from every week, onto a day that is here", "01-01 arrived, 01-08 arrived, 02-10",
			newSalary(t, "2027-01-01", weekly(1), "2027-01-01").arrived("2027-01-01", "2027-01-01").on("2027-01-08").arrived("2027-01-08", "2027-01-08").moved(monthly(10))},
		{"nothing before it was recorded", "02-08", newSalary(t, "2027-01-11", monthly(20), "2027-01-01").moved(monthly(8))},
	} {
		if got := tt.x.String(); got != tt.want {
			t.Errorf("%s:\n got %s\nwant %s", tt.name, got, tt.want)
		}
	}

	// The weekend rule alone moves the day too: 10 January is a Sunday.
	x := tenth().on("2027-01-11").moved(Schedule{DayOfMonth, 1, 10, WeekendAfter})
	if got := x.String(); got != "01-11, 02-10" {
		t.Errorf("the weekend rule: %s", got)
	}
	// What was linked by mistake and is taken off waits again, once.
	x = tenth().on("2027-01-09").arrived("2027-01-10", "2027-01-08").moved(monthly(16))
	x.stored[len(x.stored)-1].Arrivals = nil
	if got := x.String(); got != "01-10, 02-16" {
		t.Errorf("a link taken off: %s", got)
	}
}

func (x *salary) arrivedInDecember() *salary {
	return x.on("2026-12-10").arrived("2026-12-10", "2026-12-10")
}

// However often the day of a monthly salary is moved, each month has it once.
func TestMovesKeepOneSalaryAMonth(t *testing.T) {
	r := rand.New(rand.NewPCG(3, 4))
	for n := range 3000 {
		x := newSalary(t, "2026-12-01", monthly(1+r.IntN(31)), "2026-12-01")
		var did []string
		for range 1 + r.IntN(6) {
			next := shift(x.today, r.IntN(9))
			x.on(next.String())
			for i := range x.stored {
				if d := &x.stored[i]; !d.settled() && r.IntN(3) == 0 && abs(d.Expected.DaysUntil(x.today)) <= WaitDays {
					d.Arrivals = []Arrival{{State: Confirmed, Amount: x.i.Amount, Date: x.today, Counts: true}}
					did = append(did, fmt.Sprintf("%s arrived on %s", d.Scheduled, x.today))
				}
			}
			s := monthly(1 + r.IntN(31))
			s.Weekend = []Weekend{WeekendSame, WeekendBefore, WeekendAfter}[r.IntN(3)]
			x.moved(s)
			did = append(did, fmt.Sprintf("%s: day %d %s", x.today, s.Day, s.Weekend))

			most, have := map[calendar.YearMonth]int{}, map[calendar.YearMonth]int{}
			for _, d := range x.days("2026-12-01", "2027-04-10") {
				have[d.Scheduled.YearMonth()]++
				if _, counts := d.CountsOn(x.today); counts || d.HasArrival() {
					most[d.Scheduled.YearMonth()]++
				}
			}
			for m := date(t, "2026-12-01").YearMonth(); m.Compare(date(t, "2027-03-01").YearMonth()) <= 0; m, _ = m.AddMonths(1) {
				// The first month may have had its day before the income was recorded.
				if most[m] > 1 || have[m] == 0 {
					t.Fatalf("case %d: %s counts %d of %d\n%s", n, m, most[m], have[m], strings.Join(did, "\n"))
				}
			}
		}
	}
}
