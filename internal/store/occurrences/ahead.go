package occurrences

import (
	"context"
	"database/sql"
	"strings"

	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/occurrences"
)

var _ occurrences.AheadReader = (*Store)(nil)

// aheadChunk bounds the identifiers bound in one query.
const aheadChunk = 500

// Ahead reads, in one read transaction, the terms, horizon and stored
// occurrences of from's month and later (cancelled ones included) of each
// listed commitment. It never materialises: the months after the horizon are
// left for [occurrences.Ahead.NextPlanned] to plan in memory. Unknown and
// deleted commitments are left out.
func (s *Store) Ahead(ctx context.Context, commitmentIDs []string, from calendar.Date) (map[string]occurrences.Ahead, error) {
	out := make(map[string]occurrences.Ahead, len(commitmentIDs))
	if len(commitmentIDs) == 0 {
		return out, nil
	}
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		for start := 0; start < len(commitmentIDs); start += aheadChunk {
			chunk := commitmentIDs[start:min(start+aheadChunk, len(commitmentIDs))]
			if err := aheadChunkTx(ctx, tx, chunk, from, out); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

func aheadChunkTx(ctx context.Context, tx *sql.Tx, ids []string, from calendar.Date, out map[string]occurrences.Ahead) error {
	marks := "?" + strings.Repeat(", ?", len(ids)-1)
	args := make([]any, len(ids))
	for i, id := range ids {
		args[i] = id
	}
	rows, err := tx.QueryContext(ctx, "SELECT "+termsColumns+" FROM commitments c"+
		" LEFT JOIN commitment_occurrence_horizons h ON h.commitment_id = c.id"+
		" WHERE c.deleted_at IS NULL AND c.id IN ("+marks+")", args...)
	if err != nil {
		return err
	}
	err = func() error {
		defer func() { _ = rows.Close() }()
		for rows.Next() {
			u, err := scanTerms(rows)
			if err != nil {
				return err
			}
			out[u.id] = occurrences.Ahead{Terms: u.terms, Through: u.horizon, HasThrough: u.has}
		}
		return rows.Err()
	}()
	if err != nil {
		return err
	}
	occ, err := tx.QueryContext(ctx, "SELECT "+columns+" FROM commitment_occurrences AS o"+
		" WHERE o.commitment_id IN ("+marks+") AND o.month >= ? ORDER BY o.commitment_id, o.due_date, o.id",
		append(args, from.YearMonth().String())...)
	if err != nil {
		return err
	}
	defer func() { _ = occ.Close() }()
	for occ.Next() {
		o, err := scan(occ)
		if err != nil {
			return err
		}
		if a, ok := out[o.CommitmentID]; ok {
			a.Stored = append(a.Stored, o)
			out[o.CommitmentID] = a
		}
	}
	return occ.Err()
}
