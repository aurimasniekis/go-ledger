# ADR-0077: TypeSafe adapter: near-tie threshold, status-first errors and one 500/504 retry

Status: Accepted (2026-11-29)

## Context

The staff review of the TypeSafe adapter (ADR-0074, PR #225) raised three
gaps. A near tie between two candidates was offered as a suggestion. A non-200
body was read before its status was classified, so an oversized or failing
body could turn a retryable 429 or 529 into a non-retryable error. And a 500 or
504 was never retried, although decide is a stateless read and repeating it
cannot change anything Ledger relies on.

This ADR amends ADR-0074 items 1, 5 and 6. The rest of ADR-0074 stands. Its
item 7 is reworded only: the key is "not stored by the adapter".

## Decision

1. **Near-tie threshold (amends ADR-0074 item 5).** In a one-choice task the
   top candidate is suggested only when the `noul` is at least 0.7 and the
   top probability is at least 0.6 (`MinTopProbability`) and leads the
   runner-up by at least 0.2 (`MinChoiceMargin`). Otherwise the answer is
   `choice: null` with confidence 1 minus the top probability. For example,
   c1 at 0.51 against c2 at 0.49 gives no suggestion. With probabilities that
   sum to about one, the 0.6 rule is the one that applies in practice: a top
   probability of at least 0.6 leaves at most 0.4 for the runner-up, so the
   margin is at least 0.2 anyway. The margin rule guards answers that are not
   normalised. All three values are conservative starting values for the
   reviewer to tune; they are not API limits.
2. **Status-first classification (amends ADR-0074 item 6).** A non-200 answer
   is classified from its status alone, before its body is read. The body is
   never used, so an oversized or failing body cannot change the outcome: a 429
   or 529 stays `retryable`. Only a 200 body is read, and a read failure or an
   oversized 200 remains `unavailable`.
3. **One retry of 500 and 504 (amends ADR-0074 item 6).** The adapter repeats
   the call once, after 250 ms (`DefaultRetryDelay`), for a 500 or 504 only. The
   pause is cut short by the caller's context, and a cancelled context makes no
   second request. If the retry also fails, the result is `unavailable`. The
   reasons: decide is stateless and read-only, so repeating it has no effect
   Ledger depends on, and a single bounded retry handles a transient gateway
   failure without retrying in a loop. Every other status is still left to the
   decision layer, whose retry policy does not change. A call therefore makes at
   most two HTTP requests.
4. **Permitted fields only (defence in depth).** `buildRequest` refuses any
   field that `decisions.IsPermitted` does not list. That allowlist already
   excludes the fields decision D13 excludes, and it also refuses unknown
   field names. The decision layer still filters first; this check is a second
   line.
5. **Logging.** The one debug line per call also records `retried`, so a
   retried call is visible. It still carries the status and a fixed label only.

## Consequences

- Offline tests cover each point: the near-tie fixture (c1 0.51, c2 0.49) gives
  `choice: null`; a 429 or 529 with an oversized or failing body is
  `retryable`; a 500 or 504 is retried once and then succeeds or yields
  `unavailable`; a cancelled context makes no second request; an excluded or
  unknown field is refused before any request; and the debug line shows
  `retried=true` after a retry.
- Not verified against TypeSafe. The OpenAPI document does not document 500 or
  504 behaviour, so the retry is a judgment call that an operator can revisit
  once real traffic shows how those statuses occur.
- Each `Call` can now make two HTTP requests for a 500 or 504. Whether the
  decision layer's monthly cap counts those as one call or two was not checked
  here.
- The thresholds (0.7, 0.6, 0.2) are not tuned on real data. Their effect on
  suggestion quality is unmeasured.

Related: [ADR-0074: TypeSafe System One decision-provider adapter](0074-typesafe-adapter.md).
