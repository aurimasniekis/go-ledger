package occurrences

import (
	"context"
	"database/sql"
	"fmt"
	"math"
	"sort"

	"github.com/aurimasniekis/go-ledger/internal/domain/occurrences"
)

// pendingPrefix starts the ID of an occurrence that is planned but not stored.
const pendingPrefix = "pending:"

// ReadOnly is an [occurrences.Reader] that never writes (ADR-0087, amended).
// Where [Store.List] first materialises the commitments that are not stored
// through the month in a write transaction, ReadOnly.List plans those
// occurrences in memory with the same generator and merges them with the
// stored ones, so the answer equals what Store.List would return while the
// database is left untouched. A planned occurrence has the ID
// "pending:<commitment>:<month>", is unpaid and has no payment facts or
// deferral plan (those need a stored occurrence); the first [Store.List]
// stores it under a new ID.
type ReadOnly struct{ *Store }

// ReadOnly returns the non-writing reader over the same database.
func (s *Store) ReadOnly() occurrences.Reader { return ReadOnly{s} }

// List is [Store.List] without the materialisation write.
func (r ReadOnly) List(ctx context.Context, f occurrences.ListFilter) ([]occurrences.Occurrence, error) {
	through := f.Month
	if !f.To.IsZero() {
		through = f.To.YearMonth()
	}
	var out []occurrences.Occurrence
	err := r.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		todo, err := unmaterialisedThrough(ctx, tx, through)
		if err != nil {
			return err
		}
		if len(todo) == 0 {
			out, err = listMonth(ctx, tx, f)
			return err
		}
		all := f
		all.After, all.Limit = "", math.MaxInt32-1
		stored, err := listMonth(ctx, tx, all)
		if err != nil {
			return err
		}
		// A cancelled occurrence is still stored: it must not be planned again.
		haveRows := stored
		if !f.IncludeCancelled {
			withCancelled := all
			withCancelled.IncludeCancelled = true
			if haveRows, err = listMonth(ctx, tx, withCancelled); err != nil {
				return err
			}
		}
		have := map[string]bool{}
		for _, o := range haveRows {
			have[o.CommitmentID+"|"+o.Month.String()] = true
		}
		want := map[string]bool{}
		for _, id := range f.CommitmentIDs {
			want[id] = true
		}
		now := r.now().UTC()
		merged := stored
		for _, p := range todo {
			if len(want) > 0 && !want[p.id] {
				continue
			}
			from := p.terms.FirstMonth()
			if p.has {
				next, err := p.horizon.AddMonths(1)
				if err != nil {
					return err
				}
				if next.Compare(from) > 0 {
					from = next
				}
			}
			for _, pl := range occurrences.Generate(p.terms, from, through) {
				if !f.To.IsZero() {
					if pl.DueDate.Compare(f.To) > 0 || (!f.From.IsZero() && pl.DueDate.Compare(f.From) < 0) {
						continue
					}
				} else if pl.Month != f.Month {
					continue
				}
				if have[p.id+"|"+pl.Month.String()] {
					continue
				}
				merged = append(merged, occurrences.Occurrence{
					ID: pendingPrefix + p.id + ":" + pl.Month.String(), CommitmentID: p.id, Month: pl.Month,
					DueDate: pl.DueDate, Amount: pl.Amount, Version: 1, CreatedAt: now, UpdatedAt: now,
				})
			}
		}
		sort.SliceStable(merged, func(i, j int) bool {
			if c := merged[i].DueDate.Compare(merged[j].DueDate); c != 0 {
				return c < 0
			}
			return merged[i].ID < merged[j].ID
		})
		if f.After != "" {
			idx := -1
			for k, o := range merged {
				if o.ID == f.After {
					idx = k
					break
				}
			}
			if idx < 0 {
				return occurrences.ErrCursorGone
			}
			merged = merged[idx+1:]
		}
		if f.Limit >= 0 && len(merged) > f.Limit+1 {
			merged = merged[:f.Limit+1]
		}
		out = merged
		return nil
	})
	if err != nil {
		return nil, fmt.Errorf("occurrences: read-only list: %w", err)
	}
	return out, nil
}
