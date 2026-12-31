package income

import (
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
)

// ScheduleKind is how an income repeats.
type ScheduleKind string

// Schedule kinds.
const (
	DayOfMonth     ScheduleKind = "day_of_month"
	LastWorkingDay ScheduleKind = "last_working_day"
	EveryWeeks     ScheduleKind = "every_weeks"
)

// Weekend is where a day on a weekend goes. Working days are Monday to Friday.
type Weekend string

// Weekend rules.
const (
	WeekendSame   Weekend = "same"
	WeekendBefore Weekend = "before"
	WeekendAfter  Weekend = "after"
)

// Schedule says when an income comes.
type Schedule struct {
	Kind ScheduleKind
	// Every is a number of months, or of weeks for [EveryWeeks].
	Every int
	// Day is the day of the month for [DayOfMonth], else 0.
	Day     int
	Weekend Weekend
}

func (s Schedule) validate() []commitments.FieldError {
	var errs []commitments.FieldError
	add := func(field, msg string) {
		errs = append(errs, commitments.FieldError{Field: "schedule." + field, Message: msg})
	}
	most := 12
	switch s.Kind {
	case DayOfMonth, LastWorkingDay:
	case EveryWeeks:
		most = 52
	default:
		add("kind", "kind must be day_of_month, last_working_day or every_weeks")
	}
	if s.Every < 1 || s.Every > most {
		add("every", "every must be 1 to 12 months, or 1 to 52 weeks for every_weeks")
	}
	if s.Kind == DayOfMonth && (s.Day < 1 || s.Day > 31) {
		add("day", "day must be 1 to 31")
	}
	if s.Kind != DayOfMonth && s.Day != 0 {
		add("day", "day is only for day_of_month")
	}
	if s.Weekend != WeekendSame && s.Weekend != WeekendBefore && s.Weekend != WeekendAfter {
		add("weekend", "weekend must be same, before or after")
	}
	return errs
}

// ScheduledDay is a day of a schedule and the day after the weekend rule.
type ScheduledDay struct {
	Scheduled calendar.Date
	Expected  calendar.Date
}

// Days returns the days between start and end (zero: no end) that are expected
// from from through to, in order.
func (s Schedule) Days(start, end, from, to calendar.Date) []ScheduledDay {
	var out []ScheduledDay
	// The weekend rule moves a day by at most two, so two more are looked at.
	last, err := to.AddDays(2)
	if err != nil {
		last = to
	}
	add := func(d calendar.Date) {
		if d.Before(start) || !end.IsZero() && d.After(end) {
			return
		}
		e := s.expected(d)
		if !e.Before(from) && !e.After(to) {
			out = append(out, ScheduledDay{Scheduled: d, Expected: e})
		}
	}
	if s.Every < 1 {
		return nil
	}
	if s.Kind == EveryWeeks {
		step := 7 * s.Every
		// Start near from, so a long history costs nothing.
		n := max(0, (start.DaysUntil(from)-2)/step)
		for d, err := start.AddDays(n * step); err == nil && !d.After(last); d, err = d.AddDays(step) {
			add(d)
		}
		return out
	}
	months := (from.Year()-start.Year())*12 + int(from.Month()) - int(start.Month())
	for m, err := start.YearMonth().AddMonths(max(0, (months-1)/s.Every) * s.Every); err == nil && !m.First().After(last); m, err = m.AddMonths(s.Every) {
		d := m.Last()
		if s.Kind == DayOfMonth {
			d, _ = calendar.ClampedDate(m.Year(), m.Month(), s.Day)
		} else {
			d = workingBefore(d)
		}
		add(d)
	}
	return out
}

func (s Schedule) expected(d calendar.Date) calendar.Date {
	switch s.Weekend {
	case WeekendBefore:
		return workingBefore(d)
	case WeekendAfter:
		return workingAfter(d)
	}
	return d
}

func workingBefore(d calendar.Date) calendar.Date { return working(d, -1) }
func workingAfter(d calendar.Date) calendar.Date  { return working(d, 1) }

// working is d, or the nearest working day in direction step.
func working(d calendar.Date, step int) calendar.Date {
	for d.Weekday() == time.Saturday || d.Weekday() == time.Sunday {
		n, err := d.AddDays(step)
		if err != nil {
			return d
		}
		d = n
	}
	return d
}
