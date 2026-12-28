package decisions

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"time"
)

// Descriptor says what a provider adapter can do. Providers are not assumed
// interchangeable: a task is only routed to a provider whose descriptor lists
// the task's capability.
type Descriptor struct {
	// Name is the provider's configuration name (openrouter, openai,
	// anthropic, typesafe).
	Name string
	// Capabilities the adapter serves.
	Capabilities []Capability
	// Routing marks a provider that forwards requests to other providers
	// (OpenRouter). Ledger only uses it with an explicit list of allowed
	// upstream providers (decision D13: downstream sharing is disabled unless
	// the operator names them).
	Routing bool
}

// Supports reports whether the provider serves c.
func (d Descriptor) Supports(c Capability) bool { return slices.Contains(d.Capabilities, c) }

// KnownProviders returns the descriptors of the providers Ledger is to
// integrate (control default extending D13, from the R3 to R6 research):
// TypeSafe System One is decide-only; OpenRouter, OpenAI and Anthropic serve
// both. Configuration is validated against these; an adapter's own descriptor
// is checked again when it is registered.
func KnownProviders() []Descriptor {
	return []Descriptor{
		{Name: "openrouter", Capabilities: []Capability{Decide, Generate}, Routing: true},
		{Name: "openai", Capabilities: []Capability{Decide, Generate}},
		{Name: "anthropic", Capabilities: []Capability{Decide, Generate}},
		{Name: ProviderTypeSafe, Capabilities: []Capability{Decide}},
	}
}

// KnownProvider returns the descriptor of a known provider.
func KnownProvider(name string) (Descriptor, bool) {
	for _, d := range KnownProviders() {
		if d.Name == name {
			return d, true
		}
	}
	return Descriptor{}, false
}

// Provider is a decision-provider adapter. Call sends one request and returns
// the model's raw answer; it makes one attempt (the [Service] retries and
// counts attempts). It must send nothing beyond what the request carries:
// the request is already filtered by the field allowlist.
type Provider interface {
	Descriptor() Descriptor
	Call(ctx context.Context, req Request) (Response, error)
}

// FieldValue is one allowed field and its value.
type FieldValue struct {
	Field Field  `json:"field"`
	Value string `json:"value"`
}

// Option is one candidate offered to a decide task. Key is an opaque key
// ("c1", "c2", ...) the answer must use: Ledger's identifiers never leave the
// process, and the output schema stays free of user data.
type Option struct {
	Key  string `json:"key"`
	Name string `json:"name"`
}

// Request is what an adapter may send: only fields the allowlist for the
// provider and purpose permits, already applied.
type Request struct {
	Task       TaskName     `json:"task"`
	Capability Capability   `json:"capability"`
	Output     OutputKind   `json:"output"`
	Model      string       `json:"model"`
	Fields     []FieldValue `json:"fields,omitempty"`
	Options    []Option     `json:"options,omitempty"`
	// MaxChoices bounds an OutputChoices answer; MaxText an OutputText one.
	MaxChoices int `json:"max_choices,omitempty"`
	MaxText    int `json:"max_text,omitempty"`
	// Schema is the task's static output schema (JSON Schema): the same for
	// every request of the task, with no user data in it.
	Schema json.RawMessage `json:"schema"`
	// Upstreams lists the upstream providers a routing provider may use; it
	// is never empty for a routing provider.
	Upstreams []string `json:"upstreams,omitempty"`
}

// Response is the model's raw answer.
type Response struct {
	// Output is the answer, validated by the service against the schema.
	Output json.RawMessage
	// Model is the model identifier the provider reports it used; empty
	// means the configured one.
	Model string
	// ResponseID is the provider's identifier of the response, if any.
	ResponseID string
}

// ErrorKind classifies a provider failure.
type ErrorKind string

// Error kinds.
const (
	// KindRetryable is a failure returned before any generation (HTTP 408,
	// 429, 502, 503, 529 and OpenRouter's in-flight budget 402; the adapter
	// decides): the only kind the service retries.
	KindRetryable ErrorKind = "retryable"
	// KindUnavailable is an outage that is not retried (network failure, a
	// 500, an error inside a 200 or mid-stream).
	KindUnavailable ErrorKind = "unavailable"
	// KindRejected is a request the provider refused (authentication,
	// configuration, policy, spend limit): neither retried nor a fallback
	// reason.
	KindRejected ErrorKind = "rejected"
)

// Refusal says why a provider refused a request. The set is closed and
// Ledger's own: an adapter names one only where the provider's documented
// status or error code supports it, and [RefusalOther] otherwise. No text of
// the provider's response ever goes into it.
type Refusal string

// Refusals.
const (
	RefusalModelNotFound Refusal = "model_not_found" // no such model, or the key has no access to it
	RefusalKey           Refusal = "key_refused"     // the API key was not accepted
	RefusalSpendLimit    Refusal = "spend_limit"     // billing, credit, spend or quota limit
	RefusalRequest       Refusal = "request_refused" // the provider would not take this request or answer it
	RefusalOther         Refusal = "refused"         // nothing documented says why
)

// Refused describes one refused request.
type Refused struct {
	Reason Refusal
	// Status is the HTTP status; 0 when there was none (the request was not
	// sent, or the refusal came inside a successful answer).
	Status int
	// Model is the model name that was sent, as the settings had it.
	Model string
}

// providerTitle is a provider's name as written in a sentence.
func providerTitle(name string) string {
	switch name {
	case "openrouter":
		return "OpenRouter"
	case "openai":
		return "OpenAI"
	case "anthropic":
		return "Anthropic"
	case ProviderTypeSafe:
		return "TypeSafe"
	}
	return name
}

// Message says in plain words why provider refused and what to do about it.
// It holds only Ledger's words, the status and the model name from the
// settings.
func (r Refused) Message(provider string) string {
	who := providerTitle(provider) + " refused a question"
	status := ""
	if r.Status != 0 {
		status = fmt.Sprintf(" (HTTP %d)", r.Status)
	}
	sent := fmt.Sprintf("The model name sent was %q: check it in the task's settings", r.Model)
	switch r.Reason {
	case RefusalModelNotFound:
		return who + status + ": it has no model of that name, or the key has no access to it. " + sent + "."
	case RefusalKey:
		return who + status + ": the API key was not accepted, or may not be used for this. Check the key and what it permits."
	case RefusalSpendLimit:
		return who + status + ": a billing, credit, spend or quota limit is reached. Check billing and limits in your account with the provider."
	case RefusalRequest:
		return who + status + ": it would not take or answer the request. " + sent + ", and your limits with the provider."
	}
	if provider == "openrouter" && r.Status == 404 {
		return who + status + ": it has no model of that name, or none of the allowed upstream providers serves it. " + sent + ", and the allowed upstream providers in the provider's settings."
	}
	return who + status + " without a reason Ledger can name. " + sent + ", and the key and your account with the provider."
}

// ProviderError is a classified adapter failure. Message must not carry
// request content, keys or provider payloads.
type ProviderError struct {
	Kind ErrorKind
	// RetryAfter is the provider's Retry-After, if it sent one.
	RetryAfter time.Duration
	Message    string
	// Refusal and Status say why a [KindRejected] request was refused; an
	// empty Refusal means [RefusalOther].
	Refusal Refusal
	Status  int
}

func (e *ProviderError) Error() string {
	if e.Message == "" {
		return "decision provider: " + string(e.Kind)
	}
	return fmt.Sprintf("decision provider: %s: %s", e.Kind, e.Message)
}

// refusedBy is what an adapter's error says of a refusal. Only the closed set
// comes out, whatever the adapter put in.
func refusedBy(err error, model string) *Refused {
	r := &Refused{Reason: RefusalOther, Model: model}
	var pe *ProviderError
	if errors.As(err, &pe) {
		r.Status = pe.Status
		switch pe.Refusal {
		case RefusalModelNotFound, RefusalKey, RefusalSpendLimit, RefusalRequest:
			r.Reason = pe.Refusal
		}
	}
	return r
}

// kindOf classifies any adapter error: an unclassified one is an outage.
func kindOf(err error) (ErrorKind, time.Duration) {
	var pe *ProviderError
	if errors.As(err, &pe) {
		return pe.Kind, pe.RetryAfter
	}
	return KindUnavailable, 0
}
