---
layout: home
title: Ledger
hero:
  name: Ledger
  text: Paid, upcoming and overdue, every month
  tagline: >-
    Record your recurring commitments once. Ledger imports your bank accounts, matches payments to bills only when it
    can explain why, and shows each month against your balances.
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
  - title: Bank data as received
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
      your override. Unpaid items planned for this month are carried in from their own month.
  - title: An outlook, never a promise
    details: >-
      The commitments still due, compared with each balance and its date, per currency. Record the income you expect and it
      also estimates the days until then. Everyday spending is not in it. It is never a guarantee of
      money that is safe to spend.
  - title: Matching you can check and correct
    details: >-
      Ledger auto-confirms only an exact amount (or your tolerance, short only) in the same currency, on a booked transaction
      within three days, with no other candidate. Everything else waits for you, and a wrong decision can be corrected.
  - title: Freshness you can see
    details: >-
      Every figure says how old it is. When a bank or rate service is down, Ledger keeps working from its own data
      and marks it stale, disconnected or failed.
  - title: Built for automation
    details: >-
      A versioned Management API with OpenAPI, a command-line client, a Terraform provider and an MCP server, all
      with the same permissions. Optional Pulse events. One Go binary, SQLite, the web UI embedded.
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

<Shot name="month-hero" full="month" alt="The monthly view for next month, grouped by salary: under each expected salary the payments that fall after it, among them an overdue hosting payment carried in with a planned date and a domain renewal recorded by hand, with the estimate of what stands after each group" caption="The monthly view (invented data)" />

<div class="ld-gallery">
<Shot name="outlook-hero" alt="The outlook through next month: the balance now, the estimated lowest day and last day, and a chart of the expected salaries and recorded commitments on the way" caption="The outlook against recorded commitments" />
<Shot name="matches-hero" alt="The payment matches review queue: two identical bank payments offered for one hosting occurrence, waiting for a decision" caption="Payment matches waiting for review" />
<Shot name="month-past-hero" full="month-past" alt="The previous month: the rent marked Paid with a bank match, an overdue hosting payment with a planned later date, and an overdue insurance premium, below the overdue and deferred totals" caption="Last month: paid, overdue, deferred" />
<Shot name="transactions-hero" alt="Bank transactions with logo, title, category, labels and amount, and one selected with its details" caption="Bank transactions you can read" />
</div>

<Shot name="month-mobile" alt="The monthly view on a 390 pixel wide phone, grouped by salary: the overdue hosting payment carried in, a paid domain renewal and upcoming payments" :width="390" caption="On a phone" />

Screenshots are the real UI from the offline test harness: the real binary, a simulated bank and invented data.

## Where to go next

- **New here?** [What is Ledger?](/guide/what-is-ledger) and [Concepts](/guide/concepts).
- **Ready to install?** [Install](/guide/install), then [First run](/guide/getting-started).
- **Automating it?** [API and OpenAPI](/reference/api), [Terraform provider](/reference/terraform) and [MCP server](/reference/mcp).

</div>
