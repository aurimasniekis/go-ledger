// Package budgets holds budgets (ADR-0124): a monthly amount in one currency
// for a category (its children included) or a label, from a month on. A budget
// is a limit the person set, never money set aside or safe to spend. Nothing is
// carried over from month to month.
package budgets

import (
	"context"
	"errors"
	"slices"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
)

// Notice is what every presentation of budgets should say.
const Notice = "A budget is a limit you set for a month. It is never money set aside, or money that is safe to spend. Nothing is carried over."

// TargetType is the audit target type of budgets.
const TargetType = "budget"

// Target is what a budget is for: exactly one of the two.
type Target struct {
	CategoryID string
	LabelID    string
}

// Amount is the budget from a month on, until the next one. The zero Money
// ends the budget from that month.
type Amount struct {
	From   calendar.YearMonth
	Amount money.Money
}

// Budget is a stored budget.
type Budget struct {
	ID string
	Target
	Currency money.Currency
	// Amounts are in month order.
	Amounts []Amount
	// Notify says whether the budget alerts speak of this budget.
	Notify    bool
	Version   int64
	CreatedAt time.Time
	UpdatedAt time.Time
}

// In returns the amount that applies in month m; false when the budget had not
// started or had ended.
func (b Budget) In(m calendar.YearMonth) (money.Money, bool) {
	var at money.Money
	for _, a := range b.Amounts {
		if a.From.Compare(m) > 0 {
			break
		}
		at = a.Amount
	}
	return at, at.IsValid()
}

// State says how a month stands against its budget.
type State string

// States.
const (
	StateOK State = "ok"
	// StateNear: more of the amount is used than of the month has passed.
	StateNear State = "near"
	StateOver State = "over"
)

// Standing is a budget in one month.
type Standing struct {
	Amount money.Money
	// Used is money out less money back; Left is Amount less Used, negative
	// when over.
	Used, Left money.Money
	State      State
	// Passed and Days are the days of the month passed and in it, as of today.
	Passed, Days int
}

// nearShare is the least part of a budget, in percent, that can read as near:
// a budget barely touched on the first days of a month does not.
const nearShare = 50

// Stand judges used against amount in month m as of today. Both amounts are in
// one currency.
func Stand(amount, used money.Money, m calendar.YearMonth, today calendar.Date) (Standing, error) {
	left, err := amount.Sub(used)
	if err != nil {
		return Standing{}, err
	}
	s := Standing{Amount: amount, Used: used, Left: left, State: StateOK, Days: m.Last().Day(), Passed: m.Last().Day()}
	switch c := m.Compare(today.YearMonth()); {
	case c == 0:
		s.Passed = today.Day()
	case c > 0:
		s.Passed = 0
	}
	if left.Sign() < 0 {
		s.State = StateOver
		return s, nil
	}
	// used / amount > passed / days + 2 %, in exact arithmetic.
	part := used.Amount().Mul(money.NewDecimal(int64(100*s.Days), 0))
	if s.Passed < s.Days && part.Cmp(amount.Amount().Mul(money.NewDecimal(int64(100*s.Passed+2*s.Days), 0))) > 0 &&
		used.Amount().Mul(money.NewDecimal(100, 0)).Cmp(amount.Amount().Mul(money.NewDecimal(nearShare, 0))) >= 0 {
		s.State = StateNear
	}
	return s, nil
}

// New is a budget to create.
type New struct {
	Target
	From   calendar.YearMonth
	Amount money.Money
	// Notify nil means yes.
	Notify *bool
}

// Validate checks the new budget.
func (n New) Validate() []commitments.FieldError {
	var errs []commitments.FieldError
	add := func(field, msg string) { errs = append(errs, commitments.FieldError{Field: field, Message: msg}) }
	switch {
	case n.CategoryID == "" && n.LabelID == "":
		add("category_id", "give a category_id or a label_id")
	case n.CategoryID != "" && n.LabelID != "":
		add("label_id", "a budget is for a category or a label, not both")
	case n.CategoryID != "" && !resource.ValidID(n.CategoryID):
		add("category_id", "category_id must be an identifier")
	case n.LabelID != "" && !resource.ValidID(n.LabelID):
		add("label_id", "label_id must be an identifier")
	}
	if n.From.IsZero() {
		add("from_month", "from_month is required")
	}
	return append(errs, ValidateAmount(n.Amount, money.Currency{})...)
}

// ValidateAmount checks a budget's amount; a set currency is the budget's,
// which the amount must be in.
func ValidateAmount(m money.Money, currency money.Currency) []commitments.FieldError {
	switch {
	case !m.IsValid():
		return []commitments.FieldError{{Field: "amount.currency", Message: "amount is required with its currency"}}
	case m.Sign() <= 0:
		return []commitments.FieldError{{Field: "amount.amount", Message: "amount must be greater than zero"}}
	case !currency.IsZero() && m.Currency() != currency:
		return []commitments.FieldError{{Field: "amount.currency", Message: "a budget's amount stays in its currency, " + currency.Code()}}
	}
	return nil
}

var (
	// ErrExists: the category or label has a budget in that currency.
	ErrExists = errors.New("there is a budget for it in that currency already: change that one")
	// ErrUnknownTarget: the category or label does not exist or is archived.
	ErrUnknownTarget = errors.New("the category or label does not exist, or is archived")
	// ErrCurrency: an amount in another currency than its budget.
	ErrCurrency = errors.New("a budget's amount stays in its currency")
)

// Store keeps budgets. Every change is audited in the same transaction.
type Store interface {
	// List returns every budget, oldest first.
	List(ctx context.Context) ([]Budget, error)
	// Get returns one budget or resource.ErrNotFound.
	Get(ctx context.Context, id string) (Budget, error)
	Create(ctx context.Context, actor audit.Actor, n New) (Budget, error)
	// SetAmount sets the amount from a month on, replacing later changes; the
	// zero Money ends the budget from that month. A stale expected version is
	// a *resource.VersionConflictError; an amount in another currency
	// [ErrCurrency]. notify nil leaves the alerts switch as it is.
	SetAmount(ctx context.Context, actor audit.Actor, id string, expected int64, from calendar.YearMonth, amount money.Money, notify *bool) (Budget, error)
	Delete(ctx context.Context, actor audit.Actor, id string, expected int64) error
}

// Sorted returns the amounts in month order.
func Sorted(a []Amount) []Amount {
	slices.SortFunc(a, func(x, y Amount) int { return x.From.Compare(y.From) })
	return a
}
