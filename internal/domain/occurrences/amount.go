package occurrences

import (
	"errors"
	"fmt"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
)

// AmountSet is what a person last did to the expected amount of one
// occurrence (ADR-0129). It is gone once an edit of the commitment rewrites
// the amount.
type AmountSet struct {
	// Previous is the amount the change replaced; an undo restores it.
	Previous money.Money
	// ThisDateOnly keeps the amount through later edits of the commitment. It
	// is false when the date took the commitment's own amount.
	ThisDateOnly bool
	At           time.Time
}

// OwnAmount reports whether a person set the amount for this date only.
func (o Occurrence) OwnAmount() bool { return o.AmountSet != nil && o.AmountSet.ThisDateOnly }

// NewerAmount returns current, the commitment's amount today, when the
// occurrence should say that it still expects another one. settled says that
// nothing is left to say: the occurrence is paid with exactly what it expects,
// or the person marked it paid. It does not apply to a cancelled date, to one
// whose amount was set for it alone, to another currency, or to a date before
// a change that has not taken effect yet.
func (o Occurrence) NewerAmount(current money.Money, today calendar.Date, settled bool) (money.Money, bool) {
	if o.CancelledAt != nil || o.OwnAmount() || settled || current.Currency() != o.Amount.Currency() {
		return money.Money{}, false
	}
	if c, err := current.Cmp(o.Amount); err != nil || c == 0 {
		return money.Money{}, false
	}
	if o.ChangeAhead != nil && o.ChangeAhead.After(today) && o.DueDate.Before(*o.ChangeAhead) {
		return money.Money{}, false
	}
	return current, true
}

// ValidateAmount checks a new expected amount for o: positive, in the
// occurrence's currency.
func ValidateAmount(o Occurrence, amount money.Money) []commitments.FieldError {
	switch {
	case amount.Currency().IsZero():
		return []commitments.FieldError{{Field: "amount", Message: "amount is required"}}
	case amount.Currency() != o.Amount.Currency():
		return []commitments.FieldError{{Field: "amount.currency", Message: fmt.Sprintf(
			"amount.currency must be %s, the occurrence's currency; amounts are never converted", o.Amount.Currency())}}
	case amount.Sign() <= 0:
		return []commitments.FieldError{{Field: "amount.amount", Message: "amount.amount must be greater than zero"}}
	}
	return nil
}

// ErrNoAmountChange means the occurrence has no change of amount to undo.
var ErrNoAmountChange = errors.New("occurrences: no change of the expected amount to undo")

// Scopes of [AmountChangedEvent].
const (
	ScopeDate       = "date"       // set for this date only
	ScopeCommitment = "commitment" // the date took the commitment's amount
)

// AmountChangedEvent is the audit event for changing the expected amount of
// one occurrence. Like the other occurrence events it carries no amounts; the
// old and new one are in the change history.
func AmountChangedEvent(actor audit.Actor, occurrenceID string, c money.Currency, scope string, at time.Time) audit.Event {
	return audit.Event{Action: audit.OccurrenceAmountChanged, Actor: actor, TargetType: "occurrence", TargetID: occurrenceID, At: at,
		Details: map[string]string{"currency": c.Code(), "scope": scope}}
}

// AmountChangeUndoneEvent is the audit event for undoing such a change.
func AmountChangeUndoneEvent(actor audit.Actor, occurrenceID string, c money.Currency, at time.Time) audit.Event {
	return audit.Event{Action: audit.OccurrenceAmountChangeUndone, Actor: actor, TargetType: "occurrence", TargetID: occurrenceID, At: at,
		Details: map[string]string{"currency": c.Code()}}
}
