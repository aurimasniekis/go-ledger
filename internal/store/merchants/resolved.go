package merchants

import (
	"context"
	"database/sql"

	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
)

// AllResolved returns the merchant of every transaction that resolves to one,
// in a fixed number of queries. Spending and the series found in transactions
// read it.
func (s *Store) AllResolved(ctx context.Context) (map[banking.TransactionID]string, error) {
	out := map[banking.TransactionID]string{}
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		ids, err := queryIDs(ctx, tx, "SELECT id FROM merchants")
		if err != nil || len(ids) == 0 {
			return err
		}
		merchants := make([]string, len(ids))
		for i, id := range ids {
			merchants[i] = string(id)
		}
		by, err := s.resolvedTx(ctx, tx, merchants)
		if err != nil {
			return err
		}
		for m, txs := range by {
			for _, id := range txs {
				out[id] = m
			}
		}
		return nil
	})
	return out, err
}
