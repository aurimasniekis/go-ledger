package income

import (
	"cmp"
	"slices"
	"strings"

	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
)

// Transaction is an incoming bank transaction that can be an income: still
// reported, not superseded, no own transfer and no refund.
type Transaction struct {
	ID        banking.TransactionID
	AccountID banking.AccountID
	// Amount is what came in.
	Amount money.Money
	Date   calendar.Date
	// Pending is true until the bank booked it.
	Pending bool
	// Doubt is set when something says it may be an own transfer: it is asked
	// about, never linked alone.
	Doubt bool
	// Keys name the payer: the merchant's ID and the simplified name, whichever
	// there are. Name is what to call them, Text the bank's own words.
	Keys []string
	Name string
	Text string
}

// from reports whether the payer known for a day paid the transaction.
func (t Transaction) from(payer string) bool { return payer != "" && slices.Contains(t.Keys, payer) }

// near reports whether b is within share of a, as 1/share: 10 is 10 %.
func near(a, b money.Money, share int64) bool {
	d, err := b.Sub(a)
	return err == nil && times(d.Abs(), share).Cmp(a.Amount()) <= 0
}

// candidate reports whether t may be day d (ADR-0126 point 6): the same account
// and currency, at most [AskDays] away, and within 25 % of the amount or from
// the known payer with at least 10 % of it.
func candidate(d Day, t Transaction) bool {
	if d.AccountID == "" || d.AccountID != t.AccountID || d.Amount.Currency() != t.Amount.Currency() || abs(d.Expected.DaysUntil(t.Date)) > AskDays {
		return false
	}
	return near(d.Amount, t.Amount, 4) || t.from(d.PayerKey) && times(t.Amount, 10).Cmp(d.Amount.Amount()) >= 0
}

// fits reports whether t is d by everything but being the only one (point 5).
func fits(d Day, t Transaction) bool {
	if t.Pending || t.Doubt || abs(d.Expected.DaysUntil(t.Date)) > WaitDays {
		return false
	}
	if d.Kind == About {
		return t.from(d.PayerKey) && near(d.Amount, t.Amount, 10)
	}
	return d.Amount.Equal(t.Amount) && (d.PayerKey == "" || t.from(d.PayerKey))
}

func abs(n int) int { return max(n, -n) }

// Match works out which transactions are which days. It returns the days with
// the certain links among their arrivals and the open questions, and the
// certain links that are not stored yet. days must hold every day within two
// weeks of the ones asked about, or a transaction that fits two days could be
// taken for one of them.
//
// The person's word wins: a closed or complete day gets nothing, a refused
// pair is never made, and a transaction linked to a day is no other day's.
func Match(days []Day, txns []Transaction) ([]Day, []Link) {
	out := slices.Clone(days)
	taken := map[banking.TransactionID]bool{}
	for _, d := range days {
		for _, a := range d.Arrivals {
			if a.State == Confirmed && a.TransactionID != "" {
				taken[a.TransactionID] = true
			}
		}
	}
	ofDay := make([][]int, len(days))
	booked := map[int]int{} // by transaction: the days it may be
	for i, d := range days {
		if d.Done() {
			continue
		}
		for n, t := range txns {
			refused := slices.ContainsFunc(d.Arrivals, func(a Arrival) bool { return a.TransactionID == t.ID })
			if taken[t.ID] || refused || !candidate(d, t) {
				continue
			}
			ofDay[i] = append(ofDay[i], n)
			booked[n]++
		}
	}
	var links []Link
	for i := range out {
		d := &out[i]
		d.Questions = nil
		sure := -1
		only := 0
		for _, n := range ofDay[i] {
			if !txns[n].Pending {
				only++
				sure = n
			}
		}
		if only == 1 && booked[sure] == 1 && !d.HasArrival() && fits(*d, txns[sure]) {
			t := txns[sure]
			d.Arrivals = append(slices.Clone(d.Arrivals), Arrival{TransactionID: t.ID, State: Confirmed, Origin: Auto, Amount: t.Amount, Date: t.Date, Text: t.Text, Counts: true})
			links = append(links, Link{IncomeID: d.IncomeID, Scheduled: d.Scheduled, TransactionID: t.ID})
			continue
		}
		for _, n := range ofDay[i] {
			d.Questions = append(d.Questions, Question{Transaction: txns[n], KnownPayer: txns[n].from(d.PayerKey)})
		}
		slices.SortFunc(d.Questions, func(a, b Question) int {
			return cmp.Or(a.Date.Compare(b.Date), strings.Compare(string(a.ID), string(b.ID)))
		})
	}
	return out, links
}
