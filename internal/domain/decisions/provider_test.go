package decisions

import (
	"errors"
	"strings"
	"testing"
)

func TestRefusedByKeepsOnlyTheClosedSet(t *testing.T) {
	for _, err := range []error{errors.New("SECRET-ECHO"), &ProviderError{Kind: KindRejected, Refusal: "SECRET-ECHO", Message: "SECRET-ECHO"}} {
		r := refusedBy(err, "m1")
		if r.Reason != RefusalOther || strings.Contains(r.Message("openai"), "SECRET-ECHO") {
			t.Errorf("%+v", r)
		}
	}
}

func TestRefusedMessage(t *testing.T) {
	for reason, want := range map[Refusal]string{
		RefusalModelNotFound: `Anthropic refused a question (HTTP 404): it has no model of that name, or the key has no access to it. The model name sent was "haiku-5-5": check it in the task's settings.`,
		RefusalKey:           "API key was not accepted",
		RefusalSpendLimit:    "spend or quota limit",
		RefusalRequest:       `The model name sent was "haiku-5-5"`,
		RefusalOther:         "without a reason Ledger can name",
	} {
		got := Refused{Reason: reason, Status: 404, Model: "haiku-5-5"}.Message("anthropic")
		if !strings.Contains(got, want) || !strings.Contains(got, "(HTTP 404)") {
			t.Errorf("%s: %s", reason, got)
		}
	}
	if got := (Refused{Reason: RefusalOther, Status: 404, Model: "m"}).Message("openrouter"); !strings.Contains(got, "no model of that name, or none of the allowed upstream providers serves it") {
		t.Errorf("OpenRouter 404: %s", got)
	}
	if got := (Refused{Reason: RefusalOther, Model: "m"}).Message("openai"); strings.Contains(got, "HTTP") {
		t.Errorf("no status: %s", got)
	}
}
