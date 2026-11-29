# ADR-0078: Optional matcher assist on the payment_matching task (X3)

Status: Accepted (2026-11-29)

## Context

ADR-0074 added the TypeSafe adapter behind the decision layer, with the `payment_matching` task, consent gate and field
allowlist, but nothing in the matching engine asked it: a TypeSafe answer could not reach the review queue. Decision
C-TS-unblock: off by default; selecting it is the operator's runtime consent; docs list exactly what is sent. ADR-0074 is not
rewritten; this note adds the link and changes nothing in the adapter.

A model question takes seconds and can hang. The refresh path (import, matching, alerts) must never wait on one, and a
model must never delay a confirmation the rules already decided.

## Decision

1. `automatch.Assist` is an optional engine option (`Options.Assist`, nil by default). It is asked **in the background,
   after a run has written everything**: the run applies its rule actions first, releases its lock and returns; a goroutine
   then asks, in one open pass at a time, outside the engine lock (like `decisiontasks.Trigger`). The run result counts only what the
   run itself wrote.
2. A pass asks about each transaction for which the run created two or more suggestions, at most `MaxAssistQuestions` (20)
   per pass, under one overall deadline (`Options.AssistDeadline`, default 2 minutes; each question is also bounded by the
   decision task's timeout). `Choose` returns a closed `Outcome`; **timeout, rate_limited, unavailable, provider_rejected
   (a revoked or wrong key), budget_exhausted, no_consent, disabled and error stop the pass** (asking again now would fail the same way) and are logged once by code.
3. The question holds only the transaction's description and the candidates' commitment names (identifiers stay with the
   engine). The counterparty text, amounts, dates and accounts are not part of `Question`, so no configuration of the
   allowlist can send them from here.
4. A valid pick **re-origins** the still-pending suggestion: the origin of a match never changes (store trigger), so the
   engine rejects its own untouched rule suggestion for that pair (D33 allows this) and creates the pair again with origin
   `model_suggestion`, state `suggested`. The two writes wait for the engine lock, which a run holds only while it writes. Before
   asking, and again under the engine lock before the rejection, the pass re-reads the transaction's matches and skips it
   when it has a confirmed match or any group suggestion is no longer pending at the version written (so the description
   of a resolved transaction is not sent; a person's confirmation does not take the engine lock, so a pick can still land in
   the few milliseconds between that check and the write, and the next run then drops it under item 8's rule for untouched
   model suggestions). If a person
   touched the picked suggestion meanwhile the store refuses on its version and nothing changes; if the second write fails the rule
   suggestion is restored, and if that fails too the next run suggests the pair again (an engine rejection never blocks a
   pair). The store refuses automatic confirmation of the origin (`ErrAutoModel`).
5. **The engine's reason and the rule link stay.** The model pick keeps the `RuleID` and the engine's reason whole (D9 codes,
   the similarity hint, `rule "..." matched`) and appends a trailing part `[model suggestion: provider, model, confidence
   C]`. Only that part is shortened to fit the 500-character limit. The match screen reads the marker apart
   (`plainReason`), so the ambiguity and safeguard sentences show for the picked pair as for its sibling.
6. `decisiontasks.MatchAssist` implements it on the live decision service (rebuilt when decision settings change; nil when no
   task is enabled). It feeds the existing meter (`ledger_decision_questions_total`, task `payment_matching`, outcomes
   `asked`, `skipped` for off, no consent and budget, `failed` for the rest) and logs the decision layer's closed reason code,
   never content. The decision-layer suggestion row is a trace of the question and is closed (superseded) at once: the match
   queue is where people review.
7. **Re-asking.** **Passes are coalesced.** At most one pass is open; a run that ends while one is open appends its
   groups to the queue and starts no goroutine, and a run with no groups and an empty queue starts none. After a stopping
   outcome the next pass starts only from a later run, once that pass has ended, so queued runs never ask all at once after
   an outage. A group that was not answered because of a transient outage (timeout, rate limit, unavailable), the cap or
   the deadline waits in the bounded **in-memory** queue (100 groups, at most 3 outage attempts each) and is asked first in
   that pass. A group stopped by a provider refusal, no consent, a disabled task or the budget is not queued.
   A restart forgets the queue, and a pair left as a rule suggestion by an answered question ("none of these") is not asked
   again. Re-asking suggestions from before a restart would need the original reasons and a decision-record lookup and is not done.
8. **The engine drops its own stale model suggestions** (decision C-X3d, a D33 reading). A model suggestion that the
   system created and no person touched is dropped (rejected, never confirmed) once its pair is no longer a candidate, like
   the engine's own rule suggestions; one a person touched is never dropped. Without this a suggestion stayed next to a
   person's confirmation of the sibling.
9. **Shutdown.** The assist context is the one the shutdown loop cancels (with the enrichment), so a stop without a signal
   does not wait out a pass deadline before the database closes.
10. No count of model suggestions was added to the run result or the API (no OpenAPI change).

## Consequences

Offline tests drive the engine (slow assist, coalescing, cap, outage stop and retry, refusal, deadline, shutdown, restore),
the same cases against the real store with versions enforced (re-origin, settled sibling, refusal, restore, drop), the decision service
and the real TypeSafe adapter against an HTTP test double, including malformed, failing and timed-out answers, metering and
a request-body check. The live behaviour of TypeSafe is unverified. The re-origin is two store writes, not one
transaction; the failure windows above are covered by the restore and the next run.
