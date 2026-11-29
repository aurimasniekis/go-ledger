---
layout: home
title: Ledger
hero:
  name: Ledger
  text: A trustworthy monthly view of what is paid, upcoming and overdue
  tagline: A personal finance application for one technically comfortable person, running on their own machine. One Go binary, SQLite storage, the web UI embedded.
  actions:
    - theme: brand
      text: Get started
      link: /guide/getting-started
    - theme: alt
      text: Install
      link: /guide/install
    - theme: alt
      text: Source on GitHub
      link: https://github.com/aurimasniekis/go-ledger
features:
  - title: Import accounts
    details: Connect bank accounts through Enable Banking and import balances and transactions. Bank facts are kept exactly as the provider sent them, with their source and freshness.
  - title: Recurring commitments
    details: Record services, servers, domains, subscriptions and debt repayments once. Ledger shows each month's occurrences as paid, upcoming or overdue.
  - title: Monthly view and outlook
    details: See the month and compare the commitments still due with the balances Ledger last fetched, per currency, with every figure labelled with its age.
  - title: Payment matching and corrections
    details: Payments are matched to occurrences by strict, explainable rules. Ambiguous matches wait for you, and every confirmation can be corrected and undone.
---

<div class="vp-doc" style="max-width: 960px; margin: 0 auto; padding: 0 24px 48px;">

## What the outlook means

Ledger shows an **outlook against recorded commitments**. It compares bank balances with the commitments that are still due and that Ledger knows about.

::: warning It is never a guarantee of money that is safe to spend
Balances can be stale. Transactions can be pending or missing. A commitment that was never recorded is not counted. Amounts are combined only within one currency, or through an explicit conversion with its rate and date shown. Every figure carries its currency and the time it was last refreshed.
:::

<Shot name="month" alt="The monthly view for next month: one occurrence marked Paid, two marked Upcoming and a carried-in overdue occurrence with a plan, with totals per currency" caption="The monthly view with synthetic data: a domain renewal recorded as paid by hand, two upcoming occurrences, and a hosting payment from an earlier month that is still overdue and planned for this month. Every total is per currency and says it is not a measure of money that is safe to spend." />

The [outlook guide](/guide/outlook) shows the next step: the commitments still due, compared with each bank balance and its date.

## How the pieces fit

- **Bank facts stay separate from your corrections.** Imported accounts, balances and transactions are read-only copies of what the provider said. Matches, manual payments and status overrides are yours, stored beside them and never written over them.
- **Local data stays when the outside world fails.** Everything shown comes from Ledger's own database. A bank outage, an expired consent or an unreachable rate service changes labels (stale, failed, disconnected), never the data. See [operations](/operators/operations).
- **Nothing is hidden.** What Ledger cannot do, and what is still undecided, is on the [known limitations](/development/limitations) page.

</div>
