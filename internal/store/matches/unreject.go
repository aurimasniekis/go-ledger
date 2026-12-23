package matches

import (
	"context"
	"database/sql"
	"errors"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/matches"
	"github.com/aurimasniekis/go-ledger/internal/store"
	occstore "github.com/aurimasniekis/go-ledger/internal/store/occurrences"
)

// Unreject takes back a rejection (decision D-REJECT-UNDO, ADR-0045
// amendment, ADR-0035 point 5 as amended): the match is a suggestion again,
// exactly as it was before it was rejected, and a live suggestion of its pair
// once more. Its decision is cleared and its reason is the suggestion's
// again; the reason given here is kept in the history entry only. A
// suggestion is never payment evidence, so the occurrence's payment state is
// unchanged; its version increases like for every match change.
//
// It mirrors Unconfirm. Only the person who rejected it may (a token acts as
// its owner); automation never may. And only inside the undo window, which
// the store checks inside the write transaction:
//
//  1. the rejection is the match's latest change;
//  2. it is the person's latest match decision (no match event by them on any
//     match since, later by insertion order or later by time);
//  3. nothing else changed the occurrence since: its version is still the one
//     the rejection left. A new match of the same pair bumps it too, so the
//     pair has no other open match; that is checked again all the same.
//
// An unmatched confirmation is also stored as rejected, but it is not a
// rejected suggestion and stays final (ErrNotUnrejectable).
func (s *Store) Unreject(ctx context.Context, actor audit.Actor, id string, expected int64, reason *string) (matches.Change, error) {
	if err := commitments.Validation(matches.ValidateReason(reason)); err != nil {
		return matches.Change{}, err
	}
	if automation(actor) {
		return matches.Change{}, matches.ErrActorUndo
	}
	var ch matches.Change
	err := s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		m, err := at(ctx, tx, id, expected)
		if err != nil {
			return err
		}
		if m.State != matches.StateRejected {
			return matches.ErrTransition
		}
		// The latest entry, in the order entries were written.
		var lastRow int64
		var lastAt, lastAction string
		var lastOccurrenceVersion sql.Null[int64]
		if err := tx.QueryRowContext(ctx, "SELECT rowid, at, action, occurrence_version FROM payment_match_events WHERE match_id = ? ORDER BY rowid DESC LIMIT 1", m.ID).
			Scan(&lastRow, &lastAt, &lastAction, &lastOccurrenceVersion); err != nil {
			return err
		}
		// Only a rejected suggestion: an unmatch is final.
		if matches.Action(lastAction) != matches.ActionRejected {
			return matches.ErrNotUnrejectable
		}
		// The decider: the same person, whether they came by session, token
		// or MCP; never a rejection automation made.
		d := m.DecidedBy
		if d == nil || (d.Kind != audit.ActorUser && d.Kind != audit.ActorToken) || d.UserID == "" || d.UserID != actor.UserID {
			return matches.ErrUnrejectNotDecider
		}
		// 2. It is the person's latest match decision.
		var later int
		if err := tx.QueryRowContext(ctx, "SELECT count(*) FROM payment_match_events WHERE actor_user = ? AND (rowid > ? OR at > ?)", actor.UserID, lastRow, lastAt).Scan(&later); err != nil {
			return err
		}
		if later > 0 {
			return matches.ErrUnrejectWindow
		}
		// 3. Nothing else changed the occurrence since. A rejection recorded
		// before migration 0023 has no version: its window is closed.
		o, err := occstore.GetTx(ctx, tx, m.OccurrenceID)
		if err != nil {
			return err
		}
		if !lastOccurrenceVersion.Valid || lastOccurrenceVersion.V != o.Version {
			return matches.ErrUnrejectWindow
		}
		// The pair has no other open match (one open match per pair).
		var open int
		if err := tx.QueryRowContext(ctx, "SELECT count(*) FROM payment_matches WHERE transaction_id = ? AND occurrence_id = ? AND state IN ('suggested', 'confirmed')",
			string(m.Transaction.ID), m.OccurrenceID).Scan(&open); err != nil {
			return err
		}
		if open > 0 {
			return matches.ErrUnrejectWindow
		}
		before, err := suggestionReason(ctx, tx, m.ID, lastRow)
		if err != nil {
			return err
		}
		now := s.now().UTC()
		if _, err := store.UpdateVersioned(ctx, tx, "payment_matches", "state = ?, decided_by_kind = NULL, decided_by_user = NULL, decided_by_via = NULL, decided_at = NULL,"+
			" reason = ?, tolerance_amount = NULL, tolerance_currency = NULL, updated_at = ?",
			m.ID, expected, string(matches.StateSuggested), before, store.Timestamp{Time: now}); err != nil {
			return err
		}
		ch, err = s.finish(ctx, tx, entry{matches.ActionUnrejected, matches.StateSuggested, m.Amount, reason, ""}, actor, m.ID, o.ID, m.State, now)
		return err
	})
	return ch, err
}

// suggestionReason is the reason a suggestion carried before a decision
// written at rowid row: the newest reason not written by a decision or its
// undo (confirmations, rejections and their undos carry the person's text,
// not the engine's). Nil when there is none.
func suggestionReason(ctx context.Context, tx *sql.Tx, matchID string, row int64) (*string, error) {
	var r sql.Null[string]
	err := tx.QueryRowContext(ctx, "SELECT reason FROM payment_match_events WHERE match_id = ? AND rowid < ? AND action NOT IN (?, ?, ?, ?) ORDER BY rowid DESC LIMIT 1",
		matchID, row, string(matches.ActionConfirmed), string(matches.ActionUnconfirmed), string(matches.ActionRejected), string(matches.ActionUnrejected)).Scan(&r)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		return nil, nil
	case err != nil:
		return nil, err
	case !r.Valid:
		return nil, nil
	}
	v := r.V
	return &v, nil
}
