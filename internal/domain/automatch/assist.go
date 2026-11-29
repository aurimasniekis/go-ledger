package automatch

import (
	"context"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/matches"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
)

// Limits of the background assist (task X3, ADR-0078).
const (
	// MaxAssistQuestions is the most transactions one pass asks the optional
	// [Assist] about. The rest wait in the retry queue for the next pass.
	MaxAssistQuestions = 20
	// DefaultAssistDeadline is the overall time one pass may spend asking
	// when [Options.AssistDeadline] is zero. Each question is also bounded by
	// the decision task's own timeout.
	DefaultAssistDeadline = 2 * time.Minute
	// MaxAssistRetry is the most groups the retry queue keeps; MaxAssistAttempts
	// is how many passes may end in a transient outage for one group.
	MaxAssistRetry    = 100
	MaxAssistAttempts = 3
	// assistWriteTimeout bounds the two store writes that apply one pick.
	assistWriteTimeout = 10 * time.Second
)

// Outcome is how one question ended: a closed set of codes, safe to log and to
// use as a metric label.
type Outcome string

// The outcomes of [Assist.Choose].
const (
	// OutcomePicked: the assist named one of the candidates.
	OutcomePicked Outcome = "picked"
	// OutcomeNoPick: an answer without a usable pick ("none of these", a
	// pick outside the candidates, a malformed or refused answer). The
	// pairs stay rule suggestions and the pass goes on.
	OutcomeNoPick Outcome = "no_pick"
	// The outcomes below stop the pass: asking again now would fail the same way.
	OutcomeTimeout     Outcome = "timeout"
	OutcomeRateLimited Outcome = "rate_limited"
	OutcomeUnavailable Outcome = "unavailable"
	OutcomeBudget      Outcome = "budget_exhausted"
	OutcomeNoConsent   Outcome = "no_consent"
	OutcomeDisabled    Outcome = "disabled"
	OutcomeError       Outcome = "error"
)

// Stops reports whether the pass stops asking after this outcome.
func (o Outcome) Stops() bool { return o != OutcomePicked && o != OutcomeNoPick }

// transient reports an outage worth asking again in a later pass.
func (o Outcome) transient() bool {
	return o == OutcomeTimeout || o == OutcomeRateLimited || o == OutcomeUnavailable
}

// Assist is the optional matcher assist (task X3, ADR-0078): when a
// transaction has several candidate occurrences it may name the one it
// thinks the payment belongs to. It is asked in the background, after the
// run's own writes; the answer is only ever stored as a suggestion with origin
// model_suggestion, which automation can never confirm ([matches.ErrAutoModel]);
// the description similarity and the D9 safeguards are unchanged. An
// implementation returns a non-picked outcome for every failure, timeout,
// refusal, missing consent or "none of these": the pairs then stay ordinary
// rule suggestions. It must not log or return bank text.
type Assist interface {
	Choose(ctx context.Context, q Question) (Pick, Outcome)
}

// Question is one ambiguous transaction. Description is the bank's
// description, the only transaction text an assist may send: never the
// counterparty, an account, an IBAN or a balance.
type Question struct {
	TransactionID banking.TransactionID
	Description   string
	Candidates    []QuestionCandidate
}

// QuestionCandidate is one occurrence the payment could belong to: its
// identifier (never sent) and the commitment's name (sent).
type QuestionCandidate struct {
	OccurrenceID string
	Name         string
}

// Pick is the assist's choice: one of the question's occurrences.
type Pick struct {
	OccurrenceID string
	// Provider and Model say who answered; Confidence is the provider's own
	// figure as decimal text. All three only explain the suggestion.
	Provider   string
	Model      string
	Confidence string
}

// assistItem is one pending suggestion of a group, as this process wrote it.
type assistItem struct {
	matchID      string
	version      int64
	occurrenceID string
	name         string
	amount       money.Money
	ruleID       string
	reason       string
}

// assistGroup is the two or more suggestions one run created for one
// transaction: the question the assist may answer.
type assistGroup struct {
	tx       banking.TransactionID
	desc     string
	items    []assistItem
	attempts int
}

// ModelMarker is the trailing part a model pick adds to the engine's reason:
// "[model suggestion: provider, model, confidence 0.82]". The engine's own
// text before it (rule, D9 codes, similarity hint) is kept whole, and the
// interface reads the marker apart from it.
const ModelMarker = "[model suggestion"

// modelReason appends the model part to the engine's reason. Only the model
// part is shortened to fit [matches.MaxReason]; the engine's text never is.
func modelReason(base string, p Pick) string {
	clean := func(s string) string {
		s = strings.Map(func(r rune) rune {
			if r < ' ' || r == '[' || r == ']' {
				return -1
			}
			return r
		}, s)
		return strings.TrimSpace(s)
	}
	info := clean(p.Provider)
	if m := clean(p.Model); m != "" {
		info += ", " + m
	}
	if c := clean(p.Confidence); c != "" {
		info += ", confidence " + c
	}
	room := matches.MaxReason - len(base) - 1 // the separating space
	part := func() string {
		if info == "" {
			return ModelMarker + "]"
		}
		return ModelMarker + ": " + info + "]"
	}
	for len(part()) > room && info != "" {
		_, n := utf8.DecodeLastRuneInString(info) // a rune boundary
		info = info[:len(info)-n]
	}
	if len(part()) > room {
		return base
	}
	return base + " " + part()
}

// startAssist hands the groups of a finished run to a background pass. The
// run's writes were all made before, so nothing here delays them.
func (e *Engine) startAssist(groups []assistGroup) {
	if e.o.Assist == nil {
		return
	}
	e.assistWG.Add(1)
	go func() {
		defer e.assistWG.Done()
		e.assistPass(groups)
	}()
}

// WaitAssist waits until the background assist passes started so far have
// ended (shutdown and tests).
func (e *Engine) WaitAssist() { e.assistWG.Wait() }

func (e *Engine) assistBase() context.Context {
	if e.o.AssistContext != nil {
		return e.o.AssistContext
	}
	return context.Background()
}

// assistPass asks the assist about the new groups and the retry queue under
// one overall deadline, outside the engine's lock. It stops after the first
// outage, budget or consent problem. A group that was not answered because of a
// transient outage, the cap or the deadline waits for a later pass, in memory
// only (a restart forgets it).
func (e *Engine) assistPass(fresh []assistGroup) {
	e.askMu.Lock()
	defer e.askMu.Unlock()
	groups := append(e.takeRetry(), fresh...)
	if len(groups) == 0 {
		return
	}
	deadline := e.o.AssistDeadline
	if deadline <= 0 {
		deadline = DefaultAssistDeadline
	}
	ctx, cancel := context.WithTimeout(e.assistBase(), deadline)
	defer cancel()
	var later []assistGroup
	asked := 0
	for i, g := range groups {
		if e.assistBase().Err() != nil {
			return // shutting down
		}
		if asked >= MaxAssistQuestions || ctx.Err() != nil {
			later = append(later, groups[i:]...)
			break
		}
		asked++
		q := Question{TransactionID: g.tx, Description: g.desc}
		for _, it := range g.items {
			q.Candidates = append(q.Candidates, QuestionCandidate{OccurrenceID: it.occurrenceID, Name: it.name})
		}
		p, out := e.o.Assist.Choose(ctx, q)
		if out == OutcomePicked {
			e.applyPick(g, p)
			continue
		}
		if !out.Stops() {
			continue
		}
		skipped := len(groups) - i - 1
		e.log.Warn("matcher assist stopped for this pass; the suggestions stay as the rules made them", "reason", string(out), "asked", asked, "not_asked", skipped)
		if out.transient() {
			if g.attempts++; g.attempts < MaxAssistAttempts {
				later = append(later, g)
			}
			later = append(later, groups[i+1:]...)
		}
		break
	}
	e.keepRetry(later)
}

func (e *Engine) takeRetry() []assistGroup {
	e.retryMu.Lock()
	defer e.retryMu.Unlock()
	g := e.retry
	e.retry = nil
	return g
}

func (e *Engine) keepRetry(g []assistGroup) {
	if len(g) > MaxAssistRetry {
		g = g[:MaxAssistRetry]
	}
	e.retryMu.Lock()
	defer e.retryMu.Unlock()
	e.retry = append(e.retry, g...)
	if len(e.retry) > MaxAssistRetry {
		e.retry = e.retry[:MaxAssistRetry]
	}
}

// applyPick re-origins the chosen pair: the origin of a match never changes,
// so the engine's own still-pending suggestion is rejected (the engine may
// drop its own untouched suggestions, D33) and the same pair is created again
// as a model suggestion, with the engine's reason and rule link kept. The
// writes wait for the engine's lock, which a run holds only while it writes.
// If a person touched the suggestion meanwhile the store refuses and nothing
// changes; if the second write fails the first suggestion is restored.
func (e *Engine) applyPick(g assistGroup, p Pick) {
	var it *assistItem
	for i := range g.items {
		if g.items[i].occurrenceID == p.OccurrenceID {
			it = &g.items[i]
		}
	}
	if it == nil {
		return
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	ctx, cancel := context.WithTimeout(context.WithoutCancel(e.assistBase()), assistWriteTimeout)
	defer cancel()
	if e.assistBase().Err() != nil {
		return
	}
	why := "replaced by a model suggestion for the same pair"
	if _, err := e.st.Reject(ctx, audit.System, it.matchID, it.version, &why); err != nil {
		if refused(err) {
			e.log.Info("model suggestion not stored: the pending suggestion changed meanwhile", "transaction_id", string(g.tx), "occurrence_id", it.occurrenceID)
		} else {
			e.log.Warn("model suggestion not stored", "error", err.Error())
		}
		return
	}
	reason := modelReason(it.reason, p)
	_, err := e.st.Create(ctx, audit.System, matches.New{TransactionID: g.tx, OccurrenceID: it.occurrenceID, RuleID: it.ruleID, Amount: it.amount,
		Origin: matches.OriginModel, State: matches.StateSuggested, Reason: &reason})
	if err == nil {
		e.log.Info("model suggestion stored", "occurrence_id", it.occurrenceID, "candidates", strconv.Itoa(len(g.items)))
		return
	}
	e.log.Warn("model suggestion not stored; restoring the rule suggestion", "error", err.Error())
	orig := it.reason
	if _, rerr := e.st.Create(ctx, audit.System, matches.New{TransactionID: g.tx, OccurrenceID: it.occurrenceID, RuleID: it.ruleID, Amount: it.amount,
		Origin: matches.OriginAutoRule, State: matches.StateSuggested, Reason: &orig}); rerr != nil {
		// The next run suggests the pair again: the engine's own rejection
		// does not block a pair.
		e.log.Warn("rule suggestion not restored; the next run suggests it again", "error", rerr.Error())
	}
}
