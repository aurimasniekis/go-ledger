---
layout: home
title: Ledger
hero:
  name: Ledger
  text: Paid, upcoming and overdue, every month
  tagline: >-
    Record your recurring commitments once. Ledger imports your bank accounts, matches payments to bills only when it
    can explain why, and shows each month against your balances. Self-hosted: one Go binary, SQLite, the web UI embedded.
  image:
    src: /logo.svg
    alt: Ledger
  actions:
    - theme: brand
      text: Get started
      link: /guide/what-is-ledger
    - theme: alt
      text: Install
      link: /guide/install
    - theme: alt
      text: Known limitations
      link: /development/limitations

features:
  - title: Bank data, as the bank sent it
    details: >-
      Accounts, balances and transactions are imported through Enable Banking and kept read-only, with the
      provider's identifiers, the source amounts and the time they were fetched. Importing the same data again does not duplicate it.
  - title: Commitments recorded once
    details: >-
      Services, servers, domains, subscriptions and debt repayments, each with an amount, a currency and a
      schedule. Ledger builds every month's occurrences, and a late one can be planned for a later date.
  - title: The month at a glance
    details: >-
      Each occurrence is paid, upcoming or overdue, with where its status came from: the bank, a manual payment or
      your override. Unpaid items from earlier months are carried in.
  - title: An outlook, never a promise
    details: >-
      The commitments still due, compared with each balance and its date, per currency. It is never a guarantee of
      money that is safe to spend.
  - title: Matching you can check and undo
    details: >-
      Ledger confirms a payment on its own only when the amount and currency match exactly, the transaction is booked, the date is within three days and nothing else
      competes. Everything else waits for you, and every decision can be corrected.
  - title: Freshness you can see
    details: >-
      Every figure says how old it is. When a bank or rate service is down, Ledger keeps working from its own data
      and marks it stale, disconnected or failed.
  - title: Built for automation
    details: >-
      A versioned Management API with OpenAPI, a command-line client, a Terraform provider and an MCP server, all
      with the same permissions. Optional Pulse events.
  - title: Honest about its limits
    details: >-
      Matching safeguards are not proof of payment, and bank access was tested only with fixtures. The limitations
      page lists what Ledger does not do, and what is still undecided.
---

<div class="vp-doc ld-home">

## What the outlook means

Ledger shows an **outlook against recorded commitments**. It compares bank balances with the commitments that are still due and that Ledger knows about.

::: warning It is never a guarantee of money that is safe to spend
Balances can be stale. Transactions can be pending or missing. A commitment that was never recorded is not counted. Amounts are combined only within one currency, or through an explicit conversion with its rate and date shown. Every figure carries its currency and the time it was last refreshed.
:::

## How it works

<Flow />

1. **Connect a bank.** You authorise at your bank through Enable Banking; Ledger never sees your bank credentials. See [connect a bank](/guide/enable-banking).
2. **Record commitments** with an amount, a currency and a schedule ([commitments](/guide/commitments)).
3. **Ledger imports and matches.** It confirms only exact, unambiguous matches. Everything else waits for review ([payment matches](/guide/payment-matches)).
4. **Read the month and the outlook**, and correct anything, reversibly ([the monthly view](/guide/monthly-view), [the outlook](/guide/outlook)).

## See it

<Shot name="month" alt="The monthly view for next month: one occurrence marked Paid, two marked Upcoming and a carried-in overdue occurrence with a plan, with totals per currency" caption="The monthly view (invented data)" />

<div class="ld-gallery">
<Shot name="outlook" alt="The outlook through next month: each balance with its date, the commitments still due and the planned outflows" caption="The outlook against recorded commitments" />
<Shot name="matches" alt="The payment matches review queue: bank payments with the commitment occurrence each might settle, waiting for a decision" caption="Payment matches waiting for review" />
<Shot name="commitments" alt="The list of recurring commitments, each with its amount, currency and schedule" caption="Recurring commitments" />
<Shot name="accounts" alt="Imported bank accounts, each with its balance and the time it was last fetched" caption="Imported accounts with their age" />
</div>

<Shot name="month-mobile" alt="The monthly view on a 390 pixel wide phone" :width="390" caption="On a phone" />

Screenshots are the real UI from the offline test harness: the real binary, a simulated bank and invented data.

## Where to go next

- **New here?** [What is Ledger?](/guide/what-is-ledger) and [Concepts](/guide/concepts).
- **Ready to install?** [Install](/guide/install), then [First run](/guide/getting-started).
- **Automating it?** [API and OpenAPI](/reference/api), [Terraform provider](/reference/terraform) and [MCP server](/reference/mcp).

</div>
