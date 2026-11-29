# ADR-0075: Optional matcher assist on the payment_matching task (X3)

Status: Accepted (2026-11-29)

## Context

ADR-0074 added the TypeSafe adapter behind the decision layer, with the `payment_matching` task, consent gate and field
allowlist, but nothing in the matching engine asked it: a TypeSafe answer could not reach the review queue. Decision
C-TS-unblock: off by default; selecting it is the operator's runtime consent; docs list exactly what is sent. ADR-0074 is not
rewritten; this note adds the link and changes nothing in the adapter.

## Decision

1. `automatch.Assist` is an optional engine option (`Options.Assist`, nil by default). For a transaction for which the run
   would create two or more new suggestions (an ambiguous pair set), the engine asks `Choose` once, up to
   `MaxAssistQuestions` (20) per run.
2. The question holds only the transaction's description and the candidates' commitment names (identifiers stay with the
   engine). The counterparty text, amounts, dates and accounts are not part of `Question`, so no configuration of the
   allowlist can send them from here.
3. A valid pick turns that one planned pair into a suggestion with origin `model_suggestion` and a reason naming provider,
   model and the provider's confidence, with the note that it is a hint. It never creates or confirms anything else. The
   store refuses automatic confirmation of that origin (existing `ErrAutoModel`).
4. `decisiontasks.MatchAssist` implements it on the live decision service (rebuilt when decision settings change; nil when no
   task is enabled). Every failure, a missing consent, a "no candidate" answer or a pick outside the candidates yields no
   suggestion; Ledger-side errors are logged without content and also yield none. The decision-layer suggestion row is a
   trace of the question and is closed (superseded) at once: the match queue is where people review.
5. Limitation: once pairs are suggested a later run does not see them as new, so a question that failed is not asked again
   unless the suggestions were dropped. No count of model suggestions was added to the run result or the API (no OpenAPI change).

## Consequences

Offline tests drive the engine, the decision service and the real TypeSafe adapter against an HTTP test double, including
malformed, failing and timed-out answers and a request-body check. The live behaviour of TypeSafe is unverified.
