package occurrences

import (
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
)

func plannedOn(a Ahead, from string) string {
	p, ok := a.NextPlanned(d(from))
	if !ok {
		return "none"
	}
	if p.Month != p.DueDate.YearMonth() || !p.Amount.Identical(a.Terms.Amount) {
		panic("planned occurrence inconsistent with its terms")
	}
	return p.DueDate.String()
}

func TestNextPlannedAcrossRecurrenceKinds(t *testing.T) {
	ended := terms(commitments.Monthly(1, 15), "2025-01-01")
	ended.End = ptr(d("2026-11-30"))
	endsAfterNext := terms(commitments.Monthly(1, 15), "2025-01-01")
	endsAfterNext.End = ptr(d("2026-12-15"))
	endsBeforeNext := terms(commitments.Monthly(1, 15), "2025-01-01")
	endsBeforeNext.End = ptr(d("2026-12-14"))
	tenYearly := terms(commitments.Monthly(commitments.MaxInterval, 1), "2020-03-01")
	cases := []struct {
		name string
		a    Ahead
		from string
		want string
	}{
		{"monthly, later this month", Ahead{Terms: terms(commitments.Monthly(1, 15), "2025-01-01")}, "2026-12-02", "2026-12-15"},
		{"monthly, due today", Ahead{Terms: terms(commitments.Monthly(1, 15), "2025-01-01")}, "2026-12-15", "2026-12-15"},
		{"monthly, this month's date passed", Ahead{Terms: terms(commitments.Monthly(1, 15), "2025-01-01")}, "2026-12-16", "2027-01-15"},
		{"monthly, day 31 clamps", Ahead{Terms: terms(commitments.Monthly(1, 31), "2025-01-01")}, "2027-02-01", "2027-02-28"},
		{"yearly, months ahead", Ahead{Terms: terms(commitments.Annual(time.March, 10), "2020-03-10")}, "2026-12-02", "2027-03-10"},
		{"yearly, passed this year", Ahead{Terms: terms(commitments.Annual(time.March, 10), "2020-03-10")}, "2027-03-11", "2028-03-10"},
		{"yearly February 29 in a common year", Ahead{Terms: terms(commitments.Annual(time.February, 29), "2024-02-29")}, "2026-12-02", "2027-02-28"},
		{"yearly February 29 in a leap year", Ahead{Terms: terms(commitments.Annual(time.February, 29), "2024-02-29")}, "2027-03-01", "2028-02-29"},
		{"every 3 months counts from the start month", Ahead{Terms: terms(commitments.Monthly(3, 20), "2026-01-05")}, "2026-12-02", "2027-01-20"},
		{"every 3 months, a scheduled month whose date passed", Ahead{Terms: terms(commitments.Monthly(3, 20), "2026-01-05")}, "2026-10-21", "2027-01-20"},
		{"every 6 months", Ahead{Terms: terms(commitments.Monthly(6, 1), "2026-05-01")}, "2026-12-02", "2027-05-01"},
		{"every ten years", Ahead{Terms: tenYearly}, "2026-12-02", "2030-03-01"},
		{"not started: the first date on or after the start", Ahead{Terms: terms(commitments.Monthly(1, 15), "2027-02-20")}, "2026-12-02", "2027-03-15"},
		{"not started: the start month's date", Ahead{Terms: terms(commitments.Monthly(1, 25), "2027-02-20")}, "2026-12-02", "2027-02-25"},
		{"not started, yearly", Ahead{Terms: terms(commitments.Annual(time.January, 5), "2027-06-01")}, "2026-12-02", "2028-01-05"},
		{"ended", Ahead{Terms: ended}, "2026-12-02", "none"},
		{"ends on the next date (inclusive)", Ahead{Terms: endsAfterNext}, "2026-12-02", "2026-12-15"},
		{"ends the day before the next date", Ahead{Terms: endsBeforeNext}, "2026-12-02", "none"},
		{"after the horizon only", Ahead{Terms: terms(commitments.Monthly(1, 15), "2025-01-01"), Through: ym("2027-01"), HasThrough: true}, "2026-12-02", "2027-02-15"},
		{"a horizon in the past does not matter", Ahead{Terms: terms(commitments.Monthly(1, 15), "2025-01-01"), Through: ym("2026-06"), HasThrough: true}, "2026-12-02", "2026-12-15"},
		{"a stored month after the horizon is not planned again",
			Ahead{Terms: terms(commitments.Monthly(1, 15), "2025-01-01"), Through: ym("2026-11"), HasThrough: true,
				Stored: []Occurrence{{ID: "x", Month: ym("2026-12"), DueDate: d("2026-12-15"), CancelledAt: ptr(time.Now())}}},
			"2026-12-02", "2027-01-15"},
	}
	for _, c := range cases {
		if got := plannedOn(c.a, c.from); got != c.want {
			t.Errorf("%s: next planned from %s = %s, want %s", c.name, c.from, got, c.want)
		}
	}
}

func TestNextPlannedStopsAtTheEndOfTheCalendar(t *testing.T) {
	a := Ahead{Terms: terms(commitments.Annual(time.January, 1), "2020-01-01")}
	if got := plannedOn(a, "9999-06-01"); got != "none" {
		t.Errorf("after the last January of the calendar: %s, want none", got)
	}
	last, _ := calendar.NewYearMonth(9999, time.December)
	a = Ahead{Terms: terms(commitments.Monthly(1, 1), "2020-01-01"), Through: last, HasThrough: true}
	if got := plannedOn(a, "2026-12-02"); got != "none" {
		t.Errorf("materialised through the last month: %s, want none", got)
	}
}
