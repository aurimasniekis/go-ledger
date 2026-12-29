# Plan: understand your money

Four tasks, one worker and one pull request each: **A** transactions you can read, **B** an assistant that sorts every
transaction and learns, **C** where the money goes, **D** settings, jobs and alerts.

The decisions are in [ADR-0121](../../decisions/0121-readable-transactions.md) (look),
[ADR-0122](../../decisions/0122-assistant.md) (assistant), [ADR-0123](../../decisions/0123-learning-from-corrections.md)
(rules), [ADR-0124](../../decisions/0124-spending-budgets-and-contracts.md) (spending) and
[ADR-0125](../../decisions/0125-settings-jobs-and-alerts.md) (settings, jobs, alerts). This page says who builds what,
and the contracts between the tasks. All examples are invented.

## 1. Rules for all four

- Bank facts are never written. Money is exact, with its currency; currencies are never added together.
- Every automatic value shows where it came from, can be undone and never replaces what a person set.
- No screen says or suggests that money is safe to spend.
- Tests run offline: `headlesstest` and `disttest` stand in for Claude Code, a local server for logo.dev, a stub for
  Iconify. Test data is invented.
- Screens follow the approved mocks (branch `design/mocks-understand-money`, folder `design/understand-money`), at
  1440x900 and 390x844 in both themes, with Ghost mode on and off. Where a mock and this plan differ in looks, the mock
  wins; where they differ in what is stored or sent, ask control.
- New screens fill themselves from the transactions. An empty page says what will appear and why it is empty.

## 2. Working side by side

### The first commit is shared

Migrations must be numbered without gaps, and B, C and D use what A defines. So A's **first commit** is the foundation.
A pushes it on its branch as soon as it passes; control tells the others, who **merge that same commit** (not a copy,
not a rebase). Git then sees one commit in all four branches and nothing conflicts. It holds:

1. The four migrations from [schema/](schema), byte for byte, moved to `internal/store/migrations/`; the fixtures 0047
   to 0050; the entries in `unversionedTables`; the new tables in the purge (`internal/store/bankfacts/purge.go`,
   `purgeReferences`): person's details and fee links are counted in the preview as the person's work, everything else
   as derived. Fee links go when **either** side is purged, because a person may link a fee to a payment in another
   bank. Open proposals left without transactions go too; dismissed ones stay.
2. `internal/domain/presentation`: colours, icon names, kinds, fields, the `Details` type and its store interface.
   `organisation.Definition` and `Fields` gain `Color` and `Icon`.
3. `internal/domain/jobs`: the `Runner` interface and `Direct`, which only logs, as today:

   ```go
   type Runner interface {
       // Run does one run of a job. subject is the object it runs for (a bank connection), or "".
       // It returns ErrRunning when this job runs already for this subject.
       Run(ctx context.Context, job Name, subject string, t Trigger, by audit.Actor, do func(context.Context, *Run) error) error
   }
   // On a Run: Log() *slog.Logger, Count(name string, n int), Idle() (nothing to do: not stored)
   ```
4. `web/src/components/marks.tsx` with the palette tokens (`--tone-<color>`, `--tone-<color>-bg`) in `index.css`, and
   `@iconify/react` with the CSP change:

   ```tsx
   <CategoryMark category={{ name, color, icon }} size="sm|md|lg" />
   <LabelChip label={{ name, color, icon }} onRemove? />
   <MerchantMark merchant={{ name, logo_url }} category={…} size />
   ```

Until then B, C and D start with the parts that need none of it: B the headless session, environment and tools; C the
spending arithmetic, contract figures and charts; D the settings navigation and job registry.

After the first of the four is merged into `work`, the migration files are frozen. A correction is a new migration from
0052 on; whoever merges second renumbers.

### Merge order

**A, B, C, D.** B needs A's fields, C shows proposals B can make, D reads all of it for its alerts. After the foundation
any order works for the schema, so a task that is late does not stop the others: what it would have supplied is absent,
not broken. Each branch merges `work` before its review ends.

### Who owns which files

| Owner | Files |
| - | - |
| A | `internal/domain/presentation`, `internal/store/presentation`, `internal/logos`, `internal/httpapi/{presentation,logos}.go`, `internal/web/handler.go`; changes to `internal/httpapi/{bankdata,organisation}.go`, `internal/store/{bankfacts/read,organisation/*}.go`; `web/src/features/{bank-data,organisation,merchants}`, `web/src/components/{marks,icon-picker}.tsx` |
| B | `internal/assistant`, `internal/domain/sorting`, `internal/store/sorting`, `internal/httpapi/{sorting,assistant}.go`, `Dockerfile`, the pause in `internal/domain/decisiontasks`, `internal/enrichment/service.go`, merging in `internal/store/merchants/entity.go`; `web/src/features/{assistant,sorting}` |
| C | `internal/domain/{spending,budgets,contracts,proposals}`, their stores and `internal/httpapi` files; `web/src/features/{spending,budgets,commitments}`, `web/src/components/charts.tsx`, the spending tile on Home, the Spending entry in the navigation |
| D | `internal/jobs` (the stored `Runner`), `internal/domain/alerts`, `internal/store/{jobs,alerts}`, `internal/httpapi/{jobs,alerts}.go`, `cmd/ledger/{serve,alerts}.go`; `web/src/features/{settings,decision-settings,jobs,alerts}`, `web/src/components/shell` |

Shared files, and how to keep them apart:

| File | Rule |
| - | - |
| `cmd/ledger/serve.go` | D's. A, B and C add one call each, to a function in their own `cmd/ledger/wire_<task>.go` |
| `internal/httpapi/openapi.yaml` | each task adds one block of paths and one of schemas; on a conflict keep both |
| `authz.go`, `audit/actions.go`, `settings/registry.go`, `internal/config` | add lines only; keep both |
| `web/src/router.tsx`, `nav-model.ts` | add lines; D moves the settings routes, last |
| `internal/mcpserver` | one new file per task (`<task>_tools.go`) and one line in `registry()` |
| `config.example.yaml`, `.env.example`, `config.schema.json`, licence files, lockfile, `go.sum` | never merged by hand: take one side and generate again |
| `bank-data/transaction-panel.tsx` | A leaves two places: `<RememberSlot>` (B: "always do this") and `<ContractSlot>` (C) |
| `organisation-page.tsx` | A leaves `<SpendingSlot>` per row (C: this month and budget) |

## 3. Schema

The files in [schema/](schema) are complete. They were applied to a database at 0047 with rows in it, and rows, triggers
and foreign keys were checked after the upgrade.

| Migration | Task | Tables |
| - | - | - |
| 0048 | A | `color`, `icon` on categories and labels; `transaction_details`; `transaction_fee_links`; `domain` on merchants; `merchant_logos`; alias origin `assistant` |
| 0049 | B | `sorting_rules`, `sorting_rule_labels`, `sorting_runs`, `sorting_changes`, `sorting_created`, `assistant_consents`, `assistant_sessions`, `assistant_answers` |
| 0050 | C | `budgets`, `budget_amounts`, `commitment_contracts`, `commitment_contract_amounts`, `commitment_proposals`, `commitment_proposal_transactions` |
| 0051 | D | `job_runs`, `job_run_lines`; `alerts` rebuilt without closed lists |

**Expensive to undo:** an applied migration, the CHECK lists (colours, kinds, fields), and the image's new base.

## 4. What exists and what happens to it

| Exists | Then |
| - | - |
| Categories, labels, assignments, precedence, inheritance from a pending row (`internal/domain/organisation`) | used as is; details and fee links follow the same rules |
| Merchants, aliases, merging, reviews (`internal/domain/merchants`) | used; the assistant is one more source, `assistant` |
| Curated, learned and remote lookup (`internal/enrichment`) | kept for when the assistant is off or has not run; they no longer replace an `assistant` answer |
| Decision tasks and Suggestions (`internal/domain/decisiontasks`) | category and label tasks **pause while the assistant is on**; the rest unchanged; waiting suggestions can still be answered |
| "Ask for suggestions" with its count (ADR-0120) | the pattern for every run that starts with a count |
| Matching rules (`internal/domain/rules`), matching engine | unchanged, payments only |
| Cash flow (`internal/domain/cashflow`) | unchanged; spending uses its counting rules |
| Buckets | unchanged; one of the groupings of recurring costs |
| Alerts and detectors | kept, more kinds, own page **instead of the tab in Suggestions** |
| Settings registry, layers, sealed secrets | unchanged; **the cards page, the pages row and the segments are replaced** |
| Transaction list with the bank text as title and the "Not matched" column | **replaced**; the match shows as a small mark only when there is one |
| Refresh, rates, publisher and other loops in `serve.go` | the same loops, run through `jobs.Runner` |

## 5. Contracts

Conventions are those of ADR-0011: `If-Match` where a version exists, pages, errors with codes. Every route gets the Go
client method, the permission matrix, an audit action and OpenAPI.

### A: what a transaction carries

`GET /transactions` and `/transactions/{id}` gain `presentation`. The bank members stay.

```json
{
  "title": {"value": "Fresh Market", "origin": "model", "source": "assistant:<session>"},
  "branch": {"value": "Riverside, Vilnius", "origin": "model", "source": "…"},
  "kind": {"value": "purchase", "origin": "model", "source": "…"},
  "merchant": {"id": "…", "name": "Fresh Market", "logo_url": "/api/v1/merchants/…/logo?v=…", "origin": "model"},
  "category": {"id": "…", "name": "Groceries", "parent_name": "Food", "color": "green", "icon": "mdi:basket", "origin": "rule", "source": "sorting_rule:<id>"},
  "labels": [{"id": "…", "name": "Subscription", "color": "blue", "icon": null, "origin": "user", "source": ""}],
  "fee_of": null,
  "fees": ["<transaction id>"],
  "reading": "waiting",
  "question": null
}
```

`reading` is waiting, read, asked, unsure, failed or off; once a question is closed it is read. `question` is null or
the open one: `{"text": "…", "options": [{"category_id": "…", "name": "Snacks"}, {"text": "Private"}]}`. With
`title.origin` = `fallback` nothing is stored. Title, branch, merchant and question are null without `banking:read` and
`merchants:read`.

| Route | Does | Grant |
| - | - | - |
| `PUT`, `DELETE /transactions/{id}/details/{field}` | set a detail; go back to the automatic one | organisation:write, banking:read |
| `PUT`, `DELETE /transactions/{id}/fee-of` | link to a payment, or to none | organisation:write, banking:read |
| `GET /transactions` | new filters `category_id=none`, `label_id`, `kind`, `reading`, `origin`, `counted` (what the cash flow counts); search in titles and merchants | connections:read |
| `POST`, `PATCH /categories`, `/labels` | `color`, `icon` | organisation:write |
| `PATCH /merchants/{id}` | `domain` | merchants:write |
| `GET`, `DELETE /merchants/{id}/logo`, `POST …/logo/refresh` | the picture; remove; look again | merchants:read, merchants:write |
| settings `appearance` (`icons`), `logos` (`enabled`, `api_key`) | | settings, integrations |

MCP: `set_transaction_detail`, `reset_transaction_detail`, `set_transaction_fee_of`; colour, icon and domain on the
existing tools.

### B: rules, runs, assistant

| Route | Does | Grant |
| - | - | - |
| `/sorting-rules` (list, create, get, patch, delete) | rules; 409 `sorting_rule_conflict` names the other | sorting:read, sorting:write (new, administrators) |
| `POST /sorting-rules/preview` | counts and payments for a rule, saved or not, and a suggested limit | sorting:read, banking:read |
| `GET /sorting-rules/proposals` | ready rules from earlier choices | sorting:read |
| `POST /sorting-runs/preview`, `POST /sorting-runs` | `{kind, rule_ids?, from?, confirmed}` | sorting:write; for the assistant also integrations:write |
| `GET /sorting-runs`, `/{id}`, `/{id}/changes` | progress and what changed | sorting:read; for the changes also banking:read |
| `POST /sorting-runs/{id}/stop`, `/{id}/undo` | stop; undo values and what the run created, with the number left as they were | sorting:write |
| `GET /assistant` | on or off and why, waiting, today's and this month's use, program version | integrations:read |
| `GET /assistant/questions` | open questions with their options; open commitment proposals stand beside them on the page | sorting:read, banking:read |
| `POST /transactions/{id}/question/answer` | `{option}`, its place in the list: sets the value as the person's own, or only closes the question for a text option; 409 when it is closed | organisation:write, banking:read |
| `GET`, `POST /assistant/consent`, `POST …/revoke` | consent with its exact fields | integrations:write, recent sign-in |
| settings `assistant`, `learning` | ADR-0122, ADR-0123 | integrations, settings |

```json
{"match": {"merchant_id": "…", "direction": "out", "amount_from": null, "amount_below": {"amount": "20", "currency": "EUR"}},
 "set": {"category_id": "…", "label_ids": [], "title": null}}
```

A category or detail route answers with `remembered`: null, or the rule Ledger just made (for the notice with Undo), or
the rules it proposes. MCP: rules (read, preview, create, change, delete) and reading runs. Starting the assistant,
consent and the token are not offered through MCP.

### C: spending

| Route | Does | Grant |
| - | - | - |
| `GET /spending` with `from`, `to`, `group_by` (category, label, merchant), `account_id`, `currency` | whole months, at most 24 | connections:read, organisation:read; by merchant also merchants:read |
| `/budgets` (list with `month`, create, get, patch, delete) | amount from a month on; used and left | organisation:read, organisation:write; used also needs connections:read |
| `GET /recurring-costs` with `group_by` (kind, category, label, bucket) | next 12 months, average month | commitments:read |
| `GET`, `PUT`, `DELETE /commitments/{id}/contract` | contract and its figures | commitments:read, commitments:write |
| `GET /commitment-proposals`, `POST …/{id}/accept`, `/dismiss` | series that look like commitments | commitments, banking:read |

```json
{"currencies": [{"currency": "EUR", "money_out": {"amount": "812.40", "currency": "EUR"},
  "lines": [{"category": {"id": "…", "name": "Food", "color": "green", "icon": "mdi:food"}, "parent_id": null,
    "money_out": {"amount": "310.15", "currency": "EUR"}, "money_back": {"amount": "0.00", "currency": "EUR"}, "count": 14,
    "months": [{"month": "2026-12", "money_out": {"amount": "310.15", "currency": "EUR"}, "count": 14}]}],
  "uncategorised": {}, "set_apart": [{"kind": "cash"}, {"kind": "own_transfer"}], "possible_own_transfers": 1}],
 "overlapping": false, "coverage": {}, "notice": "…"}
```

MCP: `get_spending`, `list_budgets`, `set_budget`, `delete_budget`, `get_recurring_costs`, `get_commitment_contract`,
`set_commitment_contract`, `list_commitment_proposals`.

### D: jobs and alerts

| Route | Does | Grant |
| - | - | - |
| `GET /jobs`, `/jobs/{job}` | what it does, last run, last look, next run | jobs:read (new, administrators) |
| `GET /jobs/{job}/runs`, `GET /job-runs/{id}`, `/{id}/lines` | history and log lines; a run has `subject` (the bank connection, or null) and the list can be filtered by it | jobs:read |
| `POST /jobs/{job}/runs` | run now: 202, 409 `job_running`, 409 `job_needs_count` for the two with a count | jobs:write |
| `GET /alert-kinds` | each kind, its sentence, settings, last and next check, how many are open | decisions:read |
| `GET /alerts` | filter `kind`; object types budget, merchant, transaction, job | decisions:read |
| settings `alert_kinds.<kind>`, `jobs` | | settings |

MCP: `list_jobs`, `get_job`, `list_job_runs`, `get_job_run`, `list_alert_kinds`. Run now is not offered through MCP.

## 6. Task A: transactions you can read

**Goal.** Open Transactions and know at a glance what each payment was, and correct it there.

**Screens.** Transactions list and detail panel; category and label pages with the colour and icon picker; merchant page
with website and logo; Appearance and logo settings.

**Accepted when**

1. A row shows logo or category tile, title, branch, category with colour and icon, labels as chips, date and amount. At
   1440 px the list uses the width and no title, category or first two labels are cut off; more labels show as "+2".
2. Category, labels, merchant and title can be changed from the row by mouse and keyboard, with Undo. A saved label
   appears at once.
3. The panel starts with the title, then category, labels, merchant, fees and commitment, then "From the bank" with the
   untouched text. Each automatic value says where it came from and has "Undo".
4. Every category and label has a colour. The picker offers the twelve colours, a search over Iconify and "Surprise me",
   which picks both. Without network the tile shows a letter and the rest works.
5. A fee names its payment and the payment lists its fee.
6. A merchant with a website gets its logo once; the browser never contacts logo.dev.
7. After a new refresh and after a pending payment is booked, what a person set is still there.
8. Without `banking:read` no title, branch or merchant leaves the server.
9. In Ghost mode the bank's own text in the panel shows no amount either (today it does).
10. A bank can be deleted while one of its payments has a fee link to another bank (test).

**Tests.** Store tests for precedence and inheritance; a table test of the fallback with card, fee, transfer and plain
texts; logo client against a local server (402, 404, 202, wrong type, too large, foreign host); CSP with icons on and
off; purge; e2e for editing in the row, keyboard, large text, Ghost mode, blocked Iconify.

**Risks.** The list query grows: read details, organisation and merchants in batches, as today, and measure with 10,000
rows. Icons shift the layout: reserve the tile. SVG from Iconify is foreign markup: the CSP blocks scripts, and a test
shows it.

## 7. Task B: an assistant that sorts every transaction and learns

**Goal.** New payments arrive named, sorted and labelled; a correction is made once.

**Screens.** Settings: Assistant (API key, consent, limits, use this month, learning, "token set on the server" as a
state); Assistant under Review with its questions, what it did and what it learned (the rules); the notice after a
correction; rule editor with the payments it would change; "Sort old transactions" with its count, progress, result,
undo.

**Accepted when**

1. With a credential and consent, transactions of a refresh are read in the background and the import never waits. An
   API key from Settings and a token from the environment or a file both work; the settings API refuses a token.
2. The session has only the tools of ADR-0122. Tests prove: no built-in tool, only the listed environment names, the
   secret in no log, error, API answer, job line or process argument.
3. What a person or rule set is never changed. A text that contains instructions changes nothing outside its own batch
   (test with a scripted fake that tries). A text that tries to tie a common word to a merchant is refused or, after the
   undo, leaves no spelling behind.
4. The same shop in two branches gets one merchant.
5. Every limit stops the run and says which one. A refused token stops the assistant.
6. A run over old transactions starts with a count, never handles more, can be stopped, and can be undone: values a
   person changed since stay and are counted. The undo also removes labels, merchants, spellings and websites the run
   made, unless a person changed or used them since. Undoing one value sets `undone` on its `sorting_changes` row as
   well, so that no later run writes it again.
7. Setting a category at a known merchant makes a rule with a notice; the second, different one leads to the amount
   question. The editor shows past payments by amount, marks the ones the person set differently, and counts again when
   the limit moves.
8. Without a token: rules work, rows show the fallback title and say why they wait.
9. The page says what is sent, to whom, and what Claude Code adds. The switch for transfers keeps them from being sent.
   Consent is needed again when the list grows.
10. The program is fetched only after the assistant is switched on, checked against the pinned SHA-256, and a failed or
    altered download leaves everything else working. Ledger compares `Installed.SHA256` itself before the first start.
    The trial in the new base image is repeated with the pinned version (the plan's trial used 2.1.317, go-x is tested
    with 2.1.346).
11. ADR-0122's table has measured numbers for a run of 20 and a run of 2 invented transactions. Real use needs a
    credential: without one from the operator, the table stays marked as an estimate and the report says so.
12. A question is answered with one press on the Assistant page and in the row. A category, label or kind is then the
    person's own value; a text option changes nothing. The question is gone in both places, and the transaction is not
    sent again. A question with fewer than two or more than four options, or with an unknown or archived one, is
    refused.

**Tests.** Rules: table tests for order, ranges at the exact limit, conflicts, currencies, incoming; choices told apart;
session with `headlesstest` for a good answer, a half answer, a wrong ID, an unknown tool, a rate limit, a refused
token, a hang, a cancel and a crash; undo; restart in the middle; the image starts the program without a network.

**Risks.** Wrong answers at scale: visible origin, undo per run, a filter for "read by the assistant". Memory of the
process beside Ledger is unknown: measure it. The MCP SDK update touches the public endpoint: do it in its own commit.

**Order inside the task**, so that it is useful early: rules and preview, then the session, then learning and proposals.

## 8. Task C: where the money goes

**Goal.** See what went where, whether it is within budget, what recurs and how far a contract is.

**Screens.** Spending (month and range, by category, label or merchant, chart over time, list with drill-down); budgets
there and on the category and label pages; Commitments with "Seen in your transactions", recurring costs and the
contract view; a tile on Home.

**Accepted when**

1. For any month and currency the lines, "No category" and the lines set apart equal the cash flow's money out (test
   over generated data).
2. Each line opens the list with the same number of transactions.
3. Cash and own transfers never appear as a shop.
4. By label the page says that labels overlap and shows no total and no parts-of-a-whole chart. Label and category have
   the same rank in the switch.
5. A budget shows used and left, near and over in words as well as colour. Changing it from January leaves December as
   it was.
6. A contract with an end shows paid, left, months left and progress, also with payments made before Ledger, and says
   when its figures do not meet the entered total. It shows no contract number (the mock does): there is no field.
7. A monthly series becomes a proposal with its payments; accepting fills in the form; dismissing keeps it away.
8. With transactions and nothing else set up, Spending and the proposals are not empty.
9. A budget amount in another currency than its budget is refused by the store (test): the schema alone accepts it.
10. The page says that weekly series are not proposed.
11. Charts have the numbers as text, work by keyboard, and with Ghost mode on show no amount on axes or in hints.

**Tests.** Arithmetic with exact decimals: refunds, several currencies, superseded and pending rows, month ends; budget
history; contract figures with partial, manual and other-currency payments; series detection with near misses; e2e.

**Risks.** Two sources of truth for money out: only the shared query may be used. One payment for several categories
cannot be split; the page does not hide this (section 10).

## 9. Task D: settings, jobs and alerts

**Goal.** Find a setting at once, see what Ledger does in the background, know why an alert came or did not.

**Screens.** Settings list with its groups; Jobs, one job, one run with its lines; Alerts page; alert kinds in Settings.

**Accepted when**

1. All settings that exist today are reachable in the new list and no settings page has tabs or segments. Every old
   address leads to its new page (test over all of them). Groups and pages are those of ADR-0125. On a phone the list is
   a page with a way back.
2. Each job of ADR-0125 shows what it does, its last run with result, and its next run. A run shows its log lines.
3. "Run now" works for the jobs that allow it and says why it cannot for the others.
4. A crash during a run shows as interrupted after the restart. Two banks can refresh at the same time, a run names its
   bank, and one bank that keeps failing raises `job_failing` while another succeeds.
5. The lines hold no bank text, shop name, amount or secret (test with a run over marked data).
6. Each alert kind says when it is raised and when it goes away, when it was last and will next be checked, and can be
   switched off. A test fails when a kind has no sentence.
7. All fourteen kinds are raised and resolved by their condition, each once, and a dismissed one stays dismissed.
8. The old configuration keys still work.
9. Deleting a bank resolves open alerts about its transactions, not only those about the connection.

**Tests.** Runner: overlap, failure to store, cap on lines, clean-up; detectors each with "just not" and "just yes";
migration of existing alerts; navigation per role; e2e.

**Risks.** Largest overlap with the others, in `serve.go` and the settings pages, so it merges last. Too many alerts:
four kinds start switched off.

## 10. Decisions and what is left out

### Chosen by control (C-MONEY-3, 2026-12-28)

The operator has been told and can still overrule each of them.

1. **Credential.** Settings has a field for an API key. The long-term Claude token works too, but only through the
   environment or a file. There is no token field in Settings.
2. **Transfers** are sent to the assistant like all other transactions, names in the text included. The consent says so,
   and a switch leaves transfers out (default: sent).
3. **Paid.** The assistant's link never marks a commitment as paid. It is a suggestion with one press.

### From the mocks (C-MONEY-4, chosen by control)

- The assistant may ask a question with options (ADR-0122 point 13).
- Two more alert kinds, `low_balance` and `charged_twice`, both off at first.
- No carry-over switch for budgets, and no field for the Claude token.
- Job log lines hold no shop names, amounts or bank text, although the mock shows some.
- Navigation and settings groups as in the mocks (ADR-0125).
- No contract number: a commitment has no field for it.

### Chosen without asking

- One correction makes a rule at once, with Undo in the notice (`learning.mode` can ask first).
- The assistant creates labels and merchants, not categories.
- Spending is per currency, not converted. Budgets are monthly, with nothing carried over.
- Icons load from Iconify's public host, with a switch in Settings.

### Not in these four tasks

- **Splitting one payment over several categories** is an open decision since the start and was not asked for here.
- **The Terraform provider** has its own repository. Colour and icon, budgets, sorting rules, contracts and the new
  settings groups need a change there after the four are merged. It needs a task of its own.

## 11. Where each wish went

| Wish | Task |
| - | - |
| Remember my choice of company, category, amount and use it later | B |
| Colour and icon, picked or random, loaded from Iconify | A |
| Transactions page readable: wide, category first, labels as chips, clear selection | A |
| Readable names instead of card texts | A (shown), B (written) |
| Headless agent with an API key or a long-term token, and tools for categories, labels, merchants, logos, commitments; new labels | B |
| Company logos, fetched and stored | A |
| Budgets and spending on categories and labels, charts | C |
| Contract with an end: paid, time and amount left | C |
| All domains, servers and subscriptions with a breakdown | C |
| Learn from manual changes | B |
| Settings navigation without nested tabs | D |
| When are alerts created, and the missing ones | D |
| Jobs and their logs visible | D |
