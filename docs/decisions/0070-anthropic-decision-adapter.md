# ADR-0070: Anthropic decision adapter

Status: Accepted (2026-11-28); wire shapes verified against the public documentation on 2026-11-28 (docs/research/anthropic-api.md), not against a live API

## Context

Task L4 implements the Anthropic adapter of the decision-provider layer
(ADR-0060). Policy (consent, field allowlist, budgets, retries, output
validation) stays in `internal/domain/decisions`; the adapter only turns one
`decisions.Request` into one Anthropic call and the answer or failure back.

## Decision

1. `internal/providers/anthropic` implements `decisions.Provider`. One
   `Call` is one attempt: `POST {base}/v1/messages` with `x-api-key`,
   `anthropic-version: 2026-10-21` (no `temperature`, `top_p` or `top_k`: removed in that version), no streaming, no `metadata`, no user or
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
3. **Structured answer**: one tool, `record_decision`, whose `input_schema` is
   the task's static output schema, with `tool_choice: {"type":"auto"}` and a
   system instruction to call it once. Forced tool use (`any`/`tool`) is
   rejected by some current models, `auto` is accepted by all (research fact 5). The tool
   call's input is the raw answer, which the service validates again against
   the schema and the candidates offered. Anything else (an error object in a
   200, `max_tokens`, `refusal`, `model_context_window_exceeded`, a text-only
   reply, no tool call) is an outage with no suggestion. Structured outputs
   (`output_config.format`) were not used because the supported schema
   features could not be verified. The model's output is a suggestion only.
4. **Errors** map to the L1 kinds, following the documented client rules
   (follow `x-should-retry` and `retry-after`): `x-should-retry: false` is never
   retried; 429 and 529 are retryable (`Retry-After` seconds or date honoured,
   capped at 24 hours) except the 429 that reports the monthly spend cap
   (`enforced_spend_limit_reached`), which is rejected (the L1 contract lists
   spend limits as rejected); 408 is retryable; 500,
   502, 503 and 504 are retried **only** with `x-should-retry: true`
   (conservative, unverified: the docs say "retry unless false" for 500 only);
   400, 401, 402, 403, 404, 413 and 422 are rejected; every other status,
   network failures and unreadable or malformed responses are unavailable (not
   retried). Timeouts and cancellation return the context's error, which the
   service turns into the timeout reason.
5. **Secrets and logging**: the adapter never logs. Error messages hold a
   status or a fixed phrase, never the response body, the URL, request
   content or the key. The key comes from a `KeyFunc` called per request;
   `cmd/ledger` passes `config.Decisions.APIKey("anthropic")`, the
   existing environment or file source. ADR-0066's sealed storage replaces
   that one function; the adapter is built only when a key is configured.
6. The default model is chosen by configuration (`decisions.tasks.*.model`);
   the adapter has none. Verified: `claude-haiku-5-5` supports tool use, and per the define-tools page forced tool use (`tool_choice` `tool`/`any`); the adapter still sends `tool_choice: auto`.

## Verified and unverified

Verified on 2026-11-28 against Anthropic's public documentation, with sources
and dates in `docs/research/anthropic-api.md`: endpoint, headers, version
values, the `temperature` removal, tool definitions and `tool_use` blocks,
`tool_choice` support, stop reasons, error types and statuses, `x-should-retry`,
`retry-after`, the spend-cap 429 and the rate-limit headers.

Unverified (kept listed, with the conservative behaviour in place): the
retryability of 502, 503 and 504 and whether a failed call generated output;
which JSON Schema features `output_config.format` accepts; any request flag for retention
or training (none found, none set; retention follows the organization's
arrangement); the lifetime of `2023-06-01`; the refusal and `usage` bodies.

## Limitations

- No live call has been made; tests use fake keys, a local server and
  fixtures shaped from the documentation.
- Prompt wording and `max_tokens` (512, 1024 for text) are untuned. With
  `tool_choice: auto` a model may answer in text; that costs a call and
  yields no suggestion, never a wrong one.
