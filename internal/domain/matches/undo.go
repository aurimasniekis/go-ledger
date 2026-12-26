package matches

import (
	"errors"
	"fmt"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/payments"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
)

// UndoKind names the undo the store would accept for a match right now
// (decision D-REJECT-UNDO, ADR-0045 second amendment).
type UndoKind string

// Undo kinds.
const (
	// UndoNone: no undo is open to the caller.
	UndoNone UndoKind = "none"
	// UndoUnconfirm: [Store.Unconfirm] takes the confirmation back.
	UndoUnconfirm UndoKind = "unconfirm"
	// UndoUnreject: [Store.Unreject] takes the rejection back.
	UndoUnreject UndoKind = "unreject"
	// UndoUnrejectGroup: the match was rejected together with others;
	// [Store.UnrejectGroup] with exactly Undo.Matches takes them all back.
	UndoUnrejectGroup UndoKind = "unreject_group"
)

// UndoKinds lists the undo kinds.
func UndoKinds() []UndoKind {
	return []UndoKind{UndoNone, UndoUnconfirm, UndoUnreject, UndoUnrejectGroup}
}

// Ref names a match and the version a change of it is based on.
type Ref struct {
	ID      string
	Version int64
}

// Undo is the undo open on a match. The store computes it with the same check
// its undo actions run, so the two cannot disagree on the same data.
type Undo struct {
	Kind UndoKind
	// UserID is the only person it is open to: the one who made the decision
	// (their tokens act as them).
	UserID string
	// Matches are the matches rejected together, this one included, by ID;
	// set for UndoUnrejectGroup only.
	Matches []Ref
}

// UndoFor is the undo of m the store would accept from the actor: UndoNone
// for automation and for anyone but the person who decided. The caller's
// grants are the API's to check.
func (m Match) UndoFor(a audit.Actor) Undo {
	if m.Undo == nil || (a.Kind != audit.ActorUser && a.Kind != audit.ActorToken) || a.UserID == "" || a.UserID != m.Undo.UserID {
		return Undo{Kind: UndoNone}
	}
	return *m.Undo
}

// MinGroup and MaxGroup bound how many matches one group decision names.
const (
	MinGroup = 2
	MaxGroup = 20
)

// ValidateGroup checks the matches of a group decision on their own (not
// against stored data): [MinGroup] to [MaxGroup], each once, each with an
// identifier and a version.
func ValidateGroup(refs []Ref) []commitments.FieldError {
	if len(refs) < MinGroup || len(refs) > MaxGroup {
		return []commitments.FieldError{{Field: "matches", Message: fmt.Sprintf("matches lists %d to %d matches", MinGroup, MaxGroup)}}
	}
	var errs []commitments.FieldError
	seen := make(map[string]bool, len(refs))
	for i, r := range refs {
		switch {
		case !resource.ValidID(r.ID):
			errs = append(errs, commitments.FieldError{Field: fmt.Sprintf("matches[%d].id", i), Message: "id must be a payment match identifier"})
		case seen[r.ID]:
			errs = append(errs, commitments.FieldError{Field: fmt.Sprintf("matches[%d].id", i), Message: "matches lists a match twice"})
		}
		if r.Version < 1 {
			errs = append(errs, commitments.FieldError{Field: fmt.Sprintf("matches[%d].version", i), Message: "version must be a positive integer"})
		}
		seen[r.ID] = true
	}
	return errs
}

// GroupChange is the result of a group decision: the matches afterwards, in
// the order they were named, and the occurrence's payment change (its version
// increases once for the whole group).
type GroupChange struct {
	Matches []Match
	Result  payments.Change
}

// GroupError says which match of a group decision was refused, and why.
// Nothing of the group was changed.
type GroupError struct {
	Index int // in the list the caller gave
	ID    string
	Err   error
}

func (e *GroupError) Error() string { return fmt.Sprintf("match %s: %v", e.ID, e.Err) }

// Unwrap returns the reason.
func (e *GroupError) Unwrap() error { return e.Err }

// Errors of group decisions.
var (
	// ErrGroupOccurrence refuses a group decision over several occurrences.
	ErrGroupOccurrence = errors.New("the matches of one group decision must all be of the same occurrence")
	// ErrUnrejectGroup refuses to un-reject one match of several rejected
	// together: they were one decision and are taken back together.
	ErrUnrejectGroup = errors.New("this suggestion was rejected together with others; un-reject them all together")
	// ErrGroupIncomplete refuses to un-reject a group unless exactly the
	// matches that were rejected together are named.
	ErrGroupIncomplete = errors.New("these are not exactly the matches that were rejected together; name all of them and no others")
)
