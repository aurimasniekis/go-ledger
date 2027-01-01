package matches

import (
	"context"
	"database/sql"
	"errors"
	"slices"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/matches"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/occurrences"
)

// Confirmations of payments that are still pending at the bank (ADR-0128).
// What the bank does with one afterwards is recorded by the import
// (internal/store/bankfacts, settlePendingTx).

// closedDropped is the reason recorded on a dropped match that the
// confirmation of another payment closes, and closedReturned on one that came
// back after the occurrence was paid otherwise.
const (
	closedDropped  = "the bank dropped this pending payment; another payment was confirmed in its place"
	closedReturned = "the occurrence was paid while the bank did not report this payment; another payment was confirmed in its place"
)

// pendingState is the bank_state of a match confirmed on t: pending while the
// bank has not booked it, else NULL.
func pendingState(t matches.Transaction) any {
	if t.Pending() {
		return string(matches.BankPending)
	}
	return nil
}

// droppedToClose checks a confirmation like checkConfirm and returns the
// dropped matches of the occurrence it closes: the payment being confirmed
// took their place. Without that the dropped one would refuse the payment that
// was really made, as every confirmed match counts toward the overpayment
// check.
//
// For a person a dropped match is closed only when the confirmation would
// overpay because of it, one of the same transaction amount first. For
// automation all are: it confirms only the payment of a whole occurrence, and
// passes every automatic check before this one. A match that came back after
// the occurrence was paid otherwise is a person's to close.
func (s *Store) droppedToClose(ctx context.Context, tx *sql.Tx, actor audit.Actor, t matches.Transaction, o occurrences.Occurrence, amount money.Money, except string, allow bool) ([]matches.Match, error) {
	dropped, err := droppedTx(ctx, tx, o.ID, except)
	if err != nil {
		return nil, err
	}
	if automation(actor) {
		dropped = slices.DeleteFunc(dropped, func(m matches.Match) bool { return m.BankState != matches.BankDropped })
	}
	if len(dropped) == 0 {
		return nil, s.checkConfirm(ctx, tx, t, o, amount, except, allow)
	}
	if automation(actor) {
		return dropped, s.checkConfirm(ctx, tx, t, o, amount, except, false, dropped...)
	}
	sameAmount := func(m matches.Match) int {
		if c, err := m.Transaction.Amount.Cmp(t.Amount); err == nil && c == 0 {
			return 0
		}
		return 1
	}
	slices.SortStableFunc(dropped, func(a, b matches.Match) int { return sameAmount(a) - sameAmount(b) })
	for n := 0; n <= len(dropped); n++ {
		err := s.checkConfirm(ctx, tx, t, o, amount, except, false, dropped[:n]...)
		if err == nil {
			return dropped[:n], nil
		}
		if !errors.Is(err, matches.ErrOverpaid) {
			return nil, err
		}
	}
	// It overpays whatever the dropped ones say: the person's call, which
	// leaves them as they are.
	return nil, s.checkConfirm(ctx, tx, t, o, amount, except, allow)
}

// droppedTx reads the occurrence's matches whose pending payment the bank
// dropped, also when it came back after the occurrence was paid otherwise, by ID, leaving out the match except and every match that replaces a
// manual payment: that record counts again and unmatching the dropped match is
// the person's step (ADR-0049 X5e).
func droppedTx(ctx context.Context, tx *sql.Tx, occurrenceID, except string) ([]matches.Match, error) {
	var out []matches.Match
	err := queryEach(ctx, tx, selectMatches+" WHERE m.occurrence_id = ? AND m.id <> ? AND m.state = 'confirmed' AND m.bank_state IN ('dropped', 'already_paid')"+
		" AND NOT EXISTS (SELECT 1 FROM manual_payment_replacements r WHERE r.match_id = m.id AND r.restored_at IS NULL) ORDER BY m.id",
		[]any{occurrenceID, except}, func(r rowScanner) error {
			m, err := scanMatch(r)
			out = append(out, m)
			return err
		})
	return out, err
}

// closeDropped unmatches dropped matches as part of the actor's decision and
// returns their history entries to record.
func closeDropped(ctx context.Context, tx *sql.Tx, actor audit.Actor, ms []matches.Match, now time.Time) ([]change, error) {
	var out []change
	for _, m := range ms {
		reason := closedDropped
		if m.BankState == matches.BankAlreadyPaid {
			reason = closedReturned
		}
		if err := writeDecision(ctx, tx, actor, m, matches.StateRejected, &reason, now); err != nil {
			return nil, err
		}
		out = append(out, change{m.ID, m.State, entry{matches.ActionUnmatched, matches.StateRejected, m.Amount, &reason, ""}})
	}
	return out, nil
}

// attachSuggestedInstead names on each match the bank dropped the open
// suggestions for its occurrence, by ID.
func attachSuggestedInstead(ctx context.Context, tx *sql.Tx, ms []matches.Match) error {
	index := map[string]int{}
	var ids []any
	for i, m := range ms {
		if m.ReviewReason() == matches.ReviewDropped {
			index[m.ID] = i
			ids = append(ids, m.ID)
		}
	}
	for start := 0; start < len(ids); start += maxIn {
		chunk := ids[start:min(start+maxIn, len(ids))]
		if err := queryEach(ctx, tx, "SELECT d.id, m.id FROM payment_matches d JOIN payment_matches m ON m.occurrence_id = d.occurrence_id AND m.state = 'suggested'"+
			" WHERE d.id IN ("+placeholders(len(chunk))+") ORDER BY m.id", chunk, func(r rowScanner) error {
			var id, other string
			if err := r.Scan(&id, &other); err != nil {
				return err
			}
			m := &ms[index[id]]
			m.SuggestedInstead = append(m.SuggestedInstead, other)
			return nil
		}); err != nil {
			return err
		}
	}
	return nil
}
