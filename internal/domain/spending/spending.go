// Package spending derives where the money went from booked bank transactions
// (ADR-0124): per currency, by category, label or merchant, for whole months.
// It counts what the cash flow counts ([cashflow.Counts]) on the same placing
// date, so for a month and currency the category lines, "no category" and the
// line set apart add up to the cash flow's money out. Own transfers are left
// out by the cash flow's rule ([cashflow.FindTransfers]). Nothing is converted and
// currencies are never added together.
package spending

import (
	"errors"
	"slices"
	"strings"

	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/cashflow"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/presentation"
)

// Notice is what every presentation of spending should show with it.
const Notice = "Worked out from booked transactions, per currency; nothing is converted. Money moved between your own accounts is left out when you marked it, or when its kind says so and its other side is in another of your accounts. " +
	"It is a record of what was spent, never a statement of money that is safe to spend."

// MaxMonths is the longest span of one request.
const MaxMonths = 24

// UsualMonths is how many months before the last one its usual figure averages.
const UsualMonths = 6

// GroupBy is how spending is split into lines.
type GroupBy string

// Groupings.
const (
	ByCategory GroupBy = "category"
	ByLabel    GroupBy = "label"
	ByMerchant GroupBy = "merchant"
)

// Valid reports whether g is a known grouping.
func (g GroupBy) Valid() bool { return g == ByCategory || g == ByLabel || g == ByMerchant }

// KindCash is the kind of payment that is a line of its own, never spending in
// a shop.
const KindCash = "cash"

// SetApartKinds lists the kinds that are set apart, in the order of the lines.
func SetApartKinds() []string { return []string{KindCash} }

var (
	// ErrSpan: the months are not an ordered span of at most [MaxMonths].
	ErrSpan = errors.New("the months must be in order and at most 24")
	// ErrFutureMonth: the span ends after the current month.
	ErrFutureMonth = cashflow.ErrFutureMonth
)

// Info is what Ledger knows about a transaction beyond the bank's facts.
type Info struct {
	// CategoryID, LabelIDs and MerchantID are the effective ones; empty
	// when there is none.
	CategoryID string
	LabelIDs   []string
	MerchantID string
	// Kind is the kind of payment, "" when unknown.
	Kind string
}

// Query selects what to compute.
type Query struct {
	From, To calendar.YearMonth
	GroupBy  GroupBy
	// AccountIDs keeps only these accounts; empty keeps all.
	AccountIDs []banking.AccountID
	// Currency keeps only this currency; zero keeps all.
	Currency money.Currency
	// CategoryID, LabelID and MerchantID keep only the transactions of one
	// group (a category's children included), or with [Without] those that
	// have none. By category or merchant, payments set apart are then left out,
	// as they are from the group's line.
	CategoryID, LabelID, MerchantID string
}

// Without selects the transactions that have no category, label or merchant.
const Without = "none"

// narrowed reports whether the query keeps one group only.
func (q Query) narrowed() bool { return q.CategoryID != "" || q.LabelID != "" || q.MerchantID != "" }

// keeps reports whether the group filters keep a transaction.
func (q Query) keeps(info Info, parents map[string]string) bool {
	if !q.narrowed() {
		return true
	}
	// Labels set nothing apart, so a label's own line counts them.
	if (q.CategoryID != "" || q.MerchantID != "") && slices.Contains(SetApartKinds(), info.Kind) {
		return false
	}
	match := func(want string, g GroupBy) bool {
		if want == "" {
			return true
		}
		keys := keysOf(g, info, parents)
		if want == Without {
			return len(keys) == 0
		}
		return slices.Contains(keys, want)
	}
	return match(q.CategoryID, ByCategory) && match(q.LabelID, ByLabel) && match(q.MerchantID, ByMerchant)
}

// Check reports whether the query is valid as of today.
func (q Query) Check(today calendar.Date) error {
	if q.From.Compare(q.To) > 0 {
		return ErrSpan
	}
	if last, err := q.From.AddMonths(MaxMonths - 1); err != nil || q.To.Compare(last) > 0 {
		return ErrSpan
	}
	if q.To.Compare(today.YearMonth()) > 0 {
		return ErrFutureMonth
	}
	return nil
}

// Window is the date range whose rows [Compute] needs: the span, the month
// before it (to compare a single month with) and the days around it that
// possible transfers are paired over.
func (q Query) Window(today calendar.Date) (cashflow.Span, error) {
	from := q.From
	if q.From == q.To {
		prev, err := from.AddMonths(-1)
		if err != nil {
			return cashflow.Span{}, err
		}
		from = prev
	}
	to := q.To.Last()
	if to.After(today) {
		to = today
	}
	return cashflow.Window(cashflow.Span{From: q.From.First(), To: to}, cashflow.Span{From: from.First(), To: from.Last()})
}

// Input is what [Compute] works from.
type Input struct {
	Query Query
	Today calendar.Date
	// Facts cover [Query.Window].
	Facts cashflow.Facts
	// Info by transaction; a transaction with none is absent.
	Info map[banking.TransactionID]Info
	// Parents maps a category to its parent, for those that have one.
	Parents map[string]string
}

// Amounts are what moved in a group: money out and money back as positive
// amounts, and how many transactions.
type Amounts struct {
	Out   money.Money
	Back  money.Money
	Count int
	// Payments counts the transactions of Out.
	Payments int
}

// Average is the average payment; nil with none.
func (a Amounts) Average() *money.Money {
	if a.Payments == 0 {
		return nil
	}
	m := a.Out.Average(a.Payments)
	return &m
}

// Change is how an amount stands against another.
type Change struct {
	// Direction is ChangeMore, ChangeLess or ChangeSame.
	Direction string
	// Amount is the difference, never negative.
	Amount money.Money
}

// Change directions.
const (
	ChangeMore = "more"
	ChangeLess = "less"
	ChangeSame = "same"
)

// compare says how now stands against before, which has its currency. A
// difference within tolerance percent of before, or within floor units, is the
// same.
func compare(now, before money.Money, tolerance, floor int64) Change {
	d, _ := now.Sub(before) // one currency: cannot fail
	c := Change{Direction: ChangeSame, Amount: d.Abs()}
	diff := c.Amount.Amount()
	within := diff.Mul(money.NewDecimal(100, 0)).Cmp(before.Amount().Abs().Mul(money.NewDecimal(tolerance, 0))) <= 0 ||
		diff.Cmp(money.NewDecimal(floor, 0)) <= 0
	switch {
	case diff.IsZero() || within && (tolerance > 0 || floor > 0):
	case d.Sign() > 0:
		c.Direction = ChangeMore
	default:
		c.Direction = ChangeLess
	}
	return c
}

// What is as usual: within 12 percent of the usual figure, or within 5.
const (
	usualTolerance = 12
	usualFloor     = 5
)

// Net is money out less money back, what a budget counts as used.
func (a Amounts) Net() money.Money {
	n, _ := a.Out.Sub(a.Back) // one currency: cannot fail
	return n
}

// Month is the amounts of one month of the span.
type Month struct {
	Month calendar.YearMonth
	Amounts
}

// Line is one group over the span.
type Line struct {
	// Key is the category, label or merchant ID, or the kind of a line set
	// apart; empty for the line of transactions without one.
	Key string
	// ParentID is a category line's parent; empty for a top-level one.
	ParentID string
	Amounts
	Months []Month
	// Usual is the average money out of the up to [UsualMonths] months before
	// the last month of the span, over the months the data reaches back to;
	// nil with fewer than three.
	Usual *money.Money
	// AgainstUsual is the last month's money out against Usual; nil without
	// it.
	AgainstUsual *Change
}

// Day is the money out of one date, and of the month through it.
type Day struct {
	Date  calendar.Date
	Out   money.Money
	Total money.Money
}

// Previous is the month before a single month, to compare it with.
type Previous struct {
	Month calendar.YearMonth
	// Out is the whole month's money out; ToSameDay is it through the day of
	// the month the compared month is counted to.
	Out       money.Money
	ToSameDay money.Money
	Days      []Day
	// Change is the compared month's money out through its last counted day
	// against ToSameDay.
	Change Change
}

// Currency is the spending of one currency.
type Currency struct {
	Currency money.Currency
	// Total counts every transaction of the span that counts; its Out is the
	// cash flow's money out.
	Total  Amounts
	Months []Month
	// Lines are the groups, most money out first. A category's line includes
	// its children's, which are also lines of their own.
	Lines []Line
	// None are the transactions without a category, label or merchant.
	None Line
	// SetApart are cash and own transfers, not part of any line or of None
	// when grouping by category or merchant; empty when grouping by label.
	SetApart []Line
	// PossibleOwnTransfers counts the transactions of the span that may be own
	// transfers ([cashflow.Transfers.Check]); they are still counted.
	PossibleOwnTransfers int
	// LeftOut are the own transfers of the span, not in Total or any line;
	// LeftOutByAssistant are those of them the assistant's kind left out.
	LeftOut, LeftOutByAssistant Amounts
	// Days and Previous are set for a span of one month.
	Days     []Day
	Previous *Previous
}

// Result is the spending of a span.
type Result struct {
	From, To calendar.YearMonth
	GroupBy  GroupBy
	// Through is the last date counted: today within the current month.
	Through calendar.Date
	// Overlapping is true by label: a transaction can be in several lines,
	// which therefore never add up to a total.
	Overlapping bool
	Currencies  []Currency
	// HistoryFrom is the earliest date any selected account's imported
	// transactions start on; zero with none.
	HistoryFrom calendar.Date
	// ShortHistory counts the accounts whose history starts after the first
	// day of the span.
	ShortHistory int
}

type builder struct {
	months []calendar.YearMonth
	index  map[calendar.YearMonth]int
	cur    money.Currency
	zero   money.Money
}

func (b *builder) line(key string) *Line {
	l := &Line{Key: key, Amounts: b.amounts(), Months: make([]Month, len(b.months))}
	for i, m := range b.months {
		l.Months[i] = Month{Month: m, Amounts: b.amounts()}
	}
	return l
}

func (b *builder) amounts() Amounts { return Amounts{Out: b.zero, Back: b.zero} }

// add counts one transaction. Money out is added to Out; of money in, only a
// refund comes back: a salary or another receipt is neither.
func (a *Amounts) add(m money.Money, refund bool) error {
	a.Count++
	var err error
	switch m.Sign() {
	case -1:
		a.Payments++
		a.Out, err = a.Out.Add(m.Abs())
	case 1:
		if refund {
			a.Back, err = a.Back.Add(m)
		}
	}
	return err
}

func (l *Line) add(month int, m money.Money, refund bool) error {
	if err := l.Amounts.add(m, refund); err != nil {
		return err
	}
	return l.Months[month].add(m, refund)
}

type currencyBuild struct {
	builder
	total, none  *Line
	left, leftAI Amounts
	lines        map[string]*Line
	apart        map[string]*Line
	days, prior  map[calendar.Date]money.Money
}

// Compute derives the spending the query selects.
func Compute(in Input) (Result, error) {
	q := in.Query
	if err := q.Check(in.Today); err != nil {
		return Result{}, err
	}
	res := Result{From: q.From, To: q.To, GroupBy: q.GroupBy, Through: q.To.Last(), Overlapping: q.GroupBy == ByLabel, Currencies: []Currency{}}
	if res.Through.After(in.Today) {
		res.Through = in.Today
	}
	var months []calendar.YearMonth
	index := map[calendar.YearMonth]int{}
	for m := q.From; m.Compare(q.To) <= 0; {
		index[m] = len(months)
		months = append(months, m)
		next, err := m.AddMonths(1)
		if err != nil {
			return Result{}, err
		}
		m = next
	}
	span := cashflow.Span{From: q.From.First(), To: res.Through}
	single := q.From == q.To
	var prevSpan cashflow.Span
	var sameDay calendar.Date
	if single {
		prev, err := q.From.AddMonths(-1)
		if err != nil {
			return Result{}, err
		}
		prevSpan = cashflow.Span{From: prev.First(), To: prev.Last()}
		sameDay = prevSpan.To
		// The month of today is compared to the same day, on its last day
		// too: a longer month before may still have days after it.
		if q.To == in.Today.YearMonth() {
			if sameDay, err = calendar.ClampedDate(prev.Year(), prev.Month(), res.Through.Day()); err != nil {
				return Result{}, err
			}
		}
	}
	accounts := map[banking.AccountID]bool{}
	for _, id := range q.AccountIDs {
		accounts[id] = true
	}
	selected := func(id banking.AccountID) bool { return len(accounts) == 0 || accounts[id] }
	for id, first := range in.Facts.Earliest {
		if !selected(id) {
			continue
		}
		if res.HistoryFrom.IsZero() || first.Before(res.HistoryFrom) {
			res.HistoryFrom = first
		}
		if first.After(span.From) {
			res.ShortHistory++
		}
	}
	by := map[string]*currencyBuild{}
	get := func(c money.Currency) (*currencyBuild, error) {
		if cb := by[c.Code()]; cb != nil {
			return cb, nil
		}
		digits, ok := c.MinorUnits()
		if !ok {
			digits = 0
		}
		zero, err := money.Zero(c, digits)
		if err != nil {
			return nil, err
		}
		cb := &currencyBuild{builder: builder{months: months, index: index, cur: c, zero: zero},
			lines: map[string]*Line{}, apart: map[string]*Line{}, days: map[calendar.Date]money.Money{}, prior: map[calendar.Date]money.Money{}}
		cb.total, cb.none = cb.line(""), cb.line("")
		cb.left, cb.leftAI = cb.amounts(), cb.amounts()
		by[c.Code()] = cb
		return cb, nil
	}
	// The rule reads every account: the other side of a transfer may be on
	// one the query leaves out.
	transfers := cashflow.FindTransfers(in.Facts.Rows)
	paired := map[string]int{}
	for _, r := range in.Facts.Rows {
		if !selected(r.AccountID) || !q.Currency.IsZero() && r.Amount.Currency() != q.Currency {
			continue
		}
		if transfers.Check[r.ID] && span.Contains(r.Date) {
			paired[r.Amount.Currency().Code()]++
		}
		if by := transfers.LeftOut[r.ID]; by != "" && span.Contains(r.Date) && transferKeeps(q, in.Info[r.ID], in.Parents) {
			cb, err := get(r.Amount.Currency())
			if err != nil {
				return Result{}, err
			}
			if err := cb.left.add(r.Amount, true); err != nil {
				return Result{}, err
			}
			if by == cashflow.LeftByAssistant {
				if err := cb.leftAI.add(r.Amount, true); err != nil {
					return Result{}, err
				}
			}
		}
		if !transfers.Counts(r) || !q.keeps(in.Info[r.ID], in.Parents) {
			continue
		}
		inSpan := span.Contains(r.Date)
		before := single && prevSpan.Contains(r.Date)
		if !inSpan && !before {
			continue
		}
		cb, err := get(r.Amount.Currency())
		if err != nil {
			return Result{}, err
		}
		if r.Amount.Sign() < 0 {
			days := cb.days
			if before {
				days = cb.prior
			}
			sum, ok := days[r.Date]
			if !ok {
				sum = cb.zero
			}
			if days[r.Date], err = sum.Add(r.Amount.Abs()); err != nil {
				return Result{}, err
			}
		}
		if !inSpan {
			continue
		}
		m := index[r.Date.YearMonth()]
		info := in.Info[r.ID]
		refund := info.Kind == string(presentation.KindRefund)
		if err := cb.total.add(m, r.Amount, refund); err != nil {
			return Result{}, err
		}
		if q.GroupBy != ByLabel && slices.Contains(SetApartKinds(), info.Kind) {
			l := cb.apart[info.Kind]
			if l == nil {
				l = cb.line(info.Kind)
				cb.apart[info.Kind] = l
			}
			if err := l.add(m, r.Amount, refund); err != nil {
				return Result{}, err
			}
			continue
		}
		keys := keysOf(q.GroupBy, info, in.Parents)
		if len(keys) == 0 {
			if err := cb.none.add(m, r.Amount, refund); err != nil {
				return Result{}, err
			}
		}
		for _, k := range keys {
			l := cb.lines[k]
			if l == nil {
				l = cb.line(k)
				if q.GroupBy == ByCategory {
					l.ParentID = in.Parents[k]
				}
				cb.lines[k] = l
			}
			if err := l.add(m, r.Amount, refund); err != nil {
				return Result{}, err
			}
		}
	}
	// The usual figure needs whole months of data before the last one.
	usualFrom, usualTo := max(0, len(months)-1-UsualMonths), len(months)-1
	for usualFrom < usualTo && (res.HistoryFrom.IsZero() || months[usualFrom].Last().Before(res.HistoryFrom)) {
		usualFrom++
	}
	finish := func(l *Line) Line {
		if n := usualTo - usualFrom; n >= 3 {
			sum := l.Months[usualFrom].Out
			for _, m := range l.Months[usualFrom+1 : usualTo] {
				sum, _ = sum.Add(m.Out) // one currency: cannot fail
			}
			avg := sum.Average(n)
			l.Usual = &avg
			c := compare(l.Months[len(months)-1].Out, avg, usualTolerance, usualFloor)
			l.AgainstUsual = &c
		}
		return *l
	}
	for code, cb := range by {
		// A currency seen only in the month before has nothing to show.
		if cb.total.Count == 0 && len(cb.prior) == 0 && cb.left.Count == 0 {
			continue
		}
		c := Currency{Currency: cb.cur, Total: cb.total.Amounts, Months: cb.total.Months, Lines: make([]Line, 0, len(cb.lines)),
			None: finish(cb.none), SetApart: []Line{}, PossibleOwnTransfers: paired[code], LeftOut: cb.left, LeftOutByAssistant: cb.leftAI}
		for _, l := range cb.lines {
			// A group of receipts only spent nothing and got nothing back.
			if l.Out.IsZero() && l.Back.IsZero() {
				continue
			}
			c.Lines = append(c.Lines, finish(l))
		}
		slices.SortFunc(c.Lines, func(a, b Line) int {
			if n, _ := b.Out.Cmp(a.Out); n != 0 {
				return n
			}
			return strings.Compare(a.Key, b.Key)
		})
		for _, k := range SetApartKinds() {
			if l := cb.apart[k]; l != nil {
				c.SetApart = append(c.SetApart, finish(l))
			}
		}
		if single {
			var err error
			if c.Days, _, err = days(cb.days, span, cb.zero); err != nil {
				return Result{}, err
			}
			prev := &Previous{Month: prevSpan.From.YearMonth()}
			if prev.Days, prev.Out, err = days(cb.prior, prevSpan, cb.zero); err != nil {
				return Result{}, err
			}
			if _, prev.ToSameDay, err = days(cb.prior, cashflow.Span{From: prevSpan.From, To: sameDay}, cb.zero); err != nil {
				return Result{}, err
			}
			prev.Change = compare(c.Total.Out, prev.ToSameDay, 0, 0)
			c.Previous = prev
		}
		res.Currencies = append(res.Currencies, c)
	}
	slices.SortFunc(res.Currencies, func(a, b Currency) int { return strings.Compare(a.Currency.Code(), b.Currency.Code()) })
	return res, nil
}

// transferKeeps says whether a narrowed query says what was left out of it: a
// left-out payment is in no group's figures, so only the whole and a group it
// would have been in name it.
func transferKeeps(q Query, info Info, parents map[string]string) bool {
	return !q.narrowed() || q.keeps(info, parents)
}

// days lists every date of the span with its money out, and their sum.
func days(by map[calendar.Date]money.Money, s cashflow.Span, zero money.Money) ([]Day, money.Money, error) {
	var out []Day
	sum := zero
	for d := s.From; !d.After(s.To); {
		v, ok := by[d]
		if !ok {
			v = zero
		}
		var err error
		if sum, err = sum.Add(v); err != nil {
			return nil, zero, err
		}
		out = append(out, Day{Date: d, Out: v, Total: sum})
		if d, err = d.AddDays(1); err != nil {
			return nil, zero, err
		}
	}
	return out, sum, nil
}

// keysOf returns the lines a transaction belongs to: its category and that
// category's ancestors, its labels, or its merchant.
func keysOf(g GroupBy, i Info, parents map[string]string) []string {
	switch g {
	case ByLabel:
		return i.LabelIDs
	case ByMerchant:
		if i.MerchantID == "" {
			return nil
		}
		return []string{i.MerchantID}
	}
	var out []string
	for id := i.CategoryID; id != "" && !slices.Contains(out, id); id = parents[id] {
		out = append(out, id)
	}
	return out
}
