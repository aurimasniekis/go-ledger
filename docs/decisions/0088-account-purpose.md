# ADR-0088: Account purpose: the bank's code, and the person's choice

Status: accepted. Task B8a of the UI redesign; decision C-UI-ACCOUNT-PURPOSE (the operator's answer to F9). It adds facts, a choice and a setting and changes no total; the outlook and the balance still count what they counted before (task B8b changes that).

## Context

Enable Banking reports a `cash_account_type` for each account (the repository's fixtures carry `CACC` and `SVGS`). The adapter parsed it and dropped it. The operator wants each account to have a purpose the person sets on the account screen (day-to-day money, savings, emergency cash, and so on), with the bank's type only suggesting the default.

## Decision

1. **Two bank facts on `bank_accounts`** (migration 0040), written by every import like `product`: `provider_account_type`, the code as reported (upper-cased, NULL when absent), and `default_purpose`, what the adapter maps it to. Rows that exist before the migration read `other` with no code until their next refresh.
2. **Purposes** are `day_to_day`, `savings`, `emergency_fund`, `credit_card`, `loan`, `investment` and `other`. Custom, user-named purposes come later if the operator asks.
3. **Defaults** (in the Enable Banking adapter, not the store or the API): `CACC` to `day_to_day`, `SVGS` to `savings`, `CARD` to `credit_card`, `LOAN` to `loan`, every other code and an absent one to `other`. **Only `CACC` and `SVGS` are verified**, against the fixtures. `CARD` and `LOAN` are ISO 20022 `ExternalCashAccountType1Code` values kept on the operator's decision but not verified: no Enable Banking documentation of the field or its code list is in the repository. The rest of that list (TRAN, SLRY, LLSV and others) is not mapped; in particular `SACC` is settlement, not savings, and a mapping must never go by a code's first letter. The raw code is stored whatever it is.
4. **The person's choice is a separate table**, `bank_account_purposes` (one row per account, keyed by the account), never mixed into the bank fact. An import never writes it, it follows the account across a reconnect (the account keeps its row), a purge removes it and counts it (`account_purposes_removed` in the purge audit entry and plan), and `provider_account_type` is unchanged by it. Deleting the row falls back to the default.
5. **A counting setting per purpose**, `account_purpose_settings`: whether accounts of that purpose count toward the balance. With no row a purpose uses its default: only `day_to_day` counts. The setting is stored, audited and exposed, **and read by nothing**: no balance or outlook total changes.
6. **API.** `BankAccount` and `BankAccountEntry` gain `provider_account_type`, `purpose` (effective), `purpose_source` (`provider` or `user`) and `default_purpose`; `GET /bank-accounts` filters by `purpose` (repeatable); `outlook.accounts[]` gains `purpose`. `GET`, `PUT` and `DELETE /bank-accounts/{id}/purpose` read, set and reset the choice (the writes return the account). `GET /bank-account-purposes` lists the settings and `PUT /bank-account-purposes/{purpose}` sets one. Reads need `connections:read`, writes `connections:write`.
7. **Last write wins**, not If-Match. An account with no choice has no version to quote, and the other per-object choices (category assignments, merchant decisions) are last-write-wins with the audit log keeping the history. Writes are audited in the same transaction: `bank_account.purpose_set` and `bank_account.purpose_reset` (new, previous and default purpose; a reset of an account without a choice writes nothing), and `account_purpose.counting_set` (new and previous value).
8. **MCP**: `set_bank_account_purpose`, `reset_bank_account_purpose` (destructive hint, like the other resets), `list_bank_account_purposes` and `set_bank_account_purpose_counting`; the list and get tools carry the new fields and the `purpose` filter. The Go client has the matching calls.

## Not done here

- Using the counting setting in the outlook and the Balance, "Owed" for credit and loans, and the Home groupings wait for B8b.
- `identifier_hint` on `outlook.accounts[]` (F8) is not part of this change.
- Terraform: a `ledger_bank_account_purpose` resource (account, purpose; destroy resets to the default), a `ledger_bank_account_purpose_setting` resource and a `ledger_bank_accounts` data source are a follow-up in the provider repository.
