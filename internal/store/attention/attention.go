// Package attention counts what needs the person's attention, for GET
// /attention: payment matches awaiting a decision or resting on a changed bank
// transaction, pending model suggestions, open alerts and outgoing bank
// transactions with no payment match. Every count is an exact COUNT(*), read
// in one transaction per member; nothing is capped or cached. It reads only and
// holds no decision of its own.
package attention

import (
	"context"
	"database/sql"

	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	matchdom "github.com/aurimasniekis/go-ledger/internal/domain/matches"
	"github.com/aurimasniekis/go-ledger/internal/store"
	"github.com/aurimasniekis/go-ledger/internal/store/bankfacts"
	"github.com/aurimasniekis/go-ledger/internal/store/matches"
)

// Store reads the counts from a [store.DB].
type Store struct{ db *store.DB }

// New returns a Store.
func New(db *store.DB) *Store { return &Store{db: db} }

func (s *Store) count(ctx context.Context, query string, args ...any) (n int, err error) {
	err = s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, query, args...).Scan(&n)
	})
	return n, err
}

// Matches returns the match counts: the suggested matches (awaiting a
// decision), the open (suggested or confirmed) matches that need review
// because their bank transaction can no longer back them
// ([matches.NeedsReviewSQL]), and to_review, the union of the two with each
// match once. It is the query of GET /payment-matches/counts.
func (s *Store) Matches(ctx context.Context) (matchdom.Counts, error) {
	var c matchdom.Counts
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		var err error
		c, err = matches.CountsTx(ctx, tx)
		return err
	})
	return c, err
}

// PendingSuggestions is the number of model suggestions still pending.
func (s *Store) PendingSuggestions(ctx context.Context) (int, error) {
	return s.count(ctx, "SELECT count(*) FROM decision_suggestions WHERE state = 'pending'")
}

// AssistantQuestions is the number of open questions of the assistant.
func (s *Store) AssistantQuestions(ctx context.Context) (int, error) {
	return s.count(ctx, "SELECT count(*) FROM assistant_answers WHERE question IS NOT NULL AND resolved_at IS NULL")
}

// OpenAlerts is the number of open alerts per kind; kinds with none are left
// out.
func (s *Store) OpenAlerts(ctx context.Context) (map[string]int, error) {
	out := map[string]int{}
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT kind, count(*) FROM alerts WHERE state = 'open' GROUP BY kind")
		if err != nil {
			return err
		}
		defer func() { _ = rows.Close() }()
		for rows.Next() {
			var kind string
			var n int
			if err := rows.Scan(&kind, &n); err != nil {
				return err
			}
			out[kind] = n
		}
		return rows.Err()
	})
	return out, err
}

// UnmatchedOutgoing is the number of outgoing transactions placed on or after
// since that are booked, still reported, not superseded and have no open
// (suggested or confirmed) payment match. A transaction whose matches are all
// rejected or reversed counts.
func (s *Store) UnmatchedOutgoing(ctx context.Context, since calendar.Date) (int, error) {
	return s.count(ctx, "SELECT count(*) FROM bank_transactions b"+
		" WHERE "+bankfacts.CountableSQL("b")+" AND b.source_amount GLOB '-*'"+
		" AND coalesce(b.booking_date, b.value_date, b.transaction_date) >= ?"+
		" AND NOT EXISTS (SELECT 1 FROM payment_matches m WHERE m.transaction_id = b.id AND m.state IN ('suggested', 'confirmed'))",
		since.String())
}
