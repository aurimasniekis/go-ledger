// Package income holds expected income (ADR-0126): what a person expects to
// come in, the days it is expected on, and the booked bank transactions that
// brought it. It is an object of its own, never a commitment, and it never
// changes a bank fact.
//
// Everything that decides is a pure function of stored facts: the days of a
// schedule ([Schedule.Days]), which transaction is which day ([Match]), and
// the regular income found in the transactions ([Find]). Reading stores
// nothing; [Service.Run] stores the near days and the certain links.
package income

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
)

// Audit target types.
const (
	TargetType      = "expected_income"
	OfferTargetType = "expected_income_offer"
)

const (
	// WaitDays is how long after its day an income is still counted, and how
	// far from its day a transaction may be to be linked without asking.
	WaitDays = 3
	// AskDays is how far from its day a transaction may be to be asked about.
	AskDays = 7
	// StoreDays is how many days ahead a day is stored.
	StoreDays = 7
	// MaxName and MaxNotes bound the texts; MaxKey a payer key.
	MaxName  = 100
	MaxNotes = 2000
	MaxKey   = 200
)

// AmountKind says how well the amount is known.
type AmountKind string

// Amount kinds.
const (
	Exact AmountKind = "exact"
	About AmountKind = "about"
)

// Valid reports whether k is a known kind.
func (k AmountKind) Valid() bool { return k == Exact || k == About }

// Fields are what the person writes.
type Fields struct {
	Name   string
	Amount money.Money
	Kind   AmountKind
	// AccountID is the account it comes into, "" for none.
	AccountID banking.AccountID
	Schedule  Schedule
	Start     calendar.Date
	// End is the last day it may come; zero when it goes on.
	End calendar.Date
	// PayerKey is who pays, as [Transaction.Keys] names them; "" until known.
	PayerKey string
	// StartsStretch says whether its days start a stretch of the outlook.
	StartsStretch bool
	Notes         string
}

// Validate checks the fields.
func (f Fields) Validate() []commitments.FieldError {
	var errs []commitments.FieldError
	add := func(field, msg string) { errs = append(errs, commitments.FieldError{Field: field, Message: msg}) }
	if n := utf8.RuneCountInString(f.Name); strings.TrimSpace(f.Name) == "" || n > MaxName {
		add("name", fmt.Sprintf("name must have 1 to %d characters", MaxName))
	}
	if !f.Amount.IsValid() || f.Amount.Sign() <= 0 {
		add("amount", "amount must be greater than zero")
	}
	if !f.Kind.Valid() {
		add("amount_kind", "amount_kind must be exact or about")
	}
	if f.AccountID != "" && !resource.ValidID(string(f.AccountID)) {
		add("account_id", "account_id must be an identifier")
	}
	errs = append(errs, f.Schedule.validate()...)
	if f.Start.IsZero() {
		add("start_date", "start_date is required")
	}
	if !f.End.IsZero() && f.End.Before(f.Start) {
		add("end_date", "end_date must not be before start_date")
	}
	if utf8.RuneCountInString(f.PayerKey) > MaxKey {
		add("payer_key", fmt.Sprintf("payer_key must have at most %d characters", MaxKey))
	}
	if utf8.RuneCountInString(f.Notes) > MaxNotes {
		add("notes", fmt.Sprintf("notes must have at most %d characters", MaxNotes))
	}
	return errs
}

// Income is a stored expected income.
type Income struct {
	ID string
	Fields
	// Since is the day after which days are worked out from the schedule: the
	// day of the last change. Every earlier day is stored, so an edit never
	// rewrites what was expected.
	Since calendar.Date
	// Recorded is the day it was entered: no day before it is ever made.
	Recorded calendar.Date
	// Split is its place in a salary paid in parts, nil when it is none of one.
	Split     *PartOf
	Version   int64
	CreatedAt time.Time
	UpdatedAt time.Time
}

// Decision is the person's word about a day.
type Decision string

// Decisions.
const (
	// Complete: that is all of it.
	Complete Decision = "complete"
	// Skipped: it does not come this time.
	Skipped Decision = "skipped"
)

// Valid reports whether d is a known decision.
func (d Decision) Valid() bool { return d == Complete || d == Skipped }

// LinkState is what is recorded about a day and a transaction.
type LinkState string

// Link states.
const (
	Confirmed LinkState = "confirmed"
	Rejected  LinkState = "rejected"
)

// Valid reports whether s is a known state.
func (s LinkState) Valid() bool { return s == Confirmed || s == Rejected }

// Origin says who linked.
type Origin string

// Origins.
const (
	Auto Origin = "auto"
	User Origin = "user"
)

// Arrival is a recorded link or refusal.
type Arrival struct {
	// TransactionID is "" once the bank's data was deleted; Amount and Date are
	// then the kept copy.
	TransactionID banking.TransactionID
	State         LinkState
	Origin        Origin
	Amount        money.Money
	Date          calendar.Date
	// Text is who paid, as the bank names them.
	Text string
	// Counts is false for a refusal and for a transaction that no longer
	// stands (withdrawn by the bank, or an own transfer).
	Counts bool
}

// Day is a day an income was or is expected on.
type Day struct {
	IncomeID  string
	Name      string
	AccountID banking.AccountID
	PayerKey  string
	// Scheduled is the day of the schedule and names the day; Expected is that
	// day after the weekend rule.
	Scheduled calendar.Date
	Expected  calendar.Date
	Amount    money.Money
	Kind      AmountKind
	Decision  Decision
	Arrivals  []Arrival
	// Questions are the transactions that may be this income.
	Questions     []Question
	StartsStretch bool
	// Split is the place of the income in a salary paid in parts, or nil.
	Split *PartOf
	// Planned is what a stored day of a salary paid in parts was planned with,
	// where that is not what the income says now.
	Planned Planned
	// Version is 0 while the day is not stored; Made is the day it was stored.
	Version int64
	Made    calendar.Date
}

// Question is a transaction that may be a day's income.
type Question struct {
	Transaction
	KnownPayer bool
}

// zero is a zero in the day's currency and scale.
func (d Day) zero() money.Money {
	z, _ := money.Zero(d.Amount.Currency(), d.Amount.Amount().Scale())
	return z
}

// Arrived adds up the arrivals that count.
func (d Day) Arrived() money.Money {
	sum := d.zero()
	for _, a := range d.Arrivals {
		if a.Counts {
			// Same currency: Add cannot fail.
			sum, _ = sum.Add(a.Amount)
		}
	}
	return sum
}

// HasArrival reports whether something that counts arrived.
func (d Day) HasArrival() bool {
	return slices.ContainsFunc(d.Arrivals, func(a Arrival) bool { return a.Counts })
}

// Done reports whether nothing more is expected: the person said so, or what
// arrived is the amount (within 10 % for an about amount).
func (d Day) Done() bool {
	if d.Decision != "" {
		return true
	}
	if !d.HasArrival() {
		return false
	}
	want := d.Amount.Amount()
	if d.Kind == About {
		return times(d.Arrived(), 10).Cmp(want.Mul(money.NewDecimal(9, 0))) >= 0
	}
	return d.Arrived().Amount().Cmp(want) >= 0
}

// Remaining is what has not arrived; zero when the day is done.
func (d Day) Remaining() money.Money {
	if d.Done() {
		return d.zero()
	}
	rest, _ := d.Amount.Sub(d.Arrived())
	if rest.Sign() < 0 {
		return d.zero()
	}
	return rest
}

// Difference is what arrived less what was expected; nil while nothing
// arrived. It is final only when the day is done.
func (d Day) Difference() *money.Money {
	if !d.HasArrival() {
		return nil
	}
	v, _ := d.Arrived().Sub(d.Amount)
	return &v
}

// InQuestion is what of the rest is only asked about. Pending transactions
// are part of it only when pending says so.
func (d Day) InQuestion(pending bool) money.Money {
	rest, sum := d.Remaining(), d.zero()
	for _, q := range d.Questions {
		if !q.Pending || pending {
			sum, _ = sum.Add(q.Amount)
		}
	}
	if c, _ := sum.Cmp(rest); c > 0 {
		return rest
	}
	return sum
}

// DaysLate is how many days ago the day was, 0 when it is not late or done.
func (d Day) DaysLate(today calendar.Date) int {
	if d.Done() {
		return 0
	}
	return max(0, d.Expected.DaysUntil(today))
}

// State is where a day stands.
type State string

// States.
const (
	StateExpected   State = "expected"
	StateLate       State = "late"
	StateNotChecked State = "not_checked"
	StateArrived    State = "arrived"
	StateSkipped    State = "skipped"
)

// StateOn returns the state of the day as of today. checked is the day the
// income's account was last read, zero when it never was.
func (d Day) StateOn(today, checked calendar.Date) State {
	switch {
	case d.Decision == Skipped:
		return StateSkipped
	case d.Done():
		return StateArrived
	case d.DaysLate(today) <= WaitDays:
		return StateExpected
	case !checked.IsZero() && d.Expected.DaysUntil(checked) > WaitDays:
		return StateLate
	}
	return StateNotChecked
}

// CountsOn is the day a rest that is still counted is added: the expected day,
// or the last of the days of waiting. False when the income is later than that.
func (d Day) CountsOn(today calendar.Date) (calendar.Date, bool) {
	late := d.DaysLate(today)
	if late > WaitDays {
		return calendar.Date{}, false
	}
	if late == 0 {
		return d.Expected, true
	}
	on, err := d.Expected.AddDays(WaitDays)
	return on, err == nil
}

var (
	// ErrNoDay: the income has no such day.
	ErrNoDay = errors.New("the expected income has no such day")
	// ErrLinkedElsewhere: the transaction is already another day's.
	ErrLinkedElsewhere = errors.New("the transaction is already linked to another day of expected income")
	// ErrNotIncome: the transaction cannot be an income.
	ErrNotIncome = errors.New("only a booked incoming transaction in the income's currency that the bank still reports can be linked")
	// ErrOwnTransfer: the transaction moved the person's own money.
	ErrOwnTransfer = errors.New("this is a transfer between your own accounts, so it is not an income: if that is wrong, mark the transaction as not an own transfer first")
	// ErrUnknownAccount: the account does not exist.
	ErrUnknownAccount = errors.New("no such account")
	// ErrUnknownIncome: a choice names an income that does not exist.
	ErrUnknownIncome = errors.New("no such expected income")
	// ErrCurrency: a salary pays for commitments of its own currency.
	ErrCurrency = errors.New("the income has another currency")
	// ErrPart: the terms of a part belong to its salary.
	ErrPart = errors.New("this is a part of a split salary: change or delete the salary")
	// ErrVersionRequired: the day is stored, so a write must name its version.
	ErrVersionRequired = errors.New("the day is stored: name the version the change is based on")
)

// Pick says which of an income's days a commitment is paid from.
type Pick string

// Picks.
const (
	OnOrBefore Pick = "on_or_before"
	After      Pick = "after"
)

// Valid reports whether p is a known pick.
func (p Pick) Valid() bool { return p == OnOrBefore || p == After }

// Choice is the salary a commitment (Pick set) or one occurrence (Scheduled
// set, or neither for "by its date") is paid from.
type Choice struct {
	Once       bool
	IncomeID   string
	IncomeName string
	Pick       Pick
	Scheduled  calendar.Date
}

// Choices are all stored choices.
type Choices struct {
	Commitments map[string]Choice
	Occurrences map[string]Choice
}

// For returns the choice made for an occurrence only, and the one made for its
// commitment every time.
func (c Choices) For(commitmentID, occurrenceID string) (once, every *Choice) {
	if o, ok := c.Occurrences[occurrenceID]; ok {
		once = &o
	}
	if o, ok := c.Commitments[commitmentID]; ok {
		every = &o
	}
	return once, every
}

// Link is a certain link to store.
type Link struct {
	IncomeID      string
	Scheduled     calendar.Date
	TransactionID banking.TransactionID
}

// Store keeps expected income. Every write of the person is audited in its
// transaction, without an amount or a name. A nil version means none was given.
type Store interface {
	List(ctx context.Context) ([]Income, error)
	Get(ctx context.Context, id string) (Income, error)
	Create(ctx context.Context, actor audit.Actor, f Fields) (Income, error)
	Update(ctx context.Context, actor audit.Actor, id string, expected int64, f Fields) (Income, error)
	Delete(ctx context.Context, actor audit.Actor, id string, expected int64) error

	// A salary paid in parts is written as one; Update and Delete refuse a part
	// with [ErrPart].
	Splits(ctx context.Context) ([]Split, error)
	Split(ctx context.Context, id string) (Split, error)
	CreateSplit(ctx context.Context, actor audit.Actor, f SplitFields) (Split, error)
	UpdateSplit(ctx context.Context, actor audit.Actor, id string, expected int64, f SplitFields) (Split, error)
	DeleteSplit(ctx context.Context, actor audit.Actor, id string, expected int64) error

	// StoredDays returns every stored day with its recorded arrivals; Counts is
	// true for each confirmed one.
	StoredDays(ctx context.Context) ([]Day, error)
	// Prepare stores the days that are near.
	Prepare(ctx context.Context) error
	// LinkCertain stores certain links; one that no longer holds is left out.
	LinkCertain(ctx context.Context, links []Link) (int, error)
	Decide(ctx context.Context, actor audit.Actor, id string, day calendar.Date, expected *int64, d Decision) error
	Reopen(ctx context.Context, actor audit.Actor, id string, day calendar.Date, expected int64) error
	// SetArrival records a link or a refusal; payerKey is learned from the first
	// link the person confirms.
	SetArrival(ctx context.Context, actor audit.Actor, id string, day calendar.Date, expected *int64, tx banking.TransactionID, s LinkState, payerKey string) error
	ClearArrival(ctx context.Context, actor audit.Actor, id string, day calendar.Date, expected int64, tx banking.TransactionID) error

	Dismissals(ctx context.Context) ([]string, error)
	Dismiss(ctx context.Context, actor audit.Actor, key string) error
	Restore(ctx context.Context, actor audit.Actor, key string) error

	Choices(ctx context.Context) (Choices, error)
	ChooseForCommitment(ctx context.Context, actor audit.Actor, commitmentID, incomeID string, p Pick) (Choice, error)
	ClearCommitment(ctx context.Context, actor audit.Actor, commitmentID string) error
	// ChooseForOccurrence with an empty incomeID says "by its date".
	ChooseForOccurrence(ctx context.Context, actor audit.Actor, occurrenceID, incomeID string, day calendar.Date) (Choice, error)
	ClearOccurrence(ctx context.Context, actor audit.Actor, occurrenceID string) error
	// TryForCommitment and TryForOccurrence return the choice that would be
	// saved, or the error saving it would give. They write nothing. An empty
	// incomeID is no salary: the payment is placed by its date.
	TryForCommitment(ctx context.Context, commitmentID, incomeID string, p Pick) (Choice, error)
	TryForOccurrence(ctx context.Context, occurrenceID, incomeID string, day calendar.Date) (Choice, error)
}

func times(m money.Money, n int64) money.Decimal { return m.Amount().Mul(money.NewDecimal(n, 0)) }
