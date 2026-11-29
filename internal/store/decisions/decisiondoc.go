package decisions

import (
	"encoding/json"

	"github.com/aurimasniekis/go-ledger/internal/domain/decisions"
)

// decisionDoc is the stored decision column: the validated answer plus, for a
// categorisation with auto-apply on, the floor that applied (decision C-AA).
// The column is immutable after insert, so the floor used is part of the
// record; documents stored before the floor existed simply lack both members.
type decisionDoc struct {
	decisions.Decision
	AutoApplyFloor   string `json:"auto_apply_floor,omitempty"`
	AutoApplyBlocked bool   `json:"auto_apply_blocked,omitempty"`
}

func marshalDecisionDoc(ns decisions.NewSuggestion) ([]byte, error) {
	return json.Marshal(decisionDoc{Decision: ns.Decision, AutoApplyFloor: ns.AutoApplyFloor, AutoApplyBlocked: ns.AutoApplyBlocked})
}

func unmarshalDecisionDoc(doc string, sg *decisions.Suggestion) error {
	var d decisionDoc
	if err := json.Unmarshal([]byte(doc), &d); err != nil {
		return err
	}
	sg.Decision, sg.AutoApplyFloor, sg.AutoApplyBlocked = d.Decision, d.AutoApplyFloor, d.AutoApplyBlocked
	return nil
}
