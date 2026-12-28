// Package sorter runs what sorts transactions (ADR-0122, ADR-0123): the rules
// and the assistant, in the background after a bank refresh or because a
// person asked. An import never waits for it.
package sorter

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"sync"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/assistant"
	"github.com/aurimasniekis/go-ledger/internal/config"
	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/jobs"
	"github.com/aurimasniekis/go-ledger/internal/domain/sorting"
	sortingstore "github.com/aurimasniekis/go-ledger/internal/store/sorting"
)

// Settings are what the person or the deployment chose.
type Settings struct {
	Assistant config.Assistant
	// KeyUnreadable means the stored API key does not open.
	KeyUnreadable bool
	Learning      string
}

// Program finds the program to run ([assistant.Program]).
type Program interface {
	Acquire(ctx context.Context, path string) (program string, release func(), err error)
	Installed() string
	Retry()
}

// ReadFunc is [assistant.Read].
type ReadFunc func(ctx context.Context, book assistant.Book, o assistant.Options, l assistant.Limits, most int, now func() time.Time) (assistant.Result, error)

// Options configures a [Service].
type Options struct {
	Store   *sortingstore.Store
	Program Program
	Jobs    jobs.Runner
	// Settings returns the settings in force.
	Settings func() Settings
	// Suggest and Propose take what the assistant found out about
	// commitments; nil switches it off.
	Suggest func(ctx context.Context, transactionID, occurrenceID string) error
	Propose func(ctx context.Context, p assistant.Proposal) error
	Log     *slog.Logger
	Now     func() time.Time
	// Read replaces the assistant in tests.
	Read ReadFunc
}

// Service runs the rules and the assistant. Its work ends with the context it
// was made with; [Service.Wait] waits for that.
type Service struct {
	o    Options
	base context.Context
	wg   sync.WaitGroup

	mu sync.Mutex
	// active are the runs of this process, one of a kind.
	active map[sorting.RunKind]*activeRun
	// passing and again make passes follow each other, with one more when
	// something came in during the last.
	passing, again bool
	halt           halt
	fetching       bool
}

type activeRun struct {
	id     string
	cancel context.CancelCauseFunc
}

// halt is why the assistant does not go on by itself.
type halt struct {
	code  assistant.Code
	until time.Time
}

// errStopped is the cause of a run whose end is written down already.
var errStopped = errors.New("sorter: the run was stopped")

// New returns a Service whose background work ends with base.
func New(base context.Context, o Options) *Service {
	if o.Log == nil {
		o.Log = slog.New(slog.DiscardHandler)
	}
	if o.Now == nil {
		o.Now = time.Now
	}
	if o.Jobs == nil {
		o.Jobs = jobs.NewDirect(o.Log)
	}
	if o.Read == nil {
		o.Read = assistant.Read
	}
	return &Service{o: o, base: base, active: map[sorting.RunKind]*activeRun{}}
}

// Wait waits for the background work, after base has ended.
func (s *Service) Wait() { s.wg.Wait() }

// Recover closes what a Ledger that ended in the middle left open.
func (s *Service) Recover(ctx context.Context) error { return s.o.Store.Recover(ctx) }

func (s *Service) spawn(f func(ctx context.Context)) {
	if s.base.Err() != nil {
		return
	}
	s.wg.Go(func() {
		defer func() {
			if p := recover(); p != nil {
				s.o.Log.Error("sorting transactions panicked; ignored")
			}
		}()
		f(s.base)
	})
}

// Sort lets the rules and then the assistant handle what is new, in the
// background. It is called after everything that can bring something new.
func (s *Service) Sort() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.passing {
		s.again = true
		return
	}
	s.passing = true
	s.spawn(func(ctx context.Context) {
		for {
			s.pass(ctx)
			s.mu.Lock()
			if !s.again || ctx.Err() != nil {
				s.passing, s.again = false, false
				s.mu.Unlock()
				return
			}
			s.again = false
			s.mu.Unlock()
		}
	})
}

func (s *Service) pass(ctx context.Context) {
	if err := s.sortNew(ctx); err != nil && ctx.Err() == nil && !busy(err) {
		s.o.Log.Warn("sorting new transactions with the rules failed", "error", err.Error())
	}
	set := s.o.Settings().Assistant
	if ctx.Err() != nil || s.reason(ctx) != ReasonReady {
		return
	}
	if err := s.fetch(ctx, set); err != nil {
		return // the state says so
	}
	if set.Schedule != "after_refresh" {
		return
	}
	if err := s.readNew(ctx); err != nil && ctx.Err() == nil && !busy(err) {
		s.o.Log.Warn("reading new transactions with the assistant failed", "error", err.Error())
	}
}

func busy(err error) bool {
	return errors.Is(err, sorting.ErrRunning) || errors.Is(err, jobs.ErrRunning)
}

// sortNew applies the rules to new payments. Without a change nothing is
// stored.
func (s *Service) sortNew(ctx context.Context) error {
	return s.o.Jobs.Run(ctx, jobs.SortingRules, "", jobs.TriggerRefresh, audit.System, func(ctx context.Context, jr *jobs.Run) error {
		scope := sorting.Scope{New: true}
		ids, err := s.o.Store.Plan(ctx, scope)
		if err != nil {
			return err
		}
		if len(ids) == 0 {
			jr.Idle()
			return nil
		}
		run, ctx, err := s.begin(ctx, audit.System, sorting.RunRules, sorting.TriggerRefresh, len(ids))
		if err != nil {
			return err
		}
		return s.applyRules(ctx, jr, run, scope, ids)
	})
}

// begin starts a run and returns the context that stopping it cancels.
func (s *Service) begin(ctx context.Context, actor audit.Actor, kind sorting.RunKind, trigger sorting.Trigger, planned int) (sorting.Run, context.Context, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.active[kind] != nil {
		return sorting.Run{}, nil, sorting.ErrRunning
	}
	run, err := s.o.Store.StartRun(ctx, actor, kind, trigger, planned)
	if err != nil {
		return run, nil, err
	}
	runCtx, cancel := context.WithCancelCause(s.base)
	s.active[kind] = &activeRun{id: run.ID, cancel: cancel}
	return run, runCtx, nil
}

// endTimeout bounds writing down how a run ended.
const endTimeout = 10 * time.Second

// end writes down how a run ended, unless whoever stopped it did.
func (s *Service) end(ctx context.Context, run sorting.Run, state sorting.RunState, reason string) {
	stopped := errors.Is(context.Cause(ctx), errStopped)
	if !stopped {
		if ctx.Err() != nil {
			state, reason = sorting.RunInterrupted, ""
		}
		endCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), endTimeout)
		defer cancel()
		if _, err := s.o.Store.EndRun(endCtx, run.StartedBy, run.ID, state, reason); err != nil && !errors.Is(err, sorting.ErrNotRunning) {
			s.o.Log.Warn("the end of a sorting run was not stored", "run", run.ID, "error", err.Error())
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if a := s.active[run.Kind]; a != nil && a.id == run.ID {
		a.cancel(nil)
		delete(s.active, run.Kind)
	}
}

func (s *Service) applyRules(ctx context.Context, jr *jobs.Run, run sorting.Run, scope sorting.Scope, ids []string) error {
	err := s.o.Store.ApplyRules(ctx, run, scope, ids)
	if err != nil {
		s.end(ctx, run, sorting.RunFailed, "error")
		if ctx.Err() != nil || errors.Is(err, sorting.ErrNotRunning) {
			return nil
		}
		return err
	}
	s.end(ctx, run, sorting.RunFinished, "")
	jr.Count("transactions", len(ids))
	jr.Log().Info("rules sorted transactions", "run", run.ID, "transactions", len(ids))
	return nil
}

// Start starts a run a person asked for. confirmed is the count they saw: the
// run never handles more.
func (s *Service) Start(ctx context.Context, actor audit.Actor, kind sorting.RunKind, scope sorting.Scope, confirmed int) (sorting.Run, error) {
	scope.New = false
	if kind == sorting.RunAssistant {
		return s.startAssistant(ctx, actor, scope, confirmed)
	}
	ids, err := s.o.Store.Plan(ctx, scope)
	if err != nil {
		return sorting.Run{}, err
	}
	if ids = ids[:min(len(ids), confirmed)]; len(ids) == 0 {
		return sorting.Run{}, ErrNothing
	}
	run, runCtx, err := s.begin(ctx, actor, kind, sorting.TriggerPerson, len(ids))
	if err != nil {
		return run, err
	}
	s.background(jobs.SortingRules, actor, runCtx, run, func(ctx context.Context, jr *jobs.Run) error {
		return s.applyRules(ctx, jr, run, scope, ids)
	})
	return run, nil
}

// background does a person's run as a job. New payments that came in while it
// went on are handled afterwards.
func (s *Service) background(job jobs.Name, actor audit.Actor, runCtx context.Context, run sorting.Run, do func(context.Context, *jobs.Run) error) {
	s.spawn(func(context.Context) {
		err := s.o.Jobs.Run(runCtx, job, "", jobs.TriggerPerson, actor, do)
		if err != nil {
			s.end(runCtx, run, sorting.RunFailed, "error")
			if runCtx.Err() == nil {
				s.o.Log.Warn("a sorting run failed", "run", run.ID, "error", err.Error())
			}
		}
		s.Sort()
	})
}

// ErrNothing means that a run would have nothing to do.
var ErrNothing = errors.New("there is nothing to sort")

// Preview counts what a run would handle.
type Preview struct {
	Transactions int
	// Today is how many of them the assistant's daily limit leaves for today.
	Today int
}

// Count returns what [Service.Start] would handle now.
func (s *Service) Count(ctx context.Context, kind sorting.RunKind, scope sorting.Scope) (Preview, error) {
	if kind == sorting.RunRules {
		scope.New = false
		ids, err := s.o.Store.Plan(ctx, scope)
		return Preview{Transactions: len(ids), Today: len(ids)}, err
	}
	set := s.o.Settings().Assistant
	w, err := s.o.Store.Waiting(ctx, nil, scope.From, set.SkipTransfers)
	if err != nil {
		return Preview{}, err
	}
	u, err := s.o.Store.Usage(ctx)
	n := w.New + w.Old
	return Preview{Transactions: n, Today: min(n, max(0, set.Limits.Daily-u.Today))}, err
}

// Stop stops a run at once: nothing it does is saved from here on.
func (s *Service) Stop(ctx context.Context, actor audit.Actor, id string) (sorting.Run, error) {
	run, err := s.o.Store.EndRun(ctx, actor, id, sorting.RunStopped, sorting.ReasonPerson)
	if err != nil {
		return run, err
	}
	s.cancel(run.Kind, id)
	return run, nil
}

func (s *Service) cancel(kind sorting.RunKind, id string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if a := s.active[kind]; a != nil && (id == "" || a.id == id) {
		a.cancel(errStopped)
	}
}

// stopAssistant stops the assistant's run for a reason that is not the run's own.
func (s *Service) stopAssistant(ctx context.Context, actor audit.Actor, reason string) error {
	s.mu.Lock()
	a := s.active[sorting.RunAssistant]
	s.mu.Unlock()
	if a == nil {
		return nil
	}
	_, err := s.o.Store.EndRun(ctx, actor, a.id, sorting.RunStopped, reason)
	s.cancel(sorting.RunAssistant, a.id)
	if errors.Is(err, sorting.ErrNotRunning) {
		return nil
	}
	return err
}

// Remembered is what Ledger made of a person's choice.
type Remembered struct {
	// Rule was made just now.
	Rule *sorting.Rule
	// Lesson are the rules it offers instead.
	Lesson *sorting.Lesson
}

// Remember learns from a category that a person has just set. It returns nil
// when there is nothing to say.
func (s *Service) Remember(ctx context.Context, actor audit.Actor, transactionID string) (*Remembered, error) {
	mode := s.o.Settings().Learning
	if mode == "off" {
		return nil, nil
	}
	l, err := s.o.Store.Learn(ctx, transactionID)
	if err != nil {
		return nil, err
	}
	switch {
	case l.Make != nil && mode == "automatic":
		rs, err := s.o.Store.SaveRules(ctx, actor, []sorting.Fields{*l.Make}, sorting.MadeByLearned, l.Replaces)
		var conflict *sorting.ConflictError
		if errors.As(err, &conflict) {
			return nil, nil // another rule of the person decides there
		}
		if err != nil {
			return nil, fmt.Errorf("sorter: making a rule of a choice: %w", err)
		}
		return &Remembered{Rule: &rs[0]}, nil
	case l.Make != nil:
		l.Propose, l.Make = []sorting.Fields{*l.Make}, nil
		return &Remembered{Lesson: &l}, nil
	case len(l.Propose) > 0:
		return &Remembered{Lesson: &l}, nil
	}
	return nil, nil
}
