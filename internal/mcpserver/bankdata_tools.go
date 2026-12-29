package mcpserver

import (
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/presentation"
)

func accountPurposeEnum() []any {
	var out []any
	for _, k := range banking.AccountPurposes() {
		out = append(out, string(k))
	}
	return out
}

// bankDataWriteTools are the person's choice of an account's purpose and the
// per-purpose counting settings (task B8a): typed calls of the Management API
// routes. The purpose needs connections:write (connections:read for the list),
// the counting setting settings:write. Both are versioned like the own-transfer
// mark: a first choice takes no version, replacing or removing one needs its
// version. The bank's own account-type code is never changed; the outlook's
// balance counts only the purposes whose setting is on (ADR-0093).
func bankDataWriteTools() []Tool {
	return []Tool{
		{
			Name: "set_bank_account_purpose", Title: "Set an account's purpose", Method: "PUT", Path: "/bank-accounts/{id}/purpose",
			Grant: grantConnectionsWrite, Kind: KindWrite,
			Description: "Record what an imported account is for, as the person's choice: day_to_day, savings, emergency_fund, credit_card, loan, investment or other. It is kept apart from the bank's own account-type code (provider_account_type), which it never changes, and no import replaces it. The purpose decides whether the account's balance is in the outlook's balance: only purposes whose counting setting is on count (day_to_day by default), and credit_card and loan never do; no account of a disconnected bank counts. A first choice takes no version; replacing one needs its version (purpose_version of the account; precondition_required without it, version_conflict when stale). Setting the purpose the account already has changes nothing. Audited as bank_account.purpose_set.",
			Schema: object(map[string]any{"id": idArg("bank account"),
				"purpose": map[string]any{"type": "string", "enum": accountPurposeEnum(), "description": "The purpose to record."},
				"version": versionArg("purpose choice (the account's purpose_version; only when replacing one)")}, "id", "purpose"),
		},
		{
			Name: "reset_bank_account_purpose", Title: "Fall back to an account's default purpose", Method: "DELETE", Path: "/bank-accounts/{id}/purpose",
			Grant: grantConnectionsWrite, IfMatchArg: "version", Kind: KindDestructive,
			Description: "Remove the person's choice of an imported account's purpose, so it is the default again (from the bank's account type; day_to_day while the type is not read yet). Needs the choice's version (the account's purpose_version). Not found when the account has no choice. Audited as bank_account.purpose_reset.",
			Schema:      object(map[string]any{"id": idArg("bank account"), "version": versionArg("purpose choice (the account's purpose_version)")}, "id", "version"),
		},
		{
			Name: "list_bank_account_purposes", Title: "List account purposes and their counting settings", Method: "GET", Path: "/bank-account-purposes",
			Grant: grantConnectionsRead, Kind: KindRead,
			Description: "List every account purpose with whether its accounts count toward the outlook's balance (only day_to_day by default), whether it is owed (credit_card and loan, which never count), whether that is the default and the setting's version.",
			Schema:      object(map[string]any{}),
		},
		{
			Name: "set_bank_account_purpose_counting", Title: "Set whether a purpose counts toward the balance", Method: "PUT", Path: "/bank-account-purposes/{purpose}",
			Grant: grantSettingsWrite, Kind: KindWrite,
			Description: "Record whether accounts of a purpose count toward the balance. Needs settings:write. A first setting takes no version; replacing one needs its version (precondition_required without it, version_conflict when stale). Setting the value it already has changes nothing. Setting the default value while the purpose has the default stores nothing. counts_toward_balance true is refused for credit_card and loan: owed money never counts. Audited as account_purpose.counting_set; the outlook's balance follows it from the next read.",
			Schema: object(map[string]any{"purpose": map[string]any{"type": "string", "enum": accountPurposeEnum(), "description": "The purpose."},
				"counts_toward_balance": map[string]any{"type": "boolean", "description": "Whether its accounts count toward the balance."},
				"version":               versionArg("counting setting (only when replacing one)")}, "purpose", "counts_toward_balance"),
		},
		{
			Name: "reset_bank_account_purpose_counting", Title: "Return a purpose's counting setting to its default", Method: "DELETE", Path: "/bank-account-purposes/{purpose}",
			Grant: grantSettingsWrite, IfMatchArg: "version", Kind: KindDestructive,
			Description: "Remove the person's counting setting of a purpose, so it counts as its default again (only day_to_day). Needs settings:write and the setting's version. Not found when the purpose already has the default (with or without a version). Audited as account_purpose.counting_reset.",
			Schema:      object(map[string]any{"purpose": map[string]any{"type": "string", "enum": accountPurposeEnum(), "description": "The purpose."}, "version": versionArg("counting setting")}, "purpose", "version"),
		},
	}
}

// bankDataTools are the reads of imported bank data (ADR-0081): accounts with
// their latest balances and freshness, balance snapshots and transactions. Reads
// only; each is a typed call of the Management API route and needs
// connections:read, like the connection tools. The bank's own text needs
// banking:read as well, and is null without it.
func bankDataTools() []Tool {
	return []Tool{
		{
			Name: "list_bank_accounts", Title: "List imported bank accounts", Method: "GET", Path: "/bank-accounts",
			Grant: grantConnectionsRead, Kind: KindRead,
			Description: "List the accounts imported from the bank connections, in ID order, one page at a time, each with its connection and institution, its data freshness (when it was last imported successfully, whether that is stale, and why the last attempt failed) and the latest balance of each type the bank reported with when it was obtained. Check freshness before relying on a balance: a stale or failed account keeps its last stored figures. An account with no reported balance shows none, never zero. A balance is a bank report, never money that is safe to spend. Account numbers are shown only as a four-character hint. Each account has a purpose (day_to_day, savings, emergency_fund, credit_card, loan, investment or other) with purpose_source (user when the person set it; provider, a default from the bank's own provider_account_type code, day_to_day when that is null because the bank gave no usable type; or not_read, the bank's type has not been read yet so the default day_to_day applies until the next successful import) purpose_version (the version of the person's choice, null without one) and purpose_set_at (when the person made that choice, UTC, null without one); the purpose decides whether the account counts in the outlook's balance (only purposes whose counting setting is on; credit_card and loan never; no account of a disconnected bank).",
			Schema: object(pagingArgs(map[string]any{
				"connection_id":      map[string]any{"type": "array", "items": idArg("bank connection"), "description": "Only accounts of these connections."},
				"provider":           map[string]any{"type": "array", "items": str("A provider name."), "description": "Only accounts of these providers."},
				"currency":           map[string]any{"type": "array", "items": map[string]any{"type": "string", "pattern": "^[A-Z]{3}$"}, "description": "Only accounts in these currencies (XXX: reported in several)."},
				"purpose":            map[string]any{"type": "array", "items": map[string]any{"type": "string", "enum": accountPurposeEnum()}, "description": "Only accounts of these effective purposes (the person's choice, else the default from the bank's account type)."},
				"no_longer_reported": map[string]any{"type": "boolean", "description": "true lists only accounts the provider stopped returning, false only the others."},
			})),
		},
		{
			Name: "get_bank_account", Title: "Get an imported bank account", Method: "GET", Path: "/bank-accounts/{id}",
			Grant: grantConnectionsRead, Kind: KindRead,
			Description: "Get one imported account with its connection, freshness and latest balances.",
			Schema:      object(map[string]any{"id": idArg("bank account")}, "id"),
		},
		{
			Name: "list_bank_account_balances", Title: "List an account's balance snapshots", Method: "GET", Path: "/bank-accounts/{id}/balances",
			Grant: grantConnectionsRead, Kind: KindRead,
			Description: "List the stored balance observations of one account, newest first unless order is oldest, one page at a time. Each snapshot has its type, exact signed amount and currency, the date the bank says it applies to (reference_date) and when Ledger fetched it (obtained_at). Snapshots are append-only history: nothing is converted or summed.",
			Schema: object(pagingArgs(map[string]any{
				"id":               idArg("bank account"),
				"order":            map[string]any{"type": "string", "enum": []any{"newest", "oldest"}, "description": "newest (default) or oldest first. A cursor is valid only with the same order."},
				"type":             map[string]any{"type": "array", "items": map[string]any{"type": "string", "enum": []any{"booked", "available", "expected", "other"}}, "description": "Only these balance types."},
				"obtained_at[gte]": map[string]any{"type": "string", "format": "date-time", "description": "Only snapshots obtained at or after this time (RFC 3339)."},
				"obtained_at[lt]":  map[string]any{"type": "string", "format": "date-time", "description": "Only snapshots obtained before this time (RFC 3339)."},
			}), "id"),
		},
		{
			Name: "list_bank_transactions", Title: "List imported bank transactions", Method: "GET", Path: "/transactions",
			Grant: grantConnectionsRead, Kind: KindRead,
			Description: "List imported bank transactions, newest first by date (booking date, else value date, else transaction date) unless order is oldest or an amount order (amount_asc or amount_desc), one page at a time. Each shows the exact source amount and currency as the bank reported it (signed, negative is money out, never converted), the provider's identifiers and status, its provenance (provider, connection, account, import time), its freshness (the account's, when an import last saw it, and whether it is still reported), and, with commitments:read, the payment matches that refer to it (match_state: confirmed, suggested or unmatched; both null with matches_redacted true without it, and the match_state filter is then refused with 403). A match only links; whether a transaction paid a commitment is the match's decision, never inferred from similar text or amounts. Pending, cancelled, superseded and no-longer-reported transactions are kept as facts but are not countable. The bank's description and counterparty are null (bank_text_redacted) unless the token holds banking:read. transfer_mark is the person's own-transfer mark (null when unmarked); own_transfer_left_out says who left it out of the money figures as a move between own accounts (mark, person or assistant; null when it counts); possible_own_transfer is only a suggestion for one that still counts, never a mark. category is the effective category, null with category_redacted true without organisation:read. Each match names its commitment (commitment_id, commitment_name) and the occurrence's due_date. order amount_asc or amount_desc sorts by currency, then by the signed amount within it: amounts of different currencies are never compared, and never add them up across currencies. presentation is how the transaction is shown (title, branch, kind, merchant, category with color and icon, labels, fees), each value with its origin: user, rule, model, or fallback for a title made from the bank's text; it is a reading, never a bank fact. count_bank_transactions counts what the same filters select.",
			Schema: object(pagingArgs(transactionFilterArgs(map[string]any{
				"order": map[string]any{"type": "string", "enum": []any{string(banking.NewestFirst), string(banking.OldestFirst), string(banking.AmountAscending), string(banking.AmountDescending)},
					"description": "newest (default) or oldest by date; amount_asc or amount_desc by currency, then signed amount within it (never across currencies). A cursor is valid only with the same order and filters."},
			}))),
		},
		{
			Name: "count_bank_transactions", Title: "Count imported bank transactions", Method: "GET", Path: "/transactions/counts",
			Grant: grantConnectionsRead, Kind: KindRead,
			Description: "Count the imported bank transactions the list_bank_transactions filters select: total, pending (booking status), suggested and unmatched (match state; null with matches_redacted true without commitments:read), own_transfer (marked by the person), own_transfer_left_out (left out as a move between own accounts, by a mark or by the two proofs) and possible_own_transfer (still counted, a suggestion, not a mark). The counts equal what walking the list with the same filters returns. Counts only: no amounts, so nothing is added across currencies.",
			Schema:      object(transactionFilterArgs(map[string]any{})),
		},
		{
			Name: "get_bank_transaction", Title: "Get an imported bank transaction", Method: "GET", Path: "/transactions/{id}",
			Grant: grantConnectionsRead, Kind: KindRead,
			Description: "Get one imported bank transaction with its provenance, freshness, payment matches and links to its matches and merchant. The bank's description and counterparty are null unless the token holds banking:read.",
			Schema:      object(map[string]any{"id": idArg("bank transaction")}, "id"),
		},
	}
}

// dateArg is a YYYY-MM-DD argument.
func dateArg(desc string) map[string]any {
	return map[string]any{"type": "string", "format": "date", "pattern": "^[0-9]{4}-[0-9]{2}-[0-9]{2}$", "description": desc}
}

// transactionFilterArgs adds the filters of list_bank_transactions and
// count_bank_transactions to args.
func transactionFilterArgs(args map[string]any) map[string]any {
	for k, v := range map[string]any{
		"account_id":  map[string]any{"type": "array", "items": idArg("bank account"), "description": "Only transactions of these accounts."},
		"date[gte]":   dateArg("Only transactions placed on or after this date (YYYY-MM-DD)."),
		"date[lte]":   dateArg("Only transactions placed on or before this date (YYYY-MM-DD)."),
		"status":      map[string]any{"type": "array", "items": map[string]any{"type": "string", "enum": []any{"booked", "pending", "cancelled", "other"}}, "description": "Only these booking statuses."},
		"reported":    map[string]any{"type": "boolean", "description": "true lists transactions the provider still reports, false those it stopped returning."},
		"countable":   map[string]any{"type": "boolean", "description": "true lists only the countable transactions: booked, still reported and not superseded, the ones that count as a payment (a merchant's usage.transactions is this count with merchant_id); false lists the others."},
		"direction":   map[string]any{"type": "string", "enum": []any{"in", "out"}, "description": "in lists incoming transactions (source amount zero or more), out outgoing ones (negative source amount)."},
		"match_state": map[string]any{"type": "array", "items": map[string]any{"type": "string", "enum": []any{"confirmed", "suggested", "unmatched"}}, "description": "Only transactions with this match state (needs commitments:read)."},
		"transfer": map[string]any{"type": "array", "items": map[string]any{"type": "string", "enum": []any{string(banking.TransferOwn), string(banking.TransferNotOwn), string(banking.TransferPossible), string(banking.TransferLeftOut)}},
			"description": "own_transfer or not_own_transfer: the person's mark; left_out: left out as a move between own accounts; possible: still counted but may be one (a suggestion only)."},
		"category_id": map[string]any{"type": "array", "items": map[string]any{"type": "string", "pattern": "^([0-9A-HJKMNP-TV-Z]{26}|none)$"}, "description": "Only transactions whose effective category is one of these or a child of one, or with none those without a category (needs organisation:read)."},
		"label_id":    map[string]any{"type": "array", "items": idArg("label"), "description": "Only transactions carrying one of these labels (needs organisation:read)."},
		"kind":        map[string]any{"type": "array", "items": enum("A kind.", presentation.Kinds()), "description": "Only transactions of these kinds; one without a kind matches none."},
		"reading":     map[string]any{"type": "array", "items": enum("Where the assistant stands.", banking.TransactionReadings()), "description": "Only transactions where the assistant stands like this: waiting to be read, read, asked (it has an open question), unsure, failed, or off."},
		"origin":      map[string]any{"type": "array", "items": map[string]any{"type": "string", "enum": []any{"user", "rule", "model"}}, "description": "Only transactions with a title, branch, kind, category or label that came from here (needs organisation:read)."},
		"counted":     map[string]any{"type": "boolean", "description": "true lists what the cash flow counts: countable transactions the person did not mark as their own transfer; false lists the others."},
		"set_apart":   map[string]any{"type": "boolean", "description": "true lists cash and payments read as own transfers, which spending by category or merchant sets apart; false lists the others."},
		"currency":    map[string]any{"type": "string", "description": "Only amounts in this currency (ISO 4217)."},
		"merchant_id": map[string]any{"type": "array", "items": idArg("merchant"), "description": "Only transactions whose resolved merchant (the one get_transaction_merchant shows) is one of these merchant records (needs merchants:read). Newest first, this is a merchant's recent transactions. A merchant is a grouping name only, never proof of a payment."},
		"q": map[string]any{"type": "string", "minLength": 1, "maxLength": banking.MaxSearchLength,
			"description": "Only transactions whose description, counterparty, shown title or branch, or (with merchants:read) merchant contains this text, ignoring case (needs banking:read). Bank text: never repeat it into logs."},
	} {
		args[k] = v
	}
	return args
}
