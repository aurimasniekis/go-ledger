package jobs

import (
	"context"
	"errors"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	domjobs "github.com/aurimasniekis/go-ledger/internal/domain/jobs"
)

// State is how a run stands.
type State string

// States.
const (
	StateRunning     State = "running"
	StateSucceeded   State = "succeeded"
	StatePartial     State = "partial"
	StateFailed      State = "failed"
	StateStopped     State = "stopped"     // cancelled, for example by a shutdown
	StateInterrupted State = "interrupted" // left open by a process that ended
)

// Valid reports whether s is a state.
func (s State) Valid() bool {
	switch s {
	case StateRunning, StateSucceeded, StatePartial, StateFailed, StateStopped, StateInterrupted:
		return true
	}
	return false
}

// Record is a stored run.
type Record struct {
	ID      string
	Job     domjobs.Name
	Subject string // empty for a job that runs as a whole
	Trigger domjobs.Trigger
	State   State
	Counts  map[string]int
	// ErrorCode is a code, never a message.
	ErrorCode string
	By        audit.Actor
	StartedAt time.Time
	EndedAt   *time.Time
}

// Line is one stored log line of a run.
type Line struct {
	Seq     int
	Level   string
	Message string
	Attrs   map[string]any
	At      time.Time
}

// Filter selects runs, newest first.
type Filter struct {
	Job     domjobs.Name
	Subject string // empty: every subject
	Before  string // the id of the last run of the page before
	Limit   int
}

// ErrNotFound means there is no such run.
var ErrNotFound = errors.New("job run not found")

// Store keeps the history (internal/store/jobs).
type Store interface {
	Start(ctx context.Context, r Record) error
	// Finish stores how a run ended and its log lines.
	Finish(ctx context.Context, r Record, lines []Line) error
	Delete(ctx context.Context, id string) error
	// Interrupt closes every run still open.
	Interrupt(ctx context.Context, at time.Time) (int, error)
	Get(ctx context.Context, id string) (Record, error)
	List(ctx context.Context, f Filter) ([]Record, error)
	// Lines lists the lines of a run after the line numbered after.
	Lines(ctx context.Context, id string, after, limit int) ([]Line, error)
	// Subjects lists the subjects a job has runs for.
	Subjects(ctx context.Context, job domjobs.Name) ([]string, error)
	// Prune deletes ended runs that started before the cut-off, but always
	// keeps the newest keep runs of each job and subject.
	Prune(ctx context.Context, before time.Time, keep int) (int, error)
}
