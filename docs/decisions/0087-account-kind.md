# ADR-0087: Account kind: the bank's code, and the person's correction

Status: accepted. Task B8a of the UI redesign. It adds a fact and a correction and changes no total; which kinds the outlook counts is a separate, still open decision.

## Context

Enable Banking reports a `cash_account_type` for each account (the repository's fixtures carry `CACC` and `SVGS`). The adapter parsed it and dropped it, so Ledger could not tell a current account from a savings or credit account. The redesigned Home groups accounts, so it needs a kind to show.

## Decision

1. **Two bank facts on `bank_accounts`** (migration 0040), written by every import like `product`: `provider_account_type`, the code as reported (upper-cased, NULL when absent), and `provider_kind`, what the adapter maps it to. Rows that exist before the migration read `other` with no code until their next refresh.
2. **Kinds** are `current`, `savings`, `credit`, `loan` and `other`. The mapping lives in the Enable Banking adapter (`internal/providers/enablebanking`), not in the store or the API.
3. **Only verified codes are mapped.** No Enable Banking documentation of the field or its code list is in the repository, so only the two codes the fixtures carry are mapped: `CACC` to `current` and `SVGS` to `savings`. Every other code, and an absent one, is `other`; the raw code is stored anyway, so widening the table later needs no new import. The wider ISO 20022 list (TRAN, SLRY, CARD, LOAN and others) is **not verified** here. In particular `SACC` is settlement, not savings, and a mapping must never go by a code's first letter.
4. **The person's correction is a separate table**, `bank_account_kinds` (one row per account, keyed by the account), never mixed into the bank fact. An import never writes it, it follows the account across a reconnect (the account keeps its row), a purge removes it and counts it (`account_kinds_removed` in the purge audit entry and plan), and `provider_account_type` is unchanged by it.
5. **API.** `BankAccount` and `BankAccountEntry` gain `provider_account_type` (string or null), `kind` (effective) and `kind_source` (`provider` or `user`); `GET /bank-accounts` filters by `kind` (repeatable); `outlook.accounts[]` gains `kind`. `PUT /bank-accounts/{id}/kind` and `DELETE /bank-accounts/{id}/kind` (grant `connections:write`) set and reset the correction and return the account.
6. **Last write wins**, not If-Match. An account with no correction has no version to quote, and the other per-object choices (category assignments, merchant decisions) are last-write-wins with the audit log keeping the history. Both writes are audited in the same transaction (`bank_account.kind_set`, `bank_account.kind_reset`, with the new, previous and provider kind); a reset of an account without a correction writes nothing.
7. **MCP**: `set_bank_account_kind` (write) and `reset_bank_account_kind` (destructive hint, like the other resets); the list and get tools carry the new fields and the `kind` filter.
8. **No total changes.** The outlook still counts every account's balance exactly as before. `kind` is shown only.

## Not done here

- Outlook totals by kind and any `kind_excluded` policy for credit and loan accounts wait for the operator's answer (B8b).
- `identifier_hint` on `outlook.accounts[]` (F8) is not part of this change.
- Terraform: a `ledger_bank_account_kind` resource (account, kind; destroy resets to the bank's value) and a `ledger_bank_accounts` data source are a follow-up in the provider repository.
