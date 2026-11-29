# TypeSafe System One matcher assist (optional)

Ledger can ask TypeSafe System One which of several commitments a bank payment most likely belongs to. It is **off by
default**, optional and never decides anything: its answer is a *suggestion* you review, like any other match
suggestion. Research notes: [docs/research/typesafe-api.md](research/typesafe-api.md). Design:
[ADR-0074](decisions/0074-typesafe-adapter.md) (the adapter) and [ADR-0078](decisions/0078-typesafe-matcher-assist.md)
(the link to payment matching).

## What it does

After an automatic matching run has written its own results (confirmations and suggestions), Ledger asks, **in the
background**, the `payment_matching` decision task about each transaction that has **two or more candidate
occurrences** (the built-in rule cannot tell them apart). The refresh, the import and the run never wait for it. If the
provider names one of the candidates, that pair's pending suggestion is replaced by one with origin `model_suggestion`;
it keeps the engine's reason (the safeguard codes and the similarity hint) and the rule link, and adds the model's name
and confidence. The other candidate pairs stay ordinary rule suggestions. Then:

- A model suggestion can never be confirmed by automation (store guard `ErrAutoModel`); only you can confirm it. It never
  marks anything paid by itself, and the D9 safeguards and the description score are unchanged.
- Any failure (timeout, outage, rate limit, rejected or malformed response, no consent, task off, "none of these", or a
  pick that is not one of the candidates) means **no suggestion**: the rule suggestions stay and a failed question never
  fails or delays the run.
- Only one pass is open at a time. A run that finishes while a pass is open starts nothing: its groups join the queue. A
  pass stops after the first outage, timeout, rate limit, refusal by the provider (for example a revoked key), exhausted
  budget, missing consent or disabled task, under one overall deadline (2 minutes), and asks at most 20 transactions.
  After a stop the next pass starts only from a later run, once that pass has ended. Questions that were not answered
  because of an outage, the cap or the deadline are asked again in a later pass (kept in memory, at most 100 groups and 3
  outage attempts each; a restart forgets them). A refusal, a missing consent, a disabled task or an exhausted budget is
  not queued. A question answered with "none of these" is not asked again, and suggestions that existed before a restart
  are not re-asked.
- Before it asks, and again before it stores a pick, Ledger re-reads the transaction's matches. If the transaction has a
  confirmed match, or any of its suggestions was changed by a person or a run, nothing is sent and nothing is stored.
- The engine may drop (never confirm) a model suggestion that it stored itself and nobody touched once the pair is no
  longer a candidate (for example you confirmed the sibling), like its own rule suggestions. A model suggestion you
  touched is never dropped.
- Every question is counted in `ledger_decision_questions_total` (task `payment_matching`; outcome `asked`, `skipped` or
  `failed`), and a failure logs its reason code (for example `no_consent`, `timeout`) so a wrong key, a missing consent or an
  exhausted budget shows in the logs and metrics. The run result and API carry no count of model suggestions.

## Turning it on (and how consent is recorded)

1. Set the TypeSafe key (`decisions.providers.typesafe.api_key`, or `LEDGER_DECISIONS_PROVIDERS_TYPESAFE_API_KEY` or its
   `_FILE` form). Without a key the adapter is not built.
2. Enable the task: `decisions.tasks.payment_matching` with `provider: typesafe`, a model, and `enabled: true`.
3. Record your consent for (`typesafe`, `payment_matching`) through `/api/v1/decision-consents` (or the Decision
   settings screen). The consent is stored with the fields it covers and audited. Widening the fields later needs a new
   consent. Without a consent nothing is sent.

Selecting TypeSafe is your decision to send the fields below to a third party. TypeSafe's retention and training terms are
its own (research note, facts 22 to 25): read them before consenting.

## Exactly what is sent

By default, per question, to `POST https://api.typesafe.ai/v1/systemone`:

| Sent | Notes |
| --- | --- |
| The transaction **description** | The bank's description text of the one transaction. |
| The candidate commitments' **names** | Mapped to opaque keys `c1`, `c2`, ...; Ledger's identifiers never leave the process. |
| The model name and fixed question text | No instructions of yours, no images, no metadata. |
| The API key | Only in the `Authorization` header. |

**Never sent:** the counterparty name, IBANs and account numbers, balances, amounts, currencies and dates (unless you add
`amount`, `currency` or `booking_date` to the task's `fields` and consent again; the matcher does not supply them
today), transaction, occurrence, commitment and account identifiers, other transactions, credentials of any kind. The
request body is checked in the tests (`cmd/ledger/matching_typesafe_test.go`). `effective_fields` on
`GET /api/v1/decision-tasks/payment_matching` reports what would be sent.

Errors and logs carry a status and a fixed label only: never the key, a request or a response body.

## Limits

Not verified against the live service (no key or live call was used): quality on bank descriptions, rate limits, retention.
The similarity of descriptions is never proof of a payment.
