package alerts_test

import (
	"context"
	"slices"
	"testing"

	"github.com/aurimasniekis/go-ledger/internal/domain/alerts"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
)

type incomeDays []alerts.IncomeDay

func (d *incomeDays) Days(context.Context, calendar.Date, calendar.Date) ([]alerts.IncomeDay, error) {
	return slices.Clone(*d), nil
}

// waiting is a day of 1000.00 with nothing arrived, read on the day the tests
// call today.
func waiting(id, on string) alerts.IncomeDay {
	return alerts.IncomeDay{IncomeID: id, Scheduled: date(on), Expected: date(on), Amount: eur("1000.00"), Now: eur("1000.00"),
		Arrived: eur("0.00"), Missing: eur("1000.00"), Checked: date("2026-03-20")}
}

func complete(id, on, arrived string) alerts.IncomeDay {
	d := waiting(id, on)
	d.Arrived, d.Missing, d.Done = eur(arrived), eur("0.00"), true
	return d
}

func TestIncomeLate(t *testing.T) {
	today := date("2026-03-20")
	for name, c := range map[string]struct {
		change func(*alerts.IncomeDay)
		on     string
		want   bool
	}{
		"four days past":        {on: "2026-03-16", want: true},
		"three days past":       {on: "2026-03-17"},
		"to come":               {on: "2026-03-25"},
		"never read":            {on: "2026-03-01", change: func(d *alerts.IncomeDay) { d.Checked = calendar.Date{} }},
		"not read since":        {on: "2026-03-10", change: func(d *alerts.IncomeDay) { d.Checked = date("2026-03-13") }},
		"read a day after that": {on: "2026-03-10", change: func(d *alerts.IncomeDay) { d.Checked = date("2026-03-14") }, want: true},
		"skipped":               {on: "2026-03-01", change: func(d *alerts.IncomeDay) { d.Skipped, d.Done = true, true }},
		"closed":                {on: "2026-03-01", change: func(d *alerts.IncomeDay) { d.Done = true }},
		"asked about":           {on: "2026-03-01", change: func(d *alerts.IncomeDay) { d.Question = true }},
		"ended":                 {on: "2026-03-01", change: func(d *alerts.IncomeDay) { d.Ended = true }},
	} {
		d := waiting("i", c.on)
		if c.change != nil {
			c.change(&d)
		}
		if _, ok := alerts.IncomeLate(d, today, 3); ok != c.want {
			t.Errorf("%s: %v", name, ok)
		}
	}
	d := waiting("i", "2026-03-10")
	if c, _ := alerts.IncomeLate(d, today, 3); c.Message != "Expected on 2026-03-10: 1000.00 EUR has not come." {
		t.Errorf("message %q", c.Message)
	}
	d.Arrived, d.Missing = eur("600.00"), eur("400.00")
	if c, _ := alerts.IncomeLate(d, today, 3); c.Message != "Expected on 2026-03-10: 400.00 EUR of 1000.00 EUR has not come." || c.Facts["missing_amount"] != "400.00" {
		t.Errorf("part: %q %v", c.Message, c.Facts)
	}
}

func TestIncomeDifferentBounds(t *testing.T) {
	for arrived, want := range map[string]bool{"1100.00": false, "900.00": false, "1100.01": true, "899.99": true, "1000.00": false} {
		if _, differs, ok := alerts.IncomeDifferent(complete("i", "2026-03-01", arrived), 10); !ok || differs != want {
			t.Errorf("%s: %v %v", arrived, differs, ok)
		}
	}
	now := complete("i", "2026-03-01", "1200.00")
	for present, want := range map[string]bool{"1000.00": true, "1200.00": false, "1333.33": false, "1333.34": true} {
		now.Now = eur(present)
		if _, differs, _ := alerts.IncomeDifferent(now, 10); differs != want {
			t.Errorf("expected now with %s: differs %v", present, differs)
		}
	}
	part := waiting("i", "2026-03-01")
	part.Arrived = eur("10.00")
	if _, _, ok := alerts.IncomeDifferent(part, 10); ok {
		t.Error("a day that is not complete says nothing")
	}
	if _, _, ok := alerts.IncomeDifferent(complete("i", "2026-03-01", "0.00"), 10); ok {
		t.Error("a day with nothing arrived says nothing")
	}
}

// One alert per day, which goes away with its cause.
func TestIncomeAlerts(t *testing.T) {
	days := &incomeDays{waiting("a", "2026-02-13"), waiting("a", "2026-03-13"), complete("b", "2026-02-01", "1500.00"), complete("b", "2026-03-01", "1600.00"), waiting("b", "2026-04-01")}
	m := &memory{}
	d := detector(&world{}, m, allOn())
	d.Incomes = days
	only := func() []string {
		return slices.DeleteFunc(m.open(), func(s string) bool { return s[:7] != "income_" })
	}
	run(t, d)
	if got, want := only(), []string{"income_different b", "income_different b", "income_late a", "income_late a"}; !slices.Equal(got, want) {
		t.Fatalf("open %v, want %v", got, want)
	}
	if rep := run(t, d); rep.Raised != 0 || rep.Resolved != 0 {
		t.Errorf("a second run changed %+v", rep)
	}
	// One arrives, one is skipped, and the next of b is as expected.
	(*days)[0] = complete("a", "2026-02-13", "1000.00")
	(*days)[1].Skipped, (*days)[1].Done = true, true
	(*days)[4] = complete("b", "2026-03-15", "1000.00")
	run(t, d)
	if got := only(); len(got) != 0 {
		t.Errorf("still open: %v", got)
	}
}
