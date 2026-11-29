# ADR-0083: Accounts and transactions screens

Status: accepted

## Context

ADR-0081 added the read API for imported accounts, balance snapshots and transactions. The web UI could still show an account only as a card inside a bank connection and a transaction only as the bank fact inside a payment match. A person could not browse what was imported, see how old it is, or tell a pending transaction from a booked one or a transaction the bank stopped reporting. ADR-0037 and ADR-0064 fix the shell and the navigation; ADR-0006, ADR-0043 and the design system fix how states, redaction and amounts are shown.

## Decision

1. **Routes.** `/accounts` (every imported account), `/accounts/{id}` (one account and its balance history), `/transactions` (all accounts, or one with `?account=`) and `/transactions/{id}` (one transaction). The transaction filters live in the address (`account`, `from`, `to`, `status`, `reported`, `match`, `order`), so a filtered list can be bookmarked and the back button works; an invalid value is dropped by the route, never sent to the server. A detail page is a page, not a drawer: focus, the address and the back button then behave as everywhere else.
2. **Navigation.** "Accounts" is a primary link, shown with `connections:read`, the grant every read operation needs. "Transactions" is one link away ("All transactions" on the Accounts screen, and each account's own link), and the transactions screen links back: a second primary link made the header three rows at 1024 px with Suggestions shown, which the shell spec forbids (ADR-0064). Even one extra link needed the header links at 14 px (`text-sm`) from 1024 px up; they stay 16 px below that, where they sit in the Menu.
3. **Balances are not spendable money.** Every balance carries when it was obtained and the account's freshness, and the Accounts and balance-history screens say in words that a balance is what the bank reported, not money safe to spend. Amounts use the shared `Amount` display on the exact decimal text and the currency the server sent; nothing is parsed, summed or converted, and there are no totals across accounts.
4. **Freshness is never silent.** An account that is stale, failed, disconnected, needs reconnecting or was never fetched shows a badge (icon and words) and its last successful refresh; the transaction list shows a summary of every in-scope account that is not fresh, and a row repeats the badge. The stored data stays on screen. A list that cannot load shows the shared failed or disconnected state with a retry; a refresh that fails over loaded data shows the stale notice with its age.
5. **Pending, booked, no longer reported.** Each is a labelled badge with an icon (never colour alone): Pending, Booked, Cancelled, No longer reported (kept as a fact, never deleted), Replaced by a booked entry. Amounts are signed as reported (negative is money out).
6. **Redaction is shown, not hidden.** Without `banking:read` the bank text cell reads "Hidden: needs banking:read" and amounts, dates and identifiers stay. Without `commitments:read` the matching cell reads "Hidden: needs commitments:read" and the match-state filter is not offered nor sent (the server refuses it).
7. **Bank facts stay apart from decisions.** The list and the detail show the match state and the matches as pointers; confirming, rejecting or correcting stays on the payment-match screen, and the merchant stays behind the existing merchant disclosure (`merchants:read`). Links go to `/matches` and the merchant screens.
8. **Responsive and keyboard.** Dense table (real `table` semantics, column and row headers, a caption) from 768 px; below that each row is a stacked card whose cells carry their column names, with the roles kept explicit. The filters are native controls that apply as they change; paging is a "Load more transactions" button with a status line saying how many are loaded and whether more exist (cursor paging, ADR-0011). Everything is reachable by Tab and operable with Enter, Space and the arrow keys; the shared focus ring applies.

## Not modelled / limits

- The payment-match screen has no per-transaction filter yet, so the link goes to the screen, not to the one transaction's matches (the API supports `transaction_id`; a later task can pass it through).
- Reversals and splits are not shown: they have no model (ADR-0081).
- The balance history is a table of snapshots, not a chart.
- The reconnect-superseded refinement the connection card applies per account is not repeated here: a reconnected-but-not-refreshed account shows the server's freshness state.

## Consequences

- A person can answer "what was imported, from where, how old is it" without opening a payment match.
- Both screens degrade honestly: stale and failed accounts, redaction and a lost connection are visible.
- One more link in the primary navigation; the header stays within two rows from 320 to 1280 px (checked by the shell spec).
