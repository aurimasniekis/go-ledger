# ADR-0122: An assistant reads every transaction

Status: Proposed (2026-12-28), follows the operator decision of 2026-12-28 that AI reads the texts, not a parser. Amends
[ADR-0054](0054-merchant-enrichment-sources.md), [ADR-0058](0058-merchant-records-aliases-and-merging.md),
[ADR-0065](0065-decision-tasks.md) and [ADR-0075](0075-mcp-coverage-audit.md).

## Context

The decision tasks (ADR-0060, ADR-0065) ask one question per transaction and wait for a person to accept each answer.
They choose among existing categories only and know nothing about titles or merchants. The operator wants a headless
Claude agent with Ledger's own tools to handle every transaction, new and old.

## Decision

### What it does

1. For each transaction it gives title, branch, kind, merchant (the brand), category, labels, the payment a fee belongs
   to, a likely commitment, and a proposed commitment or contract for a series.
2. **What a person set or a rule sets is fixed.** It is given to the assistant as fixed and Ledger refuses any other
   value. The assistant fills in the rest.
3. Title, branch, kind, merchant, category, labels and fee links are **applied at once** with origin `model`, shown as
   such, and can be undone one by one or per run. They change how data is named and grouped, never an amount or a
   payment.
4. A commitment link is a **suggestion** (`payment_matches`, origin model_suggestion) and a series is a **proposal**
   ([ADR-0124](0124-spending-budgets-and-contracts.md)). It never marks a commitment as paid (C-MONEY-3): that stays
   with the rules of ADR-0039 or a person.
5. It may create labels (at most 3 in a run) and merchants, and add a spelling or a website to a merchant. Each is
   recorded with its run in `sorting_created`. Undoing the run removes them too, unless a person has changed or used
   them since; what stays is counted. It may not create categories, rename, merge, archive or delete anything, or change
   what a person decided.
6. While it is on, the `categorisation` and `label_suggestion` tasks pause and their page says so. `payment_matching`
   and `alerts` go on. Without the assistant all four work as today.

### How it runs

7. `go-x/claude/headless` starts Claude Code, one process per batch of at most 20 transactions, one at a time:
   `WithTools()` (no built-in tools: no shell, files or web), `WithRestricted`, `WithStrictMCPConfig`, no setting
   sources, no slash commands, no session persistence, `WithPermissionPrompts(PromptsNone)`, own system prompt, a fresh
   `WithConfigDir` and an empty `WithDir`, both removed afterwards. The start message lists the tools: if anything but
   Ledger's own tools is there, Ledger ends the session and applies nothing.
8. **Environment.** Claude Code inherits the parent's environment, and Ledger's holds secrets. Every inherited name is
   unset; then only HOME (a new, empty directory), PATH, TMPDIR, the config directory, the credential,
   `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`, `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`, `DISABLE_AUTOUPDATER=1`,
   `CLAUDE_CODE_SDK_READS_SESSION_STATE=1` (set by go-x itself) and the proxy variables are set. A test with a fake
   program compares the names. A name that go-x cannot unset, such as an exported shell function, is removed from
   Ledger's own environment first; no setting has such a name.
9. The tools are an in-process MCP server (`WithSDKMCPServer` with `go-x/mcpbridge`), apart from the public MCP
   endpoint: no network, no API token. They are:

   | Tool | Does |
   | - | - |
   | `find_merchants(text)` | known merchants with their usual category |
   | `similar_transactions(ref)` | up to 5 earlier ones with the same shop or words, and who set what |
   | `open_commitments(ref)` | occurrences and contracts in the same currency near the date |
   | `save(answers[])` | the answers for the batch |
   | `ask_person(ref, question, options[])` | a question only a person can answer (point 13) |
   | `propose_commitment(refs[], name, looks_like)` | a series that looks like a commitment |

   A tool sees only the batch's transactions, named `t1` to `t20`, never by their real ID. Categories, labels, merchants
   and commitments have short names too, so a name that was not given means nothing. The tools answer only after the
   start message was checked, and at most 100 times in a session.
10. **The batch is in the first message**: the transactions with their fixed values, the category tree, the labels, the
    known merchants whose words appear in the batch and up to 20 corrections. A normal batch takes one `save` and ends.
11. **Ledger checks each answer** before saving: the reference is in the batch, IDs exist and are not archived, lengths,
    kind fits the sign, a fee's payment is in the same account and near in time, the domain is a plain host name, and a
    title holds no reference number. `save` adds a spelling only when it comes from the text of a transaction in the
    batch. A value the person turned down or undid is refused. A bad field is refused with a reason the assistant can
    correct once; the others are saved.
12. A transaction left out is `unsure` or `failed`, asked again at most twice, and keeps its fallback title.
13. **It may ask** (C-MONEY-4). Instead of guessing, it asks with a question of at most 200 characters and two to four
    options, at most five questions in a session. Each option is one of `{"category_id"}`, `{"label_id"}`, `{"kind"}` or
    `{"text"}` (at most 40 characters). The outcome is then `asked`. Ledger checks the options like any answer and
    writes the names of categories, labels and kinds itself. At least one option changes something, and none changes a
    fixed value or repeats one that was turned down. The question stands on the Assistant page and in the row; one press answers it, and "Other" opens the
    normal choice.
    - A category, label or kind becomes the person's own value and counts as a choice by hand (ADR-0123).
    - A text option such as "Private" sets nothing: it closes the question and leaves the values as they are.
    - An answer, or setting the asked value elsewhere, sets `resolved_at`; the question keeps its text. Undoing the run
      closes its open questions. A transaction that was asked about is not sent again by itself.
    - The text comes from a model that read bank text: it is shown as plain text, needs `banking:read`, and goes through
      `hideAmounts`.

14. **Five switches** (C-MONEY-4), all on: write titles and branches, choose categories and labels, create labels, name
    and add merchants, link and propose commitments. The assistant is told what is switched off, and the tools refuse it.
15. **The model** is `assistant.model`, free text, by default `claude-opus-5-6`. The page shows it beside the use of the
    month, so that a person can choose a cheaper one.

### Limits (settings, with defaults)

| Limit | Default |
| - | - |
| Transactions in a batch | 20 |
| Turns in a session | 12 |
| Time for a session | 5 minutes |
| Reported cost of a session | 0.50 USD |
| Transactions in a day | 400 |
| Reported cost in a month | 10 USD |

At a limit, also one of a session, the run stops and the page says which one. A rate limit pauses until the time Claude gives. A refused token
stops the assistant until the token or its settings change, and raises an alert. Cost is a float in go-x: it is
converted to whole millionths of a dollar at the boundary. A session that ends without a report counts as the most it could cost. With a subscription token it is an estimate, not a bill.

### The program

16. `go-x/claude/dist` fetches Claude Code on first use, not when the image is built. It goes to `claude/` beside the
    database, about 340 MB, one version kept. The version is pinned to the one go-x is tested with; its SHA-256 per
    platform is in Ledger's code, because `dist` checks the file against the manifest but not the manifest's signature.
    `dist` has no option for a fixed hash, so Ledger compares `Installed.SHA256` with its own before the first start.
    `assistant.program_path` names a program that is already there, for a machine without that access.
17. **The image's base changes** from `distroless/static` to `distroless/base-nossl`: the program needs glibc. Tried on
    2026-12-28 with version 2.1.346, without a network and with an invalid key: on static it does not start; on
    base-nossl it starts as non-root, read-only, with no shell, and lists Ledger's own tools and no other. musl systems
    need the musl build, which `dist` picks.

### The credential

18. Settings, group `assistant`, has one secret field: an **API key**, write-only, sealed as an integration secret
    (ADR-0066). The **long-lived token** works too, but only from the environment (`LEDGER_ASSISTANT_OAUTH_TOKEN`) or a
    file (`assistant.oauth_token_file`), set by whoever runs Ledger. It is a deployment setting: the settings API
    neither takes nor stores it, and the page shows it as a state: "token set on the server". If both exist,
    `assistant.credential` (api_key or oauth_token) decides, and only that one is passed on. Both go to the log
    redactor, are never returned, and reach Claude Code only in the environment of its process.
19. A long-lived token from `claude setup-token` lasts one year and needs a paid plan. Bare mode ignores it, so
    `WithBare` is not used; the price is point 21.
20. **Why no token field:** Claude Code's legal page says developers may not "collect, store, or intermediate Claude.ai
    credentials or session tokens", and Ledger is public software. The page also forbids routing requests through plan
    credentials "on behalf of their users" and says that running Claude Code in a product requires the Commercial Terms
    of Service; it allows an end user their own subscription with the unmodified program. Whether that fits Ledger is a
    legal reading that nobody here has confirmed. Control chose this on 2026-12-28 (C-MONEY-3) and told the operator,
    who can still overrule it. The feature is called "Assistant"; the page may say in plain text that it runs Claude
    Code.

### What is sent, and consent

21. To Anthropic: for each transaction the bank's text, amount, currency, date, direction and fixed values; the names of
    categories, labels, merchants and candidate commitments with amount and due date; similar transactions and
    corrections, bank text included. Claude Code itself adds the account's e-mail, the operating system with its
    version, the shell, the date and the full path of the working directory; no option but bare mode removes that.
22. Never sent: balances, account names and numbers, notes, users, other secrets. Before sending, IBANs and runs of six
    or more digits are cut out of the text. Equal numbers of one session get the same name, such as "[number 2]", so
    that a fee can be tied to its payment without the number. The separate counterparty field is sent only with
    `assistant.send_counterparty` (default off), but the bank's text of a transfer can hold a person's name. Transfers
    are sent like all others, the consent says so, and `assistant.skip_transfers` (default off) leaves them out
    (C-MONEY-3).
23. Nothing starts without a stored consent (`assistant_consents`) that lists exactly these fields. A longer list needs
    a new consent. Revoking stops the run at once.

### Bank text is untrusted

24. A shop can choose its name, so text may carry instructions. The text is a JSON value in a data block that the system
    prompt says to treat as data. The real protection is what the tools can do: name and group the batch's transactions,
    and create the few things of point 5. **A spelling reaches further than the batch:** every identified answer with
    that name then belongs to the merchant (ADR-0058), and a rule on that merchant can set categories. So a spelling
    must come from the batch's own text, and undoing the run removes it. What a hostile text can still do is give wrong
    names and groups, all visible and undoable. New labels are at most 40 characters without addresses. A domain goes
    only to logo.dev.

### Without the assistant

25. No token, no consent, switched off, a limit or an outage: rules still run, the fallback title is shown, everything
    can be edited by hand, and the row and page say why it waits. An import never waits for the assistant.

## Size and cost (estimates, not measured)

Assumed: about 8,000 tokens of instructions, lists and examples per session, read twice (two turns), and per transaction
150 tokens in and 200 out.

| | Sessions | Tokens in (most of it cached) | Tokens out | Time |
| - | - | - | - | - |
| 200 old transactions | 10 | about 220,000 | about 40,000 | 5 to 15 minutes in the background |
| 70 new ones in a month | 30 to 60 | about 0.5 to 1 million | about 15,000 | under a minute after a refresh |

Small batches cost the most, so the pass after a refresh takes everything that waits. Task B measures one run of each
size with invented data and writes the numbers here. The process
used about 130 MB at its peak before a first answer; a whole session was not measured.

## Why

- **An agent with tools, not one question per field:** title, brand, category and fee depend on each other, and the same
  shop must get the same answer.
- **Own tools, not the public MCP endpoint:** that one has about a hundred tools, needs a token and can delete.
- **Applied at once:** accepting hundreds of answers one by one is the work the operator wants to be rid of. Undo and a
  visible origin replace the question.
- Rejected: the program inside the image (340 MB for everyone, and its terms for products that ship it), a web tool
  (text from a shop could send data out).

## Consequences

- Ledger starts another program for the first time. It runs as the same user, so a flaw in Claude Code could reach the
  database file although it has no file tool. The container's limits are the last line; docs/operations.md must say so.
- go-x needs `modelcontextprotocol/go-sdk` 1.9.1; Ledger is on 1.8.0. The MCP tests must pass after the change.
- Tests use `headlesstest` and `disttest`, never the network or a real token.
