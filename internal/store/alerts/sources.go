package alerts

import (
	"context"
	"database/sql"

	"github.com/aurimasniekis/go-ledger/internal/domain/alerts"
	"github.com/aurimasniekis/go-ledger/internal/store/sqlvalue"
)

// Reads for the detectors of the kinds about what other parts of Ledger
// found. They change nothing.

// Proposals reads the recurring costs that wait for the person.
func (s *Store) Proposals(ctx context.Context) ([]alerts.Proposal, error) {
	var out []alerts.Proposal
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT id, coalesce(merchant_id, ''), amount, currency FROM commitment_proposals WHERE state = 'open' ORDER BY id")
		if err != nil {
			return err
		}
		defer func() { _ = rows.Close() }()
		for rows.Next() {
			var p alerts.Proposal
			var amt sqlvalue.Amount
			var cur sqlvalue.Currency
			if err := rows.Scan(&p.ID, &p.MerchantID, &amt, &cur); err != nil {
				return err
			}
			if p.Amount, err = sqlvalue.Money(amt, cur); err != nil {
				return err
			}
			out = append(out, p)
		}
		return rows.Err()
	})
	return out, err
}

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
