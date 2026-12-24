# ADR-0113: Bank connections and the bank's return page on the Bento shell

Status: accepted. A slice of the UI redesign, after [ADR-0110](0110-users-roles-tokens-security-sessions-bento.md). It changes the layout and the words of `/connections` and `/connections/callback`. No API field, grant or refresh rule changes: they stay as [ADR-0040](0040-bank-connection-api-and-ui.md) decided them, except that a connection's `schedule` says `no_provider` at once (point 6). For the layout it replaces what ADR-0040 says about these two screens. Decision C-UI-CONN-1 also changes the top-bar pill of [ADR-0091](0091-bento-app-shell.md): a disconnected bank no longer asks for a reconnect there.

## Decision

1. **The page answers first.** The first card says whether the bank data is current and what the person has to do, bank by bank (`answer.ts`), beside the oldest fetch, the oldest bank date and the access that ends first. While there are more banks than the page has loaded, it speaks only of the banks shown.
2. **Every bank has one need** (`readBank` in `diagnosis.ts`): approve again, renew, fetch, remove the entry, or nothing. The order of the cards, the pill, the band and its one button all follow from it, so they cannot disagree. Reconnecting and retrying stay apart as in ADR-0040. When access ends soon or has ended while the last refresh failed, the band keeps the failure, says when access ends instead of that it is fine, and offers the renewal. Someone without `connections:write` reads what is so and is asked for nothing. "Ledger tries again by itself" is written only when the server gives a next attempt.
3. **Two dates, never one.** Fetched is when Ledger last asked; the bank date is the bank's own. A fetch that succeeded with an old or missing bank date is "Old bank date" or "Bank date unknown", never "Fresh".
4. **Accounts are folded away** unless one of them has something to say that its bank does not already say. Balances with both of their dates, the last try and the error code are in Account details; Organise is in the same menu.
5. **Not connected** is one quiet card after the others. A bank the person disconnected is no fault, so it is not in the error colour and does not make the top-bar pill ask for a reconnect. The pill counts the banks Ledger still fetches and those whose application is off; with none of either it says "No bank is being fetched". An access that is no longer used shows no end date, here, on Accounts or on an account's page.
6. **A bank whose application is off** reads as disconnected, and is told apart from one the person disconnected by `schedule.state: no_provider`. The server reports it exactly when the stored status is active and the application is not in force: at once, whatever the scheduler last said, and also with background refresh off. The card has the power-off icon, links to Bank applications, offers no reconnect, which could not work, and says that nothing new is fetched until the application is turned on again and that the last balances still count. Because they count but no longer update, the pill says "Application off · n of m banks" in the stale tone, so it never reads as fresh; a bank that needs reconnecting or failed comes first (decision C-UI-CONN-2).
7. **Connecting** is in the Sheet: application, country, bank. The country is a list of every country by name. The API does not say which countries have banks, so the page does not either.
8. **The return page says how far it got** in three steps: approved at the bank, recorded in Ledger, accounts fetched. A lost answer is "Ledger cannot tell whether this finished", not a failure, and trying again is safe because the approval counts once. A first fetch that outlives its request is followed until it ends; when its state cannot be read, the page says that the result is not known. One live region stays for the whole visit, so the success is announced. An error code from the address is shown only when it has the shape of a code.

## Consequences

- New: `components/band.tsx` and `components/facts.tsx` (moved out of the settings pages, with `Fact` added), and in `features/banking`: `answer.ts`, `words.tsx`, `countries.ts`, `connect-sheet.tsx` and `connection-sheets.tsx`. `connect-dialog.tsx` is gone.
- Tests: `connections.test.tsx`, `diagnosis.test.ts`, `freshness-pill.test.tsx`, `accounts.test.tsx`, and the end-to-end journeys that connect a simulated bank.

## Limits

- Everything is tested with simulated banks. No live bank was used.
- After a renewal the server's freshness still says that access ended until the next successful fetch. The screens read the renewal instead: stale (or not fetched yet) on the top bar, Accounts, Transactions, Home and Outlook, and "Not fetched since renewal" (or "Not fetched yet") on this page.
- Whether Ledger's access at the bank really ended when an earlier one was replaced is known only as far as the provider answers. When it does not, the return page says so.
