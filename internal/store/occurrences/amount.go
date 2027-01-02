package occurrences

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/occurrences"
	"github.com/aurimasniekis/go-ledger/internal/store"
	"github.com/aurimasniekis/go-ledger/internal/store/sqlvalue"
)

// SetAmountTx stores amount as the expected amount of o, read in this
// transaction, with its history row, and increases the version. It reports
// false and writes nothing when o expects that amount already; only a date
// set for itself alone is still released when thisDateOnly is false. Payment
// evidence is not touched. The caller validates and audits.
func SetAmountTx(ctx context.Context, tx *sql.Tx, id string, o occurrences.Occurrence, amount money.Money, thisDateOnly bool, now time.Time) (bool, error) {
	c, err := amount.Cmp(o.Amount)
	if err != nil {
		return false, err
	}
	if c == 0 {
		if thisDateOnly || !o.OwnAmount() {
			return false, nil
		}
		amount = o.Amount
	}
	var previousID sql.NullString
	err = tx.QueryRowContext(ctx, "UPDATE occurrence_amount_changes SET state = 'superseded', ended_at = ? WHERE occurrence_id = ? AND state = 'active' RETURNING id",
		store.Timestamp{Time: now}, o.ID).Scan(&previousID)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return false, fmt.Errorf("occurrences: set amount: %w", err)
	}
	if _, err := tx.ExecContext(ctx, "INSERT INTO occurrence_amount_changes (id, occurrence_id, amount, previous_amount, currency, previous_currency, this_date_only, previous_id, state, set_at)"+
		" VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)", id, o.ID, sqlvalue.Amount{Decimal: amount.Amount()}, sqlvalue.Amount{Decimal: o.Amount.Amount()},
		sqlvalue.Currency{Currency: o.Amount.Currency()}, sqlvalue.Currency{Currency: o.Amount.Currency()}, thisDateOnly, previousID, store.Timestamp{Time: now}); err != nil {
		return false, fmt.Errorf("occurrences: set amount: %w", err)
	}
	return true, writeAmount(ctx, tx, o, amount, now)
}

// UndoAmountTx restores the amount the active change replaced, and the change
// before it, or [occurrences.ErrNoAmountChange].
func UndoAmountTx(ctx context.Context, tx *sql.Tx, o occurrences.Occurrence, now time.Time) error {
	var id string
	var previousID sql.NullString
	var previous sqlvalue.Amount
	err := tx.QueryRowContext(ctx, "SELECT id, previous_id, previous_amount FROM occurrence_amount_changes WHERE occurrence_id = ? AND state = 'active'", o.ID).
		Scan(&id, &previousID, &previous)
	if errors.Is(err, sql.ErrNoRows) {
		return occurrences.ErrNoAmountChange
	}
	if err != nil {
		return err
	}
	amount, err := sqlvalue.Money(previous, sqlvalue.Currency{Currency: o.Amount.Currency()})
	if err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, "UPDATE occurrence_amount_changes SET state = 'undone', ended_at = ? WHERE id = ?", store.Timestamp{Time: now}, id); err != nil {
		return err
	}
	if previousID.Valid {
		// Only while it still describes the amount: an edit of the commitment
		// may have written over it in between.
		if _, err := tx.ExecContext(ctx, "UPDATE occurrence_amount_changes SET state = 'active', ended_at = NULL WHERE id = ? AND state = 'superseded' AND amount = ?",
			previousID.String, previous); err != nil {
			return fmt.Errorf("occurrences: restore the previous amount change: %w", err)
		}
	}
	return writeAmount(ctx, tx, o, amount, now)
}

func writeAmount(ctx context.Context, tx *sql.Tx, o occurrences.Occurrence, amount money.Money, now time.Time) error {
	_, err := store.UpdateVersioned(ctx, tx, "commitment_occurrences", "amount = ?, updated_at = ?", o.ID, o.Version,
		sqlvalue.Amount{Decimal: amount.Amount()}, store.Timestamp{Time: now})
	return err
}
