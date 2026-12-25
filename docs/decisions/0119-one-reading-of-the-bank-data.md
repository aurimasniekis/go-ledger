# ADR-0119: The server reads the bank data as a whole by the screens' rule

Status: accepted. Decision C-API-FRESH-1.

## Context

The screens read the bank connections with a rule of their own (renewed access, a switched-off application, an old bank date, banks that are not counted). `freshness.bank` of the month summary kept an older one, "the worst account state of all connections", so an API or MCP client could be told that data was current when the screens said it was not.

## Decision

1. The server's copy of the rule is `bankconnect.Read`, over the same connection views the bank connection routes return. `freshness.bank` is its only reader today.
2. The web UI keeps its own rule, because it also applies it between server reads and on its own clock. One table of bank states holds the two together: `internal/httpapi/monthbank_test.go` writes what the server says to `web/src/features/month/bank-readings.json`, and `bank-reading.test.ts` checks that the screens say the same.
3. The API only gains members. `reading` carries the full answer with `banks`, `banks_affected`, `accounts`, `bank_date` and `oldest_success_at`. `state` keeps its set of values, so a client that validates it still works.
4. Some values of `state` now cover other cases:
   - `stale` also covers an old or unknown bank date, and a renewed bank that was not fetched since (before: `failed`).
   - `disconnected` means a bank application that is off, or that no bank is counted. One disconnected bank beside others no longer sets it.
   - `reconnect_required` also covers a refused refresh while the stored status is still active (before: `failed`).
   - `failed` no longer covers a connection that never completed.
5. `last_success_at` keeps its meaning (the newest fetch of any account).
6. A bank that was fetched and reports no account (none, or none any more) is neither current nor "not fetched yet" (decision C-UI-BANK-4). "Fetched" means that its latest refresh succeeded, or that some account of it, reported or not, was ever fetched.
   - Alone, every screen says "No accounts", as Bank connections does: `reading` is `no_accounts`.
   - Beside other banks it is not counted, like a connection that never completed: it has no balance that could be old. `banks`, `banks_affected` and `accounts` leave it out.
   - `state` is then `disconnected`, the value a connection that never completed also gives alone: nothing is being fetched. `fresh` and `never_refreshed` would be untrue, `none` and `unknown` mean no connection and unread connections, and `stale` would speak of data that could be refreshed.
   - A latest refresh that failed reads `failed` and lost access reads `reconnect_required`, as for any bank.
   - The connection's own `freshness` goes from `fresh` to `never_refreshed` when all its accounts are gone, and is `never_refreshed` for a bank that never had an account: it keeps its set of values, and the screens derive "No accounts" from the accounts and the refresh run.
   - A bank that was never fetched stays `never_refreshed`.

## Consequences

A change to the screens' rule must be made in both places; the shared table fails when a listed state differs. A state that is not in the table is not held.

## Amendment: the last successful fetch of a connection (2026-12-25)

Point 6 read "fetched" from the latest run and the accounts, because the API showed nothing else. A bank that never reported an account and whose next refresh failed then read as never fetched.

- A bank connection now has `last_success_at`: the newer of the end of its latest run with outcome `succeeded` (an empty account list is one) or `partial`, and the latest success of any of its accounts, reported or not. Null when there is neither. A failed, interrupted or running run counts only through an account it did fetch.
- It is read from the stored runs and accounts, so it needs no migration and is right for data stored before.
- "Fetched" in point 6 now means that `last_success_at` is set. So a bank that once answered with no account, and whose latest refresh failed, reads `failed` instead of `never_refreshed`; after renewed access it reads `stale`.
- Bank connections shows it as "Fetched" for a bank with no reported account. With reported accounts it still shows the oldest of their fetches.
