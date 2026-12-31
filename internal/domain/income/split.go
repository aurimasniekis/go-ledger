package income

import (
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
)

// SplitTargetType is the audit target of a salary paid in parts.
const SplitTargetType = "expected_income_split"

// A salary is paid in MinParts to MaxParts parts of a month.
const (
	MinParts = 2
	MaxParts = 4
)

// Share is how the amount of a part is given.
type Share string

// Shares.
const (
	ShareAmount  Share = "amount"
	SharePercent Share = "percent"
	ShareRest    Share = "rest"
)

// Part is one part of a salary (ADR-0126 point 10).
type Part struct {
	// IncomeID is the expected income the part is; "" for a new one.
	IncomeID string
	Share    Share
	// Percent of the whole, with [SharePercent].
	Percent money.Decimal
	// Amount is the person's with [ShareAmount]; for the others [Divide]
	// calculates it and what is here is not looked at.
	Amount   money.Money
	Schedule Schedule
}

// SplitFields are what the person writes about a salary paid in parts.
type SplitFields struct {
	// Fields hold for every part. Amount is the whole; Schedule stays empty.
	Fields
	Parts []Part
}

// Split is a stored salary. Its parts are expected incomes of their own, and
// its Amount is what they add up to.
type Split struct {
	ID string
	SplitFields
	// Former are the incomes that are no part any more. They have ended.
	Former    []string
	Version   int64
	CreatedAt time.Time
	UpdatedAt time.Time
}

// PartOf is the place of an income in a salary.
type PartOf struct {
	SplitID string
	// Part counts from 1; 0 for a former part.
	Part int
	// Parts is how many the salary has.
	Parts   int
	Share   Share
	Percent money.Decimal
}

func partField(i int, field string) string { return fmt.Sprintf("parts[%d].%s", i, field) }

// Divide returns what each part of a salary comes to. A percentage is rounded
// to the currency's smallest unit, ties to even; the last part is the rest, so
// the parts always add up to the whole.
func Divide(whole money.Money, parts []Part) ([]money.Money, []commitments.FieldError) {
	var errs []commitments.FieldError
	add := func(field, msg string) { errs = append(errs, commitments.FieldError{Field: field, Message: msg}) }
	if !whole.IsValid() || whole.Sign() <= 0 {
		add("amount", "amount must be greater than zero")
	}
	if len(parts) < MinParts || len(parts) > MaxParts {
		add("parts", fmt.Sprintf("a salary has %d to %d parts", MinParts, MaxParts))
	}
	if len(errs) > 0 {
		return nil, errs
	}
	scale, ok := whole.Currency().MinorUnits()
	if !ok {
		scale = whole.Amount().Scale()
	}
	// units writes an amount of the whole's currency in its smallest units.
	units := func(d money.Decimal) (money.Money, bool) {
		d, err := d.WithScale(scale)
		if err != nil {
			return money.Money{}, false
		}
		m, err := money.New(d, whole.Currency())
		return m, err == nil
	}
	rest, ok := units(whole.Amount())
	if !ok {
		add("amount", fmt.Sprintf("amount must have at most %d decimals in %s", scale, whole.Currency()))
		return nil, errs
	}
	out := make([]money.Money, len(parts))
	for i, p := range parts {
		last := i == len(parts)-1
		switch {
		case p.Share != ShareAmount && p.Share != SharePercent && p.Share != ShareRest:
			add(partField(i, "share"), "share must be amount, percent or rest")
		case last != (p.Share == ShareRest):
			add(partField(i, "share"), "the last part, and only it, is the rest")
		case p.Share == ShareAmount:
			if !p.Amount.IsValid() || p.Amount.Sign() <= 0 {
				add(partField(i, "amount"), "amount must be greater than zero")
			} else if p.Amount.Currency() != whole.Currency() {
				add(partField(i, "amount"), "amount must be in the currency of the whole salary")
			} else if out[i], ok = units(p.Amount.Amount()); !ok {
				add(partField(i, "amount"), fmt.Sprintf("amount must have at most %d decimals in %s", scale, whole.Currency()))
			}
		case p.Share == SharePercent:
			if p.Percent.Sign() <= 0 || p.Percent.Cmp(money.NewDecimal(100, 0)) >= 0 || p.Percent.Scale() > 2 {
				add(partField(i, "percent"), "percent must be greater than 0 and less than 100, with at most two decimals")
				continue
			}
			if out[i], _ = units(whole.Amount().Mul(p.Percent).Mul(money.NewDecimal(1, 2)).RoundHalfEven(scale)); out[i].Sign() <= 0 {
				add(partField(i, "percent"), "this percentage of the salary comes to nothing")
			}
		}
	}
	if len(errs) > 0 {
		return nil, errs
	}
	for _, m := range out[:len(out)-1] {
		// Same currency: Sub cannot fail.
		rest, _ = rest.Sub(m)
	}
	if rest.Sign() <= 0 {
		add("parts", "the parts leave nothing for the rest")
		return nil, errs
	}
	out[len(out)-1] = rest
	return out, nil
}

// monthDay is the day of the month a schedule means: 31 is the last one.
func (s Schedule) monthDay() int {
	if s.Kind == LastWorkingDay {
		return 31
	}
	return s.Day
}

// Validate checks the terms and every part.
func (f SplitFields) Validate() []commitments.FieldError {
	common := f.Fields
	common.Schedule = Schedule{Kind: LastWorkingDay, Every: 1, Weekend: WeekendSame}
	errs := common.Validate()
	_, wrong := Divide(f.Amount, f.Parts)
	for _, e := range wrong {
		if e.Field != "amount" || !slices.ContainsFunc(errs, func(o commitments.FieldError) bool { return o.Field == e.Field }) {
			errs = append(errs, e)
		}
	}
	days := map[int]bool{}
	for i, p := range f.Parts {
		wrong := p.Schedule.validate()
		for _, e := range wrong {
			errs = append(errs, commitments.FieldError{Field: partField(i, e.Field), Message: e.Message})
		}
		if len(wrong) > 0 {
			continue
		}
		if p.Schedule.Kind == EveryWeeks || p.Schedule.Every != 1 {
			errs = append(errs, commitments.FieldError{Field: partField(i, "schedule"), Message: "a part comes every month: day_of_month or last_working_day, with every 1"})
			continue
		}
		if d := p.Schedule.monthDay(); days[d] {
			errs = append(errs, commitments.FieldError{Field: partField(i, "schedule"), Message: "two parts cannot come on the same day of the month"})
		} else {
			days[d] = true
		}
	}
	return errs
}

// Incomes returns the terms of the expected income each part is. The fields
// must be valid.
func (f SplitFields) Incomes() []Fields {
	amounts, _ := Divide(f.Amount, f.Parts)
	out := make([]Fields, len(amounts))
	for i, a := range amounts {
		out[i] = f.Fields
		out[i].Amount, out[i].Schedule = a, f.Parts[i].Schedule
	}
	return out
}

// Place says which income of the salary each new part is (ADR-0126 point 10):
// the one it names, a present or a former part; without a name the part with its
// day, else the part at its place, unless another is that one; else none, and it
// is new.
func (s Split) Place(parts []Part) ([]Part, []commitments.FieldError) {
	var errs []commitments.FieldError
	out, named := slices.Clone(parts), map[string]bool{}
	for i, p := range out {
		if p.IncomeID == "" {
			continue
		}
		known := slices.Contains(s.Former, p.IncomeID) || slices.ContainsFunc(s.Parts, func(o Part) bool { return o.IncomeID == p.IncomeID })
		if !known || named[p.IncomeID] {
			errs = append(errs, commitments.FieldError{Field: partField(i, "income_id"), Message: "income_id must be a part of this salary, named once"})
		}
		named[p.IncomeID] = true
	}
	for i := range out {
		if out[i].IncomeID != "" {
			continue
		}
		for _, o := range s.Parts {
			if !named[o.IncomeID] && o.Schedule == out[i].Schedule {
				out[i].IncomeID, named[o.IncomeID] = o.IncomeID, true
				break
			}
		}
	}
	for i := range out {
		if out[i].IncomeID == "" && i < len(s.Parts) && !named[s.Parts[i].IncomeID] {
			out[i].IncomeID = s.Parts[i].IncomeID
		}
	}
	return out, errs
}

// Fitted is what a day still to come is expected with after a change.
type Fitted struct {
	IncomeID  string
	Scheduled ScheduledDay
	// Amount is zero when the day is not needed.
	Amount money.Money
}

// Fit works out which days after today are expected with less than their part,
// so that a change in the middle of a month never expects money again that a
// kept day stands for (ADR-0126 point 10). In a month with kept days, the open
// ones come to at most the whole less what the kept ones were expected with,
// whatever arrived for them. The first parts are served first: the last is the
// rest. A late day stands for nothing, as in [Upcoming], and neither does one in
// another currency. The incomes are the present and the former parts, already
// changed, with their stored days.
func (s Split) Fit(incomes map[string]Income, stored map[string][]Day, today calendar.Date) []Fitted {
	left := map[calendar.YearMonth]money.Money{}
	for id := range incomes {
		for _, d := range stored[id] {
			if d.Void || d.Amount.Currency() != s.Amount.Currency() || !d.settled() && (d.Expected.After(today) || !d.waits(today)) {
				continue
			}
			m := d.Scheduled.YearMonth()
			if _, ok := left[m]; !ok {
				left[m] = s.Amount
			}
			// One currency: Sub cannot fail.
			left[m], _ = left[m].Sub(d.Amount)
		}
	}
	none, _ := s.Amount.Sub(s.Amount)
	var out []Fitted
	for m, rest := range left {
		for _, p := range s.Parts {
			i := incomes[p.IncomeID]
			var open []ScheduledDay
			for _, d := range stored[i.ID] {
				if !d.settled() && d.Expected.After(today) {
					open = append(open, ScheduledDay{Scheduled: d.Scheduled, Expected: d.Expected})
				}
			}
			// The weekend rule moves a day by at most two.
			first := m.First()
			open = append(open, Upcoming(i, stored[i.ID], shift(today, 1), shift(first, 33))...)
			for _, d := range open {
				if d.Scheduled.YearMonth() != m {
					continue
				}
				after, _ := rest.Sub(i.Amount)
				switch {
				case after.Sign() >= 0:
					rest = after
					continue
				case rest.Sign() > 0:
					out = append(out, Fitted{IncomeID: i.ID, Scheduled: d, Amount: rest})
				default:
					out = append(out, Fitted{IncomeID: i.ID, Scheduled: d, Amount: none})
				}
				rest = none
			}
		}
	}
	return out
}

// Combine puts the offers of one payer that come every month on different days
// together: a salary paid in parts. The offers of other rhythms stay as they
// are, and so do parts that make no salary.
func Combine(found []Offer) []Offer {
	series := func(o Offer) string {
		s, _, _, _ := splitKey(o.Key)
		return s
	}
	of := map[string][]Offer{}
	for _, o := range found {
		if o.Draft.Schedule.Kind != EveryWeeks && o.Draft.Schedule.Every == 1 {
			of[series(o)] = append(of[series(o)], o)
		}
	}
	var out []Offer
	done := map[string]bool{}
	for _, o := range found {
		s := series(o)
		if o.Draft.Schedule.Kind != EveryWeeks && o.Draft.Schedule.Every == 1 {
			if done[s] {
				continue
			}
			if c, ok := combined(s, of[s]); ok {
				done[s] = true
				out = append(out, c)
				continue
			}
		}
		out = append(out, o)
	}
	return out
}

func combined(series string, parts []Offer) (Offer, bool) {
	if len(parts) < MinParts || len(parts) > MaxParts {
		return Offer{}, false
	}
	parts = slices.Clone(parts)
	slices.SortFunc(parts, func(a, b Offer) int { return a.Draft.Schedule.monthDay() - b.Draft.Schedule.monthDay() })
	f := SplitFields{Fields: parts[0].Draft}
	f.Schedule = Schedule{}
	out := Offer{Next: parts[0].Next}
	for i, p := range parts {
		share := Part{Share: ShareAmount, Amount: p.Draft.Amount, Schedule: p.Draft.Schedule}
		if i > 0 {
			// One currency: Add cannot fail.
			f.Amount, _ = f.Amount.Add(p.Draft.Amount)
		}
		if i == len(parts)-1 {
			share.Share = ShareRest
		}
		f.Parts = append(f.Parts, share)
		if p.Draft.Kind == About {
			f.Kind = About
		}
		if p.Draft.Start.Before(f.Start) {
			f.Start = p.Draft.Start
		}
		if p.Next.Expected.Before(out.Next.Expected) {
			out.Next = p.Next
		}
		out.Payments = append(out.Payments, p.Payments...)
	}
	if len(f.Validate()) > 0 {
		return Offer{}, false
	}
	slices.SortFunc(out.Payments, func(a, b Transaction) int {
		if c := a.Date.Compare(b.Date); c != 0 {
			return c
		}
		return strings.Compare(string(a.ID), string(b.ID))
	})
	last := out.Payments[len(out.Payments)-1]
	out.PayerName, f.Name = last.Name, nameOf(last)
	out.Key = fmt.Sprintf("%s-s%d-%d", series, len(parts), parts[0].Draft.Schedule.monthDay())
	out.Split = &f
	return out, true
}
