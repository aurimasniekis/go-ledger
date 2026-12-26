package matches

import (
	"context"
	"database/sql"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/matches"
)

// RejectGroup rejects several suggestions of one occurrence as one decision
// (decision D-REJECT-UNDO, ADR-0045 second amendment). Every match is checked
// before any is written, and all are written in one transaction or none is.
// The occurrence's version increases once, and every history entry records
// that same version: this is what makes the group recognisable afterwards
// (undoChunkTx).
func (s *Store) RejectGroup(ctx context.Context, actor audit.Actor, refs []matches.Ref, reason *string) (matches.GroupChange, error) {
	if err := commitments.Validation(append(matches.ValidateGroup(refs), matches.ValidateReason(reason)...)); err != nil {
		return matches.GroupChange{}, err
	}
	var out matches.GroupChange
	err := s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		ms, err := groupTx(ctx, tx, refs, matches.StateSuggested)
		if err != nil {
			return err
		}
		if automation(actor) {
			for i, m := range ms {
				if err := refuseAutomation(ctx, tx, matches.ActionRejected, m); err != nil {
					return &matches.GroupError{Index: i, ID: m.ID, Err: err}
				}
			}
		}
		now := s.now().UTC()
		changes := make([]change, len(ms))
		for i, m := range ms {
			if err := writeDecision(ctx, tx, actor, m, matches.StateRejected, reason, now); err != nil {
				return err
			}
			changes[i] = change{m.ID, m.State, entry{matches.ActionRejected, matches.StateRejected, m.Amount, reason, ""}}
		}
		out.Matches, out.Result, err = s.finishAll(ctx, tx, changes, actor, ms[0].OccurrenceID, now)
		return err
	})
	if err != nil {
		return matches.GroupChange{}, err
	}
	return out, nil
}

// UnrejectGroup takes back a RejectGroup: every match is the suggestion it
// was, all or none. The rules are those of Unreject, held once for the group
// (undoChecksTx), and refs must be exactly the matches rejected together, as
// the stored history says.
func (s *Store) UnrejectGroup(ctx context.Context, actor audit.Actor, refs []matches.Ref, reason *string) (matches.GroupChange, error) {
	if err := commitments.Validation(append(matches.ValidateGroup(refs), matches.ValidateReason(reason)...)); err != nil {
		return matches.GroupChange{}, err
	}
	if automation(actor) {
		return matches.GroupChange{}, matches.ErrActorUndo
	}
	var out matches.GroupChange
	err := s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		ms, err := groupTx(ctx, tx, refs, matches.StateRejected)
		if err != nil {
			return err
		}
		checks, err := undoChecksTx(ctx, tx, ms)
		if err != nil {
			return err
		}
		named := make(map[string]bool, len(ms))
		for i, m := range ms {
			if err := checks[m.ID].allows(actor.UserID); err != nil {
				return &matches.GroupError{Index: i, ID: m.ID, Err: err}
			}
			named[m.ID] = true
		}
		for _, m := range ms {
			group := checks[m.ID].group
			if len(group) != len(ms) {
				return matches.ErrGroupIncomplete
			}
			for _, g := range group {
				if !named[g.ID] {
					return matches.ErrGroupIncomplete
				}
			}
		}
		now := s.now().UTC()
		changes := make([]change, len(ms))
		for i, m := range ms {
			if err := backToSuggested(ctx, tx, m, checks[m.ID].lastRow, now); err != nil {
				return err
			}
			changes[i] = change{m.ID, m.State, entry{matches.ActionUnrejected, matches.StateSuggested, m.Amount, reason, ""}}
		}
		out.Matches, out.Result, err = s.finishAll(ctx, tx, changes, actor, ms[0].OccurrenceID, now)
		return err
	})
	if err != nil {
		return matches.GroupChange{}, err
	}
	return out, nil
}

// groupTx reads the matches of a group decision at their versions, all in the
// state want and of one occurrence.
func groupTx(ctx context.Context, tx *sql.Tx, refs []matches.Ref, want matches.State) ([]matches.Match, error) {
	ms := make([]matches.Match, len(refs))
	for i, r := range refs {
		m, err := at(ctx, tx, r.ID, r.Version)
		if err == nil && m.State != want {
			err = matches.ErrTransition
		}
		if err != nil {
			return nil, &matches.GroupError{Index: i, ID: r.ID, Err: err}
		}
		ms[i] = m
	}
	for i, m := range ms {
		if m.OccurrenceID != ms[0].OccurrenceID {
			return nil, &matches.GroupError{Index: i, ID: m.ID, Err: matches.ErrGroupOccurrence}
		}
	}
	return ms, nil
}
