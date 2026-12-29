package spending

import (
	"math/big"
	"slices"
	"strings"

	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/occurrences"
)

// RecurringNotice is what every presentation of recurring costs should say.
const RecurringNotice = "What your recorded commitments come to by their schedules in twelve months, per currency. " +
	"It is a forecast from the schedules, not a record of payments."

// RecurringMonths is the span of the recurring costs: the current month and
// the eleven after it.
const RecurringMonths = 12

// Commitment is a recorded commitment as recurring costs count it.
type Commitment struct {
	ID    string
	Name  string
	Terms occurrences.Terms
	// Groups are the keys of the groups it is in: its kind, category, labels
	// or buckets. None means the group without one.
	Groups []string
}

// RecurringMonth is one month of the twelve: what falls due every month and
// what falls due less often.
type RecurringMonth struct {
	Month      calendar.YearMonth
	Monthly    money.Money
	LessOften  money.Money
	LessCounts []string // the commitments due less often, by ID
}

// Cost is one commitment in a group.
type Cost struct {
	CommitmentID string
	// Year is what falls due in the twelve months.
	Year money.Money
	// Next is the first due date from today on; zero when none falls due in
	// the span.
	Next calendar.Date
}

// RecurringGroup is a group of commitments of one currency.
type RecurringGroup struct {
	// Key is empty for the commitments without one.
	Key   string
	Year  money.Money
	Month money.Money // Year / 12, rounded: an average
	Costs []Cost
	// SharePermille is Year's part of the currency's year; nil when groups
	// overlap.
	SharePermille *int
}

// permille is part's share of whole in thousandths, half up; 0 of nothing.
func permille(part, whole money.Decimal) int {
	scale := max(part.Scale(), whole.Scale())
	p, errP := part.WithScale(scale)
	w, errW := whole.WithScale(scale)
	if errP != nil || errW != nil || w.Sign() == 0 {
		return 0
	}
	n := new(big.Int).Mul(p.Coefficient(), big.NewInt(1000))
	n.Add(n, new(big.Int).Rsh(w.Coefficient(), 1))
	return int(n.Div(n, w.Coefficient()).Int64())
}

// RecurringCurrency is the recurring costs of one currency.
type RecurringCurrency struct {
	Currency money.Currency
	Year     money.Money
	Month    money.Money
	Months   []RecurringMonth
	Groups   []RecurringGroup
	// Upcoming is every payment scheduled from today to the end of the
	// span, soonest first within each commitment, in no order between them.
	Upcoming []Upcoming
}

// Upcoming is one scheduled payment that has not fallen due before today.
type Upcoming struct {
	CommitmentID string
	Date         calendar.Date
	Amount       money.Money
}

// Recurring is the recurring costs as of today.
type Recurring struct {
	From, To calendar.YearMonth
	// Overlapping is true when a commitment can be in several groups.
	Overlapping bool
	Currencies  []RecurringCurrency
}

// ComputeRecurring sums what the active commitments schedule in the twelve
// months from today's month.
func ComputeRecurring(cs []Commitment, overlapping bool, today calendar.Date) (Recurring, error) {
	from := today.YearMonth()
	to, err := from.AddMonths(RecurringMonths - 1)
	if err != nil {
		return Recurring{}, err
	}
	out := Recurring{From: from, To: to, Overlapping: overlapping, Currencies: []RecurringCurrency{}}
	type build struct {
		cur    RecurringCurrency
		zero   money.Money
		groups map[string]*RecurringGroup
	}
	by := map[string]*build{}
	for _, c := range cs {
		if c.Terms.End != nil && c.Terms.End.Before(today) {
			continue
		}
		due := occurrences.Generate(c.Terms, from, to)
		if len(due) == 0 {
			continue
		}
		cur := c.Terms.Amount.Currency()
		b := by[cur.Code()]
		if b == nil {
			digits, ok := cur.MinorUnits()
			if !ok {
				digits = 0
			}
			zero, err := money.Zero(cur, digits)
			if err != nil {
				return Recurring{}, err
			}
			b = &build{cur: RecurringCurrency{Currency: cur, Year: zero}, zero: zero, groups: map[string]*RecurringGroup{}}
			for i := range RecurringMonths {
				m, err := from.AddMonths(i)
				if err != nil {
					return Recurring{}, err
				}
				b.cur.Months = append(b.cur.Months, RecurringMonth{Month: m, Monthly: zero, LessOften: zero, LessCounts: []string{}})
			}
			by[cur.Code()] = b
		}
		cost := Cost{CommitmentID: c.ID, Year: b.zero}
		everyMonth := c.Terms.Schedule.Interval == 1
		for _, d := range due {
			i := (d.Month.Year()-from.Year())*12 + int(d.Month.Month()) - int(from.Month())
			if cost.Year, err = cost.Year.Add(d.Amount); err != nil {
				return Recurring{}, err
			}
			if !d.DueDate.Before(today) {
				if cost.Next.IsZero() {
					cost.Next = d.DueDate
				}
				b.cur.Upcoming = append(b.cur.Upcoming, Upcoming{CommitmentID: c.ID, Date: d.DueDate, Amount: d.Amount})
			}
			m := &b.cur.Months[i]
			if everyMonth {
				m.Monthly, err = m.Monthly.Add(d.Amount)
			} else {
				m.LessOften, err = m.LessOften.Add(d.Amount)
				m.LessCounts = append(m.LessCounts, c.ID)
			}
			if err != nil {
				return Recurring{}, err
			}
		}
		if b.cur.Year, err = b.cur.Year.Add(cost.Year); err != nil {
			return Recurring{}, err
		}
		keys := c.Groups
		if len(keys) == 0 {
			keys = []string{""}
		}
		for _, k := range keys {
			g := b.groups[k]
			if g == nil {
				g = &RecurringGroup{Key: k, Year: b.zero}
				b.groups[k] = g
			}
			if g.Year, err = g.Year.Add(cost.Year); err != nil {
				return Recurring{}, err
			}
			g.Costs = append(g.Costs, cost)
		}
	}
	for _, b := range by {
		b.cur.Month = b.cur.Year.Average(RecurringMonths)
		for _, g := range b.groups {
			g.Month = g.Year.Average(RecurringMonths)
			if !overlapping {
				share := permille(g.Year.Amount(), b.cur.Year.Amount())
				g.SharePermille = &share
			}
			slices.SortFunc(g.Costs, func(a, b Cost) int {
				if n, _ := b.Year.Cmp(a.Year); n != 0 {
					return n
				}
				return strings.Compare(a.CommitmentID, b.CommitmentID)
			})
			b.cur.Groups = append(b.cur.Groups, *g)
		}
		slices.SortFunc(b.cur.Groups, func(a, b RecurringGroup) int {
			if n, _ := b.Year.Cmp(a.Year); n != 0 {
				return n
			}
			return strings.Compare(a.Key, b.Key)
		})
		out.Currencies = append(out.Currencies, b.cur)
	}
	slices.SortFunc(out.Currencies, func(a, b RecurringCurrency) int { return strings.Compare(a.Currency.Code(), b.Currency.Code()) })
	return out, nil
}
