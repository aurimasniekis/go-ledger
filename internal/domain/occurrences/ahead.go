package occurrences

import (
	"context"

	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
)

// Ahead is what decides a commitment's occurrences from a date on, read in
// one transaction: its current terms, how far it is materialised and its
// stored occurrences from that date's month on. It is the input of a
// commitment's next due occurrence (C-UI-S8-1), which is answered without
// materialising anything.
type Ahead struct {
	Terms Terms
	// Through is the last materialised month; HasThrough is false before
	// the first materialisation.
	Through    calendar.YearMonth
	HasThrough bool
	// Stored holds the stored occurrences of the from date's month and
	// later, cancelled ones included, by due date, then ID.
	Stored []Occurrence
}

// AheadReader reads [Ahead] for commitments; internal/store/occurrences
// implements it. It only reads: nothing is materialised.
type AheadReader interface {
	// Ahead returns the Ahead of each listed commitment from the date from
	// on. Unknown and deleted commitments are left out.
	Ahead(ctx context.Context, commitmentIDs []string, from calendar.Date) (map[string]Ahead, error)
}

// NextPlanned returns the first occurrence the terms schedule on or after
// from in a month that is not materialised yet: a month after Through that
// holds no stored occurrence (a stored one, even cancelled, decides its month
// instead). It is planned in memory, with the generator materialisation
// uses, so it is the occurrence the first read of that month would store.
// It reports false when the terms schedule nothing more: the end date has
// passed, or the search reached the end of the calendar.
func (a Ahead) NextPlanned(from calendar.Date) (Planned, bool) {
	m := from.YearMonth()
	if first := a.Terms.FirstMonth(); first.Compare(m) > 0 {
		m = first
	}
	if a.HasThrough && a.Through.Compare(m) >= 0 {
		next, err := a.Through.AddMonths(1)
		if err != nil {
			return Planned{}, false
		}
		m = next
	}
	stored := make(map[calendar.YearMonth]bool, len(a.Stored))
	for _, o := range a.Stored {
		stored[o.Month] = true
	}
	// A valid schedule falls due at least once in any MaxInterval months on
	// or after its start month. One more span covers a first month whose
	// date is before from, one more each month a stored occurrence takes,
	// and a year covers annual schedules.
	limit := (len(stored)+2)*commitments.MaxInterval + 12
	for range limit {
		if a.Terms.End != nil && m.Compare(a.Terms.End.YearMonth()) > 0 {
			return Planned{}, false
		}
		if !stored[m] {
			if d, ok := a.Terms.DueIn(m); ok && !d.Before(from) {
				return Planned{Month: m, DueDate: d, Amount: a.Terms.Amount}, true
			}
		}
		next, err := m.AddMonths(1)
		if err != nil {
			return Planned{}, false
		}
		m = next
	}
	return Planned{}, false
}
