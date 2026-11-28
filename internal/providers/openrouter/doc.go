// Package openrouter is the OpenRouter decision-provider adapter (task L2,
// ADR-0069). It implements [decisions.Provider] on OpenRouter's chat
// completions route with a strict JSON-schema response.
//
// The facts it relies on, each with its source and the date it was fetched,
// are in docs/research/openrouter-api.md, which also lists what could not be
// verified. OpenRouter is a direct integration, not a gateway to the other
// providers: every request restricts routing to the upstream providers the
// operator named (provider.only), with no fallbacks, no data collection and
// zero data retention only, and the model must support the parameters sent.
//
// The adapter sends only what the decision layer's request holds, which is
// already filtered by the field allowlist. The API key travels only in the
// Authorization header and is never logged or put in an error; errors carry a
// status and a fixed label, never the provider's message, which can echo the
// request. The model's answer is a suggestion: the adapter returns it
// untouched and the decision layer validates it. A failure of any kind is an
// error and so no suggestion.
package openrouter
