package estimate

import (
	"cmp"
	"slices"
	"strings"

	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/income"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/monthview"
)

// MonthStretch is a stretch that touches a month, with the occurrences in it.
type MonthStretch struct {
	Stretch
	// Past stretches say what came and what went, and no standing.
	Past        bool
	Occurrences []string
}

// MonthLine is a currency of a month's income.
type MonthLine struct {
	Currency money.Currency
	Expected money.Money
	Arrived  money.Money
	// ToCome, Late and NotChecked are what is still missing, by the state of
	// its day. Of NotChecked nobody can say whether it is to come or late.
	ToCome, Late, NotChecked money.Money
	Stretches                []MonthStretch
}

// Month groups a month from salary to salary. days are the income days around
// it. est is the estimate until the month's last day, nil for a month that is
// over or too far ahead: today and later are its stretches, the days before
// today are split by what arrived. state tells where a day stands.
func Month(month calendar.YearMonth, today calendar.Date, sum monthview.Summary, days []income.Day, state func(income.Day) income.State, est *Estimate) []MonthLine {
	by := map[money.Currency]*MonthLine{}
	of := func(c money.Currency) *MonthLine {
		if by[c] == nil {
			z := zeroOf(c)
			by[c] = &MonthLine{Currency: c, Expected: z, Arrived: z, ToCome: z, Late: z, NotChecked: z}
		}
		return by[c]
	}
	rows := slices.Concat(sum.Rows, sum.CarriedIn)
	for _, r := range rows {
		of(r.Occurrence.Amount.Currency())
	}
	for _, d := range days {
		if d.Expected.YearMonth() != month {
			continue
		}
		l := of(d.Amount.Currency())
		if d.Decision != income.Skipped {
			l.Expected = add(l.Expected, d.Amount)
		}
		l.Arrived = add(l.Arrived, d.Arrived())
		switch state(d) {
		case income.StateExpected:
			l.ToCome = add(l.ToCome, d.Remaining())
		case income.StateLate:
			l.Late = add(l.Late, d.Remaining())
		case income.StateNotChecked:
			l.NotChecked = add(l.NotChecked, d.Remaining())
		}
	}
	last := month.Last()
	if !last.Before(today) {
		last, _ = today.AddDays(-1)
	}
	out := make([]MonthLine, 0, len(by))
	for _, l := range by {
		if !last.Before(month.First()) {
			l.Stretches = past(l.Currency, month.First(), last, days)
		}
		first := len(l.Stretches)
		placed := map[string]int{}
		if est != nil {
			for _, e := range est.Lines {
				if e.Currency != l.Currency {
					continue
				}
				for _, s := range e.Stretches {
					if s.To.Before(month.First()) || s.From.After(month.Last()) {
						continue
					}
					n := len(l.Stretches)
					l.Stretches = append(l.Stretches, MonthStretch{Stretch: s})
					for _, p := range s.Items {
						placed[p.OccurrenceID] = n
						l.Stretches[n].Occurrences = append(l.Stretches[n].Occurrences, p.OccurrenceID)
					}
				}
			}
		}
		for _, r := range rows {
			id := r.Occurrence.ID
			if _, ok := placed[id]; ok || r.Occurrence.Amount.Currency() != l.Currency || r.Occurrence.Month != month {
				continue
			}
			// What is settled stays with its due date.
			for n := range l.Stretches {
				s := &l.Stretches[n]
				if r.Occurrence.DueDate.Before(s.From) || r.Occurrence.DueDate.After(s.To) {
					continue
				}
				s.Occurrences = append(s.Occurrences, id)
				if n < first {
					s.Payments = add(s.Payments, r.State.Paid)
				}
			}
		}
		out = append(out, *l)
	}
	slices.SortFunc(out, func(a, b MonthLine) int { return cmp.Compare(a.Currency.Code(), b.Currency.Code()) })
	return out
}

// past splits from through to by the days a salary came.
func past(c money.Currency, from, to calendar.Date, days []income.Day) []MonthStretch {
	type came struct {
		start  StretchStart
		amount money.Money
		on     calendar.Date
		starts bool
	}
	var in []came
	for _, d := range days {
		if d.Amount.Currency() != c {
			continue
		}
		first := true
		for _, a := range d.Arrivals {
			if !a.Counts || a.Date.Before(from) || a.Date.After(to) {
				continue
			}
			in = append(in, came{StretchStart{IncomeID: d.IncomeID, Name: d.Name, Scheduled: d.Scheduled, On: a.Date}, a.Amount, a.Date, first && d.StartsStretch})
			first = false
		}
	}
	slices.SortStableFunc(in, func(a, b came) int {
		return cmp.Or(a.on.Compare(b.on), strings.Compare(a.start.Name, b.start.Name))
	})
	dates := []calendar.Date{from}
	for _, a := range in {
		if a.starts && !slices.Contains(dates, a.on) {
			dates = append(dates, a.on)
		}
	}
	out := make([]MonthStretch, 0, len(dates))
	for n, d := range dates {
		s := Stretch{From: d, To: to, Starts: []StretchStart{}, Items: []Payment{}, Income: zeroOf(c), Payments: zeroOf(c)}
		if n+1 < len(dates) {
			s.To, _ = dates[n+1].AddDays(-1)
		}
		for _, a := range in {
			if a.on.Before(s.From) || a.on.After(s.To) {
				continue
			}
			s.Income = add(s.Income, a.amount)
			if a.starts && a.on == s.From {
				a.start.NameWithDate = slices.ContainsFunc(in, func(o came) bool {
					return o.starts && o.start != a.start && (o.start.IncomeID == a.start.IncomeID || o.start.Name == a.start.Name)
				})
				s.Starts = append(s.Starts, a.start)
			}
		}
		out = append(out, MonthStretch{Stretch: s, Past: true})
	}
	return out
}
