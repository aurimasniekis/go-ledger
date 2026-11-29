# TypeSafe System One matcher assist (optional)

Ledger can ask TypeSafe System One which of several commitments a bank payment most likely belongs to. It is **off by
default**, optional and never decides anything: its answer is a *suggestion* you review, like any other match
suggestion. Research notes: [docs/research/typesafe-api.md](research/typesafe-api.md). Design:
[ADR-0074](decisions/0074-typesafe-adapter.md) (the adapter) and [ADR-0075](decisions/0075-typesafe-matcher-assist.md)
(the link to payment matching).

## What it does

During an automatic matching run, for a transaction that has **two or more candidate occurrences** (the built-in rule
cannot tell them apart), Ledger asks the `payment_matching` decision task. If the provider names one of the candidates,
that pair is stored as a suggestion with origin `model_suggestion`; the other candidate pairs stay ordinary rule
suggestions. Then:

- A model suggestion can never be confirmed by automation (store guard `ErrAutoModel`); only you can confirm it. It never
  marks anything paid by itself, and the D9 safeguards and the description score are unchanged.
- Any failure (timeout, outage, rate limit, rejected or malformed response, no consent, task off, "none of these", or a
  pick that is not one of the candidates) means **no suggestion**: the matching run carries on with the rule suggestions
  and a failed question never fails the run. The reason is not retried later: once the pairs are suggested, a later run no
  longer sees them as new.
- At most 20 transactions are asked per run.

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
request body is checked in the tests (`internal/domain/automatch/assist_typesafe_test.go`). `effective_fields` on
`GET /api/v1/decision-tasks/payment_matching` reports what would be sent.

Errors and logs carry a status and a fixed label only: never the key, a request or a response body.

## Limits

Not verified against the live service (no key or live call was used): quality on bank descriptions, rate limits, retention.
The similarity of descriptions is never proof of a payment.
