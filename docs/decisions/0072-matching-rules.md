# ADR-0072: Optional expr-lang matching rules (X2b)

Status: Proposed (2026-11-29). The rule semantics follow operator decision D9 and ADR-0066 point 8 (rules) and are not open.
The limits, the rule window, the evaluation budget and the reading of "confirming" in the Decision section are
implementation choices no operator decision covers; they are listed for the operator under Consequences.

## Context

Decision D9 lets "expr-lang rules ... create suggestions, and auto-confirm only if the user marks the rule as confirming".
ADR-0039 built the automatic matching engine and left rules as task X2b. ADR-0066 fixed the shape of `/api/v1/rules` (a
collection with ULIDs, `version`, merge patch, `expression` compiled at write time, `purpose`, `confirming`, `priority`,
`enabled`, archive-first, grant `rules` for administrators only, writes that confirm are sensitive and not exposed through
MCP) and left the language, the evaluation and the dry run to this task. Rules read bank text (the description and the
counterparty need `banking:read` and are withheld from read-only users, D28 and D29), so the whole resource is
administrator-only and the audit log must never hold an expression. A description-similarity score never proves a payment
(D9); a rule is the person's own statement, and it still does not relax a safeguard.

## Dependency

- **Library:** `github.com/expr-lang/expr`, pinned at **v1.18.1** (the latest release on the Go module proxy on
  2026-11-29, published 2026-11-22; the module requires Go 1.18 and has no further dependencies).
- **Licence:** **MIT** (read from the module's `LICENSE`, "Copyright (c) 2018 Anton Medvedev"). MIT is permissive and compatible
  with Apache-2.0: it can be linked into an Apache-2.0 binary, and its copyright and permission notice must ship with
  binaries and images, as ADR-0003 and ADR-0018 already require for every third-party licence (the licence report is OP4).
  No `NOTICE` file is needed (MIT has no NOTICE obligation).
- The library is pure Go, so builds stay CGO-free. `go.sum` pins its hash; the version is exact in `go.mod`.
- **What expr-lang is not trusted with.** It is a general expression engine with builtins, closures, ranges and a regular
  expression operator. Its own compile options (`DisableAllBuiltins`, `MaxNodes`, the VM's memory budget) are used, but the
  sandbox is an **allowlist over the syntax tree** that Ledger checks before compiling, so a feature added by a later expr-lang
  release stays refused until this ADR is amended.

## Decision

1. **Layout.** `internal/domain/rules` holds the rule type, its validation, the sandbox and the evaluation (it imports no
   store and no HTTP); `internal/store/rules` persists rules (migration `0035_matching_rules`); `internal/httpapi/rules.go`
   is the API. `internal/domain/automatch` takes the compiled rules in its snapshot, and the engine reads them through
   `automatch.Options.Rules`.
2. **Language.** An expression is a boolean over two variables:
   - `tx`: `amount` (the magnitude as an exact decimal string), `currency`, `date` (`YYYY-MM-DD`), `status` (`booked` or `pending`),
     `description`, `counterparty`;
   - `occ`: `commitment` (the name), `amount` (exact decimal string), `currency`, `due_date`, `planned_date` (empty without an
     active deferral plan).
   Allowed: string, integer and boolean literals; lists of them for `in`; `and or not`, `== != < <= > >=`, `+ - %`, `contains
   startsWith endsWith`, `matches` with a literal pattern of at most 200 bytes (RE2, linear time), `in`, the conditional
   operator, and exactly three functions: `lowercase(s)`, `decimal_cmp(a, b)` (exact comparison of two decimal strings: -1, 0 or
   1) and `days_between(from, to)`. **Money is never a number:** floating-point literals are refused, amounts are strings
   compared with `decimal_cmp`, and amounts of different currencies are never combined (a rule compares `tx.currency` and
   `occ.currency` itself; the engine only asks about pairs in the same currency, D5).
3. **Sandbox.** Refused at write time (400 `validation_failed` on `expression` with the line and column): every function not in
   point 2 (so no builtin: `len`, `all`, `map`, `filter`, `sum`, `reduce`, `now`, ...), closures and loops, nil, maps, slices, `let`,
   `$env` and any variable but `tx` and `occ`, the range, power, division and null-coalescing operators, optional and dynamic
   member access, and a `matches` pattern that is not a short literal. The type check of expr-lang then runs against the typed
   environment, so an unknown member or a non-boolean result is a compile error. There is no I/O: the environment holds
   strings only and the functions are pure. Evaluation is **bounded**: an expression is at most 1000 bytes and 200 syntax nodes,
   the VM has a memory budget of 10 000, `description`, `counterparty` and the commitment name are cut to 512 bytes, and without
   loops the work is proportional to the node count. A `matches` pattern is a literal of at most 200 bytes that is also parsed,
   simplified (which expands repeats) and compiled when the rule is written, and refused with the same structured error when
   its program has more than 1000 instructions or any repeat count (`{n}`, `{n,m}`) exceeds 50: RE2 is linear in the text, but
   a 200-byte pattern of nested large repeats cost about 35 ms per evaluation, which the node and memory limits do not
   bound. A whole run makes at most 100 000 rule evaluations (a rule is asked once per pair of an open occurrence and an
   outgoing transaction in the window) and spends at most 10 seconds evaluating (`RuleRunDeadline`); it also stops between
   two evaluations when its context ends. Reaching any of these stops evaluating and is treated like the budget (see point 5). An evaluation error (`decimal_cmp` on text that is not a decimal) is "no match" and counts as an error; its message is
   one of the functions' fixed texts and never quotes a value.
4. **What a rule does.** The engine asks the rules about a pair (transaction, open occurrence) that is eligible: an outgoing,
   booked or pending, not-yet-assigned transaction in the occurrence's currency, dated **fewer than 14 days** (at most 13)
   from the due date or an active plan's planned date (half the shortest month, so that a monthly commitment's neighbouring occurrences do not
   both become candidates for one payment), and not a pair a person closed (D33). A rule that matches makes the pair a
   **candidate**, even outside the built-in 7-day window and 10% band. Then the unchanged safeguards of ADR-0039 point 4 apply to
   every candidate, whichever rule found it, so a rule-only pair (outside the window or band) fails them by construction and
   is a **suggestion** with origin `auto_rule`, the reason `rule "<name>" matched; automatic match not confirmed: <failed
   safeguards>; description similarity ... (a hint only)`, and a link to the rule. Rule candidates count toward ambiguity
   (`several_transactions`, `several_occurrences`, `transaction_has_open_match`), so a rule that offers a second occurrence for a
   payment stops the built-in rule from confirming the first one: both stay visible for review.
5. **What "confirming" means.** A rule never relaxes a safeguard and never confirms on its own. The flag decides only which
   rule-attributed matches the engine may confirm:
   - for a pair the built-in rule already considers, a rule that is **not** confirming changes nothing (the built-in rule
     confirms it, unattributed, exactly as before X2b); the first matching **confirming** rule (by priority, then ID) is named
     in the match when every safeguard passes, and the match records it;
   - a suggestion a rule made is confirmed later (a pending transaction booked in place, ADR-0039 point 5) **only** when
     the rule is still active and confirming; otherwise it stays in the review queue for a person, even when every safeguard
     now passes;
   - the store reads the rule again in the write transaction that confirms (a suggestion, or a new confirmed match made on
     behalf of a rule): a rule that is not enabled, is archived, deleted or no longer confirming at that moment refuses the
     confirmation (`ErrAutoRule`), whatever the run's snapshot said; the engine then leaves a suggestion;
   - a suggestion whose rule was disabled or archived is dropped like any stale suggestion of the engine's own (and is never
     confirmed). A suggestion whose rule was **deleted** has no rule any more (`rule_id` is NULL): it is unattributed, so the
     built-in rule applies to it as to any suggestion of the engine's own: it can be confirmed when every safeguard passes
     and is dropped when it is no longer a candidate;
   - a pair a rule could not judge (an evaluation error, a stored expression that no longer compiles, or a run stopped by
     the budget, the deadline or its context before it reached the pair) may be ambiguous in a way the rule would have shown.
     Its transaction and occurrence are marked, and a marked pair is **only suggested**, with the failed safeguard
     `rules_incomplete`, never confirmed. Suggestions are kept (not dropped) only for the rule that failed, was skipped or was
     not reached, so one rule that always fails does not stop the drops of every other stale suggestion.
   Model suggestions are untouched (D9); the store's guards of ADR-0035 still hold every automatic write.
6. **Priority.** Rules are evaluated in ascending `priority` (0 to 1000, default 100), then ID. For a rule-only pair the first
   matching rule is named in the reason and the link.
7. **Storage.** `matching_rules` (ULID, `name` unique ignoring case with archived ones included, `expression` at most 1000
   bytes, `purpose` (`matching` only), `confirming`, `priority`, `enabled`, `archived_at`, `version`, timestamps) and
   `payment_match_rules` (the rule that made a match; `rule_id` becomes NULL when the rule is deleted, which the engine reads as
   "unattributed": point 5). `payment_matches` is not altered. Fixture `0034_integration_secrets` accompanies it.
8. **API.** `/api/v1/rules` (list with `archived`, `enabled`, `confirming`, `purpose` and `name[prefix]` filters and cursor
   paging; create), `/rules/{id}` (get, merge-patch, delete with `If-Match`), `/rules/{id}/archive` and `/unarchive`, and the dry run
   `POST /rules/evaluate` (an expression and a sample `transaction` and `occurrence`; compile errors are 400, an evaluation error
   is a 200 with `matched: false` and its message; nothing is stored or audited). Grants: `rules:read` and `rules:write`, administrators
   only (the grant was declared by ADR-0021). Sensitive writes (ADR-0066 point 19) are: creating a confirming rule, changing
   `confirming` to true, changing `expression`, `purpose` or `priority` of a confirming rule, enabling one, and unarchiving one; they need the root
   token (403 `root_token_required`) or a recently authenticated session (403 `reauthentication_required`), and the routes are not
   exposed through MCP (no MCP tool exists for rules). Archiving, deleting, editing a rule that is not confirming and turning
   `confirming` off are ordinary `rules:write` writes.
9. **Audit.** `rule.created`, `rule.updated` (member names only), `rule.archived`, `rule.unarchived` and `rule.deleted`, targeting the
   rule, with `confirming` and `via`. The audit log never holds an expression, a name or a transaction. A match a rule
   made is audited as the system like every automatic match (`payment_match.*`); its reason, visible with `commitments:read`,
   names the rule's own label, never the expression or bank text.
10. **Purpose.** ADR-0066 names `matching` and `categorisation`. Only `matching` is accepted: nothing evaluates categorisation rules
    yet, and storing one that is silently ignored would mislead. The schema and the API refuse any other value.

## Why

- An allowlist over the tree, not a deny list over expr-lang's features: the sandbox then does not depend on what the library
  adds later, and the error positions are ours to give.
- Strings and `decimal_cmp` keep the float ban (ADR-0005) intact for a language whose numbers are floats.
- Letting rules widen candidates, not relax safeguards, is the only reading that keeps D9's list intact and still gives a rule
  something to do: a payment the built-in band cannot see (a bill that varies, a payment weeks late) becomes a visible
  suggestion with the rule named. Counting rule candidates for ambiguity errs towards showing more to the person.
- Tying the confirmation of a rule's own suggestion to its rule being active and confirming means switching a rule off
  takes effect on what it suggested, and a person's choice of "confirming" is honoured exactly where the rule acted.

## Consequences

- **For the operator (proposed, not decided):** the language and its allowlist (point 2), the limits (1000 bytes, 200 nodes,
  512-byte texts, 1000 instructions per pattern and 1000 per expression and repeat counts of 50, 100 000 evaluations and 10 seconds per run),
  the rule window (fewer than 14 days), that rule candidates count toward ambiguity, the
  reading of "confirming" in point 5, the sensitive-write list (ADR-0066's, applied as written), `purpose` limited to
  `matching`, and names (not expressions) in match reasons.
- **Writing a rule:** a rule should compare occurrence fields (`occ.commitment`, `occ.amount`) as well as the transaction, since it
  is asked about every pair in the window: `lowercase(tx.description) contains 'netflix'` alone is a candidate for each open
  occurrence within 13 days. See docs/rules.md.
- **Open:**
  - categorisation rules (no engine consumes them);
  - a CLI (`ledger rules ...`), MCP read tools for non-confirming rules and the Terraform resource: the Go client has every
    operation, and the OpenAPI document is complete;
  - a single evaluation cannot be interrupted (expr-lang's VM has no hook for it): the bound on a run is the pattern limits of
    point 3 (each pattern, and all patterns of one expression together, at most 1000 instructions), which keep one evaluation to milliseconds (an expression of many capped patterns still costs tens of them), and the run's deadline and cancellation between evaluations: the deadline is the bound. The consequence: a costly rule can use up the run's time, after which the run stops evaluating and auto-confirmation stops for the pairs not reached. That shows only as `rules_incomplete` reasons on suggestions and a warning;
  - a rule's UI and the review queue's display of the rule (the reason text names it);
  - a standing suggestion's reason is not refreshed when its rule is edited.
- **Checks that keep this true:** `internal/domain/rules` tests (the allowlist, positions, no echo of values, bounds),
  `internal/domain/automatch/rules_test.go` (never relaxes a safeguard, attribution, confirm only through a confirming
  rule, drops, ambiguity, determinism, eligibility), `internal/store/rules` (CRUD, versions, audit, schema checks, active
  compile), `internal/store/matches/rules_test.go` (engine over imported data, links, lifecycle),
  `cmd/ledger/rules_api_test.go` (API, sensitive writes, audit content, dry run, engine through the API), the permission matrix, the
  OpenAPI contract, the client tests, the audit action list and the float ban (`rules` is in `moneyPackages`).
