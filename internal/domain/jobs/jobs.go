// Package jobs names Ledger's background work and the one way it is run
// (ADR-0125): a [Runner] does one run of a job, and may keep its history. The
// work itself stays where it is; it only gets a [Run] to log and count with.
package jobs

import (
	"context"
	"errors"
	"log/slog"
	"maps"
	"sync"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
)

// Name is a job. It is stored, so a name never changes.
type Name string

// Jobs.
const (
	BankRefresh      Name = "bank_refresh"
	Assistant        Name = "assistant"
	SortingRules     Name = "sorting_rules"
	PaymentMatching  Name = "payment_matching"
	MerchantLookup   Name = "merchant_lookup"
	Logos            Name = "logos"
	ExchangeRates    Name = "exchange_rates"
	Alerts           Name = "alerts"
	AssistantProgram Name = "assistant_program"
	EventPublishing  Name = "event_publishing"
	CleanUp          Name = "clean_up"
)

// Trigger is why a run started.
type Trigger string

// Triggers.
const (
	TriggerSchedule Trigger = "schedule"
	TriggerRefresh  Trigger = "refresh" // a bank refresh stored something
	TriggerStartup  Trigger = "startup"
	TriggerPerson   Trigger = "person"
)

// ErrRunning means the job already runs for the subject.
var ErrRunning = errors.New("the job is already running")

// Runner runs jobs.
type Runner interface {
	// Run does one run of a job and returns what do returns. subject is what
	// the run is about when a job runs once per thing, such as the id of a bank
	// connection; empty for a job that runs as a whole. It returns ErrRunning,
	// without calling do, while the job runs for the same subject.
	Run(ctx context.Context, job Name, subject string, t Trigger, by audit.Actor, do func(context.Context, *Run) error) error
}

// Run is one run of a job, as the work sees it. It is safe for concurrent use.
type Run struct {
	log *slog.Logger

	mu     sync.Mutex
	counts map[string]int
	idle   bool
}

// NewRun returns a run that logs to log. A Runner makes it.
func NewRun(log *slog.Logger) *Run {
	if log == nil {
		log = slog.New(slog.DiscardHandler)
	}
	return &Run{log: log, counts: map[string]int{}}
}

// Log is the logger of the run. What it gets may be stored and shown: no bank
// text, amount or secret.
func (r *Run) Log() *slog.Logger { return r.log }

// Count adds n to the run's count called name.
func (r *Run) Count(name string, n int) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.counts[name] += n
}

// Idle says that there was nothing to do: the run is not kept.
func (r *Run) Idle() {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.idle = true
}

// Counts returns a copy of the counts.
func (r *Run) Counts() map[string]int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return maps.Clone(r.counts)
}

// WasIdle reports whether [Run.Idle] was called.
func (r *Run) WasIdle() bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.idle
}

// Direct is a Runner without a history: the work logs to the log and nothing
// is stored.
type Direct struct {
	log *slog.Logger

	mu      sync.Mutex
	running map[key]bool
}

type key struct {
	job     Name
	subject string
}

var _ Runner = (*Direct)(nil)

// NewDirect returns a Direct that logs to log.
func NewDirect(log *slog.Logger) *Direct { return &Direct{log: log, running: map[key]bool{}} }

// Run implements [Runner].
func (d *Direct) Run(ctx context.Context, job Name, subject string, _ Trigger, _ audit.Actor, do func(context.Context, *Run) error) error {
	k := key{job, subject}
	d.mu.Lock()
	if d.running[k] {
		d.mu.Unlock()
		return ErrRunning
	}
	d.running[k] = true
	d.mu.Unlock()
	defer func() {
		d.mu.Lock()
		defer d.mu.Unlock()
		delete(d.running, k)
	}()
	return do(ctx, NewRun(d.log))
}
