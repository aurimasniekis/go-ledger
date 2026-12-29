package main

// What the assistant_stopped alert reads (ADR-0122, ADR-0125): the assistant's
// stored runs and its state.

import (
	"context"

	"github.com/aurimasniekis/go-ledger/internal/assistant"
	"github.com/aurimasniekis/go-ledger/internal/domain/alerts"
	"github.com/aurimasniekis/go-ledger/internal/domain/sorting"
)

// assistantRunsRead is how far back the last finished run is looked for.
const assistantRunsRead = 50

type assistantStateReader interface {
	State(ctx context.Context) (sorting.AssistantState, error)
}

type assistantRunReader interface {
	Runs(ctx context.Context, kind sorting.RunKind, before string, limit int) ([]sorting.Run, error)
}

type alertAssistant struct {
	state assistantStateReader
	runs  assistantRunReader
}

// refusedOrLimit reports whether a reason is one the alert is about: the
// provider refused the credential or the account, or a limit was reached.
func refusedOrLimit(reason string) bool {
	switch assistant.Code(reason) {
	case assistant.CodeCredentialRefused, assistant.CodeBilling, assistant.CodeRateLimited,
		assistant.CodeLimitDaily, assistant.CodeLimitMonthly:
		return true
	}
	return false
}

// Stop implements [alerts.Assistant]. A run that a person stopped, a restart
// cut short or an error ended says nothing either way; only a finished run
// ends the trouble. An assistant that is switched off has none.
func (a alertAssistant) Stop(ctx context.Context) (alerts.AssistantStop, error) {
	var out alerts.AssistantStop
	st, err := a.state.State(ctx)
	if err != nil || !st.Enabled {
		return out, err
	}
	runs, err := a.runs.Runs(ctx, sorting.RunAssistant, "", assistantRunsRead)
	if err != nil {
		return out, err
	}
	for _, r := range runs {
		if r.State == sorting.RunFinished {
			out.Since = r.ID
			break
		}
		if out.Reason == "" && (r.State == sorting.RunStopped || r.State == sorting.RunFailed) && refusedOrLimit(r.Reason) {
			out.Reason = r.Reason
		}
	}
	// A limit reached by the last run that finished leaves what came after it
	// unread without any run that was stopped.
	now := assistant.Code(st.Reason)
	if out.Reason == "" && (now == assistant.CodeLimitDaily || now == assistant.CodeLimitMonthly) && st.Waiting.New+st.Waiting.Tried > 0 {
		out.Reason = string(st.Reason)
	}
	out.Stopped = out.Reason != ""
	return out, nil
}
