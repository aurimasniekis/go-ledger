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

// paidMeanwhile and paysAgain are the reasons recorded when a payment is back
// after it was dropped and its occurrence has been paid otherwise, and when that
// is no longer so.
const (
	paidMeanwhile = "the occurrence was paid while the bank did not report this payment; it does not count until you decide"
	paysAgain     = "nothing else pays the occurrence any more"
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
	settled bool                  // the booking is recorded (booked_since)
}

// pendingFacts are what the bank said of a payment confirmed while it was
// pending before the import changes the row: what an earlier balance can have
// had as a pending payment.
type pendingFacts struct {
	since    store.Timestamp // reported as pending since
	on       sqlvalue.Date   // its date
	lastSeen store.Timestamp
	gone     bool
}

// refreshStartTx is when the account's refresh under way began. Its balance
// call comes first, so a balance obtained since is from this refresh or later.
func refreshStartTx(ctx context.Context, tx *sql.Tx, account banking.AccountID, seenAt time.Time) (time.Time, error) {
	var at store.Timestamp
	err := tx.QueryRowContext(ctx, "SELECT last_attempt_at FROM bank_account_sync WHERE account_id = ?", account).Scan(&at)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && at.After(seenAt)) {
		return seenAt, nil
	}
	return at.Time, err
}

// balanceWithoutTx reports whether the account has a balance from a refresh
// between the one that last reported a transaction and the one under way.
func balanceWithoutTx(ctx context.Context, tx *sql.Tx, account banking.AccountID, lastSeen, start time.Time) (bool, error) {
	var yes bool
	err := tx.QueryRowContext(ctx, "SELECT EXISTS (SELECT 1 FROM bank_balance_snapshots WHERE account_id = ? AND obtained_at > ? AND obtained_at < ?)", account, ts(lastSeen), ts(start)).Scan(&yes)
	return yes, err
}

// reportedAgainTx records since when the bank reports the transaction old
// again, when it had stopped and a balance was obtained meanwhile: that balance
// does not have it, although the transaction was stored long before (ADR-0128
// point 7). Without such a balance nothing needs to be told apart.
func reportedAgainTx(ctx context.Context, tx *sql.Tx, account banking.AccountID, old banking.StoredTransaction, seenAt time.Time) error {
	if old.NoLongerReportedAt.IsZero() && (old.Status == banking.StatusBooked || old.Status == banking.StatusPending) {
		return nil
	}
	start, err := refreshStartTx(ctx, tx, account, seenAt)
	if err != nil {
		return err
	}
	if without, err := balanceWithoutTx(ctx, tx, account, old.LastSeenAt, start); err != nil || !without {
		return err
	}
	_, err = tx.ExecContext(ctx, "UPDATE bank_transactions SET reported_since = ? WHERE id = ?", ts(start), old.ID)
	return err
}

// pendingFactsTx reads the pending facts of the account's payments that wait
// for the bank, by transaction.
func pendingFactsTx(ctx context.Context, tx *sql.Tx, account banking.AccountID) (map[banking.TransactionID]pendingFacts, error) {
	rows, err := tx.QueryContext(ctx, "SELECT t.id, coalesce(t.reported_since, t.imported_at), coalesce(t.booking_date, t.value_date, t.transaction_date), t.last_seen_at,"+
		" t.no_longer_reported_at IS NOT NULL OR t.booking_status <> 'pending' FROM payment_matches m JOIN bank_transactions t ON t.id = m.transaction_id"+
		" WHERE m.bank_state IN ('pending', 'dropped', 'already_paid') AND m.booked_since IS NULL AND t.account_id = ?", account)
	if err != nil {
		return nil, fmt.Errorf("bankfacts: read pending payments: %w", err)
	}
	defer func() { _ = rows.Close() }()
	out := map[banking.TransactionID]pendingFacts{}
	for rows.Next() {
		var id banking.TransactionID
		var p pendingFacts
		if err := rows.Scan(&id, &p.since, &p.on, &p.lastSeen, &p.gone); err != nil {
			return nil, fmt.Errorf("bankfacts: read pending payments: %w", err)
		}
		out[id] = p
	}
	return out, rows.Err()
}

// settlePendingTx records what the import that just changed the account's
// transactions did to the payments a person confirmed while they were pending
// (ADR-0128 point 4). linked are the pending rows this import linked to their
// booked row, and was what they were before it. It runs inside the import's write transaction, so a reader never
// sees the booked row without the match that belongs to it.
//
// Every change is a history entry, an audit entry by the system and a new
// version of the match and its occurrence.
func (s *Store) settlePendingTx(ctx context.Context, tx *sql.Tx, account banking.AccountID, linked []banking.TransactionID, was map[banking.TransactionID]pendingFacts, at time.Time) error {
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
		// A payment that comes back must not pay its occurrence a second time.
		paid := false
		if m.BankState != matches.BankPending {
			if paid, err = paidOtherwiseTx(ctx, tx, m, m.Amount); err != nil {
				return fmt.Errorf("bankfacts: payment match %s: %w", m.ID, err)
			}
		}
		switch {
		case w.settled:
			// Booked, and waiting for the person since.
			if paid || w.gone {
				continue
			}
			err = s.settle(ctx, tx, m, matches.ActionReturned, "", paysAgain, at)
		case w.booked != "":
			// A link made earlier was settled then: a match that could not
			// move waits for the person, not for the next import.
			if m.BankState == matches.BankDropped && !slices.Contains(linked, m.TransactionID) {
				continue
			}
			err = s.settleMoved(ctx, tx, w, account, was, began, at)
		case w.gone || (w.status != banking.StatusBooked && w.status != banking.StatusPending):
			if m.BankState == matches.BankDropped {
				continue
			}
			err = s.settle(ctx, tx, m, matches.ActionDropped, matches.BankDropped, "", at)
		case w.status == banking.StatusBooked:
			if err = s.bookedSinceTx(ctx, tx, account, m, was, began); err == nil {
				err = s.settleBack(ctx, tx, m, matches.ActionBooked, "", paid, at)
			}
		case m.BankState == matches.BankDropped:
			err = s.settleBack(ctx, tx, m, matches.ActionReturned, matches.BankPending, paid, at)
		case m.BankState == matches.BankAlreadyPaid && !paid:
			err = s.settle(ctx, tx, m, matches.ActionReturned, matches.BankPending, paysAgain, at)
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
		" t.booking_status, t.no_longer_reported_at IS NOT NULL, coalesce(t.superseded_by, ''), t.source_amount, t.source_currency, m.booked_since IS NOT NULL"+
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
		if err := rows.Scan(&m.ID, &m.TransactionID, &m.OccurrenceID, &amount, &currency, &m.Origin, &m.BankState, &updated, &w.status, &w.gone, &w.booked, &source, &sourceCurrency, &w.settled); err != nil {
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
func (s *Store) settleMoved(ctx context.Context, tx *sql.Tx, w waiting, account banking.AccountID, was map[banking.TransactionID]pendingFacts, began, at time.Time) error {
	m := w.match
	booked, left, taken, err := bookedRoomTx(ctx, tx, w.booked, m.OccurrenceID)
	if err != nil {
		return err
	}
	if taken || booked.Sign() >= 0 || booked.Currency() != m.Amount.Currency() || left.Sign() <= 0 {
		if m.BankState == matches.BankDropped {
			return nil
		}
		return s.settle(ctx, tx, m, matches.ActionDropped, matches.BankDropped, "", at)
	}
	action, state := matches.ActionBooked, matches.BankState("")
	if c, err := booked.Cmp(w.pending); err != nil || c != 0 {
		action, state = matches.ActionBookingChanged, matches.BankAmountChanged
	}
	if c, _ := m.Amount.Cmp(left); c > 0 {
		m.Amount, action, state = left, matches.ActionBookingChanged, matches.BankAmountChanged
	}
	paid := false
	if m.BankState != matches.BankPending {
		if paid, err = paidOtherwiseTx(ctx, tx, m, m.Amount); err != nil {
			return err
		}
	}
	if err := s.closeReplacedSuggestion(ctx, tx, w.booked, m.OccurrenceID, at); err != nil {
		return err
	}
	if err := s.bookedSinceTx(ctx, tx, account, m, was, began); err != nil {
		return err
	}
	// The database lets a match change its transaction for nothing but this.
	if _, err := tx.ExecContext(ctx, "UPDATE payment_matches SET transaction_id = ? WHERE id = ?", w.booked, m.ID); err != nil {
		return err
	}
	m.TransactionID = w.booked
	return s.settleBack(ctx, tx, m, action, state, paid, at)
}

// bookedSinceTx records on the match since when its payment is booked, and what
// an earlier balance can have had as a pending payment. m names the row that was
// pending.
func (s *Store) bookedSinceTx(ctx context.Context, tx *sql.Tx, account banking.AccountID, m matches.Match, was map[banking.TransactionID]pendingFacts, at time.Time) error {
	start, err := refreshStartTx(ctx, tx, account, at)
	if err != nil {
		return err
	}
	var since, on any
	if p, ok := was[m.TransactionID]; ok {
		without := false
		if p.gone {
			if without, err = balanceWithoutTx(ctx, tx, account, p.lastSeen.Time, start); err != nil {
				return err
			}
		}
		if !without {
			since, on = p.since, p.on
		}
	}
	_, err = tx.ExecContext(ctx, "UPDATE payment_matches SET booked_since = ?, pending_since = ?, pending_on = ? WHERE id = ?", ts(start), since, on, m.ID)
	return err
}

// paidOtherwiseTx reports whether counting amount for the match would pay its
// occurrence more than it costs, with what pays it without the match: the
// check of a confirmation (matches.CheckConfirm), made when a payment comes
// back after it was dropped. Evidence in another currency is not counted (D5),
// and the sum is never computed in SQL.
func paidOtherwiseTx(ctx context.Context, tx *sql.Tx, m matches.Match, amount money.Money) (bool, error) {
	var a sqlvalue.Amount
	var c sqlvalue.Currency
	if err := tx.QueryRowContext(ctx, "SELECT amount, currency FROM commitment_occurrences WHERE id = ?", m.OccurrenceID).Scan(&a, &c); err != nil {
		return false, err
	}
	due, err := sqlvalue.Money(a, c)
	if err != nil {
		return false, err
	}
	// A record this match replaces does not count beside it (ADR-0049).
	rows, err := tx.QueryContext(ctx, "SELECT amount, currency FROM manual_payments WHERE occurrence_id = ?1 AND "+ManualCountsSQL+
		" AND NOT EXISTS (SELECT 1 FROM manual_payment_replacements o WHERE o.manual_payment_id = manual_payments.id AND o.match_id = ?2 AND o.restored_at IS NULL)"+
		" UNION ALL SELECT m.amount, m.currency FROM payment_matches m WHERE m.occurrence_id = ?1 AND m.id <> ?2 AND m.state = 'confirmed' AND "+MatchCountsSQL, m.OccurrenceID, m.ID)
	if err != nil {
		return false, err
	}
	defer func() { _ = rows.Close() }()
	total, other := amount, false
	for rows.Next() {
		if err := rows.Scan(&a, &c); err != nil {
			return false, err
		}
		if c.Currency != due.Currency() {
			continue
		}
		v, err := sqlvalue.Money(a, c)
		if err != nil {
			return false, err
		}
		if total, err = total.Add(v); err != nil {
			return false, err
		}
		other = true
	}
	if err := rows.Err(); err != nil || !other {
		return false, err
	}
	over, err := total.Cmp(due)
	return over > 0, err
}

// settleBack settles a payment that the bank reports or booked. When its
// occurrence was paid while it was gone, it does not count and the person is
// asked, whatever else the bank changed.
func (s *Store) settleBack(ctx context.Context, tx *sql.Tx, m matches.Match, a matches.Action, state matches.BankState, paid bool, at time.Time) error {
	if paid {
		return s.settle(ctx, tx, m, a, matches.BankAlreadyPaid, paidMeanwhile, at)
	}
	return s.settle(ctx, tx, m, a, state, "", at)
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

// settle writes the match's allocation and bank state and records the change.
func (s *Store) settle(ctx context.Context, tx *sql.Tx, m matches.Match, a matches.Action, state matches.BankState, reason string, at time.Time) error {
	if _, err := tx.ExecContext(ctx, "UPDATE payment_matches SET amount = ?, bank_state = ?, updated_at = ?, version = version + 1 WHERE id = ?",
		sqlvalue.Amount{Decimal: m.Amount.Amount()}, nullText(string(state)), ts(at), m.ID); err != nil {
		return err
	}
	return s.recordTx(ctx, tx, m, a, matches.StateConfirmed, reason, at)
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
