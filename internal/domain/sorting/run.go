package sorting

import (
	"errors"
	"fmt"
	"slices"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/presentation"
)

// Field is a value of a transaction that sorting can change.
type Field string

// Fields. The values are stored, so they never change.
const (
	FieldTitle    Field = "title"
	FieldBranch   Field = "branch"
	FieldKind     Field = "kind"
	FieldMerchant Field = "merchant"
	FieldCategory Field = "category"
	FieldLabels   Field = "labels"
	FieldFeeOf    Field = "fee_of"
)

// AllFields returns every field in the order they are shown.
func AllFields() []Field {
	return []Field{FieldTitle, FieldBranch, FieldKind, FieldMerchant, FieldCategory, FieldLabels, FieldFeeOf}
}

// Valid reports whether f is a field.
func (f Field) Valid() bool { return slices.Contains(AllFields(), f) }

// RunKind says who sorts in a run.
type RunKind string

// Kinds of runs.
const (
	RunRules     RunKind = "rules"
	RunAssistant RunKind = "assistant"
)

// Valid reports whether k is a kind of run.
func (k RunKind) Valid() bool { return k == RunRules || k == RunAssistant }

// Trigger is why a run started.
type Trigger string

// Triggers.
const (
	TriggerRefresh Trigger = "refresh"
	TriggerPerson  Trigger = "person"
)

// RunState is where a run stands.
type RunState string

// States of a run.
const (
	RunRunning     RunState = "running"
	RunFinished    RunState = "finished"
	RunStopped     RunState = "stopped" // by a person or a limit; Reason says which
	RunFailed      RunState = "failed"
	RunInterrupted RunState = "interrupted" // Ledger ended while it ran
)

// ReasonPerson is the reason of a run a person stopped.
const ReasonPerson = "person"

// Run is one pass over transactions.
type Run struct {
	ID      string
	Kind    RunKind
	Trigger Trigger
	State   RunState
	// Reason is a code: why the run stopped or failed.
	Reason string
	// Planned is the most the run may handle, Done how many it handled and
	// Changed how many of those got a new value.
	Planned, Done, Changed int
	StartedBy              audit.Actor
	StartedAt              time.Time
	EndedAt                *time.Time
	UndoneAt               *time.Time
}

// Value is what a field held, readable without another request.
type Value struct {
	// Value is a text, a kind or an ID; empty for "none".
	Value string
	// Name is the name of the merchant, category or label with that ID.
	Name string
}

// Change is one value a run changed.
type Change struct {
	RunID         string
	RunKind       RunKind
	TransactionID string
	Field         Field
	// Before and After hold one value, for labels the ones that were added
	// (After) or taken over (Before).
	Before, After []Value
	// Source is where the new value comes from: a rule or an assistant's
	// session.
	Source string
	Undone bool
	// Stands is false when the value was replaced since.
	Stands bool
}

// Scope says which transactions a run of rules looks at.
type Scope struct {
	// RuleIDs are the rules that may write; empty means all.
	RuleIDs []string
	// From is the first day, nil for all days.
	From *calendar.Date
	// New limits the run to payments that were imported after the rule that
	// changes them was saved, for the pass after a refresh.
	New bool
}

// By says who sorted a transaction.
type By string

// Who sorted a transaction. ByNobody is a transaction without a category.
const (
	ByRule      By = "rule"
	ByAssistant By = "assistant"
	ByPerson    By = "person"
	ByNobody    By = "nobody"
)

// Sorted is a transaction with who sorted it and why.
type Sorted struct {
	Stored
	By By
	// RuleID is the rule that gave the category.
	RuleID string
	// RunID is the last run that changed the transaction and can still be
	// undone for it.
	RunID string
	// Said is the category that an automatic value had before the person chose
	// another one, SaidBy who gave it: a rule or the assistant, empty when it
	// came from the commitment of a confirmed payment.
	Said   string
	SaidBy By
	// NewMerchant and NewLabels are what the run made for it.
	NewMerchant bool
	NewLabels   []string
}

// Month is how the transactions of a month were sorted.
type Month struct {
	Total, Rules, Assistant, Person, Asked int
}

// Undo says what an undo did.
type Undo struct {
	// Restored is how many values were put back, Left how many were not,
	// because they changed since.
	Restored, Left int
	// Removed is how many labels, merchants, spellings and websites that the
	// run made were removed, Kept how many are used or were changed since.
	Removed, Kept int
}

// RuleSource is the source of a value a rule gave.
func RuleSource(ruleID string) string { return "rule:" + ruleID }

// SessionSource is the source of a value the assistant gave.
func SessionSource(sessionID string) string { return "assistant:" + sessionID }

// CommitmentSource is the source of a category that a confirmed payment took
// from its commitment.
func CommitmentSource(commitmentID string) string { return "commitment:" + commitmentID }

// KindsFor returns the kinds of payment that fit a direction.
func KindsFor(d Direction) []presentation.Kind {
	if d == DirectionIn {
		return []presentation.Kind{presentation.KindIncome, presentation.KindRefund, presentation.KindInterest, presentation.KindTransfer, presentation.KindOwnTransfer, presentation.KindCash}
	}
	return []presentation.Kind{presentation.KindPurchase, presentation.KindFee, presentation.KindCash, presentation.KindInterest, presentation.KindTransfer, presentation.KindOwnTransfer}
}

// Option is one answer to a question: exactly one member is set.
type Option struct {
	CategoryID string `json:"category_id,omitempty"`
	LabelID    string `json:"label_id,omitempty"`
	Kind       string `json:"kind,omitempty"`
	Text       string `json:"text,omitempty"`
	// Name is what Ledger shows for an ID or a kind. It is filled in on read.
	Name string `json:"-"`
}

// Consent is a person's agreement to send transactions to the assistant.
type Consent struct {
	ID string
	// Fields is the exact list the person saw, TextVersion the words around
	// it. Neither may grow without a new consent.
	Fields      []string
	TextVersion int
	GrantedBy   audit.Actor
	GrantedAt   time.Time
}

// Covers reports whether the consent holds for these fields and this text.
func (c *Consent) Covers(fields []string, textVersion int) bool {
	return c != nil && c.TextVersion >= textVersion && !slices.ContainsFunc(fields, func(f string) bool { return !slices.Contains(c.Fields, f) })
}

// Usage is what the assistant used. Costs are in millionths of a US dollar, as
// the program reports them.
type Usage struct {
	Today        int
	Month        int
	MonthlyMicro int64
}

// Waiting is how many transactions the assistant has not read: New came since
// the consent and are read by themselves, Old only when a person starts it.
// Tried are those it read before and could not settle: they wait for another
// try, whenever they came, and are in neither New nor Old.
type Waiting struct{ New, Old, Tried int }

// Question is something the assistant asked the person about a transaction.
type Question struct {
	Stored
	Question string
	Options  []Option
	AskedAt  time.Time
}

// ConflictError says that a rule contradicts another one.
type ConflictError struct{ Rule Rule }

func (e *ConflictError) Error() string {
	return "another rule sets something else for the same payments"
}

// InUseError says that rules use a merchant.
type InUseError struct{ RuleIDs []string }

func (e *InUseError) Error() string {
	return fmt.Sprintf("%d sorting rules use it: merge it into another merchant, which takes them over, or change or delete them first", len(e.RuleIDs))
}

// Errors of the store.
var (
	// ErrRunning means a run of this kind is going on.
	ErrRunning = errors.New("a run is going on already")
	// ErrNotRunning means the run has ended.
	ErrNotRunning = errors.New("the run has ended")
	// ErrStillRunning means a run can only be undone once it has ended.
	ErrStillRunning = errors.New("the run is still going on: stop it first")
	// ErrUndone means the run or the value was undone before.
	ErrUndone = errors.New("this was undone before")
	// ErrChangedSince means a value can not be undone: it was changed since.
	ErrChangedSince = errors.New("the value was changed since")
	// ErrNoConsent means nobody agreed to what the assistant would be sent.
	ErrNoConsent = errors.New("nobody agreed to what the assistant is sent")
	// ErrAnswered means the question is closed.
	ErrAnswered = errors.New("the question is answered already")
)
