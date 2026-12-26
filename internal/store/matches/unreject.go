package matches

import (
	"context"
	"database/sql"
	"errors"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/matches"
)

// Unreject takes back a rejection (decision D-REJECT-UNDO, ADR-0045
// amendment, ADR-0035 point 5 as amended): the match is a suggestion again,
// exactly as it was before it was rejected, and a live suggestion of its pair
// once more. Its decision is cleared and its reason is the suggestion's
// again; the reason given here is kept in the history entry only. A
// suggestion is never payment evidence, so the occurrence's payment state is
// unchanged; its version increases like for every match change.
//
// A match rejected together with others is refused while the window is open
// (ErrUnrejectGroup): UnrejectGroup takes that decision back whole.
//
// It mirrors Unconfirm. Only the person who rejected it may (a token acts as
// its owner); automation never may. And only inside the undo window, which
// the store checks inside the write transaction (undoChecksTx):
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
		c, err := undoCheckTx(ctx, tx, m)
		if err != nil {
			return err
		}
		if err := c.allows(actor.UserID); err != nil {
			return err
		}
		if len(c.group) > 1 {
			return matches.ErrUnrejectGroup
		}
		now := s.now().UTC()
		if err := backToSuggested(ctx, tx, m, c.lastRow, now); err != nil {
			return err
		}
		ch, err = s.finish(ctx, tx, entry{matches.ActionUnrejected, matches.StateSuggested, m.Amount, reason, ""}, actor, m.ID, m.OccurrenceID, m.State, now)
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
