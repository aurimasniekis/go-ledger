package outlook

import (
	"cmp"
	"slices"
	"strings"

	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/monthview"
	"github.com/aurimasniekis/go-ledger/internal/domain/payments"
)

// Item is an occurrence still due: a part of [CurrencyLine.StillDue].
type Item struct {
	monthview.Row
	// Overdue says whether it is part of Overdue, else of Upcoming.
	Overdue     bool
	Outstanding money.Money
	// Fees are the fees and charges its active plan still has.
	Fees money.Money
}

// Owed is what a row owes in the outlook and the fees its active deferral
// still plans; a cancelled occurrence owes no principal.
func Owed(r monthview.Row) (principal, fees money.Money) {
	zero, _ := money.Zero(r.Occurrence.Amount.Currency(), r.Occurrence.Amount.Amount().Scale())
	principal, fees = zero, zero
	if r.State.Status != payments.StatusCancelled {
		principal = owedOf(r.State, zero)
	}
	if r.Deferral != nil && r.Deferral.Active() {
		for _, a := range r.Deferral.Adjustments {
			if a.Planned() {
				// A fee is always in the occurrence's currency.
				fees, _ = fees.Add(a.Amount)
			}
		}
	}
	return principal, fees
}

// PlannedDate is the date of the row's active deferral.
func PlannedDate(r monthview.Row) (calendar.Date, bool) {
	if r.Deferral == nil || !r.Deferral.Active() {
		return calendar.Date{}, false
	}
	return r.Deferral.PlannedDate, true
}

// Items lists every occurrence behind StillDue, by due date, then by name. The
// outstanding amounts of a currency add up to its Overdue and Upcoming.
func (o Outlook) Items() []Item {
	out := []Item{}
	for _, r := range o.Rows {
		due := r.State.Timing == payments.StatusUpcoming || r.State.Timing == payments.StatusDue
		overdue := r.State.Timing == payments.StatusOverdue
		if r.State.Status == payments.StatusPaid || r.State.Status == payments.StatusCancelled || !due && !overdue {
			continue
		}
		it := Item{Row: r, Overdue: overdue}
		it.Outstanding, it.Fees = Owed(r)
		out = append(out, it)
	}
	slices.SortStableFunc(out, func(a, b Item) int {
		return cmp.Or(a.Occurrence.DueDate.Compare(b.Occurrence.DueDate), strings.Compare(a.CommitmentName, b.CommitmentName), strings.Compare(a.Occurrence.ID, b.Occurrence.ID))
	})
	return out
}
