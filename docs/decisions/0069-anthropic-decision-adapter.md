# ADR-0069: Anthropic decision adapter

Status: Accepted (2026-11-28); wire shapes unverified, see Limitations

## Context

Task L4 implements the Anthropic adapter of the decision-provider layer
(ADR-0060). Policy (consent, field allowlist, budgets, retries, output
validation) stays in `internal/domain/decisions`; the adapter only turns one
`decisions.Request` into one Anthropic call and the answer or failure back.

## Decision

1. `internal/providers/anthropic` implements `decisions.Provider`. One
   `Call` is one attempt: `POST {base}/v1/messages` with `x-api-key`,
   `anthropic-version: 2023-06-01`, no streaming, no `metadata`, no user or
   session identifier. Redirects are never followed, so the key cannot be
   forwarded.
2. **What is sent** (and nothing else): a fixed system instruction, and one
   JSON document in the user message holding the task name, the permitted
   fields the request already carries (description, amount, currency, booking
   date, merchant name, as the allowlist for this provider and purpose left
   them), the candidate names with opaque keys (`c1`, `c2`, ...), and the
   answer limits. The instruction marks the document as data. Never sent: the
   key outside the header, Ledger identifiers, IBANs, account numbers,
   counterparty names, balances.
3. **Structured answer**: the model is forced to call one tool,
   `record_decision`, whose `input_schema` is the task's static output
   schema; the tool call's input is the raw answer, which the service
   validates again against the schema and the candidates offered. Anything
   else (an error object in a 200, `max_tokens`, a refusal, no tool call) is
   an outage with no suggestion. The model's output is a suggestion only.
4. **Errors** map to the L1 kinds: 408, 429, 502, 503 and 529 are retryable
   (`Retry-After` seconds or date honoured, capped at 24 hours); 400, 401,
   403, 404, 413 and 422 are rejected; every other status, network failures
   and unreadable or malformed responses are unavailable (not retried). A 500
   is **not** retried. Timeouts and cancellation return the context's error,
   which the service turns into the timeout reason.
5. **Secrets and logging**: the adapter never logs. Error messages hold a
   status or a fixed phrase, never the response body, the URL, request
   content or the key. The key comes from a `KeyFunc` called per request;
   `cmd/ledger` passes `config.Decisions.APIKey("anthropic")`, the
   existing environment or file source. ADR-0066's sealed storage replaces
   that one function; the adapter is built only when a key is configured.
6. The default model is chosen by configuration (`decisions.tasks.*.model`);
   the adapter has none. The research note suggests `claude-haiku-5-5`.

## Limitations

- The verified research note (R5: request and response shapes, data-policy
  flags, error semantics, the possible retry exception for Anthropic's 500
  `api_error`) was **not available** to the implementer (the knowledge base
  held none of it). The shapes above follow Anthropic's public Messages API
  as known, are exercised only against local test doubles, and have **not**
  been checked against a live API or the note. Anthropic data-retention or
  training flags, if any exist, are not set. Re-check against R5 when it is
  supplied; the 500 decision (item 4) may change.
- No live call has been made; tests use fake keys and a local server.
- Prompt wording and `max_tokens` (512, 1024 for text) are untuned.
