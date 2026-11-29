# ADR-0071: OpenRouter decision-provider adapter

Status: Accepted (2026-11-28)

## Context

Task L2 adds the first adapter for the decision-provider layer (ADR-0060). The
knowledge base's research note on OpenRouter was lost, so every fact was
fetched again from the public documentation on 2026-11-28 and recorded, with
sources and the list of what could not be verified, in
[docs/research/openrouter-api.md](../research/openrouter-api.md). Decision D13
requires that OpenRouter downstream sharing stays disabled unless the operator
names the upstream providers, that only permitted fields are sent and that a
model's answer is only ever a suggestion.

## Decision

1. `internal/providers/openrouter` implements `decisions.Provider` on
   `POST {base}/chat/completions` (default base `https://openrouter.ai/api/v1`),
   one attempt per call, `Authorization: Bearer`, `stream: false`,
   `temperature: 0`, `max_completion_tokens: 2048`.
2. Every request carries `provider: {only: <operator-named upstreams>,
   allow_fallbacks: false, data_collection: "deny", zdr: true,
   require_parameters: true}`. With no named upstream the adapter refuses
   before sending. A model with no endpoint that satisfies this fails closed
   (no suggestion) instead of being routed elsewhere. No `models`, `plugins`,
   `user`, `metadata`, `session_id`, cache or attribution members or headers
   are sent, and no preset or header is cached.
3. The answer is requested as a strict `json_schema` response using the task's
   static schema. The adapter returns the message content untouched; the layer
   validates it. Nothing is repaired.
4. The prompt is a fixed instruction plus one JSON object of the allowed field
   values and the candidates' opaque keys and names; strings in it are marked
   as untrusted data. What is sent is listed in the research note.
5. Error mapping (the layer's kinds): 408, 429, 502, 503, 529 and a 402 that
   carries the documented in-flight-budget marker plus `Retry-After` are
   `retryable`, with `Retry-After` (seconds or date, capped at 5 minutes); 400,
   401, 403, 404, 412, 413, 422, any other 402 and a model refusal are
   `rejected`; 500, 504, 524, undocumented statuses, a 200 that carries an
   error, no choices, empty content, `finish_reason` of `error` or `length`,
   network failures, timeouts and oversized bodies are `unavailable` (never
   retried: the request may have been processed). The 500 and unlisted-status
   choices are conservative defaults where the documentation is silent.
6. Errors and the optional debug log carry a status, a fixed label and the
   documented `error_type` when it is a plain identifier. Never the provider's
   message or metadata (guardrail errors can echo content), a URL, a key or a
   body. Redirects are not followed, so the key cannot reach another host.
7. The key is read through one function (`openrouter.KeyFunc`, built in
   `cmd/ledger`'s `openRouterKey`) on every call and never kept. Today it
   returns the configuration's environment or file secret; ADR-0066's sealed
   storage replaces that function. The providers API is not part of this task.
8. `ledger serve` and `ledger config check` register the adapter when a key is
   set. The startup error for a provider without an adapter now names the one
   that exists (this settles review note N2 of ADR-0060).

## Why

Failing closed on routing keeps D13's disabled-downstream-sharing real: the
consent is for OpenRouter and the upstreams the operator named, nothing else.
Not retrying ambiguous failures avoids double spend and double processing.
Never echoing provider text keeps request content out of logs and errors.

## Consequences

- Offline tests use an `httptest` double and fixtures shaped from the
  documentation, and run the adapter behind the real decision service; no live
  call has been made and no key was used. Real behaviour against OpenRouter is
  unverified until an operator runs it with their own key.
- Open: the upstream slug format (`only` takes OpenRouter's provider slugs; a
  wrong one yields 404 or 503, so no suggestion), whether every endpoint
  honours the strict schema's `pattern`/`minimum`/`maxItems` (the answer is
  validated regardless), and rate-limit header semantics (only `Retry-After` is
  used). See the research note's unverified list.
- Open: a 503 "no provider meets routing requirements" (the `only` list, `zdr`
  and `data_collection: deny` together leave no endpoint) is classed retryable
  like any 503, so it spends the task's retries before failing closed. Nothing
  is sent elsewhere in the meantime.
