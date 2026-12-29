package jobs

import (
	"context"
	"errors"
	"regexp"
)

// outcomeError carries how a run ended and its error code out of the work.
type outcomeError struct {
	state State
	code  string
	err   error
}

func (e *outcomeError) Error() string {
	if e.err == nil {
		return "job: " + e.code
	}
	return e.err.Error()
}

func (e *outcomeError) Unwrap() error { return e.err }

// Fail marks err as a failed run with the code.
func Fail(code string, err error) error { return &outcomeError{StateFailed, code, err} }

// Partial marks a run that did some of its work; err may be nil.
func Partial(code string, err error) error { return &outcomeError{StatePartial, code, err} }

var codePattern = regexp.MustCompile(`^[a-z][a-z0-9_]{0,63}$`)

// outcome turns what the work returned into a state and an error code. An
// error's own text never becomes the code: it may hold bank text.
func outcome(err error) (State, string) {
	var oe *outcomeError
	switch {
	case err == nil:
		return StateSucceeded, ""
	case errors.As(err, &oe):
		if !codePattern.MatchString(oe.code) {
			return oe.state, "failed"
		}
		return oe.state, oe.code
	case errors.Is(err, context.Canceled):
		return StateStopped, "cancelled"
	case errors.Is(err, context.DeadlineExceeded):
		return StateFailed, "timeout"
	default:
		return StateFailed, "failed"
	}
}
