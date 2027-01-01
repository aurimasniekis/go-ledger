// Package estimate says how the money will stand (ADR-0127): from the balances
// the outlook counts, day by day, by expected income and unpaid commitments.
// It is an estimate from what is recorded, never a statement of money that is
// safe to spend.
//
//	start = counted balances + booked after them - recorded by hand after them
//	end of a day = start of the day + income of the day - payments of the day
//	               + booked ahead in - booked ahead out
//
// The rules:
//
//   - Every figure is an exact decimal of one currency; currencies are never
//     added together.
//   - An unpaid commitment counts with what is still owed on its due date; an
//     overdue one today; a deferred one on its planned date with the fees
//     still planned, today when that date passed. A payment that is only
//     suggested changes nothing.
//   - An income counts on its expected day, and for [income.WaitDays] days
//     after it on the last of them. Later it is not counted: "late", or "not
//     checked" when the bank was not read since. What arrived is in the start;
//     what is only asked about is not counted.
//   - What the bank booked with a date after today counts on that date, in or
//     out, own transfers included. It is neither an expected income nor an
//     unpaid commitment any more, so it is a figure of its own.
//   - An income without an account, or into an account that is not in the
//     balance, is listed and not counted.
//   - Income of a day comes before its payments. When the other order would go
//     lower, that figure is given as well.
//
// A stretch runs from one counted income to the next. Each payment is in
// exactly one ([place]), and "paid from this salary" only chooses which: it
// moves no day.
package estimate

import (
	"cmp"
	"slices"
	"strings"

	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/income"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
)

// Notice is the sentence every presentation of the estimate shows.
const Notice = "An estimate from recorded income and commitments. Everyday spending is not in it, and it is not money that is safe to spend."

// Reason says why an income is not counted.
type Reason string

// Reasons.
const (
	ReasonLate         Reason = "late"
	ReasonNotChecked   Reason = "not_checked"
	ReasonInQuestion   Reason = "in_question"
	ReasonNoAccount    Reason = "no_account"
	ReasonNotCounted   Reason = "account_not_counted"
	ReasonDisconnected Reason = "disconnected"
	ReasonNoBalance    Reason = "no_balance"
)

// Income is an income day and what of it is counted.
type Income struct {
	income.Day
	InQuestion money.Money
	Counted    money.Money
	// On is the day it is added; zero when nothing is counted.
	On     calendar.Date
	Reason Reason
}

// Account is what the estimate needs to know of an income's account.
type Account struct {
	// Reason is set when nothing into it counts.
	Reason Reason
	// PendingInBalance is true when its balance can hold pending transactions.
	PendingInBalance bool
	// Checked is the day it was last read.
	Checked calendar.Date
}

// Judge says what of a day is counted as of today.
func Judge(d income.Day, a Account, today calendar.Date) Income {
	zero, _ := money.Zero(d.Amount.Currency(), d.Amount.Amount().Scale())
	out := Income{Day: d, InQuestion: d.InQuestion(a.PendingInBalance), Counted: zero}
	on, counts := d.CountsOn(today)
	rest, _ := d.Remaining().Sub(out.InQuestion)
	switch {
	case a.Reason != "":
		out.Reason = a.Reason
	case !counts && d.StateOn(today, a.Checked) == income.StateLate:
		out.Reason = ReasonLate
	case !counts:
		out.Reason = ReasonNotChecked
	case rest.Sign() <= 0:
		out.Reason = ReasonInQuestion
	default:
		out.Counted, out.On = rest, on
	}
	return out
}

// Placement is the rule that put a payment into its stretch.
type Placement string

// Placements.
const (
	ByDueDate    Placement = "due_date"
	ByOverdue    Placement = "overdue"
	ByDeferral   Placement = "deferral"
	ByCommitment Placement = "commitment"
	ByOccurrence Placement = "occurrence"
)

// Payment is what is still owed for one occurrence.
type Payment struct {
	OccurrenceID string
	CommitmentID string
	Name         string
	Due          calendar.Date
	// Planned is the date of an active deferral, else zero.
	Planned calendar.Date
	// Amount is what is owed with Fees, the planned fees.
	Amount money.Money
	Fees   money.Money
	// Once is the salary chosen for this occurrence only, Every the one chosen
	// for its commitment every time.
	Once, Every *income.Choice
	// Waits says that a bank payment is suggested for it.
	Waits bool

	// Set by [Compute]: the day it counts on, the rule that placed it, and the
	// day of the chosen salary when it was followed.
	Date     calendar.Date
	PlacedBy Placement
	Salary   calendar.Date
}

// Choice is the choice in force: the one for this occurrence first.
func (p Payment) Choice() *income.Choice {
	if p.Once != nil {
		return p.Once
	}
	return p.Every
}

// Overdue reports whether the due date passed.
func (p Payment) Overdue(today calendar.Date) bool { return p.Due.Before(today) }

// Start is where a currency stands today, before what is still to come.
type Start struct {
	Balance money.Money
	// From and To are the oldest and the newest date of a counted balance.
	From, To  calendar.Date
	BookedIn  money.Money
	BookedOut money.Money
	// Recorded are the payments recorded by hand after From.
	Recorded money.Money
	// Pending are the payments confirmed while they were pending at the bank
	// that the balances do not have yet, still pending or booked since
	// (ADR-0128); those are not in BookedOut.
	Pending money.Money
	// Stale is set when a counted account's data is not fresh.
	Stale bool
}

// Amount is the figure the estimate starts from.
func (s Start) Amount() money.Money {
	return sub(sub(sub(add(s.Balance, s.BookedIn), s.BookedOut), s.Recorded), s.Pending)
}

// Point is the end of a day.
type Point struct {
	Date   calendar.Date
	Amount money.Money
	// About is set when an about amount is part of it.
	About bool
}

// Ahead is what the bank booked with a date after today. Both are nil without
// a start.
type Ahead struct {
	In, Out *money.Money
}

func (a *Ahead) add(v money.Money) {
	if v.Sign() < 0 {
		out := add(*a.Out, v.Abs())
		a.Out = &out
		return
	}
	in := add(*a.In, v)
	a.In = &in
}

// to adds what was booked ahead to a figure.
func (a Ahead) to(v money.Money) money.Money {
	if a.In == nil {
		return v
	}
	return sub(add(v, *a.In), *a.Out)
}

// Day is one day of the estimate. End is set only with a start.
type Day struct {
	Date     calendar.Date
	Income   money.Money
	Payments money.Money
	Ahead    Ahead
	End      *money.Money
	About    bool
}

// after is the end of the day that starts with v.
func (d Day) after(v money.Money) money.Money { return d.Ahead.to(sub(add(v, d.Income), d.Payments)) }

// StretchStart is an income that starts a stretch.
type StretchStart struct {
	IncomeID  string
	Name      string
	Scheduled calendar.Date
	On        calendar.Date
	// NameWithDate is set when one payer has more than one salary in the
	// window, so that the name alone does not tell them apart.
	NameWithDate bool
}

// Stretch is the time from one salary to the next.
type Stretch struct {
	From, To calendar.Date
	Starts   []StretchStart
	Income   money.Money
	Payments money.Money
	Ahead    Ahead
	Items    []Payment
	// After is the stretch before + Income - Payments and what is booked ahead. InBank is the end of the
	// last day, only when it differs from After; Lowest the lowest end of day,
	// only when it does not: a lower figure beside a higher one would read like
	// a mistake.
	After  *money.Money
	InBank *Point
	Lowest *Point
	About  bool
}

// Line is the estimate of one currency.
type Line struct {
	Currency money.Currency
	// Start is nil without a counted balance: there is then no standing.
	Start *Start
	End   *Point
	// Lowest is the first day with the lowest end, or today with the start when
	// no day ends lower than it. PaymentsFirst is the figure below Lowest that
	// taking a day's payments before its income gives.
	Lowest        *Point
	PaymentsFirst *Point
	Income        money.Money
	Payments      money.Money
	Ahead         Ahead
	About         bool
	Days          []Day
	Stretches     []Stretch
	// Incomes are all days that are not done, counted or not.
	Incomes []Income
	// Later are the payments due in the window that are planned after it.
	Later      []Payment
	LaterTotal money.Money
}

// Booking is money the bank booked for a day.
type Booking struct {
	Date   calendar.Date
	Amount money.Money
}

// Input is what one currency's estimate is made of.
type Input struct {
	Currency money.Currency
	Start    *Start
	// Ahead are the bookings dated after today, out as a negative amount. They
	// count only with a start.
	Ahead []Booking
	// Payments are all that is owed, whenever it is planned.
	Payments []Payment
	Incomes  []Income
	// Around are the income days around the window, by income, for the chosen
	// salaries: done, skipped and counted ones.
	Around []Income
}

func add(a, b money.Money) money.Money { v, _ := a.Add(b); return v } // one currency: Add cannot fail
func sub(a, b money.Money) money.Money { v, _ := a.Sub(b); return v }

func zeroOf(c money.Currency) money.Money {
	digits, ok := c.MinorUnits()
	if !ok {
		digits = 2
	}
	z, _ := money.Zero(c, digits)
	return z
}

// Compute works out one currency from today through until.
func Compute(today, until calendar.Date, in Input) Line {
	zero := zeroOf(in.Currency)
	none := Ahead{}
	if in.Start != nil {
		none = Ahead{In: &zero, Out: &zero}
	}
	l := Line{Currency: in.Currency, Start: in.Start, Income: zero, Payments: zero, Ahead: none, LaterTotal: zero, Incomes: in.Incomes, Stretches: []Stretch{}}
	byDay := map[calendar.Date]*Day{}
	day := func(d calendar.Date) *Day {
		if byDay[d] == nil {
			byDay[d] = &Day{Date: d, Income: zero, Payments: zero, Ahead: none}
		}
		return byDay[d]
	}
	day(today)
	day(until)

	var counted []Income
	for _, i := range in.Incomes {
		if i.Counted.Sign() <= 0 || i.On.IsZero() || i.On.After(until) {
			continue
		}
		counted = append(counted, i)
		d := day(i.On)
		d.Income = add(d.Income, i.Counted)
		l.Income = add(l.Income, i.Counted)
		d.About = d.About || i.Kind == income.About
	}
	starts := []calendar.Date{today}
	for _, i := range counted {
		if i.StartsStretch && i.On.After(today) && !slices.Contains(starts, i.On) {
			starts = append(starts, i.On)
		}
	}
	slices.SortFunc(starts, calendar.Date.Compare)
	for n, from := range starts {
		s := Stretch{From: from, To: until, Income: zero, Payments: zero, Ahead: none, Items: []Payment{}, Starts: []StretchStart{}}
		if n+1 < len(starts) {
			s.To, _ = starts[n+1].AddDays(-1)
		}
		for _, i := range counted {
			if i.On.Before(s.From) || i.On.After(s.To) {
				continue
			}
			s.Income = add(s.Income, i.Counted)
			if i.On == from && i.StartsStretch {
				s.Starts = append(s.Starts, StretchStart{IncomeID: i.IncomeID, Name: i.Name, Scheduled: i.Scheduled, On: i.On, NameWithDate: samePayer(counted, i)})
			}
		}
		l.Stretches = append(l.Stretches, s)
	}

	for _, p := range in.Payments {
		p.Date = p.Due
		if !p.Planned.IsZero() {
			p.Date = p.Planned
		}
		if p.Date.Before(today) {
			p.Date = today
		}
		if p.Date.After(until) {
			if !p.Due.After(until) {
				p.PlacedBy = ByDeferral
				l.Later = append(l.Later, p)
				l.LaterTotal = add(l.LaterTotal, p.Amount)
			}
			continue
		}
		d := day(p.Date)
		d.Payments = add(d.Payments, p.Amount)
		l.Payments = add(l.Payments, p.Amount)
		at := place(&p, today, in.Around)
		s := &l.Stretches[0]
		for n := range l.Stretches {
			if !l.Stretches[n].From.After(at) {
				s = &l.Stretches[n]
			}
		}
		s.Items = append(s.Items, p)
		s.Payments = add(s.Payments, p.Amount)
	}
	sortPayments(l.Later)

	for _, b := range in.Ahead {
		if in.Start == nil || b.Date.After(until) {
			continue
		}
		day(b.Date).Ahead.add(b.Amount)
		l.Ahead.add(b.Amount)
		for n := range l.Stretches {
			if s := &l.Stretches[n]; !b.Date.Before(s.From) && !b.Date.After(s.To) {
				s.Ahead.add(b.Amount)
			}
		}
	}

	for _, d := range byDay {
		l.Days = append(l.Days, *d)
	}
	slices.SortFunc(l.Days, func(a, b Day) int { return a.Date.Compare(b.Date) })
	about := false
	for n := range l.Days {
		about = about || l.Days[n].About
		l.Days[n].About = about
	}
	l.About = about
	l.stand()
	return l
}

// stand fills in every figure that needs a start.
func (l *Line) stand() {
	aboutOn := func(d calendar.Date) bool {
		return slices.ContainsFunc(l.Days, func(x Day) bool { return x.About && !x.Date.After(d) })
	}
	for n := range l.Stretches {
		sortPayments(l.Stretches[n].Items)
		l.Stretches[n].About = aboutOn(l.Stretches[n].To)
	}
	if l.Start == nil {
		return
	}
	at := l.Start.Amount()
	var first *Point
	for n := range l.Days {
		d := &l.Days[n]
		in, out := add(d.Income, *d.Ahead.In), add(d.Payments, *d.Ahead.Out)
		if in.Sign() > 0 && out.Sign() > 0 {
			if v := sub(at, out); first == nil || less(v, first.Amount) {
				first = &Point{Date: d.Date, Amount: v, About: n > 0 && l.Days[n-1].About}
			}
		}
		at = d.after(at)
		end := at
		d.End = &end
		if l.Lowest == nil || less(end, l.Lowest.Amount) {
			l.Lowest = &Point{Date: d.Date, Amount: end, About: d.About}
		}
	}
	last := l.Days[len(l.Days)-1]
	l.End = &Point{Date: last.Date, Amount: *last.End, About: last.About}
	// The start counts too: with a salary expected today, every day can end
	// above what is there now.
	if now := l.Start.Amount(); !less(l.Lowest.Amount, now) {
		l.Lowest = &Point{Date: l.Days[0].Date, Amount: now}
	}
	if first != nil && less(first.Amount, l.Lowest.Amount) {
		l.PaymentsFirst = first
	}
	before := l.Start.Amount()
	for n := range l.Stretches {
		s := &l.Stretches[n]
		after := s.Ahead.to(sub(add(before, s.Income), s.Payments))
		before, s.After = after, &after
		var low, bank Point
		for _, d := range l.Days {
			if d.Date.After(s.To) {
				break
			}
			bank = Point{Date: s.To, Amount: *d.End, About: d.About}
			if !d.Date.Before(s.From) && (low.Date.IsZero() || less(*d.End, low.Amount)) {
				low = Point{Date: d.Date, Amount: *d.End, About: d.About}
			}
		}
		if bank.Amount.Equal(after) {
			s.Lowest = &low
		} else {
			s.InBank = &bank
		}
	}
}

func less(a, b money.Money) bool { return a.Amount().Cmp(b.Amount()) < 0 }

func sortPayments(ps []Payment) {
	slices.SortFunc(ps, func(a, b Payment) int {
		return cmp.Or(a.Date.Compare(b.Date), strings.Compare(a.Name, b.Name), a.Due.Compare(b.Due), strings.Compare(a.OccurrenceID, b.OccurrenceID))
	})
}

// samePayer reports whether another counted day is paid by the payer of i.
func samePayer(all []Income, i Income) bool {
	return slices.ContainsFunc(all, func(o Income) bool {
		if o.IncomeID == i.IncomeID && o.Scheduled == i.Scheduled {
			return false
		}
		return o.IncomeID == i.IncomeID || o.PayerKey != "" && o.PayerKey == i.PayerKey || o.Name == i.Name
	})
}

// place decides the day whose stretch a payment belongs to, by the first rule
// that fits: overdue without a plan for a later date; the salary chosen for
// this occurrence; the planned date of a deferral; the salary chosen for every
// time; its due date. It records the rule.
func place(p *Payment, today calendar.Date, around []Income) calendar.Date {
	if p.Overdue(today) && !p.Planned.After(today) {
		p.PlacedBy = ByOverdue
		return today
	}
	if p.Once != nil {
		if d, ok := chosen(*p.Once, p, around); ok {
			p.PlacedBy, p.Salary = ByOccurrence, d.Expected
			return position(d, today)
		}
	}
	if !p.Planned.IsZero() {
		p.PlacedBy = ByDeferral
		return p.Date
	}
	// "By its date" for this occurrence overrides the choice for every time.
	if p.Every != nil && (p.Once == nil || p.Once.IncomeID != "") {
		if d, ok := chosen(*p.Every, p, around); ok {
			p.PlacedBy, p.Salary = ByCommitment, d.Expected
			return position(d, today)
		}
	}
	p.PlacedBy = ByDueDate
	return p.Date
}

// chosen finds the income day a choice names. There is none when the income is
// gone, has another currency or no longer has such a day, or when the person
// skipped it.
func chosen(c income.Choice, p *Payment, around []Income) (Income, bool) {
	var best Income
	found := false
	for _, d := range around {
		if d.IncomeID != c.IncomeID || c.IncomeID == "" || d.Amount.Currency() != p.Amount.Currency() {
			continue
		}
		if c.Once {
			if d.Scheduled == c.Scheduled {
				best, found = d, true
			}
			continue
		}
		late := d.Expected.After(p.Due)
		switch {
		case c.Pick == income.OnOrBefore && !late && (!found || d.Expected.After(best.Expected)),
			c.Pick == income.After && late && (!found || d.Expected.Before(best.Expected)):
			best, found = d, true
		}
	}
	return best, found && best.Decision != income.Skipped
}

// position is the day of the estimate an income day stands for: the day it
// counts on, today when it passed or arrived.
func position(d Income, today calendar.Date) calendar.Date {
	switch {
	case !d.On.IsZero():
		return d.On
	case d.Done() || d.Expected.Before(today):
		return today
	}
	return d.Expected
}
