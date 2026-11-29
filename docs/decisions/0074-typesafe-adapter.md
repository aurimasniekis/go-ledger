# ADR-0074: TypeSafe System One decision-provider adapter

Status: Accepted (2026-11-29)

## Context

Task L5 adds the TypeSafe adapter to the decision-provider layer (ADR-0060).
Its facts, sources and the list of what is not verified are in
[docs/research/typesafe-api.md](../research/typesafe-api.md); the OpenAPI
document was re-read raw on 2026-11-29 and confirmed the request and response
schemas used here. Decision C-TS-unblock: the adapter ships off by default and
selecting it is the operator's runtime consent. No live call, sign-up or key
was used.

## Decision

1. `internal/providers/typesafe` implements `decisions.Provider` for **decide
   tasks only** (`POST {base}/v1/systemone`, default base
   `https://api.typesafe.ai`, bearer key, one attempt per call). The API has no
   text endpoint, so a generate task (alerts) is refused before sending.
2. **Off by default.** The adapter is built only when a key is set, and used
   only when a task names `typesafe` and a consent for (typesafe, purpose)
   exists. Nothing else enables it.
3. **What is sent.** Only what the decision layer's request holds, i.e. the
   fields the task's allowlist permits. By default that is `description`,
   `merchant_name` and `candidate_names`; `amount`, `currency` and
   `booking_date` are sent only if the operator adds them. IBANs, account
   numbers, counterparty names and balances are never sent. The body holds
   `model`, a `state` object with those field values and a `candidates`
   object (opaque keys `c1`, `c2`... mapped to candidate names: Ledger's
   identifiers never leave the process), and fixed question text. No assets,
   no images, no Danger-Zone headers, no user or metadata members. The API key
   goes only in the `Authorization` header.
4. **Model.** The task's configured model, else the pinned `jev-1.14.0`.
   Aliases (`jev-latest`) move without a code change; the response's versioned
   model id is recorded on the suggestion.
5. **Questions and thresholds in code.** A one-choice task asks a `choice`
   question over the candidates plus a companion `noul` ("does any candidate
   apply?"), as TypeSafe advises instead of a "none of the above" option.
   The suggestion is the top choice only when the noul is at least 0.7
   (`YesThreshold`, a tunable starting value, not an API limit); otherwise the
   output is "no candidate" (`choice: null`). Confidence is the lesser of the
   noul and the top choice probability. A multi-choice task (label
   suggestions) asks one `noul` per candidate, keeps those at or above 0.7,
   ordered by probability and cut to the task's maximum. The model's output
   is a suggestion a person reviews; it never proves a payment. Probabilities
   are only required to lie in 0 to 1: they sum to approximately one and are
   never checked to sum exactly.
6. **Error mapping.** 429, 529, 408, 502 and 503 are `retryable` (with
   `retry-after-ms` or `Retry-After` when present, capped at 5 minutes; the
   API is not documented to send either); 400, 401, 403, 404, 413, 415 and 422
   are `rejected`; 500, 504, any status the documentation does not list,
   network failures, timeouts, redirects, oversized or malformed bodies and a
   200 whose answers are missing, mistyped, out of range or name unknown
   candidates are `unavailable` (never retried; the request may have been
   processed). The 500/504 choice is a conservative default where the
   documentation is silent.
7. **No leaks.** Errors and the optional debug log carry a status and a fixed
   label only: never a body (400 and 422 can echo input), URL, key or request
   content. Redirects are not followed, so the key cannot reach another host.
   The key is read per call through one function and is not stored by the adapter.

## Consequences

- Offline tests use an `httptest` double and fixtures shaped from the OpenAPI
  schemas and run the adapter behind the real decision service. Real behaviour
  against TypeSafe is unverified until an operator runs it with their own key.
- Open: rate-limit numbers (console only) are unknown; the per-call concurrency
  cap is the decision layer's monthly cap and retries, not a TypeSafe-specific
  limit. Server timeout behaviour, 5xx codes and error bodies other than 400/422
  are undocumented. Quality on bank descriptions, non-English text and numbers
  is unmeasured. Retention and training terms are TypeSafe's (see the research
  note, facts 22 to 25); the operator must re-read them when granting consent.
- One `noul` per candidate makes a label suggestion cost one question per
  candidate (up to 200); cheap at the published price but large requests.
