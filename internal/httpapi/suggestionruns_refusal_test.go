package httpapi

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/aurimasniekis/go-ledger/internal/domain/decisions"
	"github.com/aurimasniekis/go-ledger/internal/domain/decisiontasks"
)

func TestSuggestionRunSaysWhyTheProviderRefused(t *testing.T) {
	run := func(status int) string {
		b, err := json.Marshal(toSuggestionRunJSON(decisiontasks.Run{Tasks: []decisiontasks.TaskRun{{Refused: &decisiontasks.Refusal{
			Provider: "anthropic", Refused: decisions.Refused{Reason: decisions.RefusalModelNotFound, Status: status, Model: "haiku-5-5"}}}}}))
		if err != nil {
			t.Fatal(err)
		}
		return string(b)
	}
	got := run(404)
	for _, want := range []string{`"refusal":{"reason":"model_not_found","http_status":404,"provider":"anthropic","model":"haiku-5-5","message":"Anthropic refused a question (HTTP 404)`, "task's settings"} {
		if !strings.Contains(got, want) {
			t.Errorf("missing %s: %s", want, got)
		}
	}
	if got := run(0); !strings.Contains(got, `"http_status":null`) {
		t.Errorf("no status: %s", got)
	}
}
