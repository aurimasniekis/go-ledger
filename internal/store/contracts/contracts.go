// Package contracts persists what a contract adds to a commitment (ADR-0124)
// in the tables of migration 0050. It implements [contracts.Store].
package contracts

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/contracts"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
	"github.com/aurimasniekis/go-ledger/internal/store"
	"github.com/aurimasniekis/go-ledger/internal/store/sqlvalue"
)

var _ contracts.Store = (*Store)(nil)

// Store keeps contracts on a [store.DB].
type Store struct {
	db    *store.DB
	audit store.AuditWriter
	now   func() time.Time
}

// New returns a Store. aw records audit events and is required; now defaults
// to time.Now.
func New(db *store.DB, aw store.AuditWriter, now func() time.Time) *Store {
	if aw == nil {
		panic("contracts.New: an audit writer is required")
	}
	if now == nil {
		now = time.Now
	}
	return &Store{db: db, audit: aw, now: now}
}

type amount struct {
	what string
	m    *money.Money
}

func amountsOf(f *contracts.Fields) []amount {
	return []amount{{"total", &f.Total}, {"deposit", &f.Deposit}, {"final", &f.Final}, {"paid_before", &f.PaidBefore}}
}

// read reads the contracts the clause selects, with their amounts.
func read(ctx context.Context, tx *sql.Tx, where string, args ...any) (map[string]contracts.Contract, error) {
	out := map[string]contracts.Contract{}
	rows, err := tx.QueryContext(ctx, "SELECT commitment_id, kind, coalesce(signed_on, ''), coalesce(paid_before_count, 0), version, created_at, updated_at FROM commitment_contracts"+where, args...)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var c contracts.Contract
		var signed string
		var created, updated store.Timestamp
		if err := rows.Scan(&c.CommitmentID, &c.Kind, &signed, &c.PaidBeforeCount, &c.Version, &created, &updated); err != nil {
			return nil, err
		}
		if signed != "" {
			if c.SignedOn, err = calendar.ParseDate(signed); err != nil {
				return nil, fmt.Errorf("contracts: signing date of %s: %w", c.CommitmentID, err)
			}
		}
		c.CreatedAt, c.UpdatedAt = created.Time, updated.Time
		out[c.CommitmentID] = c
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	amounts, err := tx.QueryContext(ctx, "SELECT commitment_id, what, amount, currency FROM commitment_contract_amounts"+where, args...)
	if err != nil {
		return nil, err
	}
	defer func() { _ = amounts.Close() }()
	for amounts.Next() {
		var id, what, value, currency string
		if err := amounts.Scan(&id, &what, &value, &currency); err != nil {
			return nil, err
		}
		c, ok := out[id]
		if !ok {
			continue
		}
		m, err := money.Parse(value, currency)
		if err != nil {
			return nil, fmt.Errorf("contracts: %s of %s: %w", what, id, err)
		}
		for _, a := range amountsOf(&c.Fields) {
			if a.what == what {
				*a.m = m
			}
		}
		out[id] = c
	}
	return out, amounts.Err()
}

func one(ctx context.Context, tx *sql.Tx, id string) (contracts.Contract, error) {
	by, err := read(ctx, tx, " WHERE commitment_id = ?", id)
	if err != nil {
		return contracts.Contract{}, err
	}
	c, ok := by[id]
	if !ok {
		return c, resource.ErrNotFound
	}
	return c, nil
}

// Get implements [contracts.Store].
func (s *Store) Get(ctx context.Context, commitmentID string) (contracts.Contract, error) {
	var c contracts.Contract
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) (err error) {
		c, err = one(ctx, tx, commitmentID)
		return err
	})
	return c, err
}

// List implements [contracts.Store].
func (s *Store) List(ctx context.Context) (map[string]contracts.Contract, error) {
	var out map[string]contracts.Contract
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) (err error) {
		out, err = read(ctx, tx, "")
		return err
	})
	return out, err
}

// Set implements [contracts.Store].
func (s *Store) Set(ctx context.Context, actor audit.Actor, commitmentID string, expected int64, f contracts.Fields) (contracts.Contract, error) {
	now := s.now().UTC()
	var out contracts.Contract
	err := s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		var current int64
		err := tx.QueryRowContext(ctx, "SELECT version FROM commitment_contracts WHERE commitment_id = ?", commitmentID).Scan(&current)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if current != expected {
			return &resource.VersionConflictError{Expected: expected, Current: current}
		}
		var signed, count any
		if !f.SignedOn.IsZero() {
			signed = f.SignedOn.String()
		}
		if f.PaidBeforeCount > 0 {
			count = f.PaidBeforeCount
		}
		ts := store.Timestamp{Time: now}
		if _, err := tx.ExecContext(ctx, "INSERT INTO commitment_contracts (commitment_id, kind, signed_on, paid_before_count, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)"+
			" ON CONFLICT (commitment_id) DO UPDATE SET kind = excluded.kind, signed_on = excluded.signed_on, paid_before_count = excluded.paid_before_count,"+
			" updated_at = excluded.updated_at, version = version + 1", commitmentID, string(f.Kind), signed, count, ts, ts); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "DELETE FROM commitment_contract_amounts WHERE commitment_id = ?", commitmentID); err != nil {
			return err
		}
		for _, a := range amountsOf(&f) {
			if !a.m.IsValid() {
				continue
			}
			if _, err := tx.ExecContext(ctx, "INSERT INTO commitment_contract_amounts (commitment_id, what, amount, currency) VALUES (?, ?, ?, ?)",
				commitmentID, a.what, sqlvalue.Amount{Decimal: a.m.Amount()}, a.m.Currency().Code()); err != nil {
				return err
			}
		}
		if out, err = one(ctx, tx, commitmentID); err != nil {
			return err
		}
		return s.event(ctx, tx, audit.ContractSet, actor, commitmentID, now, f.Kind)
	})
	return out, err
}

func (s *Store) event(ctx context.Context, tx *sql.Tx, a audit.Action, actor audit.Actor, id string, at time.Time, kind contracts.Kind) error {
	return s.audit.WriteAudit(ctx, tx, audit.Event{Action: a, Actor: actor, TargetType: contracts.TargetType, TargetID: id, At: at,
		Details: map[string]string{"kind": string(kind)}})
}

// Delete implements [contracts.Store].
func (s *Store) Delete(ctx context.Context, actor audit.Actor, commitmentID string, expected int64) error {
	now := s.now().UTC()
	return s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		cur, err := one(ctx, tx, commitmentID)
		if err != nil {
			return err
		}
		if cur.Version != expected {
			return &resource.VersionConflictError{Expected: expected, Current: cur.Version}
		}
		if _, err := tx.ExecContext(ctx, "DELETE FROM commitment_contracts WHERE commitment_id = ?", commitmentID); err != nil {
			return err
		}
		return s.event(ctx, tx, audit.ContractRemoved, actor, commitmentID, now, cur.Kind)
	})
}
