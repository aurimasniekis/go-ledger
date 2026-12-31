package income

import (
	"cmp"
	"slices"
	"strings"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
)

// Planned is what a day of a salary paid in parts was planned with. An invalid
// amount means what the salary says now.
type Planned struct {
	// Part is the amount of the part.
	Part money.Money
	// Whole is the salary, and At when it was given these terms.
	Whole money.Money
	At    time.Time
}

type dayKey struct {
	income    string
	scheduled calendar.Date
}

// AllDays returns the days of all incomes expected from from through to, as
// they are on today: [DaysOf] each, and for a salary paid in parts with what the
// month still lacks (ADR-0126 point 10). A day that is left with nothing is not
// expected. stored holds the stored days by income.
func AllDays(incomes []Income, stored map[string][]Day, from, to, today calendar.Date) []Day {
	salaries := map[string][]Income{}
	for _, i := range incomes {
		if i.Split != nil {
			salaries[i.Split.SplitID] = append(salaries[i.Split.SplitID], i)
		}
	}
	amounts := map[dayKey]money.Money{}
	for _, parts := range salaries {
		fit(parts, stored, from, to, today, amounts)
	}
	var out []Day
	for _, i := range incomes {
		for _, d := range DaysOf(i, stored[i.ID], from, to) {
			if m, ok := amounts[dayKey{i.ID, d.Scheduled}]; ok {
				if m.Sign() <= 0 {
					continue
				}
				d.Amount = m
			}
			out = append(out, d)
		}
	}
	return out
}

// fit works out what the open days of one salary are expected with on today, for
// the months the range touches. parts are its present and former parts.
//
// No money is expected again that another day of the month stands for. A day is
// expected with its part, but at most with the whole it was planned with less
// what the days before it stand for: those with earlier terms, then the days
// that arrived or were answered, then the earlier days. A day stands for what it
// was expected with, whatever arrived; a late one stands for nothing. So a day
// that was there before a change is not lowered by it, and what a late day no
// longer stands for is expected of the others again, whenever the salary was
// saved. Amounts in two currencies are not compared.
func fit(parts []Income, stored map[string][]Day, from, to, today calendar.Date, out map[dayKey]money.Money) {
	// The weekend rule moves a day by at most two.
	first, last := shift(from, -2).YearMonth(), shift(to, 2).YearMonth()
	whole, given := terms(parts)
	months := map[calendar.YearMonth][]Day{}
	for _, i := range parts {
		for _, d := range DaysOf(i, stored[i.ID], shift(first.First(), -2), shift(last.Last(), 2)) {
			m := d.Scheduled.YearMonth()
			if m.Compare(first) < 0 || m.Compare(last) > 0 {
				continue
			}
			if !d.Planned.Part.IsValid() {
				d.Planned.Part = d.Amount
			}
			if !d.Planned.Whole.IsValid() {
				d.Planned.Whole, d.Planned.At = whole, given
			}
			months[m] = append(months[m], d)
		}
	}
	for _, days := range months {
		slices.SortFunc(days, func(a, b Day) int {
			return cmp.Or(a.Planned.At.Compare(b.Planned.At), -compareBool(a.settled(), b.settled()), a.Expected.Compare(b.Expected),
				cmp.Compare(a.Split.Part, b.Split.Part), strings.Compare(a.IncomeID, b.IncomeID))
		})
		for n, d := range days {
			if d.settled() {
				continue
			}
			left := d.Planned.Whole
			for _, o := range days[:n] {
				if o.Amount.Currency() == left.Currency() && (o.settled() || o.waits(today)) {
					// One currency: Sub cannot fail.
					left, _ = left.Sub(o.Amount)
				}
			}
			d.Amount = d.Planned.Part
			if d.Amount.Currency() == left.Currency() {
				if over, _ := d.Amount.Sub(left); over.Sign() > 0 {
					d.Amount = left
				}
			}
			if d.Amount.Sign() < 0 {
				d.Amount, _ = left.Sub(left)
			}
			days[n] = d
			out[dayKey{d.IncomeID, d.Scheduled}] = d.Amount
		}
	}
}

// terms are the whole of a salary and when it was given its present terms.
func terms(parts []Income) (whole money.Money, given time.Time) {
	for _, i := range parts {
		if i.Split.Part == 0 {
			continue
		}
		if !whole.IsValid() {
			whole = i.Amount
		} else {
			// The parts have one currency: Add cannot fail.
			whole, _ = whole.Add(i.Amount)
		}
		if i.UpdatedAt.After(given) {
			given = i.UpdatedAt
		}
	}
	return whole, given
}

func compareBool(a, b bool) int {
	switch {
	case a == b:
		return 0
	case a:
		return 1
	}
	return -1
}

// Replan is what a change of a salary does to one stored day.
type Replan struct {
	IncomeID  string
	Scheduled calendar.Date
	// Anew says the day follows the new terms; else it keeps Planned, the ones it
	// had.
	Anew    bool
	Planned Planned
}

// Replanned works out which days follow the new terms after a change on today:
// the open ones still to come, those the change itself placed, also on today or
// in the days of waiting, and those in their days of waiting that were left with
// nothing before, so that sending the parts of before brings them back. All
// others were there before and keep their terms.
func Replanned(before []Income, had map[string][]Day, after map[string][]Day, today calendar.Date) []Replan {
	whole, given := terms(before)
	was := map[dayKey]Day{}
	for id, days := range had {
		for _, d := range days {
			was[dayKey{id, d.Scheduled}] = d
		}
	}
	nothing := Nothing(before, had, today)
	var out []Replan
	for id, days := range after {
		for _, d := range days {
			old, there := was[dayKey{id, d.Scheduled}]
			r := Replan{IncomeID: id, Scheduled: d.Scheduled, Planned: d.Planned}
			switch {
			case !d.settled() && (!there || old.Expected != d.Expected || d.Expected.After(today) || d.waits(today) && nothing(id, d.Scheduled)):
				r.Anew = true
			case d.Planned.Whole.IsValid():
				continue
			default:
				if !r.Planned.Part.IsValid() {
					r.Planned.Part = d.Amount
				}
				r.Planned.Whole, r.Planned.At = whole, given
			}
			out = append(out, r)
		}
	}
	return out
}

// Nothing tells which open stored days of a salary are left with nothing.
func Nothing(parts []Income, stored map[string][]Day, today calendar.Date) func(id string, scheduled calendar.Date) bool {
	empty := map[dayKey]bool{}
	for _, days := range stored {
		for _, d := range days {
			amounts := map[dayKey]money.Money{}
			fit(parts, stored, d.Expected, d.Expected, today, amounts)
			for k, m := range amounts {
				empty[k] = m.Sign() <= 0
			}
		}
	}
	return func(id string, scheduled calendar.Date) bool { return empty[dayKey{id, scheduled}] }
}
