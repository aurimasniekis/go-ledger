package alerts

import (
	"context"
	"database/sql"

	"github.com/aurimasniekis/go-ledger/internal/domain/alerts"
	"github.com/aurimasniekis/go-ledger/internal/store/sqlvalue"
)

// Reads for the detectors of the kinds about what other parts of Ledger
// found. They change nothing.

// Contracts reads the commitments that have a contract and an end date.
func (s *Store) Contracts(ctx context.Context) ([]alerts.Contract, error) {
	var out []alerts.Contract
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT c.id, c.end_date FROM commitment_contracts k JOIN commitments c ON c.id = k.commitment_id"+
			" WHERE c.end_date IS NOT NULL ORDER BY c.id")
		if err != nil {
			return err
		}
		defer func() { _ = rows.Close() }()
		for rows.Next() {
			var c alerts.Contract
			var end sqlvalue.Date
			if err := rows.Scan(&c.CommitmentID, &end); err != nil {
				return err
			}
			c.EndsOn = end.Date
			out = append(out, c)
		}
		return rows.Err()
	})
	return out, err
}
