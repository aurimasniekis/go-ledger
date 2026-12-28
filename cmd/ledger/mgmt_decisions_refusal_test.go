package main

import (
	"bytes"
	"strings"
	"testing"

	"github.com/aurimasniekis/go-ledger/pkg/ledgerclient"
)

func TestRunStatusSaysWhyTheProviderRefused(t *testing.T) {
	var out bytes.Buffer
	suggestionRunText(&out, &ledgerclient.SuggestionRun{Tasks: []ledgerclient.SuggestionTaskRun{{Task: "categorisation",
		Refusal: &ledgerclient.SuggestionRefusal{Reason: "key_refused", Message: "Anthropic refused a question (HTTP 401): check the key."}}}})
	if !strings.Contains(out.String(), "categorisation refusal") || !strings.Contains(out.String(), "key_refused: Anthropic refused a question (HTTP 401): check the key.") {
		t.Errorf("%s", out.String())
	}
}
