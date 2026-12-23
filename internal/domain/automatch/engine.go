package automatch

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strconv"
	"sync"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/matches"
	"github.com/aurimasniekis/go-ledger/internal/domain/occurrences"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
	"github.com/aurimasniekis/go-ledger/internal/domain/rules"
)

// Store is what a run needs. internal/store/matches implements it.
type Store interface {
	// Snapshot materialises occurrences through month through, then reads
	// the eligible transactions, the open occurrences and every match.
	Snapshot(ctx context.Context, through calendar.YearMonth) (Snapshot, error)
	// Create stores a new match (here: as audit.System, origin auto_rule).
	Create(ctx context.Context, actor audit.Actor, n matches.New) (matches.Change, error)
	// ConfirmAuto confirms the engine's own suggestion as audit.System,
	// applying the automatic-confirmation guards with the commitment's
	// tolerance.
	ConfirmAuto(ctx context.Context, id string, expected int64, reason *string) (matches.Change, error)
	// Reject rejects a suggestion.
	Reject(ctx context.Context, actor audit.Actor, id string, expected int64, reason *string) (matches.Change, error)
	// TransactionMatches reads the matches of one transaction in any state
	// (the assist's re-check before it asks and before it writes).
	TransactionMatches(ctx context.Context, tx banking.TransactionID) ([]Existing, error)
}

// RuleSource supplies the active matching rules of a run (ADR-0072).
// internal/store/rules implements it. skipped names the active rules that no
// longer compile.
type RuleSource interface {
	Active(ctx context.Context) (compiled []rules.Compiled, skipped []rules.Ref, err error)
}

// RuleRunRecorder keeps each rule's outcome of a run (ADR-0106). When the
// [RuleSource] implements it too (internal/store/rules does), every run that
// loaded its rules records one outcome per active rule, failed runs included.
type RuleRunRecorder interface {
	RecordRuns(ctx context.Context, runs []rules.RunRecord) error
}

// RecordRulesTimeout bounds recording the rules' outcomes after a run. It
// runs even when the run's own context has ended, so a cancelled run is
// still recorded.
const RecordRulesTimeout = 5 * time.Second

// Recorder records an audit event on its own (a run requested through the
// API).
type Recorder interface {
	Record(ctx context.Context, e audit.Event) error
}

// Result counts what a run did.
type Result struct {
	// Candidates counts the candidate pairs evaluated, including those
	// already suggested by an earlier run.
	Candidates int `json:"candidates"`
	Confirmed  int `json:"confirmed"`
	Suggested  int `json:"suggested"`
	Dropped    int `json:"dropped"`
	// Skipped counts actions the store refused (its guards, or a person
	// changed the data since the snapshot); the next run decides again.
	Skipped int `json:"skipped"`
	// RulesIncomplete is true when the matching rules were not all evaluated
	// in this run (X2d): nothing is confirmed for the pairs they could not
	// judge, and their suggestions say rules_incomplete. It is never silent.
	RulesIncomplete bool `json:"rules_incomplete"`
	// RulesIncompleteReasons says why, as stable codes: [ReasonEvaluationBudget],
	// [ReasonTimeLimit], [ReasonCancelled], [ReasonEvaluationErrors] and
	// [ReasonRulesSkipped]. Empty (never null) when RulesIncomplete is false.
	RulesIncompleteReasons []string `json:"rules_incomplete_reasons"`
}

// The codes of Result.RulesIncompleteReasons.
const (
	// ReasonEvaluationBudget: the run reached [RuleBudget] rule evaluations.
	ReasonEvaluationBudget = "evaluation_budget"
	// ReasonTimeLimit: the run spent [RuleRunDeadline] evaluating rules.
	ReasonTimeLimit = "time_limit"
	// ReasonCancelled: the run's context ended while rules were evaluated.
	ReasonCancelled = "cancelled"
	// ReasonEvaluationErrors: a rule failed on some pair (counts as no match).
	ReasonEvaluationErrors = "evaluation_errors"
	// ReasonRulesSkipped: an active rule could not be loaded or compiled.
	ReasonRulesSkipped = "rules_skipped"
)

// LastRun is the outcome of the engine's latest finished run since the
// process started (X2d). Ran is false before the first one: the state is then
// unknown, not "complete".
//
// Failed is true when the run ended with an error (reading the data, loading
// the rules or applying the plan): At is then when it failed, and Result must
// not be read as the state of the rules (counts are only what was done before
// the failure). A later successful run clears it.
type LastRun struct {
	Ran    bool
	Failed bool
	At     time.Time
	Result Result
}

// Latest returns the latest run's outcome. The state is kept in memory: a
// restart forgets it until the next run (which follows every bank refresh).
func (e *Engine) Latest() LastRun {
	e.lastMu.Lock()
	defer e.lastMu.Unlock()
	return e.last
}

func (e *Engine) record(res Result, failed bool, at time.Time) {
	e.lastMu.Lock()
	defer e.lastMu.Unlock()
	if res.RulesIncompleteReasons == nil {
		res.RulesIncompleteReasons = []string{}
	}
	e.last = LastRun{Ran: true, Failed: failed, At: at, Result: res}
}

// ruleRun is what a run knows about its rules, for [Engine.recordRules].
type ruleRun struct {
	// loaded is true once the rules were read; nothing is recorded before.
	loaded   bool
	compiled []rules.Compiled
	skipped  []rules.Ref
	// plan is nil when the run failed before planning.
	plan *planResult
}

// recordRules records each active rule's outcome of the run (ADR-0106). A
// rule that no longer compiles failed with not_compiled. When the run failed,
// every other rule failed with run_failed and has no counts. Otherwise a rule
// is complete, or incomplete when it failed on a pair or the run stopped
// before reaching one (the run's stop reason first, then evaluation_errors,
// the order of [Result.RulesIncompleteReasons]). A recording error is logged:
// the run's own work stands.
func (e *Engine) recordRules(ctx context.Context, rr ruleRun, failed bool, at time.Time) {
	rec, ok := e.o.Rules.(RuleRunRecorder)
	if !ok || !rr.loaded {
		return
	}
	out := make([]rules.RunRecord, 0, len(rr.skipped)+len(rr.compiled))
	for _, s := range rr.skipped {
		out = append(out, rules.RunRecord{RuleID: s.ID, LastRun: rules.LastRun{At: at, RuleVersion: s.Version, Outcome: rules.RunFailed,
			Reasons: []string{rules.ReasonNotCompiled}}})
	}
	for _, c := range rr.compiled {
		lr := rules.LastRun{At: at, RuleVersion: c.Version, Outcome: rules.RunFailed, Reasons: []string{rules.ReasonRunFailed}}
		var t *ruleTally
		if rr.plan != nil {
			t = rr.plan.perRule[c.ID]
		}
		if !failed && t != nil {
			lr.Counts = &rules.RunCounts{Evaluated: t.evaluated, Matched: t.matched, Errors: t.errors}
			lr.Outcome, lr.Reasons = rules.RunComplete, []string{}
			if t.notReached {
				lr.Reasons = append(lr.Reasons, rr.plan.ruleStop)
			}
			if t.errors > 0 {
				lr.Reasons = append(lr.Reasons, ReasonEvaluationErrors)
			}
			if len(lr.Reasons) > 0 {
				lr.Outcome = rules.RunIncomplete
			}
		}
		out = append(out, rules.RunRecord{RuleID: c.ID, LastRun: lr})
	}
	rctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), RecordRulesTimeout)
	defer cancel()
	if err := rec.RecordRuns(rctx, out); err != nil {
		e.log.Warn("the matching rules' outcomes of this run were not recorded", "rules", len(out), "error", err.Error())
	}
}

// Changed reports whether the run wrote anything.
func (r Result) Changed() bool { return r.Confirmed+r.Suggested+r.Dropped > 0 }

// Options configure an [Engine].
type Options struct {
	// Today returns the current date in the reporting time zone. It is given
	// the run's context, which pins the zone the run works in (see
	// [calendar.WithZone]; ADR-0066 point 6a).
	Today func(ctx context.Context) (calendar.Date, error)
	Log   *slog.Logger
	// Recorder records the audit event of a requested run; nil records none.
	Recorder Recorder
	// Now stamps that audit event; nil means time.Now.
	Now func() time.Time
	// Rules supplies the optional matching rules (ADR-0072); nil runs the
	// built-in rule alone.
	Rules RuleSource
	// Assist is the optional matcher assist (X3, ADR-0078); nil asks nothing.
	// It is asked in the background after a run's writes, never inside a run.
	Assist Assist
	// AssistContext bounds the background passes (the application's context,
	// so shutdown ends them); nil means context.Background().
	AssistContext context.Context
	// AssistDeadline is the overall time of one pass; zero means
	// [DefaultAssistDeadline].
	AssistDeadline time.Duration
	// ruleDeadline is the rule evaluation deadline of a run; zero means
	// [RuleRunDeadline]. Tests set it so that only the budget can stop a run
	// whose outcome must not depend on the machine's load.
	ruleDeadline time.Duration
}

// Engine runs the matching. One run happens at a time; a run started while
// another is going waits for it.
type Engine struct {
	st  Store
	o   Options
	log *slog.Logger
	mu  sync.Mutex

	lastMu sync.Mutex
	last   LastRun

	// The background assist (ADR-0078): at most one open pass, and a bounded
	// in-memory queue of groups that were not answered or that arrived while
	// a pass was open (all guarded by retryMu).
	assistWG      sync.WaitGroup
	retryMu       sync.Mutex
	retry         []assistGroup
	assistOpen    bool
	assistPending bool
}

// Store returns the store the engine acts through.
func (e *Engine) Store() Store { return e.st }

// New returns an engine writing through st.
func New(st Store, o Options) *Engine {
	if o.Today == nil {
		panic("automatch.New: Today is required")
	}
	if o.Now == nil {
		o.Now = time.Now
	}
	if o.ruleDeadline == 0 {
		o.ruleDeadline = RuleRunDeadline
	}
	log := o.Log
	if log == nil {
		log = slog.New(slog.DiscardHandler)
	}
	return &Engine{st: st, o: o, log: log.With("job", JobName)}
}

// JobName names the engine in logs.
const JobName = "payment_matching"

// RunTargetType is the audit target type of a requested run.
const RunTargetType = "payment_matching"

// Run matches once: it reads a snapshot, plans and applies the actions. It is
// idempotent: a second run over unchanged data writes nothing. An action the
// store refuses is skipped and counted; an error reading or writing the
// database ends the run with what was done so far.
func (e *Engine) Run(ctx context.Context) (Result, error) {
	res, groups, err := e.run(ctx)
	// After the lock is released and every write is made: the optional
	// assist runs in the background.
	e.startAssist(groups)
	return res, err
}

func (e *Engine) run(ctx context.Context) (Result, []assistGroup, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	var groups []assistGroup
	var rr ruleRun
	res, err := e.runLocked(ctx, &groups, &rr)
	// Recorded under the lock, so runs record in the order they ran.
	at := e.o.Now().UTC()
	e.recordRules(ctx, rr, err != nil, at)
	e.record(res, err != nil, at)
	return res, groups, err
}

func (e *Engine) runLocked(ctx context.Context, groups *[]assistGroup, rr *ruleRun) (Result, error) {
	// The rules are read first, so a run that fails later still records
	// every active rule's outcome as failed (ADR-0106).
	if e.o.Rules != nil {
		compiled, skipped, err := e.o.Rules.Active(ctx)
		if err != nil {
			return Result{}, fmt.Errorf("automatch: rules: %w", err)
		}
		rr.loaded, rr.compiled, rr.skipped = true, compiled, skipped
	}
	today, err := e.o.Today(ctx)
	if err != nil {
		return Result{}, err
	}
	// Payments made up to CandidateDays before a due date are candidates, so
	// next month's occurrences must exist near a month end.
	ahead, err := today.AddDays(CandidateDays)
	if err != nil {
		return Result{}, err
	}
	snap, err := e.st.Snapshot(ctx, ahead.YearMonth())
	if err != nil {
		return Result{}, fmt.Errorf("automatch: snapshot: %w", err)
	}
	if rr.loaded {
		snap.Rules, snap.RulesIncomplete = rr.compiled, len(rr.skipped) > 0
	}
	pr := planWithDeadline(ctx, snap, e.o.ruleDeadline)
	rr.plan = &pr
	if pr.ruleErrors > 0 || pr.ruleBudget || snap.RulesIncomplete {
		e.log.Warn("matching rules were not all evaluated; nothing is confirmed for the pairs they could not judge", "rules", len(snap.Rules), "skipped_rules", snap.RulesIncomplete,
			"evaluation_errors", pr.ruleErrors, "stopped_early", pr.ruleBudget)
	}
	actions := pr.actions
	res := Result{Candidates: pr.candidates, RulesIncompleteReasons: []string{}}
	if pr.ruleStop != "" {
		res.RulesIncompleteReasons = append(res.RulesIncompleteReasons, pr.ruleStop)
	}
	if pr.ruleErrors > 0 {
		res.RulesIncompleteReasons = append(res.RulesIncompleteReasons, ReasonEvaluationErrors)
	}
	if snap.RulesIncomplete {
		res.RulesIncompleteReasons = append(res.RulesIncompleteReasons, ReasonRulesSkipped)
	}
	res.RulesIncomplete = len(res.RulesIncompleteReasons) > 0
	created := map[banking.TransactionID][]assistItem{}
	var order []banking.TransactionID
	for _, a := range actions {
		reason := a.Reason
		var werr error
		switch a.Kind {
		case ActionDrop:
			_, werr = e.st.Reject(ctx, audit.System, a.MatchID, a.Version, &reason)
		case ActionConfirm:
			if a.MatchID != "" {
				_, werr = e.st.ConfirmAuto(ctx, a.MatchID, a.Version, &reason)
			} else {
				_, werr = e.st.Create(ctx, audit.System, matches.New{TransactionID: a.TransactionID, OccurrenceID: a.OccurrenceID, RuleID: a.RuleID, Amount: a.Amount,
					Origin: matches.OriginAutoRule, State: matches.StateConfirmed, Reason: &reason})
				if werr != nil && refused(werr) {
					// The store's guards outrank the plan: leave a suggestion
					// for a person instead.
					e.log.Info("automatic confirmation refused; suggesting instead", "occurrence_id", a.OccurrenceID, "transaction_id", string(a.TransactionID), "error", werr.Error())
					reason = "automatic match not confirmed: the store refused the automatic confirmation (" + refusalCode(werr) + "); description similarity " + strconv.Itoa(a.Checks.Score) + "/100 (a hint only)"
					if len(reason) > matches.MaxReason {
						reason = reason[:matches.MaxReason]
					}
					a.Kind = ActionSuggest
					_, werr = e.st.Create(ctx, audit.System, matches.New{TransactionID: a.TransactionID, OccurrenceID: a.OccurrenceID, RuleID: a.RuleID, Amount: a.Amount,
						Origin: matches.OriginAutoRule, State: matches.StateSuggested, Reason: &reason})
				}
			}
		case ActionSuggest:
			origin := matches.OriginAutoRule
			if a.Origin != "" {
				origin = a.Origin
			}
			var ch matches.Change
			ch, werr = e.st.Create(ctx, audit.System, matches.New{TransactionID: a.TransactionID, OccurrenceID: a.OccurrenceID, RuleID: a.RuleID, Amount: a.Amount,
				Origin: origin, State: matches.StateSuggested, Reason: &reason})
			if werr == nil && e.o.Assist != nil && origin == matches.OriginAutoRule {
				if _, seen := created[a.TransactionID]; !seen {
					order = append(order, a.TransactionID)
				}
				created[a.TransactionID] = append(created[a.TransactionID], assistItem{matchID: ch.Match.ID, version: ch.Match.Version, occurrenceID: a.OccurrenceID,
					amount: a.Amount, ruleID: a.RuleID, reason: reason})
			}
		}
		switch {
		case werr == nil:
			switch a.Kind {
			case ActionDrop:
				res.Dropped++
			case ActionConfirm:
				res.Confirmed++
			case ActionSuggest:
				res.Suggested++
			}
		case refused(werr):
			res.Skipped++
			e.log.Info("payment matching action skipped", "action", string(a.Kind), "occurrence_id", a.OccurrenceID, "transaction_id", string(a.TransactionID), "error", werr.Error())
		default:
			e.log.Warn("payment matching stopped", "error", werr.Error(), "confirmed", res.Confirmed, "suggested", res.Suggested, "dropped", res.Dropped)
			return res, fmt.Errorf("automatch: %s: %w", a.Kind, werr)
		}
	}
	*groups = e.assistGroups(snap, created, order)
	if res.Changed() || res.Skipped > 0 {
		e.log.Info("payment matching finished", "candidates", res.Candidates, "confirmed", res.Confirmed, "suggested", res.Suggested,
			"dropped", res.Dropped, "skipped", res.Skipped)
	}
	return res, nil
}

// Request runs the matching for actor (a user or token through the API) and
// records payment_matching.run with the counts. The matches themselves are
// written and audited as the system, which the store holds to the automatic
// rules.
func (e *Engine) Request(ctx context.Context, actor audit.Actor) (Result, error) {
	res, err := e.Run(ctx)
	if err != nil {
		return res, err
	}
	if e.o.Recorder != nil {
		ev := audit.Event{Action: audit.PaymentMatchingRun, Actor: actor, TargetType: RunTargetType, TargetID: "run", At: e.o.Now().UTC(),
			Details: map[string]string{"confirmed": strconv.Itoa(res.Confirmed), "suggested": strconv.Itoa(res.Suggested),
				"dropped": strconv.Itoa(res.Dropped), "skipped": strconv.Itoa(res.Skipped), "rules_incomplete": strconv.FormatBool(res.RulesIncomplete)}}
		if err := e.o.Recorder.Record(ctx, ev); err != nil {
			return res, err
		}
	}
	return res, nil
}

// refusalCode is the stable code of a store refusal, for a match's reason: the
// store's error text is for logs, not for people reading a suggestion.
func refusalCode(err error) string {
	codes := []struct {
		err  error
		code string
	}{
		{matches.ErrNotCountable, "not_countable"}, {matches.ErrNotDebit, "not_debit"}, {matches.ErrCurrency, "currency"},
		{matches.ErrOverAllocated, "over_allocated"}, {matches.ErrOverpaid, "overpaid"}, {matches.ErrScale, "scale"},
		{matches.ErrAutoNotOneToOne, "not_one_to_one"}, {matches.ErrAutoAmount, "amount_outside_tolerance"}, {matches.ErrAutoDate, "date_outside_window"},
		{matches.ErrAutoModel, "model_suggestion"}, {matches.ErrAutoRule, "rule_not_confirming"}, {matches.ErrDuplicate, "duplicate"}, {matches.ErrActorOrigin, "actor_origin"},
		{matches.ErrActorOverpayment, "actor_overpayment"}, {matches.ErrActorCorrect, "actor_correct"}, {matches.ErrActorUndo, "actor_undo"},
		{matches.ErrTransition, "transition"}, {matches.ErrTransactionNotFound, "transaction_not_found"}, {matches.ErrOccurrenceNotFound, "occurrence_not_found"},
	}
	for _, c := range codes {
		if errors.Is(err, c.err) {
			return "store_refused: " + c.code
		}
	}
	return "store_refused: other"
}

// refused reports whether err is the store refusing an action on its rules
// or because the data changed since the snapshot, rather than a failure.
func refused(err error) bool {
	var vc *resource.VersionConflictError
	switch {
	case errors.As(err, &vc), errors.Is(err, resource.ErrNotFound), errors.Is(err, occurrences.ErrCancelled):
		return true
	}
	for _, rule := range []error{matches.ErrNotCountable, matches.ErrNotDebit, matches.ErrCurrency, matches.ErrOverAllocated, matches.ErrOverpaid,
		matches.ErrScale, matches.ErrAutoNotOneToOne, matches.ErrAutoAmount, matches.ErrAutoDate, matches.ErrActorOrigin, matches.ErrActorOverpayment, matches.ErrActorCorrect,
		matches.ErrActorUndo, matches.ErrAutoModel, matches.ErrAutoRule, matches.ErrDuplicate, matches.ErrTransition, matches.ErrTransactionNotFound, matches.ErrOccurrenceNotFound} {
		if errors.Is(err, rule) {
			return true
		}
	}
	return false
}

// assistGroups turns the suggestions this run created into the questions of
// the background assist: transactions with two or more of them. Only an
// identifier of the stored match and the commitment's name are kept; the
// pending suggestions are never edited here.
func (e *Engine) assistGroups(snap Snapshot, created map[banking.TransactionID][]assistItem, order []banking.TransactionID) []assistGroup {
	if len(created) == 0 {
		return nil
	}
	desc := map[banking.TransactionID]string{}
	for _, t := range snap.Transactions {
		desc[t.ID] = t.Description
	}
	names := map[string]string{}
	for _, o := range snap.Occurrences {
		names[o.ID] = o.Name
	}
	var out []assistGroup
	for _, id := range order {
		items := created[id]
		if len(items) < 2 {
			continue
		}
		for i := range items {
			items[i].name = names[items[i].occurrenceID]
		}
		out = append(out, assistGroup{tx: id, desc: desc[id], items: items})
	}
	return out
}
