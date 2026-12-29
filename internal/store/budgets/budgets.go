// Package budgets persists budgets (ADR-0124) in the tables of migration 0050.
// It implements [budgets.Store]. Every write runs in one transaction with its
// audit event, which carries no amount or name.
package budgets

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/budgets"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
	"github.com/aurimasniekis/go-ledger/internal/store"
	"github.com/aurimasniekis/go-ledger/internal/store/sqlvalue"
)

var _ budgets.Store = (*Store)(nil)

// Store keeps budgets on a [store.DB].
type Store struct {
	db    *store.DB
	audit store.AuditWriter
	now   func() time.Time
	newID func() string
}

// New returns a Store. aw records audit events and is required; now and newID
// default to time.Now and resource.NewID.
func New(db *store.DB, aw store.AuditWriter, now func() time.Time, newID func() string) *Store {
	if aw == nil {
		panic("budgets.New: an audit writer is required")
	}
	if now == nil {
		now = time.Now
	}
	if newID == nil {
		newID = resource.NewID
	}
	return &Store{db: db, audit: aw, now: now, newID: newID}
}

const columns = "id, coalesce(category_id, ''), coalesce(label_id, ''), currency, notify, version, created_at, updated_at"

func scan(row interface{ Scan(...any) error }) (budgets.Budget, error) {
	var b budgets.Budget
	var cur sqlvalue.Currency
	var created, updated store.Timestamp
	if err := row.Scan(&b.ID, &b.CategoryID, &b.LabelID, &cur, &b.Notify, &b.Version, &created, &updated); err != nil {
		return budgets.Budget{}, err
	}
	b.Currency, b.CreatedAt, b.UpdatedAt = cur.Currency, created.Time, updated.Time
	return b, nil
}

// amounts reads the amount history of the budgets the clause selects.
func amounts(ctx context.Context, tx *sql.Tx, where string, args ...any) (map[string][]budgets.Amount, error) {
	rows, err := tx.QueryContext(ctx, "SELECT budget_id, from_month, amount, currency FROM budget_amounts"+where+" ORDER BY budget_id, from_month", args...)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	out := map[string][]budgets.Amount{}
	for rows.Next() {
		var id, month string
		var amount, currency sql.NullString
		if err := rows.Scan(&id, &month, &amount, &currency); err != nil {
			return nil, err
		}
		a := budgets.Amount{}
		if a.From, err = calendar.ParseYearMonth(month); err != nil {
			return nil, fmt.Errorf("budgets: month of %s: %w", id, err)
		}
		if amount.Valid {
			if a.Amount, err = money.Parse(amount.String, currency.String); err != nil {
				return nil, fmt.Errorf("budgets: amount of %s: %w", id, err)
			}
		}
		out[id] = append(out[id], a)
	}
	return out, rows.Err()
}

func get(ctx context.Context, tx *sql.Tx, id string) (budgets.Budget, error) {
	b, err := scan(tx.QueryRowContext(ctx, "SELECT "+columns+" FROM budgets WHERE id = ?", id))
	if errors.Is(err, sql.ErrNoRows) {
		return b, resource.ErrNotFound
	}
	if err != nil {
		return b, err
	}
	by, err := amounts(ctx, tx, " WHERE budget_id = ?", id)
	b.Amounts = by[id]
	return b, err
}

// Get implements [budgets.Store].
func (s *Store) Get(ctx context.Context, id string) (budgets.Budget, error) {
	var b budgets.Budget
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) (err error) {
		b, err = get(ctx, tx, id)
		return err
	})
	return b, err
}

// List implements [budgets.Store].
func (s *Store) List(ctx context.Context) ([]budgets.Budget, error) {
	var out []budgets.Budget
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		by, err := amounts(ctx, tx, "")
		if err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, "SELECT "+columns+" FROM budgets ORDER BY id")
		if err != nil {
			return err
		}
		defer func() { _ = rows.Close() }()
		for rows.Next() {
			b, err := scan(rows)
			if err != nil {
				return err
			}
			b.Amounts = by[b.ID]
			out = append(out, b)
		}
		return rows.Err()
	})
	return out, err
}

func orNull(s string) any {
	if s == "" {
		return nil
	}
	return s
}

// setAmount writes the amount that applies from a month on and drops the later
// ones.
func setAmount(ctx context.Context, tx *sql.Tx, id string, from calendar.YearMonth, amount money.Money) error {
	if _, err := tx.ExecContext(ctx, "DELETE FROM budget_amounts WHERE budget_id = ? AND from_month >= ?", id, from.String()); err != nil {
		return err
	}
	var value, currency any
	if amount.IsValid() {
		value, currency = sqlvalue.Amount{Decimal: amount.Amount()}, amount.Currency().Code()
	}
	_, err := tx.ExecContext(ctx, "INSERT INTO budget_amounts (budget_id, from_month, amount, currency) VALUES (?, ?, ?, ?)", id, from.String(), value, currency)
	return err
}

// Create implements [budgets.Store].
func (s *Store) Create(ctx context.Context, actor audit.Actor, n budgets.New) (budgets.Budget, error) {
	if errs := n.Validate(); len(errs) > 0 {
		return budgets.Budget{}, &commitments.ValidationError{Errors: errs}
	}
	now := s.now().UTC()
	id := s.newID()
	var out budgets.Budget
	err := s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		table, target := "categories", n.CategoryID
		if n.LabelID != "" {
			table, target = "labels", n.LabelID
		}
		var ok bool
		if err := tx.QueryRowContext(ctx, "SELECT EXISTS (SELECT 1 FROM "+table+" WHERE id = ? AND archived_at IS NULL)", target).Scan(&ok); err != nil {
			return err
		}
		if !ok {
			return budgets.ErrUnknownTarget
		}
		ts := store.Timestamp{Time: now}
		_, err := tx.ExecContext(ctx, "INSERT INTO budgets (id, category_id, label_id, currency, notify, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
			id, orNull(n.CategoryID), orNull(n.LabelID), n.Amount.Currency().Code(), n.Notify == nil || *n.Notify, ts, ts)
		if err != nil && strings.Contains(err.Error(), "UNIQUE constraint failed") {
			return budgets.ErrExists
		}
		if err != nil {
			return err
		}
		if err := setAmount(ctx, tx, id, n.From, n.Amount); err != nil {
			return err
		}
		if out, err = get(ctx, tx, id); err != nil {
			return err
		}
		return s.event(ctx, tx, audit.BudgetCreated, actor, id, now, map[string]string{"currency": n.Amount.Currency().Code()})
	})
	return out, err
}

func (s *Store) event(ctx context.Context, tx *sql.Tx, a audit.Action, actor audit.Actor, id string, at time.Time, details map[string]string) error {
	return s.audit.WriteAudit(ctx, tx, audit.Event{Action: a, Actor: actor, TargetType: budgets.TargetType, TargetID: id, At: at, Details: details})
}

// SetAmount implements [budgets.Store].
func (s *Store) SetAmount(ctx context.Context, actor audit.Actor, id string, expected int64, from calendar.YearMonth, amount money.Money, notify *bool) (budgets.Budget, error) {
	now := s.now().UTC()
	var out budgets.Budget
	err := s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		cur, err := get(ctx, tx, id)
		if err != nil {
			return err
		}
		if amount.IsValid() && amount.Currency() != cur.Currency {
			return budgets.ErrCurrency
		}
		if _, err := store.UpdateVersioned(ctx, tx, "budgets", "updated_at = ?, notify = ?", id, expected, store.Timestamp{Time: now}, notify == nil && cur.Notify || notify != nil && *notify); err != nil {
			return err
		}
		if err := setAmount(ctx, tx, id, from, amount); err != nil {
			return err
		}
		if out, err = get(ctx, tx, id); err != nil {
			return err
		}
		return s.event(ctx, tx, audit.BudgetUpdated, actor, id, now, map[string]string{"from_month": from.String(), "ended": strconv.FormatBool(!amount.IsValid())})
	})
	return out, err
}

// Delete implements [budgets.Store].
func (s *Store) Delete(ctx context.Context, actor audit.Actor, id string, expected int64) error {
	now := s.now().UTC()
	return s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		cur, err := get(ctx, tx, id)
		if err != nil {
			return err
		}
		if err := store.DeleteVersioned(ctx, tx, "budgets", id, expected); err != nil {
			return err
		}
		return s.event(ctx, tx, audit.BudgetDeleted, actor, id, now, map[string]string{"currency": cur.Currency.Code()})
	})
}
