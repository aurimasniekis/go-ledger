# Settings and rules

## Settings

**Settings** is one list beside the page, in five groups: **Money and banks** (currency and time zone, account purposes, bank refresh, bank applications, exchange rates), **Sorting** (assistant, merchants and logos, model providers), **What Ledger does** ([background jobs](#background-jobs), [alerts](/guide/suggestions#alerts), event publishing), **People and access** (users, roles, sign-in, single sign-on, API tokens, MCP access) and **This installation** (logging, deployment). You see the pages your role allows. On a phone the list is a page of its own, and each page has a way back to it. Addresses from earlier versions lead to the new ones.

Each setting shows its effective value and where it comes from.

<Shot name="settings" alt="The currency and time zone settings, with the list of settings pages in five groups beside them" />

- **Pinned values.** A value set by a flag, the environment or the YAML file is pinned: shown as text with its layer. Change it where it is set.
- **Unsaved changes** are marked and counted in a bar with Discard and Save changes. Leaving the page or signing out with unsaved changes asks first, as on every page with a form.
- **Secrets are write-only.** A secret can be set, replaced or cleared, and is never shown again.
- **Sensitive changes** ask for confirmation and a recent sign-in, and a change that cannot be applied reports a stable failure code instead of pretending.
- **Concurrent edits** are refused with the current version, never overwritten.

## Background jobs

**Settings › Background jobs** lists what Ledger does on its own: bank refresh, sorting rules, the assistant and the download of its program, payment matching, merchant and logo lookup, exchange rates, the alert checks, event publishing, clean-up and others. Each job says what it did last, when it runs next, and how its last runs went. Choose one to read a run: when it started, how long it took, who or what started it, and its log. Log lines hold counts and codes, never a shop name, an amount or bank text.

**Run now** starts a job where that makes sense, and needs the `jobs:write` grant and the one its work needs elsewhere, such as `connections:write` for a bank refresh. Where it is off, the page says why: the job runs by itself, it is switched off, or what it needs is not set up. A run that was going when Ledger stopped is shown as **Interrupted**.

Runs are kept for 30 days (`jobs.retention`), and the newest 20 of each job, for one bank or as a whole, are always kept. The same is in the API (`/api/v1/jobs`), the command line (`ledger jobs`) and the MCP tools, which can read but not start.

## Matching rules

Optional rules tell Ledger which transactions probably pay which commitment. A rule is an expression over a transaction and an occurrence, checked when you save it (errors name the line and column) and tried with a dry run. A rule **only suggests**; a rule marked confirming can only let Ledger confirm matches that rule made, through the same safeguards.

<Shot name="rules" alt="The matching rules screen before any rule exists" />

The expression language, its limits and examples are in the [rules reference](https://github.com/aurimasniekis/go-ledger/blob/main/docs/rules.md).

## Hide amounts (Ghost mode)

To show Ledger to someone without your figures, press the eye button beside the theme button. On a phone, or where very large text leaves the top bar no room for the button, use **Hide amounts** in the account menu. **Find a page or action** has the command too, and the sign-in page has the button. While it is on, every page says **Amounts hidden**. The choice is kept in this browser, holds in all its tabs, and is off until you switch it on.

- **Hidden:** every money amount, shown as the same dots (•••• EUR) whatever its size, without its sign; account numbers, their last digits included; and every number except dates and day counts in an alert's details and in wording a model added to it. A screen reader says "amount hidden" and the currency.
- **Amount fields** show dots until you are in them, so the figure you are editing can be read. What is saved never changes.
- **Still visible:** names, dates, counts and percentages (outside those alert texts), exchange rates and statuses; the shapes of charts and the lengths of bars; and texts that your bank or a person wrote: descriptions, references, notes, reasons and rule expressions. Messages from the server stay as they are. If one of those texts contains an amount, it can be read.

**This is not a security feature.** It covers the screen only: the figures are still in the browser, and anyone who can use it can switch the mode off. The API, the MCP server and backups are not changed.
