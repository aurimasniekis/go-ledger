package mcpserver

import "github.com/aurimasniekis/go-ledger/internal/domain/presentation"

// transactionTools change how a bank transaction is shown (ADR-0121): its
// title, branch and kind and which payment a fee belongs to. They write the
// person's own word beside the bank's facts, which never change.
func transactionTools() []Tool {
	const person = " Use it only on the person's instruction: what it sets counts as the person's own word, and no rule or assistant replaces it."
	const needs = " Also needs banking:read: the server refuses without it."
	field := enum("What to change: title, branch (the shop or place) or kind (what sort of payment it is).", presentation.Fields())
	return []Tool{
		{
			Name: "set_transaction_detail", Title: "Set a transaction's title, branch or kind", Method: "PUT", Path: "/transactions/{id}/details/{field}",
			Grant: grantOrganisationWrite, Kind: KindWrite,
			Description: "Set the title, branch or kind a bank transaction is shown with. The bank's description, counterparty and amount never change. kind is one of purchase, refund, fee, cash, own_transfer, transfer, income or interest; it changes no amount and records no own-transfer mark, but own_transfer takes this payment and its other side out of money in, money out, spending and budgets when that side is found in another of the person's accounts (get_cash_flow). Last write wins." + needs + person,
			Schema: object(map[string]any{
				"id": idArg("bank transaction"), "field": field,
				"value": map[string]any{"type": "string", "minLength": 1, "maxLength": presentation.MaxValue, "description": "The new value."},
			}, "id", "field", "value"),
		},
		{
			Name: "reset_transaction_detail", Title: "Undo a transaction's title, branch or kind", Method: "DELETE", Path: "/transactions/{id}/details/{field}",
			Grant: grantOrganisationWrite, Kind: KindDestructive,
			Description: "Take the stored title, branch or kind of a bank transaction away. The last value a rule or the assistant gave comes back if there is one; without any, the title is made from the bank's text. Not found when nothing is stored. Refused with detail_inherited when it was set on the pending transaction this one replaced. Confirm with the person first." + needs,
			Schema:      object(map[string]any{"id": idArg("bank transaction"), "field": field}, "id", "field"),
		},
		{
			Name: "set_transaction_fee_of", Title: "Say which payment a fee belongs to", Method: "PUT", Path: "/transactions/{id}/fee-of",
			Grant: grantOrganisationWrite, Kind: KindWrite,
			Description: "Record that a bank transaction is a fee charged for another one, or with payment_id null that it belongs to none. It only links the two: no amount changes and nothing is added up. A fee has no fees of its own (fee_of_fee)." + needs + person,
			Schema: object(map[string]any{
				"id":         idArg("bank transaction that is the fee"),
				"payment_id": map[string]any{"type": []string{"string", "null"}, "pattern": "^[0-9A-HJKMNP-TV-Z]{26}$", "description": "The payment's identifier, or null for no payment."},
			}, "id", "payment_id"),
		},
	}
}
