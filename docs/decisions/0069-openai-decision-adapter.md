# ADR-0069: OpenAI decision-provider adapter

Status: Accepted (2026-11-28)

## Context

ADR-0060 defined the decision-provider layer and left the adapters to L2 to
L5. This is L3, OpenAI. The layer already filters fields, checks consent,
counts requests, retries and validates answers; an adapter maps one filtered
request to the provider's API and classifies failures.

**Verification.** The R4 research note was lost with the knowledge base. The
facts used here were re-checked against OpenAI's public documentation on
2026-11-28 and are listed with sources, and with what could not be verified,
in [docs/research/openai-api.md](../research/openai-api.md). Where the docs are
silent the adapter is conservative. Nothing was run against the live API.

## Decision

1. Package `internal/providers/openai` implements `decisions.Provider` on
   `POST {base}/responses` (path and headers verified; see the research note).
2. **What is sent**: the model name; a fixed instruction text per task; one
   JSON text holding the allowed field values (`transaction`: description,
   amount, currency, booking_date, merchant_name, as the allowlist permits)
   and the candidates (`candidates`: opaque key and name); the task's static
   output schema; `store: false`; `max_output_tokens`. Nothing else: no
   tools, files, conversation state, user or organisation identifiers,
   metadata, IBANs, account numbers, counterparty names, balances, nor
   Ledger identifiers. The key goes only in the `Authorization` header.
3. **Structured output**: `text.format` is `json_schema` with `strict: true`
   and the task's schema. The copy sent keeps only the structure (types,
   properties, required, `additionalProperties: false`, `anyOf`) and drops the
   validation keywords the docs we could read do not confirm for strict mode
   (`uniqueItems`, length, range, item-count and `pattern`); the candidate-key
   pattern becomes an `enum` of the keys offered. The decision layer enforces
   every rule on the answer regardless. The answer is the text of the
   response's one `message` item; reasoning items are skipped.
4. **Errors** (the layer's kinds): only a 429 rate limit and a 503 overload
   are `retryable` (with `Retry-After`, seconds or date, at most 24 hours). A
   429 for quota, credits, spend or usage limits (by `error.code` or
   `error.type`) is `rejected`: the docs say retrying cannot help. 408, 502,
   529 and every other 5xx are not documented as pre-generation, so they are
   `unavailable` and not retried, as are network failures, malformed or
   oversized bodies, a `failed` or `incomplete` response and an error inside
   a 200. Other 4xx, a refusal and a content-filtered answer are `rejected`.
   Timeouts are the caller's context: the layer maps them to a timeout with
   no suggestion.
5. **No leaks**: error messages are fixed codes (`http_429`, `refusal`, ...);
   they never carry the request, the response body, the transport error (it
   holds the URL) or the key. The adapter has no logger and records no
   payload.
6. **Base URL** is `https://api.openai.com/v1` by default; a different one must
   be https, or http on a loopback host (tests), with no credentials in it, so
   the key cannot be sent in clear text over a network.
7. **Key lookup** is one function (`openAIKey` in `cmd/ledger/decisions.go`),
   called on every request. It reads the configuration's secret source
   (environment or key file) today; the sealed integration-secret storage
   (ADR-0066) replaces that function only. Without a key the adapter is not
   registered, so an enabled OpenAI task fails configuration check and startup
   with the key named.
8. The model identifier the API reports and the response id are recorded with
   the suggestion (the layer already does this). The model's output is a
   suggestion only; a failure yields none.

## Consequences

- OpenAI can be configured for the four tasks (consent still required per
  purpose). The Responses-enum decide backend is not used: the closed set is
  expressed through the key pattern in the schema and checked by the layer.
- Tests are offline: an `httptest` server replays hand-written fixtures in
  `testdata` (not live recordings), and the adapter is also driven through
  `decisions.Service` with the layer's test doubles. There is no separate
  shared conformance suite in L1 yet; those service-level tests are the
  conformance checks.
- Open: the unverified points in the research note, token cap tuning (`max_output_tokens`
  is 4000 so a reasoning model can finish), and the prompt wording, which is
  not tuned against real transactions.
