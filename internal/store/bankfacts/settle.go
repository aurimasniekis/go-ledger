package bankfacts

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"slices"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/matches"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/store"
	"github.com/aurimasniekis/go-ledger/internal/store/sqlvalue"
)

// replacedSuggestion is the reason recorded on a suggestion for a booked row
// that a confirmation made while it was pending moves to.
const replacedSuggestion = "the pending payment confirmed for this occurrence was booked as this transaction"

// waiting is a match confirmed while its payment was pending that the bank has
// not settled yet, with the transaction as the import left it.
type waiting struct {
	match   matches.Match // ID, TransactionID, OccurrenceID, Amount, Origin, State, BankState, UpdatedAt
	status  banking.BookingStatus
	gone    bool
	booked  banking.TransactionID // superseded_by
	pending money.Money           // the pending row's amount
}

// settlePendingTx records what the import that just changed the account's
// transactions did to the payments a person confirmed while they were pending
// (ADR-0128 point 4). linked are the pending rows this import linked to their
// booked row. It runs inside the import's write transaction, so a reader never
// sees the booked row without the match that belongs to it.
//
// Every change is a history entry, an audit entry by the system and a new
// version of the match and its occurrence.
func (s *Store) settlePendingTx(ctx context.Context, tx *sql.Tx, account banking.AccountID, linked []banking.TransactionID, at time.Time) error {
	list, err := waitingTx(ctx, tx, account)
	if err != nil {
		return fmt.Errorf("bankfacts: read payments confirmed while pending: %w", err)
	}
	began := at
	for _, w := range list {
		m := w.match
		// A person can confirm while the refresh that began before is reading
		// the bank: what the bank did is recorded after it.
		if at = began; m.UpdatedAt.After(at) {
			at = m.UpdatedAt
		}
		switch {
		case w.booked != "":
			// A link made earlier was settled then: a match that could not
			// move waits for the person, not for the next import.
			if m.BankState == matches.BankDropped && !slices.Contains(linked, m.TransactionID) {
				continue
			}
			err = s.settleMoved(ctx, tx, w, at)
		case w.gone || (w.status != banking.StatusBooked && w.status != banking.StatusPending):
			if m.BankState == matches.BankDropped {
				continue
			}
			err = s.settle(ctx, tx, m, matches.ActionDropped, matches.BankDropped, false, at)
		case w.status == banking.StatusBooked:
			err = s.settle(ctx, tx, m, matches.ActionBooked, "", false, at)
		case m.BankState == matches.BankDropped:
			err = s.settle(ctx, tx, m, matches.ActionReturned, matches.BankPending, false, at)
		}
		if err != nil {
			return fmt.Errorf("bankfacts: settle payment match %s: %w", m.ID, err)
		}
	}
	return nil
}

// waitingTx reads the account's matches that wait for the bank, in the order
// they are settled: by due date, then ID.
func waitingTx(ctx context.Context, tx *sql.Tx, account banking.AccountID) ([]waiting, error) {
	rows, err := tx.QueryContext(ctx, "SELECT m.id, m.transaction_id, m.occurrence_id, m.amount, m.currency, m.origin, m.bank_state, m.updated_at,"+
		" t.booking_status, t.no_longer_reported_at IS NOT NULL, coalesce(t.superseded_by, ''), t.source_amount, t.source_currency"+
		" FROM payment_matches m JOIN bank_transactions t ON t.id = m.transaction_id JOIN commitment_occurrences o ON o.id = m.occurrence_id"+
		" WHERE m.bank_state IS NOT NULL AND m.bank_state <> 'amount_changed' AND t.account_id = ? ORDER BY o.due_date, m.id", account)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []waiting
	for rows.Next() {
		w := waiting{match: matches.Match{State: matches.StateConfirmed}}
		m := &w.match
		var amount, source sqlvalue.Amount
		var currency, sourceCurrency sqlvalue.Currency
		var updated store.Timestamp
		if err := rows.Scan(&m.ID, &m.TransactionID, &m.OccurrenceID, &amount, &currency, &m.Origin, &m.BankState, &updated, &w.status, &w.gone, &w.booked, &source, &sourceCurrency); err != nil {
			return nil, err
		}
		m.UpdatedAt = updated.Time
		if m.Amount, err = sqlvalue.Money(amount, currency); err != nil {
			return nil, err
		}
		if w.pending, err = sqlvalue.Money(source, sourceCurrency); err != nil {
			return nil, err
		}
		out = append(out, w)
	}
	return out, rows.Err()
}

// settleMoved moves a match to the booked row its pending one became. The
// allocation stays as the person set it and is lowered only to what the booked
// row has left; then, or when the booked amount is another one, the person is
// asked. A match the booked row cannot carry stays where it is, dropped.
func (s *Store) settleMoved(ctx context.Context, tx *sql.Tx, w waiting, at time.Time) error {
	m := w.match
	booked, left, taken, err := bookedRoomTx(ctx, tx, w.booked, m.OccurrenceID)
	if err != nil {
		return err
	}
	if taken || booked.Sign() >= 0 || booked.Currency() != m.Amount.Currency() || left.Sign() <= 0 {
		if m.BankState == matches.BankDropped {
			return nil
		}
		return s.settle(ctx, tx, m, matches.ActionDropped, matches.BankDropped, false, at)
	}
	action, state := matches.ActionBooked, matches.BankState("")
	if c, err := booked.Cmp(w.pending); err != nil || c != 0 {
		action, state = matches.ActionBookingChanged, matches.BankAmountChanged
	}
	if c, _ := m.Amount.Cmp(left); c > 0 {
		m.Amount, action, state = left, matches.ActionBookingChanged, matches.BankAmountChanged
	}
	if err := s.closeReplacedSuggestion(ctx, tx, w.booked, m.OccurrenceID, at); err != nil {
		return err
	}
	m.TransactionID = w.booked
	return s.settle(ctx, tx, m, action, state, true, at)
}

// bookedRoomTx reads the booked row's amount, what of it no confirmed match
// has taken, and whether one of those already pays the occurrence. The sum is
// exact and never computed in SQL.
func bookedRoomTx(ctx context.Context, tx *sql.Tx, id banking.TransactionID, occurrence string) (booked, left money.Money, taken bool, err error) {
	var a sqlvalue.Amount
	var c sqlvalue.Currency
	if err = tx.QueryRowContext(ctx, "SELECT source_amount, source_currency FROM bank_transactions WHERE id = ?", id).Scan(&a, &c); err != nil {
		return booked, left, false, err
	}
	if booked, err = sqlvalue.Money(a, c); err != nil {
		return booked, left, false, err
	}
	left = booked.Abs()
	rows, err := tx.QueryContext(ctx, "SELECT occurrence_id, amount, currency FROM payment_matches WHERE transaction_id = ? AND state = 'confirmed'", id)
	if err != nil {
		return booked, left, false, err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var occ string
		if err := rows.Scan(&occ, &a, &c); err != nil {
			return booked, left, false, err
		}
		m, err := sqlvalue.Money(a, c)
		if err != nil {
			return booked, left, false, err
		}
		if left, err = left.Sub(m); err != nil {
			return booked, left, false, err
		}
		taken = taken || occ == occurrence
	}
	return booked, left, taken, rows.Err()
}

// closeReplacedSuggestion rejects, as the system, an open suggestion for the
// booked row and the occurrence: the confirmation moves there, and a pair has
// one open match.
func (s *Store) closeReplacedSuggestion(ctx context.Context, tx *sql.Tx, booked banking.TransactionID, occurrence string, at time.Time) error {
	m := matches.Match{TransactionID: booked, OccurrenceID: occurrence, State: matches.StateRejected}
	var a sqlvalue.Amount
	var c sqlvalue.Currency
	var decided store.Timestamp
	err := tx.QueryRowContext(ctx, "UPDATE payment_matches SET state = 'rejected', decided_by_kind = 'system', decided_by_user = NULL, decided_by_via = 'system',"+
		" decided_at = max(updated_at, ?1), reason = ?2, updated_at = max(updated_at, ?1), version = version + 1 WHERE transaction_id = ?3 AND occurrence_id = ?4 AND state = 'suggested'"+
		" RETURNING id, amount, currency, origin, decided_at", ts(at), replacedSuggestion, booked, occurrence).Scan(&m.ID, &a, &c, &m.Origin, &decided)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if m.Amount, err = sqlvalue.Money(a, c); err != nil {
		return err
	}
	return s.recordTx(ctx, tx, m, matches.ActionRejected, matches.StateSuggested, replacedSuggestion, decided.Time)
}

// settle writes the match's transaction, allocation and bank state and records
// the change.
func (s *Store) settle(ctx context.Context, tx *sql.Tx, m matches.Match, a matches.Action, state matches.BankState, moved bool, at time.Time) error {
	set, args := "amount = ?, bank_state = ?, updated_at = ?, version = version + 1", []any{sqlvalue.Amount{Decimal: m.Amount.Amount()}, nullText(string(state)), ts(at)}
	if moved {
		// Only then: the database lets a match change its transaction for
		// nothing but this.
		set, args = "transaction_id = ?, "+set, append([]any{m.TransactionID}, args...)
	}
	if _, err := tx.ExecContext(ctx, "UPDATE payment_matches SET "+set+" WHERE id = ?", append(args, m.ID)...); err != nil {
		return err
	}
	return s.recordTx(ctx, tx, m, a, matches.StateConfirmed, "", at)
}

// recordTx increases the occurrence's version, as every change of its payment
// state does, and writes the match's history entry and audit entry.
func (s *Store) recordTx(ctx context.Context, tx *sql.Tx, m matches.Match, a matches.Action, from matches.State, reason string, at time.Time) error {
	if s.audit == nil {
		return errors.New("a payment match changes only with an audit writer (WithAudit)")
	}
	var version int64
	if err := tx.QueryRowContext(ctx, "UPDATE commitment_occurrences SET version = version + 1, updated_at = max(updated_at, ?) WHERE id = ? RETURNING version", ts(at), m.OccurrenceID).Scan(&version); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, "INSERT INTO payment_match_events (id, match_id, action, state, amount, currency, actor_kind, actor_user, reason, at, actor_via, occurrence_version)"+
		" VALUES (?, ?, ?, ?, ?, ?, 'system', NULL, ?, ?, 'system', ?)", s.newID(), m.ID, string(a), string(m.State), sqlvalue.Amount{Decimal: m.Amount.Amount()},
		sqlvalue.Currency{Currency: m.Amount.Currency()}, nullText(reason), ts(at), version); err != nil {
		return err
	}
	ev := matches.AuditEvent(a, audit.System, m, from, at)
	ev.Details["via"] = string(audit.ViaSystem)
	return s.audit.WriteAudit(ctx, tx, ev)
}
