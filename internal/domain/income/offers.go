package income

import (
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"slices"
	"strconv"
	"strings"

	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
)

// MinPayments is how many payments make a regular income.
const MinPayments = 3

// Offer is a regular income found in the transactions.
type Offer struct {
	// Key names the series for its dismissal. It holds no bank text.
	Key       string
	PayerName string
	Payments  []Transaction
	// Next is the next day it is expected on.
	Next ScheduledDay
	// Draft is the form filled in, or Split for a salary paid in parts.
	Draft Fields
	Split *SplitFields
}

// rhythm is a schedule tried on a payer's payments, with the start that anchors
// its weeks.
type rhythm struct {
	Schedule
	start calendar.Date
}

// run is the payments a rhythm explains, one per day of it, without a gap and
// up to now.
type run struct {
	rhythm
	payments []int
	// off adds up how many days the payments are away from their days.
	off  int
	next ScheduledDay
}

// score prefers many payments and small distances: a rhythm that only drifts
// along with the payments explains a few of them badly.
func (r run) score() int { return WaitDays*len(r.payments) - r.off }

// Bounds of the search. A payer of two salaries a month makes 74 payments in
// the months looked at and a weekly one 161; who pays more often than that is
// looked at by the latest payments. A salary has at most four parts in a month.
const (
	maxPayments = 200
	maxOffers   = 4
)

// Find looks for regular income (ADR-0126 point 8): at least [MinPayments]
// payments of one payer into one account in one currency, amounts within 25 %
// of the middle one, on days one schedule explains within [WaitDays] days, the
// last one not missed. It looks at the latest [maxPayments] of a payer and
// finds at most [maxOffers] for them. It stops when the context ends.
func Find(ctx context.Context, txns []Transaction, today calendar.Date) ([]Offer, error) {
	groups := map[string][]Transaction{}
	for _, t := range txns {
		if t.Pending || len(t.Keys) == 0 || t.Date.After(today) {
			continue
		}
		k := t.Keys[0] + "\x00" + string(t.AccountID) + "\x00" + t.Amount.Currency().Code()
		groups[k] = append(groups[k], t)
	}
	var out []Offer
	for key, ts := range groups {
		slices.SortFunc(ts, func(a, b Transaction) int {
			return cmp.Or(a.Date.Compare(b.Date), strings.Compare(string(a.ID), string(b.ID)))
		})
		ts = ts[max(0, len(ts)-maxPayments):]
		for n := 0; n < maxOffers && len(ts) >= MinPayments; n++ {
			best, ok, err := bestRun(ctx, ts, today)
			if err != nil {
				return nil, err
			}
			if !ok {
				break
			}
			out = append(out, offerOf(key, ts, best))
			rest := ts[:0:0]
			for i, t := range ts {
				if !slices.Contains(best.payments, i) {
					rest = append(rest, t)
				}
			}
			ts = rest
		}
	}
	slices.SortFunc(out, func(a, b Offer) int {
		return cmp.Or(a.Next.Expected.Compare(b.Next.Expected), strings.Compare(a.Key, b.Key))
	})
	return out, nil
}

// rhythms are the schedules worth trying, the plainest first: of two that
// explain the payments equally well the first is taken.
func rhythms(ts []Transaction) []rhythm {
	first := ts[0].Date.YearMonth().First()
	var out []rhythm
	seen := map[int]bool{31: true}
	days := []int{31}
	for _, t := range ts {
		for n := -WaitDays; n <= WaitDays; n++ {
			if d, err := t.Date.AddDays(n); err == nil && !seen[d.Day()] {
				seen[d.Day()] = true
				days = append(days, d.Day())
			}
		}
	}
	slices.Sort(days)
	for _, every := range []int{1, 2, 3, 6, 12} {
		// Months count from the start, so each month of the cycle is tried.
		for phase := range every {
			m, err := first.YearMonth().AddMonths(phase)
			if err != nil {
				continue
			}
			out = append(out, rhythm{Schedule{Kind: LastWorkingDay, Every: every, Weekend: WeekendSame}, m.First()})
			for _, w := range []Weekend{WeekendBefore, WeekendSame, WeekendAfter} {
				for _, d := range days {
					out = append(out, rhythm{Schedule{Kind: DayOfMonth, Every: every, Day: d, Weekend: w}, m.First()})
				}
			}
		}
	}
	for _, every := range []int{1, 2, 3, 4} {
		for i := range min(len(ts), 2*every+1) {
			out = append(out, rhythm{Schedule{Kind: EveryWeeks, Every: every, Weekend: WeekendSame}, ts[i].Date})
		}
	}
	return out
}

// planned is a rhythm with its days, each as a number of days after the first
// payment. They are worked out once for all amounts tried.
type planned struct {
	rhythm
	days []ScheduledDay
	at   []int
}

func bestRun(ctx context.Context, ts []Transaction, today calendar.Date) (run, bool, error) {
	var best run
	found := false
	until, err := today.AddMonthsClamped(13)
	if err != nil {
		return best, false, nil
	}
	from, err := ts[0].Date.AddDays(-WaitDays)
	if err != nil {
		return best, false, nil
	}
	first := ts[0].Date
	at := make([]int, len(ts))
	for i, t := range ts {
		at[i] = first.DaysUntil(t.Date)
	}
	var plans []planned
	tried := map[string]bool{}
	for _, middle := range ts {
		if err := ctx.Err(); err != nil {
			return best, false, err
		}
		var like []int
		var set strings.Builder
		for i, t := range ts {
			if near(middle.Amount, t.Amount, 4) {
				like = append(like, i)
				set.WriteString(strconv.Itoa(i) + " ")
			}
		}
		// Amounts that are like the same payments find the same.
		if len(like) < MinPayments || tried[set.String()] {
			continue
		}
		tried[set.String()] = true
		if plans == nil {
			for _, r := range rhythms(ts) {
				p := planned{rhythm: r, days: r.Days(r.start, calendar.Date{}, from, until)}
				for _, d := range p.days {
					p.at = append(p.at, first.DaysUntil(d.Expected))
				}
				plans = append(plans, p)
			}
		}
		for _, p := range plans {
			c, ok := follow(at, like, p, first.DaysUntil(today))
			// The amounts are compared last: that costs the most.
			if ok && (!found || c.score() > best.score()) && alike(ts, c.payments) {
				best, found = c, true
			}
		}
	}
	return best, found, nil
}

// follow takes the rhythm's days up to now and keeps the last ones that each
// have a payment within [WaitDays] days. at are the days of the payments, in
// order, and like the payments looked at.
func follow(at, like []int, p planned, today int) (run, bool) {
	out := run{rhythm: p.rhythm}
	used := make([]bool, len(at))
	lo := 0
	for n, day := range p.at {
		for lo < len(like) && at[like[lo]] < day-WaitDays {
			lo++
		}
		best := -1
		for _, i := range like[lo:] {
			if at[i] > day+WaitDays {
				break
			}
			if !used[i] && (best < 0 || abs(at[i]-day) < abs(at[best]-day)) {
				best = i
			}
		}
		if best < 0 {
			if today-day <= WaitDays {
				out.next = p.days[n]
				break
			}
			// Missed: what came before is another series.
			out.payments, out.off = out.payments[:0], 0
			continue
		}
		used[best] = true
		out.payments = append(out.payments, best)
		out.off += abs(at[best] - day)
	}
	return out, len(out.payments) >= MinPayments && !out.next.Expected.IsZero()
}

// alike reports whether every payment is within 25 % of the middle one.
func alike(ts []Transaction, of []int) bool {
	mid := middle(ts, of)
	return !slices.ContainsFunc(of, func(i int) bool { return !near(mid, ts[i].Amount, 4) })
}

// middle is the middle amount of the payments, the lower of two.
func middle(ts []Transaction, of []int) money.Money {
	amounts := make([]money.Money, len(of))
	for n, i := range of {
		amounts[n] = ts[i].Amount
	}
	slices.SortFunc(amounts, func(a, b money.Money) int { return a.Amount().Cmp(b.Amount()) })
	return amounts[(len(amounts)-1)/2]
}

func offerOf(group string, ts []Transaction, r run) Offer {
	o := Offer{Key: offerKey(group, r), Next: r.next}
	for _, i := range r.payments {
		o.Payments = append(o.Payments, ts[i])
	}
	last := o.Payments[len(o.Payments)-1]
	o.PayerName = last.Name
	kind := Exact
	for _, p := range o.Payments {
		if !p.Amount.Equal(last.Amount) {
			kind = About
		}
	}
	o.Draft = Fields{Name: nameOf(last), Amount: middle(ts, r.payments), Kind: kind, AccountID: last.AccountID, Schedule: r.Schedule,
		Start: r.next.Scheduled, PayerKey: last.Keys[0], StartsStretch: true}
	return o
}

// nameOf is the name offered for an income: its payer's.
func nameOf(t Transaction) string {
	name := []rune(t.Name)
	return string(name[:min(len(name), MaxName)])
}

// offerKey names a series by its payer, account and currency (as a hash: a key
// is part of an address and must not hold bank text), its kind of rhythm and
// where in it the payments fall.
func offerKey(group string, r run) string {
	sum := sha256.Sum256([]byte(group))
	k, at := "m", 31
	switch r.Kind {
	case EveryWeeks:
		epoch := calendar.MustDate(2000, 1, 3)
		k, at = "w", epoch.DaysUntil(r.start)%(7*r.Every)
	case DayOfMonth:
		at = r.Day
	}
	return fmt.Sprintf("%s-%s%d-%d", hex.EncodeToString(sum[:12]), k, r.Every, at)
}

// ValidKey reports whether key can be the key of an offer.
func ValidKey(key string) bool {
	_, _, _, ok := splitKey(key)
	return ok
}

func splitKey(key string) (series, rhythm string, at int, ok bool) {
	p := strings.Split(key, "-")
	if len(p) != 3 || len(p[0]) != 24 || len(p[1]) < 2 || len(p[1]) > 3 {
		return "", "", 0, false
	}
	if _, err := hex.DecodeString(p[0]); err != nil {
		return "", "", 0, false
	}
	at, err := strconv.Atoi(p[2])
	return p[0], p[1], at, err == nil && at >= 0 && at < 400
}

// SameSeries reports whether two keys name one series: the day a schedule is
// found on can move a little as payments come in.
func SameSeries(a, b string) bool {
	as, ar, aa, aok := splitKey(a)
	bs, br, ba, bok := splitKey(b)
	if !aok || !bok || as != bs || ar != br {
		return false
	}
	round := 31
	if ar[0] == 'w' {
		n, err := strconv.Atoi(ar[1:])
		if err != nil {
			return false
		}
		round = 7 * n
	}
	d := abs(aa - ba)
	return min(d, round-d) <= WaitDays
}

// linked reports whether a payment of the offer is in the set.
func (o Offer) linked(ids map[banking.TransactionID]bool) bool {
	return slices.ContainsFunc(o.Payments, func(t Transaction) bool { return ids[t.ID] })
}
