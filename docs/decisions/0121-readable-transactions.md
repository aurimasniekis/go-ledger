# ADR-0121: Transactions have a readable title, a kind and a look

Status: Proposed (2026-12-28). Amends [ADR-0053](0053-organisation-model.md) (colour and icon),
[ADR-0054](0054-merchant-enrichment-sources.md) (logos may be stored) and
[ADR-0098](0098-transactions-list-and-detail-panel.md) (what a row shows).

## Context

A card payment arrives as one line of bank text, for example "CARD-000111 Card transaction of 12.34 EUR issued by
Uab Fresh Market Lietuva Vilnius". The bank gives no counterparty. The list shows that text as the title, so every row
looks the same, the category is cut off and labels are not shown. The operator wants title, category and labels to be
the main thing, with a
colour and an icon for categories and labels, and company logos.

## Decision

1. **Three details per transaction**, in `transaction_details`: `title`, `branch` ("Riverside, Vilnius") and `kind`
   (purchase, refund, fee, cash, own_transfer, transfer, income, interest). Each has the origin and source of
   ADR-0053: person > rule > model. `organisation.CanReplace` decides, so there is one precedence rule in Ledger.
2. **Bank facts are not touched.** `bank_transactions` is never written. The panel shows the bank's own text under "From
   the bank", word for word.
3. **Without a stored title** a row shows a fallback made when it is read: the fixed card words, the reference and the
   amount are cut away, nothing else. It is not stored and is marked as waiting (or as not read, when the assistant is
   off). There is no larger parser: the assistant ([ADR-0122](0122-assistant.md)) reads every transaction.
4. **Fees.** `transaction_fee_links` ties a bank fee to the payment it was charged for. Both stay separate transactions
   with their own amounts. The payment's panel lists its fees; the fee's row names its payment.
5. **Colour** is one of twelve palette tokens (slate, red, orange, amber, lime, green, teal, cyan, blue, indigo, violet,
   pink), never a CSS value, so contrast is checked once per theme. A new category or label without a colour gets the
   least used one. Colour is never the only sign: the name is always there.
6. **Icon** is an Iconify name (`set:name`), drawn in the browser by `@iconify/react`. Ledger bundles and stores no icon
   data. Without an icon, or when it does not load, the tile shows the first letter of the name.
7. **Logo.** A merchant has an optional `domain`. When logos are on, the server asks logo.dev for that domain once and
   stores the picture in `merchant_logos`; the browser gets it from Ledger. Without a logo the tile shows the category
   icon, else a letter.

## What leaves the machine

| From | To | What | When |
| - | - | - | - |
| Browser | `api.iconify.design` | icon names; in the picker also the words typed into its search. The host sees the IP address and the browser's usual headers. No `Referer` (the UI's policy is `same-origin`) | An icon that is not in the browser's cache is shown, or a person searches |
| Server | `api.logo.dev` | the merchant's domain and the operator's secret key | Once per domain, again after 90 days or on request |
| Server | the download address logo.dev returns | nothing further | Right after the call above |

- **CSP:** `connect-src 'self' https://api.iconify.design`, only while `appearance.icons` is on. Nothing else changes:
  `img-src` stays `'self' data:` because logos come from Ledger. The component is set to that one host; its built-in
  second host is not used.
- **Off switch:** `appearance.icons` (default on, as the operator asked for Iconify) removes the host from the CSP and
  shows letters.
- **Offline:** icons already fetched come from the browser's HTTP cache (the API allows a week), others show the letter.
  Logos are local and always there.
- **Ghost mode** ([C-UI-GHOST-1]) hides amounts and account numbers only. Titles, merchants, logos, icons, colours and
  labels stay visible, like names today. **One change:** today bank text is shown as it is, so the amount inside a card
  text can be read in Ghost mode. The panel's "From the bank" now goes through `hideAmounts`. The fallback title has no
  amount in it.

## logo.dev, checked in its documentation on 2026-12-28

- Fetching `img.logo.dev` from a server and passing the picture on is **not** fair use. Storing is allowed through
  `GET https://api.logo.dev/v2/brands/logo?domain=` with the secret key, which returns a temporary download address.
- A logo costs 2 credits. The free plan has credits for about 250 logos a month. Out of credits is a 402: Ledger stops
  asking until the next month and says so.
- A personal project needs no attribution, a commercial one on the free plan does. The merchant sources page has the
  attribution text (ADR-0054); it gains one for logos.
- 202 means "still indexing": try again later. 404 is stored as `none`.

The client accepts https only and hosts under `logo.dev`, follows no redirect to another host, reads at most 1 MB,
requires an image type, decodes PNG with size limits and encodes it again before storing. The route answers with
`nosniff`, a private cache and an ETag.

## Why

- One table with a row per field, not three columns on one row: a person may set the title while the kind stays the
  assistant's, and each needs its own origin.
- No title on `bank_transactions`: a refresh rewrites those rows, and a correction must survive that.
- Storing logos instead of linking them: the browser would tell logo.dev which shops a person uses every time the list
  opens. Stored logos also work offline.
- Rejected: loading icon data through Ledger's server. It hides the browser from Iconify, but the operator asked for the
  React component, and an icon name says little. The off switch covers the rest.

## Consequences

- Titles and merchants come from bank text, so they need `banking:read` and `merchants:read` and are null without them.
- The search also looks in titles and merchant names.
- Every table that refers to a bank transaction must be in the purge. The purge test fails otherwise. A fee link can
  join
  two banks, so it goes when either side is purged.
- Hard to undo: the colour tokens and kinds are CHECK lists; another value needs a migration.

[C-UI-GHOST-1]: ../design-system.md
