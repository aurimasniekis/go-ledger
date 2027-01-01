package occurrences

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"slices"

	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/occurrences"
)

var _ occurrences.HistoryReader = (*Store)(nil)

// allMonths bounds a read of every stored month of a commitment.
func allMonths() (from, to calendar.YearMonth) {
	from, _ = calendar.NewYearMonth(1, 1)
	to, _ = calendar.NewYearMonth(9999, 12)
	return from, to
}

// AllTx returns every stored occurrence of the commitment that is not
// cancelled, oldest month first.
func (s *Store) AllTx(ctx context.Context, tx *sql.Tx, commitmentID string) ([]occurrences.Existing, error) {
	from, to := allMonths()
	return s.existing(ctx, tx, commitmentID, from, to)
}

// History is [Store.AllTx] newest first, in one read transaction: it never
// materialises.
func (s *Store) History(ctx context.Context, commitmentID string) ([]occurrences.Existing, calendar.Date, error) {
	var out []occurrences.Existing
	var from calendar.Date
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		var err error
		if from, err = s.PendingTx(ctx, tx, commitmentID); err != nil {
			return err
		}
		out, err = s.AllTx(ctx, tx, commitmentID)
		return err
	})
	slices.Reverse(out) // one occurrence a month, so month order is date order
	return out, from, err
}

// PendingTx returns the effective date of the commitment's latest terms edit
// that took effect after the day it was made, zero when none is recorded.
func (s *Store) PendingTx(ctx context.Context, tx *sql.Tx, commitmentID string) (calendar.Date, error) {
	d, _, err := pending(ctx, tx, commitmentID)
	return d, err
}

// HorizonTx returns the last month materialised for the commitment.
func (s *Store) HorizonTx(ctx context.Context, tx *sql.Tx, commitmentID string) (calendar.YearMonth, bool, error) {
	return horizon(ctx, tx, commitmentID)
}

// RemoveLeftOverTx removes the named occurrences, each of which must be left
// over under the terms t ([occurrences.Terms.LeftOver]); one that is not
// refuses them all. A removed month is behind the horizon, so no later read
// creates it again. Suggestions and rejections go as with any removal (D31).
func (s *Store) RemoveLeftOverTx(ctx context.Context, tx *sql.Tx, commitmentID string, t occurrences.Terms, ids []string, today calendar.Date) (occurrences.Removal, error) {
	var r occurrences.Removal
	all, err := s.AllTx(ctx, tx, commitmentID)
	if err != nil {
		return r, err
	}
	byID := make(map[string]occurrences.Existing, len(all))
	for _, e := range all {
		byID[e.ID] = e
	}
	from, err := s.PendingTx(ctx, tx, commitmentID)
	if err != nil {
		return r, err
	}
	ids = slices.Compact(slices.Sorted(slices.Values(ids)))
	for _, id := range ids {
		e, ok := byID[id]
		if !ok {
			return r, &occurrences.UnknownRemovalError{OccurrenceID: id}
		}
		leftOver, after := t.LeftOver(e, today, from)
		if leftOver {
			continue
		}
		reason := occurrences.NotLeftOverScheduled
		_, scheduled := t.DueIn(e.Month)
		switch {
		case e.Paid:
			reason = occurrences.NotLeftOverPaid
		case e.Override:
			reason = occurrences.NotLeftOverOverride
		case after != nil:
			reason = occurrences.NotLeftOverPending
		case !scheduled:
			reason = occurrences.NotLeftOverNotDue
		}
		return r, &occurrences.NotLeftOverError{OccurrenceID: id, Reason: reason, From: from}
	}
	now := s.now().UTC()
	for _, id := range ids {
		g, err := s.removeOrCancel(ctx, tx, id, occurrences.CancelTermsChange, now)
		if err != nil {
			return r, fmt.Errorf("occurrences: remove left over: %w", err)
		}
		switch g {
		case goneDeleted:
			r.Deleted++
		case goneCancelled:
			r.Cancelled++
		default:
			return r, errors.New("occurrences: a left-over occurrence could not be removed")
		}
		r.Months = append(r.Months, byID[id].Month)
	}
	slices.SortFunc(r.Months, calendar.YearMonth.Compare)
	return r, nil
}
