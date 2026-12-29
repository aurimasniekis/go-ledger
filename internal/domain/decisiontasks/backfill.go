package decisiontasks

import (
	"context"
	"errors"
	"log/slog"
	"maps"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/decisions"
	"github.com/aurimasniekis/go-ledger/internal/domain/organisation"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
)

// This file asks the categorisation and label tasks about transactions already
// stored, when a person asks for it (ADR-0120). It sends what the pass after a
// refresh sends, through the same [Service], consent check, monthly cap and
// auto-apply setting, under the same lock.

// BackfillTasks are the tasks a person can run over stored transactions, in
// the order they are asked.
var BackfillTasks = []decisions.TaskName{decisions.TaskCategorisation, decisions.TaskLabelSuggestion}

// MaxConsecutiveFailures stops a task of a run after this many questions in a
// row got no usable answer from the provider.
const MaxConsecutiveFailures = 3

// Setup is the decision settings in force and the service built from them.
// Runner is nil when no enabled task can run.
type Setup struct {
	Config decisions.Config
	Runner Runner
	// Paused means that the assistant sorts the transactions, so a run asks
	// nothing (ADR-0122).
	Paused bool
}

// BackfillOrganisation is [Organisation] with the bulk read a preview needs
// (internal/store/organisation implements it).
type BackfillOrganisation interface {
	Organisation
	AssignmentIDs(ctx context.Context, t organisation.ObjectType, ids []string) (map[string]organisation.Assignments, error)
}

// StoredTransactions reads the transactions a run considers
// (internal/store/bankfacts implements it).
type StoredTransactions interface {
	// TransactionsFrom returns them newest first; a zero from means all.
	TransactionsFrom(ctx context.Context, from calendar.Date) ([]banking.StoredTransaction, error)
	Transaction(ctx context.Context, id banking.TransactionID) (banking.StoredTransaction, error)
}

// UsageReader reads how many requests a task has used in a period.
type UsageReader interface {
	Attempts(ctx context.Context, task decisions.TaskName, period string) (int, error)
}

// Recorder records an audit event on its own.
type Recorder interface {
	Record(ctx context.Context, e audit.Event) error
}

// BackfillDeps are what a [Backfill] works with.
type BackfillDeps struct {
	// Setup returns the settings in force; it is read per question.
	Setup        func() Setup
	Suggestions  Suggestions
	Organisation BackfillOrganisation
	Transactions StoredTransactions
	Consents     decisions.Consents
	Usage        UsageReader
	Audit        Recorder
	// Lock is held for each question; the pass after a refresh holds it too.
	Lock sync.Locker
	// Context ends a run when the server stops; Wait is done when the run's
	// goroutine has returned.
	Context context.Context
	Wait    *sync.WaitGroup
	Meter   Meter
	Log     *slog.Logger
	// Now defaults to time.Now.
	Now func() time.Time
}

// Backfill previews and runs the tasks over stored transactions. It runs one
// run at a time and keeps the latest in memory only: after a restart there is
// none, so nothing continues and nothing is claimed finished.
type Backfill struct {
	d    BackfillDeps
	mu   sync.Mutex
	last *Run
	// starting is true while a start selects its transactions.
	starting bool
	stop     bool
}

// NewBackfill returns a Backfill.
func NewBackfill(d BackfillDeps) *Backfill {
	if d.Now == nil {
		d.Now = time.Now
	}
	if d.Context == nil {
		d.Context = context.Background()
	}
	if d.Lock == nil {
		d.Lock = &sync.Mutex{}
	}
	if d.Wait == nil {
		d.Wait = &sync.WaitGroup{}
	}
	if d.Log == nil {
		d.Log = slog.New(slog.DiscardHandler)
	}
	return &Backfill{d: d}
}

// Request selects what a preview counts or a run asks: transactions placed on
// From or later (zero: all), for the named tasks.
type Request struct {
	From  calendar.Date
	Tasks []decisions.TaskName
	// Confirmed is, per task, the number of transactions the person was shown
	// and confirmed. A run never asks about more of them; a task without one
	// is held to what the start itself counts. A preview ignores it.
	Confirmed map[decisions.TaskName]int
}

// TaskState says whether a task can be run now, or why not. A run uses the
// same words for why it stopped a task.
type TaskState string

// States and stop reasons.
const (
	TaskReady        TaskState = "ready"
	TaskOff          TaskState = "task_off"
	TaskPaused       TaskState = "paused"      // the assistant sorts transactions instead
	TaskUnavailable  TaskState = "unavailable" // on, but the provider cannot be used (its key, say)
	TaskNoConsent    TaskState = "no_consent"
	TaskNoCandidates TaskState = "no_candidates" // no active category or label
	TaskTooMany      TaskState = "too_many_candidates"
	TaskMonthlyLimit TaskState = "monthly_limit"

	// Only how a run's task ended.
	TaskCompleted       TaskState = "completed"
	TaskStopped         TaskState = "stopped" // a person stopped the run
	TaskSettingsChanged TaskState = "settings_changed"
	TaskProviderFailing TaskState = "provider_failing"
	TaskInterrupted     TaskState = "interrupted" // the server stopped
	TaskError           TaskState = "error"       // Ledger itself failed
)

// RouteInfo is where a task's questions go and what each of them carries.
type RouteInfo struct {
	Provider string
	Model    string
	Fields   []decisions.Field
}

// TaskPreview is what a run would do for one task.
type TaskPreview struct {
	Task  decisions.TaskName
	State TaskState
	// Eligible counts the transactions that would be asked about were there no
	// monthly cap; WillAsk those the requests left allow, the newest first.
	Eligible, WillAsk int
	Skipped           map[Skip]int
	// Requests in the current calendar month (UTC). A retried or fallback
	// attempt is a request too.
	RequestsUsed, RequestsLimit, RequestsLeft int
	AutoApply                                 bool
	// Routes are the configured route and the fallbacks a consent covers.
	Routes []RouteInfo
}

// Preview is what a run of a [Request] would do.
type Preview struct {
	Tasks []TaskPreview
	// Transactions counts the distinct transactions some task would ask about.
	Transactions int
}

type selection struct {
	preview Preview
	// txs are the considered transactions, newest first.
	txs []banking.StoredTransaction
	// ask holds, per task, the eligible transactions.
	ask    map[decisions.TaskName]map[banking.TransactionID]bool
	config decisions.Config
}

// selectFor is the one selection behind a preview and a run. It sends nothing.
func (b *Backfill) selectFor(ctx context.Context, req Request) (selection, error) {
	setup := b.d.Setup()
	sel := selection{ask: map[decisions.TaskName]map[banking.TransactionID]bool{}, config: setup.Config}
	txs, err := b.d.Transactions.TransactionsFrom(ctx, req.From)
	if err != nil {
		return sel, err
	}
	sel.txs = txs
	ids := make([]string, 0, len(txs))
	for _, tx := range txs {
		if tx.SupersededBy == "" && tx.NoLongerReportedAt.IsZero() {
			ids = append(ids, string(tx.ID))
		}
	}
	var assigned map[string]organisation.Assignments
	for _, name := range BackfillTasks {
		if !slices.Contains(req.Tasks, name) {
			continue
		}
		p := TaskPreview{Task: name, State: TaskReady, Skipped: map[Skip]int{}, Routes: []RouteInfo{}}
		tc := setup.Config.Tasks[name]
		switch {
		case !tc.Enabled:
			p.State = TaskOff
		case setup.Paused:
			p.State = TaskPaused
		case setup.Runner == nil:
			p.State = TaskUnavailable
		}
		if !tc.Enabled || setup.Paused {
			sel.preview.Tasks = append(sel.preview.Tasks, p)
			continue
		}
		p.AutoApply = tc.AutoApply && name == decisions.TaskCategorisation
		p.RequestsLimit = tc.MonthlyRequests
		used, err := b.d.Usage.Attempts(ctx, name, b.d.Now().UTC().Format("2006-01"))
		if err != nil {
			return sel, err
		}
		p.RequestsUsed, p.RequestsLeft = used, max(0, tc.MonthlyRequests-used)
		for i, r := range append([]decisions.Route{tc.Route}, tc.Fallback...) {
			consented, granted, err := b.d.Consents.Granted(ctx, r.Provider, name)
			if err != nil {
				return sel, err
			}
			fields := decisions.SentFields(name, tc, r, i == 0)
			covered := granted && decisions.Covers(consented, fields)
			if i == 0 && !covered && p.State == TaskReady {
				p.State = TaskNoConsent
			}
			if i == 0 || covered {
				// A run has no merchant lookup, so the name is never sent,
				// whatever the allowlist says.
				shown := slices.DeleteFunc(slices.Clone(fields), func(f decisions.Field) bool { return f == decisions.FieldMerchantName })
				p.Routes = append(p.Routes, RouteInfo{Provider: r.Provider, Model: r.Model, Fields: shown})
			}
		}
		if assigned == nil {
			if assigned, err = b.d.Organisation.AssignmentIDs(ctx, organisation.ObjectTransaction, ids); err != nil {
				return sel, err
			}
		}
		all, err := definitions(ctx, b.d.Organisation, kindOfTask(name))
		if err != nil {
			return sel, err
		}
		history, err := b.d.Suggestions.QuestionHistory(ctx, name, string(organisation.ObjectTransaction), ids)
		if err != nil {
			return sel, err
		}
		ask := map[banking.TransactionID]bool{}
		for _, tx := range txs {
			var skip Skip
			switch {
			case tx.SupersededBy != "":
				skip = SkipSuperseded
			case !tx.NoLongerReportedAt.IsZero():
				skip = SkipWithdrawn
			default:
				_, skip = eligible(name, all, assigned[string(tx.ID)], history[string(tx.ID)])
			}
			if skip != "" {
				p.Skipped[skip]++
				continue
			}
			ask[tx.ID] = true
		}
		sel.ask[name] = ask
		p.Eligible = len(ask)
		if p.State == TaskReady {
			task, _ := decisions.LookupTask(name)
			switch {
			case len(all) == 0:
				p.State = TaskNoCandidates
			case name == decisions.TaskCategorisation && len(all) > task.MaxCandidates:
				p.State = TaskTooMany
			case p.RequestsLeft == 0:
				p.State = TaskMonthlyLimit
			}
		}
		if p.State == TaskReady {
			p.WillAsk = min(p.Eligible, p.RequestsLeft)
		}
		sel.preview.Tasks = append(sel.preview.Tasks, p)
	}
	sel.preview.Transactions = sel.distinct(func(p TaskPreview) int { return p.WillAsk })
	return sel, nil
}

// distinct counts the transactions some task asks about when each takes its
// newest count(p) eligible ones.
func (sel selection) distinct(count func(TaskPreview) int) int {
	counted := map[banking.TransactionID]bool{}
	for _, p := range sel.preview.Tasks {
		n := count(p)
		for _, tx := range sel.txs {
			if n <= 0 {
				break
			}
			if sel.ask[p.Task][tx.ID] {
				counted[tx.ID] = true
				n--
			}
		}
	}
	return len(counted)
}

// Preview says what a run would do. It sends nothing and counts no request.
func (b *Backfill) Preview(ctx context.Context, req Request) (Preview, error) {
	sel, err := b.selectFor(ctx, req)
	return sel.preview, err
}

// Run states. A run lives in memory, so none is read after a restart.
const (
	RunRunning  = "running"
	RunStopping = "stopping" // a person asked to stop; the question in hand ends first
	RunFinished = "finished"
)

// TaskRun is the progress of one task of a run.
type TaskRun struct {
	Task decisions.TaskName
	// Planned counts the transactions the run set out to ask about, and is
	// the most it sends; Total every eligible one (more when the monthly limit
	// is short); Done those dealt with so far.
	Planned, Total, Done int
	// Confirmed is the number the start was given for this task; nil when it
	// was given none. Planned is lower when fewer were left.
	Confirmed *int
	// Asked counts transactions sent to a provider; Suggested those now
	// waiting for review, Applied those categorised automatically, Failed
	// those without a usable answer.
	Asked, Suggested, Applied, Failed int
	// Skipped counts transactions nothing was sent for, by reason.
	Skipped map[Skip]int
	// Stopped is why the task ended; empty while it runs.
	Stopped TaskState
	// Refused is the latest refusal of a question of this task, nil when the
	// provider refused none.
	Refused *Refusal

	failures int
}

// Refusal is a refused question: which provider, and why.
type Refusal struct {
	Provider string
	decisions.Refused
}

// Run is one backfill run.
type Run struct {
	ID         string
	State      string
	From       calendar.Date
	StartedAt  time.Time
	FinishedAt time.Time
	Tasks      []TaskRun
}

// Errors of runs.
var (
	// ErrRunActive means a run is already going.
	ErrRunActive = errors.New("a run for suggestions is already going")
	// ErrNoRun means there is no such run (a restart forgets them).
	ErrNoRun = errors.New("there is no such run")
	// ErrShuttingDown means the server is stopping.
	ErrShuttingDown = errors.New("the server is stopping")
)

func (r Run) clone() Run {
	r.Tasks = slices.Clone(r.Tasks)
	for i := range r.Tasks {
		r.Tasks[i].Skipped = maps.Clone(r.Tasks[i].Skipped)
	}
	return r
}

// Latest returns the latest run since the server started.
func (b *Backfill) Latest() (Run, bool) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.last == nil {
		return Run{}, false
	}
	return b.last.clone(), true
}

// Stop asks the run with id to stop. Stopping a finished run changes nothing.
func (b *Backfill) Stop(id string) (Run, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.last == nil || b.last.ID != id {
		return Run{}, ErrNoRun
	}
	if b.last.State == RunRunning {
		b.stop, b.last.State = true, RunStopping
	}
	return b.last.clone(), nil
}

func (b *Backfill) claim() error {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.starting || (b.last != nil && b.last.State != RunFinished) {
		return ErrRunActive
	}
	if b.d.Context.Err() != nil {
		return ErrShuttingDown
	}
	b.starting = true
	return nil
}

// Start selects the transactions, records the start in the audit log and asks
// about them in the background, newest first. A task that cannot run is
// reported as stopped at once, with the reason.
func (b *Backfill) Start(ctx context.Context, actor audit.Actor, req Request) (Run, error) {
	if err := b.claim(); err != nil {
		return Run{}, err
	}
	started := false
	defer func() {
		if !started {
			b.mu.Lock()
			b.starting = false
			b.mu.Unlock()
		}
	}()
	sel, err := b.selectFor(ctx, req)
	if err != nil {
		return Run{}, err
	}
	run := &Run{ID: resource.NewID(), State: RunRunning, From: req.From, StartedAt: b.d.Now().UTC()}
	var names []string
	planned := map[decisions.TaskName]int{}
	for _, p := range sel.preview.Tasks {
		t := TaskRun{Task: p.Task, Total: p.Eligible, Planned: p.WillAsk, Skipped: maps.Clone(p.Skipped)}
		if n, ok := req.Confirmed[p.Task]; ok {
			t.Confirmed, t.Planned = &n, min(t.Planned, n)
		}
		if p.State != TaskReady {
			t.Stopped = p.State
		}
		planned[p.Task] = t.Planned
		run.Tasks = append(run.Tasks, t)
		names = append(names, string(p.Task))
	}
	from := "all"
	if !req.From.IsZero() {
		from = req.From.String()
	}
	if b.d.Audit != nil {
		if err := b.d.Audit.Record(ctx, audit.Event{Action: audit.DecisionSuggestionRunStarted, Actor: actor, TargetType: "suggestion_run", TargetID: run.ID, At: run.StartedAt,
			Details: map[string]string{"tasks": strings.Join(names, ","), "from": from, "transactions": strconv.Itoa(sel.distinct(func(p TaskPreview) int { return planned[p.Task] })), "via": string(actor.Channel())}}); err != nil {
			return Run{}, err
		}
	}
	b.mu.Lock()
	b.last, b.starting, b.stop = run, false, false
	out := run.clone()
	b.mu.Unlock()
	started = true
	b.d.Wait.Add(1)
	go func() {
		defer b.d.Wait.Done()
		b.run(sel)
	}()
	return out, nil
}

// update changes the current run under the lock.
func (b *Backfill) update(f func(r *Run)) {
	b.mu.Lock()
	defer b.mu.Unlock()
	f(b.last)
}

// end stops every task still running.
func (b *Backfill) end(why TaskState) {
	b.update(func(r *Run) {
		for i := range r.Tasks {
			if r.Tasks[i].Stopped == "" {
				r.Tasks[i].Stopped = why
			}
		}
		r.State, r.FinishedAt = RunFinished, b.d.Now().UTC()
	})
}

// halted says whether the whole run must end, and why.
func (b *Backfill) halted() TaskState {
	b.mu.Lock()
	defer b.mu.Unlock()
	switch {
	case b.d.Context.Err() != nil:
		return TaskInterrupted
	case b.stop:
		return TaskStopped
	}
	return ""
}

// reached ends a task that has sent everything it may: Planned is a hard
// ceiling, whatever happens to the monthly limit or the month meanwhile.
func (b *Backfill) reached(sel selection, i int) {
	var done, short bool
	b.update(func(r *Run) {
		t := r.Tasks[i]
		done, short = t.Stopped == "" && t.Asked >= t.Planned, t.Planned < t.Total
	})
	if !done {
		return
	}
	why := TaskCompleted
	if name := sel.preview.Tasks[i].Task; short {
		// Say the monthly limit when that is what left the others out.
		used, err := b.d.Usage.Attempts(b.d.Context, name, b.d.Now().UTC().Format("2006-01"))
		if err == nil && used >= b.d.Setup().Config.Tasks[name].MonthlyRequests {
			why = TaskMonthlyLimit
		}
	}
	b.update(func(r *Run) { r.Tasks[i].Stopped = why })
}

func (b *Backfill) run(sel selection) {
	for i := range sel.preview.Tasks {
		b.reached(sel, i)
	}
	for _, tx := range sel.txs {
		for i, p := range sel.preview.Tasks {
			if !sel.ask[p.Task][tx.ID] {
				continue
			}
			if why := b.halted(); why != "" {
				b.end(why)
				return
			}
			var stopped TaskState
			b.update(func(r *Run) { stopped = r.Tasks[i].Stopped })
			if stopped != "" {
				continue
			}
			if why := b.question(sel.config, i, p.Task, tx.ID); why != "" {
				b.end(why)
				return
			}
			b.reached(sel, i)
		}
	}
	why := b.halted()
	if why == "" {
		why = TaskCompleted
	}
	b.end(why)
}

// question asks one task about one transaction under the shared lock. It
// returns why the whole run must end, or "".
func (b *Backfill) question(started decisions.Config, i int, name decisions.TaskName, id banking.TransactionID) TaskState {
	b.d.Lock.Lock()
	defer b.d.Lock.Unlock()
	// The pass after a refresh may have held the lock for a while.
	if why := b.halted(); why != "" {
		return why
	}
	setup := b.d.Setup()
	stopTask := func(why TaskState) { b.update(func(r *Run) { r.Tasks[i].Stopped = why }) }
	skipped := func(why Skip) {
		b.update(func(r *Run) { r.Tasks[i].Done++; r.Tasks[i].Skipped[why]++ })
		b.count(name, QuestionSkipped)
	}
	tc := setup.Config.Tasks[name]
	switch {
	case !tc.Enabled:
		stopTask(TaskOff)
		return ""
	case setup.Paused:
		stopTask(TaskPaused)
		return ""
	case setup.Runner == nil:
		stopTask(TaskUnavailable)
		return ""
	// What the person was shown is what goes out: another provider, other
	// fields or another auto-apply setting needs a new start.
	case !sameSending(started, setup.Config, name):
		stopTask(TaskSettingsChanged)
		return ""
	}
	ctx := b.d.Context
	failed := func(err error) TaskState {
		if ctx.Err() != nil {
			return TaskInterrupted
		}
		b.d.Log.Warn("a run for suggestions failed", "task", string(name), "error", err.Error())
		b.count(name, QuestionFailed)
		return TaskError
	}
	tx, err := b.d.Transactions.Transaction(ctx, id)
	switch {
	case errors.Is(err, resource.ErrNotFound):
		skipped(SkipGone)
		return ""
	case err != nil:
		return failed(err)
	case tx.SupersededBy != "":
		skipped(SkipSuperseded)
		return ""
	case !tx.NoLongerReportedAt.IsZero():
		skipped(SkipWithdrawn)
		return ""
	}
	svc := New(setup.Runner, b.d.Suggestions, b.d.Organisation)
	ask := svc.SuggestCategory
	if name == decisions.TaskLabelSuggestion {
		ask = svc.SuggestLabels
	}
	out, err := ask(ctx, factsOf(ctx, nil, tx))
	switch {
	case errors.Is(err, resource.ErrNotFound):
		skipped(SkipGone)
		return ""
	case err != nil:
		return failed(err)
	case out.Skipped != "":
		skipped(out.Skipped)
		return ""
	}
	reason, sent := out.Result.Reason, out.Result.Attempts > 0 || out.Result.Suggestion != nil
	var stop TaskState
	switch reason {
	case decisions.ReasonBudget:
		stop = TaskMonthlyLimit
	case decisions.ReasonNoConsent:
		stop = TaskNoConsent
	case decisions.ReasonDisabled:
		stop = TaskOff
	}
	b.update(func(r *Run) {
		t := &r.Tasks[i]
		if sent {
			t.Asked++
		}
		if stop != "" {
			if sent {
				t.Failed++
				t.Done++
			}
			t.Stopped = stop
			return
		}
		t.Done++
		switch {
		case reason != "":
			t.Failed++
			if r := out.Result.Refused; r != nil {
				t.Refused = &Refusal{Provider: out.Result.Provider, Refused: *r}
			}
			if t.failures++; t.failures >= MaxConsecutiveFailures {
				t.Stopped = TaskProviderFailing
			}
			return
		case out.Applied:
			t.Applied++
		case !out.NoChoice:
			t.Suggested++
		}
		t.failures = 0
	})
	switch {
	case reason == "":
		b.count(name, QuestionAsked)
	case sent:
		b.count(name, QuestionFailed)
		b.d.Log.Warn("a run for suggestions got no suggestion", append([]any{"task", string(name)}, reasonAttrs(out.Result)...)...)
	}
	return ""
}

func (b *Backfill) count(name decisions.TaskName, outcome string) {
	if b.d.Meter != nil {
		b.d.Meter.DecisionQuestion(string(name), outcome)
	}
}

// sameSending reports whether two configurations send the same things of a
// task to the same places and apply its answers alike.
func sameSending(was, is decisions.Config, name decisions.TaskName) bool {
	a, b := was.Tasks[name], is.Tasks[name]
	return a.Route == b.Route && reflect.DeepEqual(a.Fallback, b.Fallback) && reflect.DeepEqual(a.Fields, b.Fields) &&
		a.AutoApply == b.AutoApply && a.AutoApplyMinConfidence == b.AutoApplyMinConfidence &&
		reflect.DeepEqual(was.Upstreams, is.Upstreams)
}
