package decisiontasks

import (
	"context"
	"log/slog"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/automatch"
	"github.com/aurimasniekis/go-ledger/internal/domain/decisions"
)

// MatchAssist implements [automatch.Assist] on the payment_matching decision
// task (ADR-0060, ADR-0075). Whichever provider the task names answers; the
// task is off by default and needs the operator's consent for the provider.
// Only the task's allowlist leaves the process: here the description and the
// candidate names (opaque keys are mapped by the decision layer). Every
// failure is "no suggestion".
type MatchAssist struct {
	// Runner returns the decision service now in force, or nil when no task is
	// enabled. Called per question, because the service is rebuilt when the
	// decision settings change.
	Runner func() Runner
	// Suggestions marks the decision record as handed over to the match review.
	Suggestions Suggestions
	Log         *slog.Logger
}

// Choose asks the task about one transaction.
func (m *MatchAssist) Choose(ctx context.Context, q automatch.Question) (automatch.Pick, bool) {
	if m == nil || m.Runner == nil {
		return automatch.Pick{}, false
	}
	r := m.Runner()
	if r == nil {
		return automatch.Pick{}, false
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
		m.warn("matching assist failed", "error", err.Error())
		return automatch.Pick{}, false
	}
	sg := res.Suggestion
	if sg == nil {
		return automatch.Pick{}, false
	}
	// The decision record is a trace of the question; the match review queue
	// holds what a person acts on, so it leaves the pending list either way.
	if m.Suggestions != nil {
		if _, err := m.Suggestions.Decide(ctx, SystemActor, sg.ID, decisions.StateSuperseded, audit.DecisionSuggestionDismissed); err != nil {
			m.warn("matching assist: closing the decision record failed", "error", err.Error())
		}
	}
	if sg.Decision.Choice == nil || !byID[*sg.Decision.Choice] {
		return automatch.Pick{}, false
	}
	return automatch.Pick{OccurrenceID: *sg.Decision.Choice, Provider: sg.Provider, Model: sg.Model, Confidence: sg.Decision.Confidence}, true
}

func (m *MatchAssist) warn(msg string, args ...any) {
	if m.Log != nil {
		m.Log.Warn(msg, args...)
	}
}
