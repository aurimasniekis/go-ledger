// Package rules holds the optional user-defined matching rules of decision D9
// (task X2b, ADR-0072): a rule is an expr-lang expression that says whether a
// bank transaction could pay a commitment occurrence.
//
// A rule only ever creates a suggestion. It can take part in an automatic
// confirmation only when the person marked it confirming, and even then every
// safeguard of the matching engine (ADR-0039) must pass: the rule never
// relaxes one. Rules are validated by compiling them when they are written
// and run in a sandbox (see [Compile]): no I/O, no variables beyond tx and
// occ, no functions beyond a fixed allowlist, no loops or closures, no
// floating-point values, a bounded expression size and a bounded memory
// budget.
//
// Amounts reach an expression as exact decimal strings with a separate
// currency, and are compared with decimal_cmp. Nothing here uses binary
// floating point.
package rules

import (
	"context"
	"errors"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
)

// Limits.
const (
	// MaxName is the longest rule name, in characters.
	MaxName = 120
	// MaxExpression is the longest expression, in bytes.
	MaxExpression = 1000
	// MaxNodes is the most syntax-tree nodes an expression may have.
	MaxNodes = 200
	// MaxPattern is the longest regular expression of a matches operator.
	MaxPattern = 200
	// MaxPatternProgram is the most instructions the compiled, simplified
	// form of a matches pattern may have. Go's regexp is linear in the text
	// but a pattern with large nested repeats still costs milliseconds per
	// evaluation, so it is refused when written.
	MaxPatternProgram = 1000
	// MaxPatternProgramTotal is the most instructions all the matches
	// patterns of one expression may have together. The per-pattern caps do
	// not bound a whole expression: a dozen capped patterns joined with or
	// still cost tens of milliseconds per evaluation.
	MaxPatternProgramTotal = 1000
	// MaxPatternRepeat is the largest repeat count (x{n}, x{n,m}) a matches
	// pattern may use.
	MaxPatternRepeat = 50
	// MaxPriority is the highest priority value; 0 is the lowest number and
	// the first evaluated.
	MaxPriority = 1000
	// MaxText bounds each text an expression sees (description,
	// counterparty), in bytes.
	MaxText = 512
	// MemoryBudget bounds what one evaluation may allocate in the
	// expression VM.
	MemoryBudget = 10000
)

// Purpose is what a rule is for.
type Purpose string

// PurposeMatching is the only purpose this build evaluates (payment matching,
// D9). ADR-0066 also names categorisation; no engine consumes it yet, so it is
// refused at write time instead of being stored and silently ignored.
const PurposeMatching Purpose = "matching"

// Valid reports whether p is a purpose a rule may have now.
func (p Purpose) Valid() bool { return p == PurposeMatching }

// Fields are the writable members of a rule.
type Fields struct {
	Name       string
	Expression string
	Purpose    Purpose
	// Confirming marks a rule whose matches may be confirmed automatically,
	// through the engine's safeguards (decision D9). Writing it true is a
	// sensitive write.
	Confirming bool
	// Priority orders rules: lower numbers are evaluated first, ties by ID.
	Priority int
	Enabled  bool
}

// Normalized trims the name and expression, and defaults the purpose.
func (f Fields) Normalized() Fields {
	f.Name = strings.Join(strings.Fields(f.Name), " ")
	f.Expression = strings.TrimSpace(f.Expression)
	if f.Purpose == "" {
		f.Purpose = PurposeMatching
	}
	return f
}

// NameKey is the case-folded form names are unique by.
func NameKey(name string) string {
	return strings.ToLower(strings.Join(strings.Fields(name), " "))
}

// Validate checks normalised fields, compiling the expression. A compile
// problem is reported on the expression member and names its position; it
// never repeats input data.
func (f Fields) Validate() []commitments.FieldError {
	var errs []commitments.FieldError
	switch n := utf8.RuneCountInString(f.Name); {
	case n == 0:
		errs = append(errs, commitments.FieldError{Field: "name", Message: "name is required"})
	case n > MaxName:
		errs = append(errs, commitments.FieldError{Field: "name", Message: "name must be at most 120 characters"})
	case strings.IndexFunc(f.Name, unicode.IsControl) >= 0:
		errs = append(errs, commitments.FieldError{Field: "name", Message: "name must not contain control characters"})
	}
	if !f.Purpose.Valid() {
		errs = append(errs, commitments.FieldError{Field: "purpose", Message: "purpose must be matching (categorisation rules are not supported yet)"})
	}
	if f.Priority < 0 || f.Priority > MaxPriority {
		errs = append(errs, commitments.FieldError{Field: "priority", Message: "priority must be between 0 and 1000"})
	}
	if _, err := Compile(f.Expression); err != nil {
		errs = append(errs, commitments.FieldError{Field: "expression", Message: err.Error()})
	}
	return errs
}

// Rule is a stored rule.
type Rule struct {
	ID string
	Fields
	ArchivedAt *time.Time
	Version    int64
	CreatedAt  time.Time
	UpdatedAt  time.Time
	// LastRun is the rule's outcome in the latest matching run that
	// evaluated it (ADR-0106); nil when no run has evaluated it yet. It is
	// kept in the database, so it survives a restart, and it is not part of
	// the rule's version: a run never changes the rule.
	LastRun *LastRun
}

// RunOutcome is how a matching run went for one rule.
type RunOutcome string

// Run outcomes.
const (
	// RunComplete: the rule was evaluated on every pair it was eligible for.
	RunComplete RunOutcome = "complete"
	// RunIncomplete: the rule was evaluated, but not on every eligible pair
	// (it failed on some, or the run stopped before reaching them). The
	// reasons say why; what it matched is a lower bound.
	RunIncomplete RunOutcome = "incomplete"
	// RunFailed: the rule was not evaluated (it no longer compiles) or the
	// run ended with an error. It has no counts.
	RunFailed RunOutcome = "failed"
)

// Valid reports whether o is a known outcome.
func (o RunOutcome) Valid() bool {
	return o == RunComplete || o == RunIncomplete || o == RunFailed
}

// The reasons of a failed rule run. An incomplete run uses the matching
// engine's codes (evaluation_budget, time_limit, cancelled,
// evaluation_errors; see internal/domain/automatch).
const (
	// ReasonNotCompiled: the stored expression no longer compiles under the
	// current policy, so the rule was skipped.
	ReasonNotCompiled = "not_compiled"
	// ReasonRunFailed: the matching run ended with an error (reading the data
	// or applying its plan). The writes it made before the error stand, but no
	// rule of a failed run reports counts.
	ReasonRunFailed = "run_failed"
)

// RunCounts are what a run found for one rule. Every count is of candidate
// pairs (a bank transaction and a commitment occurrence) the rule was asked
// about.
type RunCounts struct {
	// Evaluated counts the pairs the rule was evaluated on, errors included.
	Evaluated int
	// Matched counts the pairs the rule said could be a payment. A match is
	// a candidate, not a payment: the engine's safeguards still decide.
	Matched int
	// Errors counts the evaluations that failed (each counts as no match).
	Errors int
}

// LastRun is one rule's outcome of a matching run.
type LastRun struct {
	// At is when the run finished (or failed).
	At time.Time
	// RuleVersion is the version of the rule the run evaluated: a rule
	// changed since then has a higher version, and the outcome describes the
	// earlier one.
	RuleVersion int64
	Outcome     RunOutcome
	// Counts is nil when the outcome is failed.
	Counts *RunCounts
	// Reasons are stable codes, empty exactly when the outcome is complete.
	Reasons []string
}

// RunRecord is one rule's outcome to record.
type RunRecord struct {
	RuleID string
	LastRun
}

// Ref names a stored rule at a version.
type Ref struct {
	ID      string
	Version int64
}

// Archived reports whether the rule is archived. An archived rule is never
// evaluated.
func (r Rule) Archived() bool { return r.ArchivedAt != nil }

// Active reports whether the engine evaluates the rule.
func (r Rule) Active() bool { return r.Enabled && !r.Archived() && r.Purpose == PurposeMatching }

// Sensitive reports whether the rule can confirm payments without a person
// once it is active (ADR-0066 point 19).
func (r Rule) Sensitive() bool { return r.Confirming }

// Errors of the rules package.
var (
	// ErrDuplicateName: another rule has the name.
	ErrDuplicateName = errors.New("rules: another rule has this name")
)

// ListFilter selects rules for a page.
type ListFilter struct {
	After      string
	Limit      int
	Archived   *bool
	Enabled    *bool
	Confirming *bool
	Purpose    Purpose
	NamePrefix string
}

// Store persists rules (internal/store/rules implements it). Every write is
// audited by name and identifier only, never with the expression.
type Store interface {
	Create(ctx context.Context, actor audit.Actor, f Fields) (Rule, error)
	Get(ctx context.Context, id string) (Rule, error)
	// List returns up to f.Limit+1 rules after f.After, in ID order.
	List(ctx context.Context, f ListFilter) ([]Rule, error)
	// Update replaces the writable members (a stale version is a
	// *resource.VersionConflictError).
	Update(ctx context.Context, actor audit.Actor, id string, expected int64, f Fields) (Rule, error)
	SetArchived(ctx context.Context, actor audit.Actor, id string, expected int64, archived bool) (Rule, error)
	Delete(ctx context.Context, actor audit.Actor, id string, expected int64) error
	// Active compiles the rules the engine evaluates, lowest priority number
	// first. skipped names the active rules that no longer compile (stored
	// under an older policy); the engine then treats its view of the rules as
	// incomplete and drops nothing on their behalf.
	Active(ctx context.Context) (compiled []Compiled, skipped []Ref, err error)
	// RecordRuns keeps each rule's outcome of a matching run, replacing its
	// earlier one, in one transaction. A record for a rule that no longer
	// exists is ignored. It is not audited: it changes no rule.
	RecordRuns(ctx context.Context, runs []RunRecord) error
}
