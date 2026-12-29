// Package proposals persists series of payments that look like commitments
// (ADR-0124) in the tables of migration 0050. It implements [proposals.Store]
// and [proposals.TextReader].
package proposals

import (
	"context"
	"database/sql"
	"fmt"
	"strings"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/proposals"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
	"github.com/aurimasniekis/go-ledger/internal/store"
	"github.com/aurimasniekis/go-ledger/internal/store/sqlvalue"
)

var (
	_ proposals.Store      = (*Store)(nil)
	_ proposals.TextReader = (*Store)(nil)
)

// Store keeps proposals on a [store.DB].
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
		panic("proposals.New: an audit writer is required")
	}
	if now == nil {
		now = time.Now
	}
	if newID == nil {
		newID = resource.NewID
	}
	return &Store{db: db, audit: aw, now: now, newID: newID}
}

// Texts implements [proposals.TextReader].
func (s *Store) Texts(ctx context.Context) (map[banking.TransactionID]proposals.Text, error) {
	out := map[banking.TransactionID]proposals.Text{}
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT t.id, coalesce(t.counterparty_name, ''), coalesce(t.raw_description, ''),"+
			" (SELECT group_concat(DISTINCT o.commitment_id) FROM payment_matches m JOIN commitment_occurrences o ON o.id = m.occurrence_id"+
			" WHERE m.transaction_id = t.id AND m.state = 'confirmed'),"+
			" t.account_id, coalesce(t.booking_date, t.value_date, t.transaction_date), t.source_amount, t.source_currency FROM bank_transactions t")
		if err != nil {
			return err
		}
		defer func() { _ = rows.Close() }()
		for rows.Next() {
			var id, date, amount, currency string
			var t proposals.Text
			var paidFor sql.NullString
			if err := rows.Scan(&id, &t.Counterparty, &t.Description, &paidFor, &t.AccountID, &date, &amount, &currency); err != nil {
				return err
			}
			if date != "" {
				if t.Date, err = calendar.ParseDate(date); err != nil {
					return fmt.Errorf("proposals: date of %s: %w", id, err)
				}
			}
			if t.Amount, err = money.Parse(amount, currency); err != nil {
				return fmt.Errorf("proposals: amount of %s: %w", id, err)
			}
			if paidFor.Valid {
				t.PaidFor = strings.Split(paidFor.String, ",")
			}
			out[banking.TransactionID(id)] = t
		}
		return rows.Err()
	})
	return out, err
}

func read(ctx context.Context, tx *sql.Tx, where string, args ...any) ([]proposals.Proposal, error) {
	rows, err := tx.QueryContext(ctx, "SELECT id, series_key, name, coalesce(merchant_id, ''), amount, currency, every_months, looks_like, origin, state,"+
		" coalesce(commitment_id, ''), version, created_at, updated_at FROM commitment_proposals"+where+" ORDER BY id DESC", args...)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []proposals.Proposal
	index := map[string]int{}
	for rows.Next() {
		var p proposals.Proposal
		var amount, currency string
		var created, updated store.Timestamp
		if err := rows.Scan(&p.ID, &p.SeriesKey, &p.Name, &p.MerchantID, &amount, &currency, &p.EveryMonths, &p.Looks, &p.Origin, &p.State,
			&p.CommitmentID, &p.Version, &created, &updated); err != nil {
			return nil, err
		}
		if p.Amount, err = money.Parse(amount, currency); err != nil {
			return nil, fmt.Errorf("proposals: amount of %s: %w", p.ID, err)
		}
		p.CreatedAt, p.UpdatedAt = created.Time, updated.Time
		index[p.ID] = len(out)
		out = append(out, p)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	links, err := tx.QueryContext(ctx, "SELECT l.proposal_id, l.transaction_id FROM commitment_proposal_transactions l JOIN bank_transactions t ON t.id = l.transaction_id"+
		" ORDER BY coalesce(t.booking_date, t.value_date, t.transaction_date), t.id")
	if err != nil {
		return nil, err
	}
	defer func() { _ = links.Close() }()
	for links.Next() {
		var id, tid string
		if err := links.Scan(&id, &tid); err != nil {
			return nil, err
		}
		if i, ok := index[id]; ok {
			out[i].TransactionIDs = append(out[i].TransactionIDs, banking.TransactionID(tid))
		}
	}
	return out, links.Err()
}

// List implements [proposals.Store].
func (s *Store) List(ctx context.Context) ([]proposals.Proposal, error) {
	var out []proposals.Proposal
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) (err error) {
		out, err = read(ctx, tx, "")
		return err
	})
	return out, err
}

func one(ctx context.Context, tx *sql.Tx, id string) (proposals.Proposal, error) {
	ps, err := read(ctx, tx, " WHERE id = ?", id)
	if err != nil {
		return proposals.Proposal{}, err
	}
	if len(ps) == 0 {
		return proposals.Proposal{}, resource.ErrNotFound
	}
	return ps[0], nil
}

// Get implements [proposals.Store].
func (s *Store) Get(ctx context.Context, id string) (proposals.Proposal, error) {
	var p proposals.Proposal
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) (err error) {
		p, err = one(ctx, tx, id)
		return err
	})
	return p, err
}

func link(ctx context.Context, tx *sql.Tx, id string, ids []banking.TransactionID) error {
	for _, t := range ids {
		if _, err := tx.ExecContext(ctx, "INSERT OR IGNORE INTO commitment_proposal_transactions (proposal_id, transaction_id) VALUES (?, ?)", id, string(t)); err != nil {
			return err
		}
	}
	return nil
}

func name(s string) string {
	if r := []rune(s); len(r) > 100 {
		return string(r[:100])
	}
	return s
}

// changed reports whether a statement wrote a row.
func changed(res sql.Result, err error) (bool, error) {
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n > 0, err
}

// Apply implements [proposals.Store].
func (s *Store) Apply(ctx context.Context, c proposals.Change) error {
	if len(c.Create)+len(c.Update) == 0 {
		return nil
	}
	now := store.Timestamp{Time: s.now().UTC()}
	return s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		for _, p := range c.Create {
			id := s.newID()
			var merchant any
			if p.MerchantID != "" {
				merchant = p.MerchantID
			}
			// Another read may have written the series in the meantime.
			ok, err := changed(tx.ExecContext(ctx, "INSERT OR IGNORE INTO commitment_proposals (id, series_key, name, merchant_id, amount, currency, every_months, looks_like, origin, created_at, updated_at)"+
				" VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", id, p.SeriesKey, name(p.Name), merchant, sqlvalue.Amount{Decimal: p.Amount.Amount()},
				p.Amount.Currency().Code(), p.EveryMonths, string(p.Looks), string(p.Origin), now, now))
			if err != nil {
				return err
			}
			if !ok {
				continue
			}
			if err := link(ctx, tx, id, p.TransactionIDs); err != nil {
				return err
			}
		}
		for _, p := range c.Update {
			ok, err := changed(tx.ExecContext(ctx, "UPDATE commitment_proposals SET amount = ?, updated_at = ?, version = version + 1 WHERE id = ? AND state = 'open'",
				sqlvalue.Amount{Decimal: p.Amount.Amount()}, now, p.ID))
			if err != nil {
				return err
			}
			if !ok {
				continue
			}
			if _, err := tx.ExecContext(ctx, "DELETE FROM commitment_proposal_transactions WHERE proposal_id = ?", p.ID); err != nil {
				return err
			}
			if err := link(ctx, tx, p.ID, p.TransactionIDs); err != nil {
				return err
			}
		}
		return nil
	})
}

func (s *Store) decide(ctx context.Context, actor audit.Actor, id string, expected int64, state proposals.State, commitmentID string) (proposals.Proposal, error) {
	now := s.now().UTC()
	var out proposals.Proposal
	err := s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		cur, err := one(ctx, tx, id)
		if err != nil {
			return err
		}
		if cur.State != proposals.StateOpen {
			return proposals.ErrNotOpen
		}
		var commitment any
		details := map[string]string{}
		action := audit.ProposalDismissed
		if state == proposals.StateAccepted {
			var ok bool
			if err := tx.QueryRowContext(ctx, "SELECT EXISTS (SELECT 1 FROM commitments WHERE id = ? AND deleted_at IS NULL)", commitmentID).Scan(&ok); err != nil {
				return err
			}
			if !ok {
				return proposals.ErrUnknownCommitment
			}
			commitment, details["commitment_id"], action = commitmentID, commitmentID, audit.ProposalAccepted
		}
		if _, err := store.UpdateVersioned(ctx, tx, "commitment_proposals", "state = ?, commitment_id = ?, updated_at = ?", id, expected,
			string(state), commitment, store.Timestamp{Time: now}); err != nil {
			return err
		}
		if out, err = one(ctx, tx, id); err != nil {
			return err
		}
		return s.audit.WriteAudit(ctx, tx, audit.Event{Action: action, Actor: actor, TargetType: proposals.TargetType, TargetID: id, At: now, Details: details})
	})
	return out, err
}

// Dismiss implements [proposals.Store].
func (s *Store) Dismiss(ctx context.Context, actor audit.Actor, id string, expected int64) (proposals.Proposal, error) {
	return s.decide(ctx, actor, id, expected, proposals.StateDismissed, "")
}

// Accept implements [proposals.Store].
func (s *Store) Accept(ctx context.Context, actor audit.Actor, id string, expected int64, commitmentID string) (proposals.Proposal, error) {
	return s.decide(ctx, actor, id, expected, proposals.StateAccepted, commitmentID)
}
