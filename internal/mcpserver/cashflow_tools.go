package mcpserver

import "github.com/aurimasniekis/go-ledger/internal/domain/cashflow"

// cashFlowTools are the cash flow and the person's own-transfer marks (task
// B6a, ADR-0088). The cash flow is a read of booked bank transactions under
// connections:read; a mark is the person's correction of how a transaction
// counts, under connections:write, and is never decided on the person's
// behalf from a similar amount or a possible-transfer pair.
func cashFlowTools() []Tool {
	const person = " Use it only on the person's instruction: a possible transfer pair, a similar amount or a similar text proves nothing."
	return []Tool{
		{
			Name: "get_cash_flow", Title: "Get money in and money out for a month", Method: "GET", Path: "/cash-flow",
			Grant: grantConnectionsRead, Kind: KindRead,
			Description: "Money in and money out of one month per currency, from the booked bank transactions as imported: exact source amounts, never converted and never added across currencies. The current month (the default) counts through today and is compared with the same days of the previous month (compare_to, 'vs same point last month'); a completed month is compared with the whole previous month. The weekly and previous_weekly fields split the same two spans into Monday-start weeks, cut at the span's ends, each with exact money in, money out and count that add up to the currency's totals. Pending, cancelled, superseded and no-longer-reported transactions do not count and are counted in excluded. A transfer between the person's own accounts is left out (own_transfers_excluded, by_assistant the part the assistant's kind left out) when the person marked it, or when its kind (assistant's or person's) says own transfer and the other side is found in another of their accounts; the person's not_own_transfer mark keeps it counted. possible_own_transfers are those with only one of the two proofs; they still count. Read coverage before relying on a figure: stale accounts and accounts whose imported history starts after the month or comparison start make it incomplete. Never present it as money that is safe to spend; show notice with it.",
			Schema: object(map[string]any{
				"month": map[string]any{"type": "string", "pattern": "^[0-9]{4}-(0[1-9]|1[0-2])$", "description": "The month, YYYY-MM; the current month in the reporting time zone when absent. A future month is refused."},
			}),
		},
		{
			Name: "get_transaction_transfer_mark", Title: "Get a transaction's own-transfer mark", Method: "GET", Path: "/transactions/{id}/transfer-mark",
			Grant: grantConnectionsRead, Kind: KindRead,
			Description: "Get the person's mark on a bank transaction: own_transfer (left out of money in and money out) or not_own_transfer (counted, never offered as a possible transfer), with who decided it and its version. Not found when the transaction has no mark.",
			Schema:      object(map[string]any{"id": idArg("bank transaction")}, "id"),
		},
		{
			Name: "set_transaction_transfer_mark", Title: "Mark a transaction as an own transfer, or as not one", Method: "PUT", Path: "/transactions/{id}/transfer-mark",
			Grant: grantConnectionsWrite, Kind: KindWrite,
			Description: "Record the person's decision that a booked bank transaction moved money between two of their own accounts (own_transfer: left out of money in and money out) or did not (not_own_transfer). The bank's transaction never changes. Only booked transactions can be marked (transaction_not_booked). A new mark takes no version; replacing an existing one needs its version (precondition_required without it, version_conflict when stale). Mark each side of a transfer separately." + person,
			Schema: object(map[string]any{
				"id":      idArg("bank transaction"),
				"mark":    enum("own_transfer or not_own_transfer, as the person decided.", cashflow.Marks()),
				"version": versionArg("transfer mark (only when replacing one)"),
			}, "id", "mark"),
		},
		{
			Name: "clear_transaction_transfer_mark", Title: "Remove a transaction's own-transfer mark", Method: "DELETE", Path: "/transactions/{id}/transfer-mark",
			Grant: grantConnectionsWrite, IfMatchArg: "version", Kind: KindDestructive,
			Description: "Remove the person's own-transfer mark, so the usual rule applies to the transaction again: it counts, unless its kind says own transfer and its other side is found (get_cash_flow). The mark cannot be restored except by marking again. Confirm with the person first." + person,
			Schema:      object(map[string]any{"id": idArg("bank transaction"), "version": versionArg("transfer mark")}, "id", "version"),
		},
	}
}
