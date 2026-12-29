package jobs

import (
	"context"
	"errors"
	"log/slog"
	"sync"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	domjobs "github.com/aurimasniekis/go-ledger/internal/domain/jobs"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
)

// Errors of starting a job by hand.
var (
	ErrUnknownJob   = errors.New("no such job")
	ErrNotStartable = errors.New("this job is not started by hand")
	ErrUnavailable  = errors.New("this job cannot run now")
	ErrNeedsCount   = errors.New("this job needs the number of items to run")
)

// Control is what the wiring knows about a job.
type Control struct {
	// Start does the work a person asked for. It runs in the background and
	// reaches [Runner.Run] itself, with [domjobs.TriggerPerson]. nil when the
	// job cannot be started in this installation.
	Start func(ctx context.Context, by audit.Actor, subject string, count int)
	// Check says why the job cannot be started now, such as a cool-down.
	Check func(ctx context.Context, subject string) error
	// Next is when the job runs next by itself, when that is known.
	Next func() (time.Time, bool)
	// On says whether the job is switched on, for one that can be switched off:
	// off, it does not run by itself. nil for every other job.
	On func() bool
	// NeedsOn says that nobody can start the job either while it is off.
	NeedsOn bool
}

// Status is a job as it stands.
type Status struct {
	Definition
	Running bool
	// LastLooked is when the job last checked whether there was work, when it
	// found none and no run was kept.
	LastLooked time.Time
	NextRun    time.Time
	// CanStart is false when a person cannot start the job here.
	CanStart bool
	// On is nil for a job that cannot be switched off.
	On      *bool
	LastRun *Record
}

type runKey struct {
	job     domjobs.Name
	subject string
}

// Runner runs jobs and keeps their history. A failure to store the history
// never stops the work.
type Runner struct {
	store Store
	log   *slog.Logger
	now   func() time.Time

	mu       sync.Mutex
	running  map[runKey]bool
	starting map[runKey]bool
	looked   map[domjobs.Name]time.Time
	controls map[domjobs.Name]Control
	closed   bool
	started  sync.WaitGroup
	base     context.Context
}

var _ domjobs.Runner = (*Runner)(nil)

// New returns a Runner. base bounds the runs a person starts; now defaults to
// time.Now.
func New(base context.Context, store Store, log *slog.Logger, now func() time.Time) *Runner {
	if now == nil {
		now = time.Now
	}
	if log == nil {
		log = slog.New(slog.DiscardHandler)
	}
	return &Runner{base: base, store: store, log: log, now: now, running: map[runKey]bool{}, starting: map[runKey]bool{},
		looked: map[domjobs.Name]time.Time{}, controls: map[domjobs.Name]Control{}}
}

// Recover marks the runs a previous process left open as interrupted.
func (r *Runner) Recover(ctx context.Context) {
	n, err := r.store.Interrupt(ctx, r.now().UTC())
	switch {
	case err != nil:
		r.log.Warn("the job history could not be read at start", "error", err.Error())
	case n > 0:
		r.log.Warn("job runs were interrupted by the last shutdown", "count", n)
	}
}

// Register says how a job is started and when it runs next.
func (r *Runner) Register(job domjobs.Name, c Control) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.controls[job] = c
}

// Run implements [domjobs.Runner].
func (r *Runner) Run(ctx context.Context, job domjobs.Name, subject string, t domjobs.Trigger, by audit.Actor, do func(context.Context, *domjobs.Run) error) (err error) {
	k := runKey{job, subject}
	r.mu.Lock()
	if r.running[k] {
		r.mu.Unlock()
		return domjobs.ErrRunning
	}
	r.running[k] = true
	delete(r.starting, k)
	r.mu.Unlock()
	defer func() {
		r.mu.Lock()
		defer r.mu.Unlock()
		delete(r.running, k)
	}()

	if by.Kind == "" {
		by = audit.System
	}
	rec := Record{ID: resource.NewID(), Job: job, Subject: subject, Trigger: t, State: StateRunning, Counts: map[string]int{}, By: by, StartedAt: r.now().UTC()}
	stored := true
	if serr := r.store.Start(ctx, rec); serr != nil {
		stored = false
		r.log.Warn("a job run could not be stored; the job runs anyway", "job", string(job), "error", serr.Error())
	}
	buf := &lines{now: r.now}
	log := slog.New(captureHandler{next: r.log.Handler(), lines: buf}).With("job", string(job), "job_id", rec.ID)
	run := domjobs.NewRun(log)
	panicked := true
	defer func() {
		end := r.now().UTC()
		rec.EndedAt, rec.Counts = &end, run.Counts()
		rec.State, rec.ErrorCode = outcome(err)
		if panicked {
			rec.State, rec.ErrorCode = StateFailed, "panic"
		}
		if run.WasIdle() && err == nil && !panicked {
			r.mu.Lock()
			r.looked[job] = end
			r.mu.Unlock()
		}
		if !stored {
			return
		}
		// The end is stored even when the run was cancelled.
		fctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer cancel()
		var serr error
		if run.WasIdle() && err == nil && !panicked && !r.endsTrouble(fctx, rec) {
			serr = r.store.Delete(fctx, rec.ID)
		} else {
			serr = r.store.Finish(fctx, rec, buf.take())
		}
		if serr != nil {
			r.log.Warn("the end of a job run could not be stored", "job", string(job), "error", serr.Error())
		}
	}()
	err = do(ctx, run)
	panicked = false
	return err
}

// Running reports whether the job runs for the subject; with no subject,
// whether it runs for any.
func (r *Runner) Running(job domjobs.Name, subject string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.busyLocked(job, subject)
}

func (r *Runner) busyLocked(job domjobs.Name, subject string) bool {
	for _, m := range []map[runKey]bool{r.running, r.starting} {
		for k := range m {
			if k.job == job && (subject == "" || k.subject == subject || k.subject == "") {
				return true
			}
		}
	}
	return false
}

// Start starts a job a person asked for and returns at once. count is the
// number of items the person accepted, 0 when none was given.
func (r *Runner) Start(ctx context.Context, job domjobs.Name, subject string, count int, by audit.Actor) error {
	d, ok := Lookup(job)
	if !ok {
		return ErrUnknownJob
	}
	if !d.Startable {
		return ErrNotStartable
	}
	r.mu.Lock()
	c := r.controls[job]
	busy := r.busyLocked(job, subject)
	r.mu.Unlock()
	switch {
	case c.Start == nil, c.NeedsOn && !c.On():
		return ErrUnavailable
	case busy:
		return domjobs.ErrRunning
	case d.NeedsCount && count <= 0:
		return ErrNeedsCount
	}
	if c.Check != nil {
		if err := c.Check(ctx, subject); err != nil {
			return err
		}
	}
	k := runKey{job, subject}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.closed || r.busyLocked(job, subject) {
		return domjobs.ErrRunning
	}
	r.starting[k] = true
	r.started.Add(1)
	go func() {
		defer r.started.Done()
		defer func() {
			r.mu.Lock()
			defer r.mu.Unlock()
			delete(r.starting, k)
		}()
		c.Start(r.base, by, subject, count)
	}()
	return nil
}

// Wait stops new starts and waits for the runs a person started. The caller
// cancels base first.
func (r *Runner) Wait() {
	r.mu.Lock()
	r.closed = true
	r.mu.Unlock()
	r.started.Wait()
}

// Status returns one job as it stands.
func (r *Runner) Status(ctx context.Context, job domjobs.Name) (Status, error) {
	d, ok := Lookup(job)
	if !ok {
		return Status{}, ErrUnknownJob
	}
	r.mu.Lock()
	c := r.controls[job]
	s := Status{Definition: d, LastLooked: r.looked[job], CanStart: d.Startable && c.Start != nil}
	for k := range r.running {
		s.Running = s.Running || k.job == job
	}
	r.mu.Unlock()
	if c.On != nil {
		on := c.On()
		s.On = &on
		s.CanStart = s.CanStart && (on || !c.NeedsOn)
	}
	if c.Next != nil && (s.On == nil || *s.On) {
		if at, ok := c.Next(); ok {
			s.NextRun = at
		}
	}
	last, err := r.store.List(ctx, Filter{Job: job, Limit: 1})
	if err != nil {
		return Status{}, err
	}
	if len(last) > 0 {
		s.LastRun = &last[0]
	}
	return s, nil
}

// Get returns a stored run.
func (r *Runner) Get(ctx context.Context, id string) (Record, error) { return r.store.Get(ctx, id) }

// List returns stored runs, newest first.
func (r *Runner) List(ctx context.Context, f Filter) ([]Record, error) { return r.store.List(ctx, f) }

// Lines returns the log lines of a run after the line numbered after.
func (r *Runner) Lines(ctx context.Context, id string, after, limit int) ([]Line, error) {
	if _, err := r.store.Get(ctx, id); err != nil {
		return nil, err
	}
	return r.store.Lines(ctx, id, after, limit)
}

// endsTrouble reports whether the run before rec of the same job and subject
// failed. A run that found nothing to do is then kept: it is the success that
// ends the failures, and without it they would count as still going on.
func (r *Runner) endsTrouble(ctx context.Context, rec Record) bool {
	runs, err := r.store.List(ctx, Filter{Job: rec.Job, Subject: rec.Subject, Limit: 50})
	if err != nil {
		return true
	}
	for _, p := range runs {
		if p.Subject == rec.Subject && p.ID != rec.ID {
			return p.State == StateFailed || p.State == StateInterrupted
		}
	}
	return false
}
