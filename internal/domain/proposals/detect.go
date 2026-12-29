// Package proposals finds series of payments that look like a commitment
// (ADR-0124): at least three payments to one payee in one currency, amounts
// within 10 %, a whole number of months apart, five days either way. A series
// is only offered; only a person makes a commitment of it. Weekly series are
// not found.
package proposals

import (
	"slices"
	"strings"

	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
)

// Notice says what is not proposed.
const Notice = "A series is proposed after three payments a month or more apart. Weekly payments are not proposed."

const (
	// MinPayments is how many payments make a series a rule finds;
	// MinModelPayments one the assistant proposes.
	MinPayments      = 3
	MinModelPayments = 2
	// DayTolerance is how far a payment may be from a whole number of months
	// after the one before it.
	DayTolerance = 5
	// MaxEveryMonths is the longest interval of a proposed series.
	MaxEveryMonths = 12
	// lateDays is how long after the next payment was due a series is still
	// taken to be running.
	lateDays = 10
)

// Looks is what a series looks like.
type Looks string

// Looks.
const (
	LooksSubscription Looks = "subscription"
	LooksService      Looks = "service"
	LooksContract     Looks = "contract"
)

// Payment is one outgoing payment that counts and has no confirmed match.
type Payment struct {
	ID   banking.TransactionID
	Date calendar.Date
	// Amount is the positive amount paid.
	Amount money.Money
	// Key groups the payments of one payee; Name is what to call them and
	// MerchantID the merchant, when there is one.
	Key, Name, MerchantID string
}

// Series is a series of payments found.
type Series struct {
	Key, Name, MerchantID string
	// Amount is that of the latest payment.
	Amount      money.Money
	EveryMonths int
	Looks       Looks
	// Payments are by date.
	Payments []Payment
}

// within reports whether b is within 10 % of a.
func within(a, b money.Money) bool {
	if a.Currency() != b.Currency() {
		return false
	}
	diff, err := b.Sub(a)
	if err != nil {
		return false
	}
	return diff.Amount().Abs().Mul(money.NewDecimal(10, 0)).Cmp(a.Amount()) <= 0
}

// follows reports whether b comes k months after a, within the tolerance.
func follows(a, b calendar.Date, k int) bool {
	at, err := a.AddMonthsClamped(k)
	if err != nil {
		return false
	}
	d := at.DaysUntil(b)
	return d >= -DayTolerance && d <= DayTolerance
}

// chain is the longest run of payments k months apart that starts at i, taking
// the closest amount and date at each step.
func chain(ps []Payment, i, k int) []int {
	out := []int{i}
	last := i
	for j := i + 1; j < len(ps); j++ {
		if !follows(ps[last].Date, ps[j].Date, k) || !within(ps[last].Amount, ps[j].Amount) {
			continue
		}
		// Of the payments that would do, the one closest to the date.
		at, _ := ps[last].Date.AddMonthsClamped(k)
		best := j
		for n := j + 1; n < len(ps) && follows(ps[last].Date, ps[n].Date, k); n++ {
			if within(ps[last].Amount, ps[n].Amount) && abs(at.DaysUntil(ps[n].Date)) < abs(at.DaysUntil(ps[best].Date)) {
				best = n
			}
		}
		out = append(out, best)
		last, j = best, best
	}
	return out
}

func abs(n int) int { return max(n, -n) }

// others counts the payments between the first and the last of a chain that
// are like it in amount and not part of it. Many of them means the payee is
// paid such amounts more often, as at a weekly shop, and no series is offered.
func others(ps []Payment, c []int) int {
	n := 0
	for i := c[0]; i <= c[len(c)-1]; i++ {
		if !slices.Contains(c, i) && slices.ContainsFunc(c, func(j int) bool { return within(ps[j].Amount, ps[i].Amount) }) {
			n++
		}
	}
	return n
}

// Detect returns the running series among the payments, as of today.
func Detect(payments []Payment, today calendar.Date) []Series {
	groups := map[string][]Payment{}
	for _, p := range payments {
		k := p.Key + "|" + p.Amount.Currency().Code()
		groups[k] = append(groups[k], p)
	}
	var out []Series
	for _, ps := range groups {
		slices.SortFunc(ps, func(a, b Payment) int {
			if c := a.Date.Compare(b.Date); c != 0 {
				return c
			}
			return strings.Compare(string(a.ID), string(b.ID))
		})
		for {
			var best []int
			every := 0
			for k := 1; k <= MaxEveryMonths; k++ {
				for i := range ps {
					c := chain(ps, i, k)
					if len(c) >= MinPayments && len(c) > len(best) && others(ps, c) <= len(c)/3 && running(ps[c[len(c)-1]].Date, k, today) {
						best, every = c, k
					}
				}
			}
			if best == nil {
				break
			}
			out = append(out, seriesOf(ps, best, every))
			rest := ps[:0:0]
			for i, p := range ps {
				if !slices.Contains(best, i) {
					rest = append(rest, p)
				}
			}
			ps = rest
		}
	}
	slices.SortFunc(out, func(a, b Series) int {
		if c := strings.Compare(a.Key, b.Key); c != 0 {
			return c
		}
		return a.Payments[0].Date.Compare(b.Payments[0].Date)
	})
	return out
}

func running(last calendar.Date, k int, today calendar.Date) bool {
	next, err := last.AddMonthsClamped(k)
	if err != nil {
		return false
	}
	return next.DaysUntil(today) <= lateDays
}

func seriesOf(ps []Payment, c []int, every int) Series {
	s := Series{EveryMonths: every, Looks: LooksSubscription}
	for _, i := range c {
		s.Payments = append(s.Payments, ps[i])
		if !ps[i].Amount.Equal(ps[c[0]].Amount) {
			s.Looks = LooksService
		}
	}
	last := s.Payments[len(s.Payments)-1]
	s.Key, s.Name, s.MerchantID, s.Amount = last.Key, last.Name, last.MerchantID, last.Amount
	return s
}

// seriesFrom makes a series of exactly these payments, when they are one that
// is still running: at least two, of one currency, each a whole number of
// months after the one before. The payee is that of the latest payment.
func seriesFrom(payments []Payment, today calendar.Date) (Series, bool) {
	if len(payments) < MinModelPayments {
		return Series{}, false
	}
	ps := slices.Clone(payments)
	slices.SortFunc(ps, func(a, b Payment) int {
		if c := a.Date.Compare(b.Date); c != 0 {
			return c
		}
		return strings.Compare(string(a.ID), string(b.ID))
	})
	for k := 1; k <= MaxEveryMonths; k++ {
		if c := chain(ps, 0, k); len(c) == len(ps) && running(ps[len(ps)-1].Date, k, today) {
			return seriesOf(ps, c, k), true
		}
	}
	return Series{}, false
}

// Same reports whether a series is the one a stored proposal of the same key
// and currency stands for, so that a dismissed one does not come back.
func Same(stored, found money.Money) bool { return within(stored, found) }
