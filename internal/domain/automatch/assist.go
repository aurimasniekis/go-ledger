package automatch

import (
	"context"
	"strconv"

	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/matches"
)

// MaxAssistQuestions is the most transactions one run asks the optional
// [Assist] about. Later ones are asked on a later run only if they are still
// new suggestions; a run never waits on an unbounded number of calls.
const MaxAssistQuestions = 20

// Assist is the optional matcher assist (task X3, ADR-0075): when a
// transaction has several candidate occurrences it may name the one it
// thinks the payment belongs to. The answer is only ever stored as a
// suggestion with origin model_suggestion, which automation can never
// confirm ([matches.ErrAutoModel]); the description similarity and the D9
// safeguards are unchanged. An implementation returns ok=false for every
// failure, timeout, refusal, missing consent or "none of these": the pairs
// then stay ordinary rule suggestions. It must not log or return bank text.
type Assist interface {
	Choose(ctx context.Context, q Question) (Pick, bool)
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

// assist asks o.Assist about each transaction that this run would suggest
// at least two new pairs for, and turns the chosen pair into a model
// suggestion. It changes no other action, and never creates a confirmation.
func (e *Engine) assist(ctx context.Context, snap Snapshot, actions []Action) {
	if e.o.Assist == nil {
		return
	}
	byTx := map[banking.TransactionID][]int{}
	var order []banking.TransactionID
	for i, a := range actions {
		if a.Kind != ActionSuggest || a.MatchID != "" {
			continue
		}
		if _, seen := byTx[a.TransactionID]; !seen {
			order = append(order, a.TransactionID)
		}
		byTx[a.TransactionID] = append(byTx[a.TransactionID], i)
	}
	txs := map[banking.TransactionID]Transaction{}
	for _, t := range snap.Transactions {
		txs[t.ID] = t
	}
	names := map[string]string{}
	for _, o := range snap.Occurrences {
		names[o.ID] = o.Name
	}
	asked := 0
	for _, id := range order {
		idx := byTx[id]
		if len(idx) < 2 {
			continue
		}
		if asked >= MaxAssistQuestions || ctx.Err() != nil {
			return
		}
		asked++
		q := Question{TransactionID: id, Description: txs[id].Description}
		for _, i := range idx {
			q.Candidates = append(q.Candidates, QuestionCandidate{OccurrenceID: actions[i].OccurrenceID, Name: names[actions[i].OccurrenceID]})
		}
		p, ok := e.o.Assist.Choose(ctx, q)
		if !ok {
			continue
		}
		for _, i := range idx {
			if actions[i].OccurrenceID != p.OccurrenceID {
				continue
			}
			reason := "model suggestion (" + p.Provider + ", " + p.Model
			if p.Confidence != "" {
				reason += ", confidence " + p.Confidence
			}
			reason += "): chosen among " + strconv.Itoa(len(idx)) + " candidate occurrences; a hint for you to review, not proof of payment"
			if len(reason) > matches.MaxReason {
				reason = reason[:matches.MaxReason]
			}
			actions[i].Origin, actions[i].RuleID, actions[i].Reason = matches.OriginModel, "", reason
			break
		}
	}
}
