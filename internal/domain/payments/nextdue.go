package payments

import (
	"context"
	"slices"

	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/occurrences"
)

// Next is a commitment's next due occurrence (C-UI-S8-1): the earliest
// occurrence due today or later in the reporting zone that is still owed,
// that is neither paid (by evidence or by a "paid" override) nor cancelled.
// Occurrence.ID is empty when the occurrence is not materialised yet and was
// planned in memory from the commitment's terms. Status is upcoming, due or
// partially_paid. An occurrence due before today is never the next due one:
// overdue occurrences are the monthly view's (GET /occurrences/summary).
type Next struct {
	Occurrence occurrences.Occurrence
	Status     Status
}

// FactsFunc returns the payment facts of each listed occurrence;
// [Store.Facts] is one.
type FactsFunc func(ctx context.Context, occurrenceIDs []string) (map[string]Facts, error)

// NextDue returns the next due occurrence of each commitment in ahead (read
// from today on); a commitment with nothing more to pay is left out. It
// writes nothing: a stored occurrence's state is derived from its facts, and
// the months that are not materialised are planned in memory
// ([occurrences.Ahead.NextPlanned]).
//
// The stored occurrences are judged in rounds, the earliest still undecided
// one of each commitment per round, so the facts of later occurrences are
// read only when the earlier ones are paid.
func NextDue(ctx context.Context, ahead map[string]occurrences.Ahead, facts FactsFunc, today calendar.Date) (map[string]Next, error) {
	ids := make([]string, 0, len(ahead))
	for id := range ahead {
		ids = append(ids, id)
	}
	slices.Sort(ids)
	pending := make(map[string][]occurrences.Occurrence, len(ids))
	for _, id := range ids {
		for _, o := range ahead[id].Stored {
			if o.CancelledAt == nil && !o.DueDate.Before(today) {
				pending[id] = append(pending[id], o)
			}
		}
	}
	stored := make(map[string]Next, len(ids))
	for {
		var batch []string
		for _, id := range ids {
			if p := pending[id]; len(p) > 0 {
				batch = append(batch, p[0].ID)
			}
		}
		if len(batch) == 0 {
			break
		}
		f, err := facts(ctx, batch)
		if err != nil {
			return nil, err
		}
		for _, id := range ids {
			p := pending[id]
			if len(p) == 0 {
				continue
			}
			o := p[0]
			st := Derive(ctx, o, f[o.ID], today, nil)
			if st.Status == StatusPaid || st.Status == StatusCancelled {
				pending[id] = p[1:]
				continue
			}
			stored[id] = Next{Occurrence: o, Status: st.Status}
			delete(pending, id)
		}
	}
	out := make(map[string]Next, len(ids))
	for _, id := range ids {
		s, hasStored := stored[id]
		p, planned := ahead[id].NextPlanned(today)
		switch {
		case planned && (!hasStored || p.DueDate.Before(s.Occurrence.DueDate)):
			out[id] = Next{Occurrence: occurrences.Occurrence{CommitmentID: id, Month: p.Month, DueDate: p.DueDate, Amount: p.Amount},
				Status: TimingOf(p.DueDate, today)}
		case hasStored:
			out[id] = s
		}
	}
	return out, nil
}
