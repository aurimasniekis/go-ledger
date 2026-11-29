# Matching rules

Optional rules (decision D9, ADR-0072) let you tell Ledger which bank transactions probably pay which commitment, beyond
what the built-in matching sees. They are for administrators only (an expression can hold bank-text fragments such as a
payee name).

A rule **only suggests**. It never relaxes a safeguard: an automatic confirmation still needs the same currency, the exact
amount (or your tolerance, short only), a booked transaction, a date within 3 days, exactly one candidate on each side
and nothing already assigned. A rule marked *confirming* only lets Ledger confirm the matches that rule made, through
those same checks. A description is never proof of a payment. Ambiguous matches stay visible in the review queue.

## Writing a rule

An expression is true or false for one *pair*: a transaction `tx` and an open commitment occurrence `occ`. Ledger asks
about every pair of an outgoing transaction and an open occurrence in the same currency whose dates are fewer than 14 days (at most 13) from
each other, so a rule should usually say something about the occurrence too.

| Variable | Members |
| --- | --- |
| `tx` | `amount` (exact decimal string, without sign), `currency`, `date` (`YYYY-MM-DD`), `status` (`booked` or `pending`), `description`, `counterparty` |
| `occ` | `commitment` (name), `amount`, `currency`, `due_date`, `planned_date` (empty without an active deferral plan) |

Amounts are strings, never numbers: compare them with `decimal_cmp(a, b)`, which returns -1, 0 or 1 and compares exactly.
Floating-point numbers are refused.

Allowed: `and`, `or`, `not`, `==`, `!=`, `<`, `<=`, `>`, `>=`, `+`, `-`, `%`, `contains`, `startsWith`, `endsWith`, `in [...]`,
`matches '<pattern>'` (a literal RE2 pattern of at most 200 bytes), `a ? b : c`, and the functions `lowercase(s)`,
`decimal_cmp(a, b)` and `days_between(from, to)`. Nothing else: no other functions, no loops, no I/O. An expression is at most
1000 bytes and 200 syntax nodes. A `matches` pattern may not repeat more than 50 times (`{n}`, `{n,m}`) and must stay under
1000 compiled instructions once repeats are expanded. A rule is checked when you save it; the error names the line and column.

Examples:

```
lowercase(tx.description) contains 'netflix' and occ.commitment == 'Streaming'
decimal_cmp(tx.amount, occ.amount) <= 0 and tx.counterparty startsWith 'ACME' and days_between(occ.due_date, tx.date) <= 10
tx.description matches '^ENERGY CO [0-9]+$' and occ.commitment == 'Electricity'
```

Try an expression without saving it: `POST /api/v1/rules/evaluate` with the expression and a sample `transaction` and
`occurrence`.

## What happens when a rule matches

- The pair becomes a suggestion with origin `auto_rule`, whose reason names the rule (`rule "<name>" matched; ...`) and lists
  the safeguards that failed. It never pays an occurrence until a person confirms it, or, for a *confirming* rule, until every
  safeguard passes (for example when a pending transaction books).
- A match a rule offers also counts as a candidate for ambiguity: if a payment could belong to two occurrences, neither is
  confirmed automatically.
- Disabling or archiving the rule drops the suggestions it made at the next matching run. Deleting it leaves them
  unattributed: the built-in checks then decide, so one can be confirmed when every safeguard passes and is dropped when
  it is no longer a candidate. A suggestion you touched is never dropped.
- A run spends at most 100 000 rule evaluations and 10 seconds on rules. When a rule fails on a pair, is skipped (it no
  longer compiles) or the run stops before reaching a pair, that pair is only suggested (failed safeguard
  `rules_incomplete`), never confirmed, and the suggestions of that rule are kept.
- That state is visible, never silent: the run's result (`POST /api/v1/payment-matching/runs`) and the latest-run state
  (`GET /api/v1/payment-matching/runs/latest`, OpenAPI `getLatestPaymentMatchingRun`) carry `rules_incomplete` and
  `rules_incomplete_reasons` (`evaluation_budget`, `time_limit`, `cancelled`, `evaluation_errors`, `rules_skipped`), and the
  web app shows them on the matches screen. The latest-run state is kept in memory: after a restart `ran` is `false`
  (unknown, not complete) until the next run, which follows every bank refresh that stored something.
- Rules run in ascending `priority` (default 100), then by ID.

## Managing rules

`/api/v1/rules` (OpenAPI: `listRules`, `createRule`, `getRule`, `updateRule`, `deleteRule`, `archiveRule`, `unarchiveRule`,
`evaluateRule`) with grants `rules:read` and `rules:write`. Making a rule confirming, changing a confirming rule's expression,
priority or purpose, enabling it and unarchiving it are *sensitive writes*: they need the root token or a recently
authenticated session, and are not available through MCP. Everything is audited by name only (`rule.created`,
`rule.updated` with the member names, ...); the audit log never holds an expression.

Only the `matching` purpose exists; categorisation rules are not supported yet.
