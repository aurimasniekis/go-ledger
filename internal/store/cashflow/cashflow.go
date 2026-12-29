// Package cashflow reads the bank transactions the cash flow counts and keeps
// the person's transfer marks (task B6a, ADR-0088) in the table of migration
// 0040_transaction_transfer_marks.
//
// It never writes a bank transaction's own columns: a mark is a correction
// kept apart from the bank fact. Every mark change is written in one
// transaction with its audit event.
package cashflow

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/cashflow"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
	"github.com/aurimasniekis/go-ledger/internal/store"
	"github.com/aurimasniekis/go-ledger/internal/store/sqlvalue"
)

var _ cashflow.Store = (*Store)(nil)

// Store reads cash-flow facts and keeps transfer marks on a [store.DB].
type Store struct {
	db    *store.DB
	audit store.AuditWriter
	now   func() time.Time
}

// New returns a Store. aw records the audit events of mark changes and is
// required; now defaults to time.Now.
func New(db *store.DB, aw store.AuditWriter, now func() time.Time) *Store {
	if aw == nil {
		panic("cashflow.New: an audit writer is required")
	}
	if now == nil {
		now = time.Now
	}
	return &Store{db: db, audit: aw, now: now}
}

// placingDate is the date that places a transaction (banking.Transaction.Date).
const placingDate = "coalesce(t.booking_date, t.value_date, t.transaction_date)"

// Facts implements [cashflow.Store].
func (s *Store) Facts(ctx context.Context, from, to calendar.Date) (cashflow.Facts, error) {
	out := cashflow.Facts{Earliest: map[banking.AccountID]calendar.Date{}}
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		var err error
		if out.Rows, err = Rows(ctx, tx, from, to); err != nil {
			return err
		}
		first, err := tx.QueryContext(ctx, "SELECT t.account_id, min("+placingDate+") FROM bank_transactions t GROUP BY t.account_id")
		if err != nil {
			return fmt.Errorf("cashflow: read history starts: %w", err)
		}
		defer func() { _ = first.Close() }()
		for first.Next() {
			var id banking.AccountID
			var d sqlvalue.Date
			if err := first.Scan(&id, &d); err != nil {
				return fmt.Errorf("cashflow: read history start: %w", err)
			}
			out.Earliest[id] = d.Date
		}
		return first.Err()
	})
	return out, err
}

// kindOfSQL is one column of the kind of payment that holds for t: the
// strongest origin's (organisation.CanReplace), of equal ones its own, else
// that of the pending row it superseded, whose details it inherits.
func kindOfSQL(column string) string {
	return "coalesce((SELECT d." + column + " FROM transaction_details d WHERE d.field = 'kind' AND d.transaction_id IN" +
		" (SELECT t.id UNION ALL SELECT p.id FROM bank_transactions p WHERE p.superseded_by = t.id)" +
		" ORDER BY CASE d.origin WHEN 'user' THEN 0 WHEN 'rule' THEN 1 ELSE 2 END, d.transaction_id <> t.id LIMIT 1), '')"
}

// Rows reads the transactions placed from from through to (a zero end is
// unbounded) as the one rule of what counts needs them ([cashflow.FindTransfers]).
// Every figure and list that applies the rule reads through it.
func Rows(ctx context.Context, tx *sql.Tx, from, to calendar.Date) ([]cashflow.Row, error) {
	where := []string{"1"}
	var args []any
	if !from.IsZero() {
		where = append(where, placingDate+" >= ?")
		args = append(args, from.String())
	}
	if !to.IsZero() {
		where = append(where, placingDate+" <= ?")
		args = append(args, to.String())
	}
	rows, err := tx.QueryContext(ctx, "SELECT t.id, t.account_id, t.booking_status, t.source_amount, t.source_currency, "+placingDate+","+
		" t.no_longer_reported_at IS NOT NULL, t.superseded_by IS NOT NULL, coalesce(m.mark, ''), "+kindOfSQL("value")+", "+kindOfSQL("origin")+
		" FROM bank_transactions t LEFT JOIN transaction_transfer_marks m ON m.transaction_id = t.id"+
		" WHERE "+strings.Join(where, " AND ")+" ORDER BY "+placingDate+", t.id", args...)
	if err != nil {
		return nil, fmt.Errorf("cashflow: read transactions: %w", err)
	}
	defer func() { _ = rows.Close() }()
	var out []cashflow.Row
	for rows.Next() {
		var r cashflow.Row
		var amt sqlvalue.Amount
		var cur sqlvalue.Currency
		var date sqlvalue.Date
		if err := rows.Scan(&r.ID, &r.AccountID, &r.Status, &amt, &cur, &date, &r.NoLongerReported, &r.Superseded, &r.Mark, &r.Kind, &r.KindOrigin); err != nil {
			return nil, fmt.Errorf("cashflow: read transaction: %w", err)
		}
		if r.Amount, err = sqlvalue.Money(amt, cur); err != nil {
			return nil, err
		}
		r.Date = date.Date
		out = append(out, r)
	}
	return out, rows.Err()
}

func transactionStatus(ctx context.Context, tx *sql.Tx, id banking.TransactionID) (banking.BookingStatus, error) {
	var st banking.BookingStatus
	err := tx.QueryRowContext(ctx, "SELECT booking_status FROM bank_transactions WHERE id = ?", string(id)).Scan(&st)
	if errors.Is(err, sql.ErrNoRows) {
		return "", resource.ErrNotFound
	}
	return st, err
}

func markTx(ctx context.Context, tx *sql.Tx, id banking.TransactionID) (cashflow.TransferMark, error) {
	m := cashflow.TransferMark{TransactionID: id}
	var user sql.Null[string]
	var at store.Timestamp
	err := tx.QueryRowContext(ctx, "SELECT mark, decided_kind, decided_user, decided_via, decided_at, version FROM transaction_transfer_marks WHERE transaction_id = ?", string(id)).
		Scan(&m.Mark, &m.DecidedKind, &user, &m.DecidedVia, &at, &m.Version)
	if errors.Is(err, sql.ErrNoRows) {
		return cashflow.TransferMark{}, cashflow.ErrNoMark
	}
	if err != nil {
		return cashflow.TransferMark{}, fmt.Errorf("cashflow: read transfer mark: %w", err)
	}
	m.DecidedUser, m.DecidedAt = user.V, at.Time
	return m, nil
}

// Mark implements [cashflow.Store].
func (s *Store) Mark(ctx context.Context, id banking.TransactionID) (cashflow.TransferMark, error) {
	var m cashflow.TransferMark
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		if _, err := transactionStatus(ctx, tx, id); err != nil {
			return err
		}
		var err error
		m, err = markTx(ctx, tx, id)
		return err
	})
	return m, err
}

// storedActor is who a mark records: a person or a token with its channel,
// else the system.
func storedActor(actor audit.Actor) (kind audit.ActorKind, user any, via audit.Via) {
	switch actor.Kind {
	case audit.ActorUser, audit.ActorToken:
		if actor.UserID != "" {
			user = actor.UserID
		}
		return actor.Kind, user, actor.Channel()
	}
	return audit.ActorSystem, nil, audit.ViaSystem
}

// SetMark implements [cashflow.Store]. Marking a transaction with the mark it
// already has is still a change: the version moves and it is audited, so a
// client always knows its write landed.
func (s *Store) SetMark(ctx context.Context, actor audit.Actor, id banking.TransactionID, mark cashflow.Mark, expected int64) (cashflow.TransferMark, error) {
	return s.setMark(ctx, actor, id, mark, expected, 0)
}

// RestoreMark implements [cashflow.Store].
func (s *Store) RestoreMark(ctx context.Context, actor audit.Actor, id banking.TransactionID, mark cashflow.Mark, removed int64) (cashflow.TransferMark, error) {
	return s.setMark(ctx, actor, id, mark, 0, removed)
}

func (s *Store) setMark(ctx context.Context, actor audit.Actor, id banking.TransactionID, mark cashflow.Mark, expected, removed int64) (cashflow.TransferMark, error) {
	if !mark.Valid() {
		return cashflow.TransferMark{}, fmt.Errorf("cashflow: unknown transfer mark %q", mark)
	}
	at := s.now().UTC()
	var out cashflow.TransferMark
	err := s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		st, err := transactionStatus(ctx, tx, id)
		if err != nil {
			return err
		}
		prev, err := markTx(ctx, tx, id)
		if removed != 0 {
			switch {
			case err == nil:
				return &resource.RemovalSupersededError{Current: prev.Version}
			case !errors.Is(err, cashflow.ErrNoMark):
				return err
			}
			if err := store.CheckLastRemoval(ctx, tx, store.RemovedTransferMark, string(id), removed); err != nil {
				return err
			}
		}
		switch {
		case errors.Is(err, cashflow.ErrNoMark):
			if expected != 0 {
				return &resource.VersionConflictError{Expected: expected, Current: 0}
			}
		case err != nil:
			return err
		case prev.Version != expected:
			return &resource.VersionConflictError{Expected: expected, Current: prev.Version}
		}
		if st != banking.StatusBooked {
			return cashflow.ErrNotBooked
		}
		kind, user, via := storedActor(actor)
		if _, err := tx.ExecContext(ctx, "INSERT INTO transaction_transfer_marks (transaction_id, mark, decided_kind, decided_user, decided_via, decided_at) VALUES (?, ?, ?, ?, ?, ?)"+
			" ON CONFLICT (transaction_id) DO UPDATE SET mark = excluded.mark, decided_kind = excluded.decided_kind, decided_user = excluded.decided_user,"+
			" decided_via = excluded.decided_via, decided_at = excluded.decided_at, version = transaction_transfer_marks.version + 1",
			string(id), string(mark), string(kind), user, string(via), store.Timestamp{Time: at}); err != nil {
			return fmt.Errorf("cashflow: write transfer mark: %w", err)
		}
		previous := "none"
		if prev.Mark != "" {
			previous = string(prev.Mark)
		}
		if err := s.audit.WriteAudit(ctx, tx, audit.Event{Action: audit.TransactionTransferMarkSet, Actor: actor, TargetType: cashflow.TargetType, TargetID: string(id), At: at,
			Details: map[string]string{"mark": string(mark), "previous": previous, "via": string(via)}}); err != nil {
			return err
		}
		out, err = markTx(ctx, tx, id)
		return err
	})
	return out, err
}

// ClearMark implements [cashflow.Store].
func (s *Store) ClearMark(ctx context.Context, actor audit.Actor, id banking.TransactionID, expected int64) error {
	at := s.now().UTC()
	return s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		if _, err := transactionStatus(ctx, tx, id); err != nil {
			return err
		}
		prev, err := markTx(ctx, tx, id)
		if err != nil {
			return err
		}
		if prev.Version != expected {
			return &resource.VersionConflictError{Expected: expected, Current: prev.Version}
		}
		if _, err := tx.ExecContext(ctx, "DELETE FROM transaction_transfer_marks WHERE transaction_id = ?", string(id)); err != nil {
			return fmt.Errorf("cashflow: delete transfer mark: %w", err)
		}
		_, _, via := storedActor(actor)
		return s.audit.WriteAudit(ctx, tx, audit.Event{Action: audit.TransactionTransferMarkCleared, Actor: actor, TargetType: cashflow.TargetType, TargetID: string(id), At: at,
			Details: map[string]string{"previous": string(prev.Mark), "via": string(via)}})
	})
}
