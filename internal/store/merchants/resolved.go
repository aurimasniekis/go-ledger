package merchants

import (
	"context"
	"database/sql"

	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
)

// ResolvedIDs returns the resolved merchant of every bank transaction that has
// one.
func (s *Store) ResolvedIDs(ctx context.Context) (map[banking.TransactionID]string, error) {
	out := map[banking.TransactionID]string{}
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		rows, err := queryIDs(ctx, tx, "SELECT id FROM merchants ORDER BY id")
		if err != nil {
			return err
		}
		if len(rows) == 0 {
			return nil
		}
		ids := make([]string, len(rows))
		for i, id := range rows {
			ids[i] = string(id)
		}
		byMerchant, err := s.resolvedTx(ctx, tx, ids)
		if err != nil {
			return err
		}
		for merchant, txs := range byMerchant {
			for _, id := range txs {
				out[id] = merchant
			}
		}
		return nil
	})
	return out, err
}
