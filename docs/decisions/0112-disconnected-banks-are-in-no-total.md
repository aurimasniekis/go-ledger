# ADR-0112: A disconnected bank is in no total

Status: Accepted. Operator decision C-UI-CONN-1. It changes which accounts [ADR-0044](0044-outlook.md) point 4 and [ADR-0093](0093-outlook-balance-by-purpose.md) count.

## Context

Disconnecting a bank keeps its accounts, balances and transactions as history. The outlook kept adding the last balance of such a bank to the total Balance, although nothing updates it any more.

## Decision

1. An account whose connection has the stored status `disconnected` is in no total of the outlook: not `balance` or `balance_less_still_due`, not a `by_purpose` group (savings, emergency fund and the owed cards and loans included), not the converted aggregate, and not the counts and dates that go with them. The rule is applied once, where the outlook reads the accounts (`outlook.Service`), which Home, the Accounts and Outlook screens, the API and MCP all use.
2. The account stays in `accounts[]` with its last balance, `counted: false` and `not_counted_reason: disconnected`. The data reasons take precedence (`no_longer_reported`, `no_balance`, `unsupported_balance_type`): such an account had nothing to count. The reason takes precedence over `owed` and `purpose_not_counted`.
3. Only `disconnected` is meant. Failed, stale and reconnect-required banks count as before. A connection that is only **shown** as disconnected because its bank application is switched off or no longer configured ([ADR-0066](0066-runtime-settings-api.md) point 8) keeps its stored status and still counts.
4. Reconnecting counts the accounts again, with the balances already stored until the next refresh replaces them. Nothing is migrated or deleted.
5. A screen whose total leaves accounts out says so, owed amounts included ("You may owe more than shown"). It names the accounts, each bank once, or counts them where the card already lists and marks them. It goes by `not_counted_reason`, never by the connection status, so a switched-off application gets no "not counted" text. The marks of a total come from the accounts in it: one left out neither marks nor describes it. A total also says so when a connected bank reported none of its accounts ("bank reported no accounts", only on the whole outlook and only while every account of that bank is `no_longer_reported`).

   A bank behind a switched-off application reads **Application off**, not "Disconnected", wherever it would read as disconnected or current: on the Accounts screen (the account row and the bank), on the account page, on Bank connections, in the totals on Home, Accounts and Outlook, and in the freshness summary and the panel of Transactions. For an account whose balance is in a total, the row says "Its last balance is still in this total." and the account page names that total (Balance, the savings totals, the owed total, or the total for its purpose). A bank the person disconnected shows **Disconnected**, also while its application is off. A total with more than one thing wrong behind it names the worst: a needed reconnect or a failed refresh before **Application off**.

   A bank whose access has ended shows **Reconnect needed**, also while its application is off; Bank connections says that the application comes first.

   While the bank connections are loading or could not be read, no screen names a reason it does not know: a bank that reads as disconnected says **Bank state loading** or **Bank state not read**, and a total that would read as fresh says the same. Known facts about a total (reconnect needed, a failed refresh, stale, an old bank date, not fetched yet) stay, and a reload in the background keeps what was known. Transactions says it too while its accounts are not there. The web UI tells a switched-off bank from a disconnected one by the connection's `schedule.state: no_provider` ([ADR-0113](0113-bank-connections-bento.md)), as the top bar does.

6. The disconnect question lists under what ends that the accounts stop counting, and under what stays their last balances, marked as not counted. A disconnected bank on Bank connections says "kept, not counted".

## Why

A balance that can no longer change is not a current bank balance, and the comparison with what is still due read better than it was. Leaving the savings and owed totals as they were would have made them disagree with Balance. Leaving out a debt can make the picture look better than it is, which is why the screens name it.

## Consequences

- The meaning of `balance` changes again, and `not_counted_reason` gains `disconnected`: a client that lists the values exhaustively must accept it.
- A currency whose only balances are of disconnected banks has no balance, and has no currency line unless something is still due in it.
- The bank-data routes (`/bank-accounts`, `/bank-connections`) are unchanged: they report facts and sum nothing. So are transactions, matching and cash flow.
- A bank behind a switched-off application keeps counting a balance that nothing updates until the application is back. This is decided, and the screens say it.
