package mcpserver

import "github.com/aurimasniekis/go-ledger/internal/domain/banking"

func accountKindEnum() []any {
	var out []any
	for _, k := range banking.AccountKinds() {
		out = append(out, string(k))
	}
	return out
}

// bankDataWriteTools are the person's correction of an account's kind (task
// B8a): a typed call of the Management API route, needing connections:write.
// The bank's own account-type code is never changed, and no total depends on
// the kind.
func bankDataWriteTools() []Tool {
	return []Tool{
		{
			Name: "set_bank_account_kind", Title: "Correct an account's kind", Method: "PUT", Path: "/bank-accounts/{id}/kind",
			Grant: grantConnectionsWrite, Kind: KindWrite,
			Description: "Record the person's word for what sort of account an imported account is: current, savings, credit, loan or other. It is kept apart from the bank's own account-type code (provider_account_type), which it never changes, and no import replaces it. The kind is for grouping and display only and changes no total. Last write wins; the audit log keeps the history (bank_account.kind_set).",
			Schema: object(map[string]any{"id": idArg("bank account"),
				"kind": map[string]any{"type": "string", "enum": accountKindEnum(), "description": "The kind to record."}}, "id", "kind"),
		},
		{
			Name: "reset_bank_account_kind", Title: "Hand an account's kind back to the bank's value", Method: "DELETE", Path: "/bank-accounts/{id}/kind",
			Grant: grantConnectionsWrite, Kind: KindDestructive,
			Description: "Remove the person's correction of an imported account's kind, so the kind is what the bank's account-type code maps to again. Idempotent. Audited as bank_account.kind_reset.",
			Schema:      object(map[string]any{"id": idArg("bank account")}, "id"),
		},
	}
}

// bankDataTools are the reads of imported bank data (ADR-0081): accounts with
// their latest balances and freshness, balance snapshots and transactions. Reads
// only; each is a typed call of the Management API route and needs
// connections:read, like the connection tools. The bank's own text needs
// banking:read as well, and is null without it.
func bankDataTools() []Tool {
	dateArg := func(desc string) map[string]any {
		return map[string]any{"type": "string", "format": "date", "pattern": "^[0-9]{4}-[0-9]{2}-[0-9]{2}$", "description": desc}
	}
	return []Tool{
		{
			Name: "list_bank_accounts", Title: "List imported bank accounts", Method: "GET", Path: "/bank-accounts",
			Grant: grantConnectionsRead, Kind: KindRead,
			Description: "List the accounts imported from the bank connections, in ID order, one page at a time, each with its connection and institution, its data freshness (when it was last imported successfully, whether that is stale, and why the last attempt failed) and the latest balance of each type the bank reported with when it was obtained. Check freshness before relying on a balance: a stale or failed account keeps its last stored figures. An account with no reported balance shows none, never zero. A balance is a bank report, never money that is safe to spend. Account numbers are shown only as a four-character hint. Each account has a kind (current, savings, credit, loan or other) with kind_source (user when the person corrected it, else provider) and the bank's own provider_account_type code; the kind is for grouping and display and changes no total.",
			Schema: object(pagingArgs(map[string]any{
				"connection_id":      map[string]any{"type": "array", "items": idArg("bank connection"), "description": "Only accounts of these connections."},
				"provider":           map[string]any{"type": "array", "items": str("A provider name."), "description": "Only accounts of these providers."},
				"currency":           map[string]any{"type": "array", "items": map[string]any{"type": "string", "pattern": "^[A-Z]{3}$"}, "description": "Only accounts in these currencies (XXX: reported in several)."},
				"kind":               map[string]any{"type": "array", "items": map[string]any{"type": "string", "enum": accountKindEnum()}, "description": "Only accounts of these effective kinds (the person's correction, else the bank's)."},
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
			Description: "List imported bank transactions, newest first by date (booking date, else value date, else transaction date) unless order is oldest, one page at a time. Each shows the exact source amount and currency as the bank reported it (signed, negative is money out, never converted), the provider's identifiers and status, its provenance (provider, connection, account, import time), its freshness (the account's, when an import last saw it, and whether it is still reported), and, with commitments:read, the payment matches that refer to it (match_state: confirmed, suggested or unmatched; both null with matches_redacted true without it, and the match_state filter is then refused with 403). A match only links; whether a transaction paid a commitment is the match's decision, never inferred from similar text or amounts. Pending, cancelled, superseded and no-longer-reported transactions are kept as facts but are not countable. The bank's description and counterparty are null (bank_text_redacted) unless the token holds banking:read.",
			Schema: object(pagingArgs(map[string]any{
				"order":       map[string]any{"type": "string", "enum": []any{string(banking.NewestFirst), string(banking.OldestFirst)}, "description": "newest (default) or oldest first. A cursor is valid only with the same order and filters."},
				"account_id":  map[string]any{"type": "array", "items": idArg("bank account"), "description": "Only transactions of these accounts."},
				"date[gte]":   dateArg("Only transactions placed on or after this date (YYYY-MM-DD)."),
				"date[lte]":   dateArg("Only transactions placed on or before this date (YYYY-MM-DD)."),
				"status":      map[string]any{"type": "array", "items": map[string]any{"type": "string", "enum": []any{"booked", "pending", "cancelled", "other"}}, "description": "Only these booking statuses."},
				"reported":    map[string]any{"type": "boolean", "description": "true lists transactions the provider still reports, false those it stopped returning."},
				"match_state": map[string]any{"type": "array", "items": map[string]any{"type": "string", "enum": []any{"confirmed", "suggested", "unmatched"}}, "description": "Only transactions with this match state."},
			})),
		},
		{
			Name: "get_bank_transaction", Title: "Get an imported bank transaction", Method: "GET", Path: "/transactions/{id}",
			Grant: grantConnectionsRead, Kind: KindRead,
			Description: "Get one imported bank transaction with its provenance, freshness, payment matches and links to its matches and merchant. The bank's description and counterparty are null unless the token holds banking:read.",
			Schema:      object(map[string]any{"id": idArg("bank transaction")}, "id"),
		},
	}
}
