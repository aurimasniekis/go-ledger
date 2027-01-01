package matches

import (
	"context"
	"database/sql"
	"fmt"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/matches"
	"github.com/aurimasniekis/go-ledger/internal/store"
)

// undoCheck is what the stored data says about undoing a match's latest
// decision: the one check behind Unconfirm, Unreject and UnrejectGroup, and
// behind the undo a read reports ([matches.Match.Undo]), so that they cannot
// disagree.
type undoCheck struct {
	kind matches.UndoKind
	// refused is set when the match's state or history has nothing to undo.
	refused error
	// decider is the person who made the decision, empty when automation did.
	decider string
	// closed is set when the undo window has closed.
	closed error
	// group are the matches rejected together, by ID; at least the match
	// itself when an unreject is open.
	group []matches.Ref
	// lastRow is the rowid of the match's newest history entry, the decision.
	lastRow int64
}

// allows returns nil when the person may undo the decision now, else why not:
// first what the match is, then who asks, then the window.
func (c undoCheck) allows(userID string) error {
	switch {
	case c.refused != nil:
		return c.refused
	case c.decider == "" || c.decider != userID:
		if c.kind == matches.UndoUnconfirm {
			return matches.ErrUndoNotDecider
		}
		return matches.ErrUnrejectNotDecider
	}
	return c.closed
}

// lastDecision is a match's newest history entry with what the undo window
// depends on.
type lastDecision struct {
	at      string
	action  matches.Action
	version sql.Null[int64] // the occurrence's version the entry recorded
	current int64           // the occurrence's version now
	before  sql.Null[string]
	open    bool // the pair has another open match
}

// undoChecksTx runs the undo check over ms, in a fixed number of queries per
// maxIn matches whatever their number. The window (ADR-0045 point 2 and its
// amendments) is open while all of these hold:
//
//  1. the decision is the match's latest change;
//  2. it is the person's latest match decision: no history entry by them was
//     written after it, by insertion order or by time (a clock stepped back
//     cannot hide one). Matches rejected together are one decision, so their
//     entries are not later than each other;
//  3. nothing else changed the occurrence since: its version is still the one
//     the decision left. An entry from before migration 0023 has no version:
//     its window is closed;
//  4. for a rejection, every match rejected with it is still as the rejection
//     left it, with its bank evidence, and its pair has no other open match.
func undoChecksTx(ctx context.Context, tx *sql.Tx, ms []matches.Match) (map[string]undoCheck, error) {
	out := make(map[string]undoCheck, len(ms))
	var decided []matches.Match
	for _, m := range ms {
		switch {
		case m.Purged != nil:
			out[m.ID] = undoCheck{refused: matches.ErrEvidencePurged}
		case m.State == matches.StateConfirmed || m.State == matches.StateRejected:
			decided = append(decided, m)
		default:
			out[m.ID] = undoCheck{refused: matches.ErrTransition}
		}
	}
	for start := 0; start < len(decided); start += maxIn {
		if err := undoChunkTx(ctx, tx, decided[start:min(start+maxIn, len(decided))], out); err != nil {
			return nil, fmt.Errorf("matches: undo check: %w", err)
		}
	}
	return out, nil
}

func undoChunkTx(ctx context.Context, tx *sql.Tx, ms []matches.Match, out map[string]undoCheck) error {
	ids := make([]any, len(ms))
	for i, m := range ms {
		ids[i] = m.ID
	}
	last := make(map[string]lastDecision, len(ms))
	rows := make(map[string]int64, len(ms))
	err := queryEach(ctx, tx, "SELECT m.id, e.rowid, e.at, e.action, e.occurrence_version, o.version,"+
		" (SELECT p.state FROM payment_match_events p WHERE p.match_id = m.id AND p.rowid < e.rowid ORDER BY p.rowid DESC LIMIT 1), "+otherOpenSQL("m")+
		" FROM payment_matches m JOIN commitment_occurrences o ON o.id = m.occurrence_id"+
		" JOIN payment_match_events e ON e.rowid = (SELECT max(l.rowid) FROM payment_match_events l WHERE l.match_id = m.id)"+
		" WHERE m.id IN ("+placeholders(len(ids))+")", ids, func(r rowScanner) error {
		var id string
		var row int64
		var l lastDecision
		if err := r.Scan(&id, &row, &l.at, &l.action, &l.version, &l.current, &l.before, &l.open); err != nil {
			return err
		}
		last[id], rows[id] = l, row
		return nil
	})
	if err != nil {
		return err
	}

	// What each match says on its own. Those still open afterwards need the
	// matches rejected with them and the person's later decisions.
	var rejected []any
	deciders := map[string]bool{}
	for _, m := range ms {
		l, ok := last[m.ID]
		if !ok {
			out[m.ID] = undoCheck{refused: matches.ErrTransition} // no history: nothing says what to undo
			continue
		}
		c := ownCheck(m, l)
		c.lastRow = rows[m.ID]
		if c.refused == nil && c.decider != "" && c.closed == nil {
			deciders[c.decider] = true
			if m.State == matches.StateRejected {
				rejected = append(rejected, m.ID)
			}
		}
		out[m.ID] = c
	}
	if len(deciders) == 0 {
		return nil
	}

	type group struct {
		refs    []matches.Ref
		lastRow int64
		changed bool
	}
	groups := make(map[string]*group, len(rejected))
	if len(rejected) > 0 {
		// Every change by a person increases the occurrence's version once,
		// so their rejections that recorded the same version of the same
		// occurrence were one decision (RejectGroup). The occurrence still has
		// that version here, or the window would be closed already.
		err := queryEach(ctx, tx, "SELECT m.id, g.id, g.version, e.rowid, g.state <> 'rejected' OR g.transaction_id IS NULL OR "+otherOpenSQL("g")+
			" FROM payment_matches m JOIN commitment_occurrences o ON o.id = m.occurrence_id"+
			" JOIN payment_matches g ON g.occurrence_id = m.occurrence_id"+
			" JOIN payment_match_events e ON e.match_id = g.id AND e.action = 'rejected' AND e.occurrence_version = o.version AND e.actor_user = m.decided_by_user"+
			" WHERE m.id IN ("+placeholders(len(rejected))+") ORDER BY m.id, g.id", rejected, func(r rowScanner) error {
			var id string
			var ref matches.Ref
			var row int64
			var changed bool
			if err := r.Scan(&id, &ref.ID, &ref.Version, &row, &changed); err != nil {
				return err
			}
			g := groups[id]
			if g == nil {
				g = &group{}
				groups[id] = g
			}
			g.refs, g.lastRow, g.changed = append(g.refs, ref), max(g.lastRow, row), g.changed || changed
			return nil
		})
		if err != nil {
			return err
		}
	}

	users := make([]any, 0, len(deciders))
	for u := range deciders {
		users = append(users, u)
	}
	type newest struct {
		row int64
		at  string
	}
	latest := make(map[string]newest, len(users))
	if err := queryEach(ctx, tx, "SELECT actor_user, max(rowid), max(at) FROM payment_match_events WHERE actor_user IN ("+placeholders(len(users))+") GROUP BY actor_user", users, func(r rowScanner) error {
		var u string
		var n newest
		if err := r.Scan(&u, &n.row, &n.at); err != nil {
			return err
		}
		latest[u] = n
		return nil
	}); err != nil {
		return err
	}

	for _, m := range ms {
		c := out[m.ID]
		if c.refused != nil || c.decider == "" || c.closed != nil {
			continue
		}
		decisionRow, closed := c.lastRow, matches.ErrUndoWindow
		if m.State == matches.StateRejected {
			closed = matches.ErrUnrejectWindow
			g := groups[m.ID]
			if g == nil || g.changed {
				c.closed = closed
				out[m.ID] = c
				continue
			}
			c.group, decisionRow = g.refs, g.lastRow
			if len(g.refs) > 1 {
				c.kind = matches.UndoUnrejectGroup
			}
		}
		if n := latest[c.decider]; n.row > decisionRow || n.at > last[m.ID].at {
			c.closed = closed
		}
		out[m.ID] = c
	}
	return nil
}

// ownCheck is the part of the undo check that the match, its newest history
// entry and its occurrence's version decide.
func ownCheck(m matches.Match, l lastDecision) undoCheck {
	var c undoCheck
	moved := !l.version.Valid || l.version.V != l.current
	if m.State == matches.StateConfirmed {
		c.kind = matches.UndoUnconfirm
		if m.Origin == matches.OriginUser || (l.action == matches.ActionConfirmed && matches.State(l.before.V) != matches.StateSuggested) {
			c.refused = matches.ErrNotUnconfirmable
		}
		if l.action != matches.ActionConfirmed || moved {
			c.closed = matches.ErrUndoWindow
		}
	} else {
		c.kind = matches.UndoUnreject
		// Only a rejected suggestion: an unmatch is final.
		if l.action != matches.ActionRejected {
			c.refused = matches.ErrNotUnrejectable
		}
		if moved || l.open {
			c.closed = matches.ErrUnrejectWindow
		}
	}
	// The same person, whether they came by session, token or MCP; never a
	// decision automation made.
	if d := m.DecidedBy; d != nil && (d.Kind == audit.ActorUser || d.Kind == audit.ActorToken) {
		c.decider = d.UserID
	}
	return c
}

// otherOpenSQL says whether the pair of the payment_matches row alias has
// another open match (at most one exists per pair).
func otherOpenSQL(alias string) string {
	return "EXISTS (SELECT 1 FROM payment_matches x WHERE x.transaction_id = " + alias + ".transaction_id AND x.occurrence_id = " + alias + ".occurrence_id" +
		" AND x.state IN ('suggested', 'confirmed') AND x.id <> " + alias + ".id)"
}

func queryEach(ctx context.Context, tx *sql.Tx, query string, args []any, each func(rowScanner) error) error {
	rows, err := tx.QueryContext(ctx, query, args...)
	if err != nil {
		return err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		if err := each(rows); err != nil {
			return err
		}
	}
	return rows.Err()
}

// attachUndo sets on each match the undo open on it now, and to whom.
func attachUndo(ctx context.Context, tx *sql.Tx, ms []matches.Match) error {
	checks, err := undoChecksTx(ctx, tx, ms)
	if err != nil {
		return err
	}
	for i := range ms {
		c := checks[ms[i].ID]
		if c.allows(c.decider) != nil {
			continue
		}
		u := &matches.Undo{Kind: c.kind, UserID: c.decider}
		if c.kind == matches.UndoUnrejectGroup {
			u.Matches = c.group
		}
		ms[i].Undo = u
	}
	return nil
}

// undoCheckTx is the undo check of one match.
func undoCheckTx(ctx context.Context, tx *sql.Tx, m matches.Match) (undoCheck, error) {
	checks, err := undoChecksTx(ctx, tx, []matches.Match{m})
	return checks[m.ID], err
}

// backToSuggested makes a decided match the suggestion it was: its decision
// and tolerance snapshot are cleared and its reason is the one it carried
// before the decision written at rowid decisionRow.
func backToSuggested(ctx context.Context, tx *sql.Tx, m matches.Match, decisionRow int64, now time.Time) error {
	before, err := suggestionReason(ctx, tx, m.ID, decisionRow)
	if err != nil {
		return err
	}
	_, err = store.UpdateVersioned(ctx, tx, "payment_matches", "state = ?, bank_state = NULL, decided_by_kind = NULL, decided_by_user = NULL, decided_by_via = NULL, decided_at = NULL,"+
		" reason = ?, tolerance_amount = NULL, tolerance_currency = NULL, updated_at = ?",
		m.ID, m.Version, string(matches.StateSuggested), before, store.Timestamp{Time: now})
	return err
}
