package decisiontasks

import (
	"context"
	"log/slog"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/automatch"
	"github.com/aurimasniekis/go-ledger/internal/domain/decisions"
)

// MatchAssist implements [automatch.Assist] on the payment_matching decision
// task (ADR-0060, ADR-0078). Whichever provider the task names answers; the
// task is off by default and needs the operator's consent for the provider.
// Only the task's allowlist leaves the process: here the description and the
// candidate names (opaque keys are mapped by the decision layer). Every
// failure is "no suggestion", counted on the Meter and logged by its closed
// reason code, never with content.
type MatchAssist struct {
	// Runner returns the decision service now in force, or nil when no task is
	// enabled. Called per question, because the service is rebuilt when the
	// decision settings change.
	Runner func() Runner
	// Suggestions marks the decision record as handed over to the match review.
	Suggestions Suggestions
	// Meter counts every question by task and outcome (QuestionAsked,
	// QuestionSkipped, QuestionFailed); it may be nil.
	Meter Meter
	Log   *slog.Logger
}

// Choose asks the task about one transaction.
func (m *MatchAssist) Choose(ctx context.Context, q automatch.Question) (automatch.Pick, automatch.Outcome) {
	if m == nil || m.Runner == nil {
		return automatch.Pick{}, automatch.OutcomeDisabled
	}
	r := m.Runner()
	if r == nil {
		return automatch.Pick{}, m.fail(automatch.OutcomeDisabled, QuestionSkipped)
	}
	in := decisions.Input{
		Object: decisions.ObjectRef{Type: "transaction", ID: string(q.TransactionID)},
		Values: map[decisions.Field]string{decisions.FieldDescription: q.Description},
	}
	byID := map[string]bool{}
	for _, c := range q.Candidates {
		in.Candidates = append(in.Candidates, decisions.Candidate{ID: c.OccurrenceID, Name: c.Name})
		byID[c.OccurrenceID] = true
	}
	res, err := r.Run(ctx, decisions.TaskPaymentMatching, in)
	if err != nil {
		// Ledger-side failure: the error names it, never the input.
		if ctx.Err() == nil {
			m.warn("matching assist failed", "error", err.Error())
			m.count(QuestionFailed)
		}
		return automatch.Pick{}, automatch.OutcomeError
	}
	sg := res.Suggestion
	if sg == nil {
		return automatch.Pick{}, m.reason(res)
	}
	m.count(QuestionAsked)
	// The decision record is a trace of the question; the match review queue
	// holds what a person acts on, so it leaves the pending list either way.
	if m.Suggestions != nil {
		if _, err := m.Suggestions.Decide(ctx, SystemActor, sg.ID, decisions.StateSuperseded, audit.DecisionSuggestionDismissed); err != nil {
			m.warn("matching assist: closing the decision record failed", "error", err.Error())
		}
	}
	if sg.Decision.Choice == nil || !byID[*sg.Decision.Choice] {
		return automatch.Pick{}, automatch.OutcomeNoPick
	}
	return automatch.Pick{OccurrenceID: *sg.Decision.Choice, Provider: sg.Provider, Model: sg.Model, Confidence: sg.Decision.Confidence}, automatch.OutcomePicked
}

// reason maps the decision layer's closed reason to the assist's outcome,
// counts it and logs the code.
func (m *MatchAssist) reason(res decisions.Result) automatch.Outcome {
	r := res.Reason
	out, metric := automatch.OutcomeNoPick, QuestionFailed
	switch r {
	case decisions.ReasonTimeout:
		out = automatch.OutcomeTimeout
	case decisions.ReasonRateLimited:
		out = automatch.OutcomeRateLimited
	case decisions.ReasonUnavailable:
		out = automatch.OutcomeUnavailable
	case decisions.ReasonRejected:
		out = automatch.OutcomeRejected
	case decisions.ReasonBudget:
		out, metric = automatch.OutcomeBudget, QuestionSkipped
	case decisions.ReasonNoConsent:
		out, metric = automatch.OutcomeNoConsent, QuestionSkipped
	case decisions.ReasonDisabled:
		out, metric = automatch.OutcomeDisabled, QuestionSkipped
	}
	m.warn("matching assist gave no suggestion", reasonAttrs(res)...)
	m.count(metric)
	return out
}

func (m *MatchAssist) fail(out automatch.Outcome, metric string) automatch.Outcome {
	m.count(metric)
	return out
}

func (m *MatchAssist) count(outcome string) {
	if m.Meter != nil {
		m.Meter.DecisionQuestion(string(decisions.TaskPaymentMatching), outcome)
	}
}

func (m *MatchAssist) warn(msg string, args ...any) {
	if m.Log != nil {
		m.Log.Warn(msg, args...)
	}
}
