package income

import (
	"slices"

	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
)

// samePeriod reports whether a day stands for the same salary as day d of the
// schedule: the same month, or for weeks at most half a rhythm away.
func (s Schedule) samePeriod(d, other calendar.Date) bool {
	if s.Kind == EveryWeeks {
		return 2*abs(d.DaysUntil(other)) <= 7*s.Every
	}
	return d.YearMonth() == other.YearMonth()
}

// settled reports whether a day keeps its place whatever the schedule says:
// something arrived or the person decided.
func (d Day) settled() bool { return d.Decision != "" || d.HasArrival() }

// waits reports whether a day is not past its days of waiting on today.
func (d Day) waits(today calendar.Date) bool { return !shift(d.Expected, WaitDays).Before(today) }

// Upcoming returns the days of the income's schedule expected from from through
// to that are not stored, without those a stored day already stands for: a
// schedule that was changed never expects a salary again. A stored day that was
// late already when the schedule was changed stands for nothing.
func Upcoming(i Income, stored []Day, from, to calendar.Date) []ScheduledDay {
	var out []ScheduledDay
next:
	for _, s := range i.Schedule.Days(i.Start, i.End, from, to) {
		for _, d := range stored {
			if d.Scheduled == s.Scheduled || i.Schedule.samePeriod(s.Scheduled, d.Scheduled) && (d.settled() || d.waits(i.Since)) {
				continue next
			}
		}
		out = append(out, s)
	}
	return out
}

// Move is what a change of the schedule does to the stored days.
type Move struct {
	// Store are the days to store that are not.
	Store []ScheduledDay
	// Gone are the stored days that leave, with the day that takes their
	// place; zero when the new terms have none.
	Gone map[calendar.Date]calendar.Date
	// Moved are the stored days that stay with another expected day.
	Moved []ScheduledDay
}

// MoveDays works out what changing old into changed on today does to the
// stored days of the income (ADR-0126 point 3):
//
//   - an open day that is still to come or in its days of waiting is replaced
//     by the new day of its period;
//   - a period whose day arrived, also early, or was decided gets no new day;
//   - a day in its days of waiting stays when its new day would already be past
//     them, so the salary is still expected; one still to come is then late on
//     its new day;
//   - a late day stays as it was expected, and no day before the income was
//     recorded is made.
func MoveDays(old, changed Income, stored []Day, today calendar.Date) Move {
	out := Move{Gone: map[calendar.Date]calendar.Date{}}
	first := shift(today, -WaitDays)
	if first.Before(changed.Recorded) {
		first = changed.Recorded
	}
	// rest are the stored days that stay, whatever else is stored.
	var rest, open []Day
	for _, d := range stored {
		// A day of before the last change that was late when it was made came
		// from that change, not from what was expected then.
		made := shift(d.Expected, WaitDays).Before(d.Made) && d.Made == old.Since && d.Expected.Before(old.Since)
		if d.settled() || !d.waits(today) && !made {
			rest = append(rest, d)
		} else {
			open = append(open, d)
		}
	}
	// The next day that is not stored yet moves as well.
	if next := Upcoming(old, stored, shift(today, 1), shift(today, longest)); len(next) > 0 {
		open = append(open, Day{Scheduled: next[0].Scheduled, Expected: next[0].Expected})
	}

	place := map[calendar.Date]ScheduledDay{}
	put := func(d ScheduledDay) { place[d.Scheduled] = d }
	var late []Day
	for _, d := range open {
		on, was := changed.newDay(d.Scheduled, first, rest)
		inside := !d.Scheduled.Before(changed.Start) && (changed.End.IsZero() || !d.Scheduled.After(changed.End))
		switch {
		case on != nil:
			put(*on)
			if d.isStored() && on.Scheduled != d.Scheduled {
				out.Gone[d.Scheduled] = on.Scheduled
			} else if d.isStored() && on.Expected != d.Expected {
				out.Moved = append(out.Moved, *on)
			}
		case d.isStored() && !d.Expected.After(today) && d.waits(today) && inside:
			rest = append(rest, d)
		case was != nil && was.Scheduled == d.Scheduled && d.isStored():
			rest = append(rest, d)
			if was.Expected != d.Expected {
				out.Moved = append(out.Moved, *was)
			}
		default:
			if d.isStored() {
				out.Gone[d.Scheduled] = calendar.Date{}
			}
			if was != nil {
				late = append(late, Day{Scheduled: d.Scheduled, Arrivals: d.Arrivals, Version: d.Version})
			}
		}
	}
	taken := func(on calendar.Date, days []Day) bool {
		for _, d := range days {
			if changed.Schedule.samePeriod(on, d.Scheduled) && (d.settled() || d.waits(today)) {
				return true
			}
		}
		return false
	}
	// What is to come follows from the schedule when read; it is stored when it
	// is near, or when the schedule alone would leave it out.
	near := shift(today, StoreDays)
	for _, d := range changed.Schedule.Days(changed.Start, changed.End, first, near) {
		if !taken(d.Scheduled, rest) {
			put(d)
		}
	}
	for _, d := range late {
		_, was := changed.newDay(d.Scheduled, first, nil)
		busy := false
		for _, r := range rest {
			busy = busy || changed.Schedule.samePeriod(was.Scheduled, r.Scheduled)
		}
		for _, p := range place {
			busy = busy || changed.Schedule.samePeriod(was.Scheduled, p.Scheduled)
		}
		if !busy {
			put(*was)
			if d.isStored() {
				out.Gone[d.Scheduled] = was.Scheduled
			}
		}
	}
	answered := map[calendar.Date]bool{}
	for _, d := range open {
		if to := out.Gone[d.Scheduled]; !to.IsZero() && len(d.Arrivals) > 0 {
			answered[to] = true
		}
	}
	for on, d := range place {
		if d.Expected.After(near) && !taken(on, rest) && !answered[on] {
			continue
		}
		have := false
		for _, s := range stored {
			have = have || s.Scheduled == on
		}
		if !have {
			out.Store = append(out.Store, d)
		}
	}
	slices.SortFunc(out.Store, func(a, b ScheduledDay) int { return a.Scheduled.Compare(b.Scheduled) })
	return out
}

// longest is how many days there are at most between two days of a schedule.
const longest = 372

func (d Day) isStored() bool { return d.Version > 0 }

// newDay finds the day of the schedule for the period of a day: the first one
// expected on or after first, and else the last before it since the income was
// recorded. A day of the schedule keeps itself. One that is nearer to a settled
// day is that day's salary, not this one's.
func (i Income) newDay(d, first calendar.Date, rest []Day) (on, was *ScheduledDay) {
	for _, s := range i.Schedule.Days(i.Start, i.End, shift(d, -longest), shift(d, longest)) {
		if !i.Schedule.samePeriod(s.Scheduled, d) {
			continue
		}
		anothers := slices.ContainsFunc(rest, func(r Day) bool {
			return r.settled() && i.Schedule.samePeriod(s.Scheduled, r.Scheduled) && abs(s.Scheduled.DaysUntil(r.Scheduled)) <= abs(s.Scheduled.DaysUntil(d))
		})
		switch {
		case !s.Expected.Before(first):
			if anothers {
				continue
			}
			if on == nil || s.Scheduled == d {
				on = &s
			}
		case !s.Expected.Before(i.Recorded):
			was = &s
		}
	}
	return on, was
}
