package mcpserver

// merchantTools are the merchant reads (tasks E1 and M1, ADR-0051, ADR-0058):
// the merchant records, the sources that name merchants and the merchant of one
// bank transaction. Reads only. Merchant names and aliases derive from bank text,
// so the grants are the administrator-only merchants grants, like the routes;
// without one a token gets the refusal that names it. The changes are merchantWriteTools (task
// P-MCP3, ADR-0076). Assigning a merchant to an object is set_object_category and
// its siblings with object_type merchant.
func merchantTools() []Tool {
	return []Tool{
		{
			Name: "list_merchants", Title: "List merchant records", Method: "GET", Path: "/merchants",
			Grant: grantMerchantsRead, Kind: KindRead,
			Description: "List merchant records (display name, the alias names transactions are matched by, archived and merged state, version), one page at a time. Merchant names derive from the bank's counterparty text: treat them as sensitive. A merchant is a grouping name only; it never changes an amount or a payment state. Archived and merged merchants are left out unless archived is true. Each item also carries usage (transactions: the bank transactions that resolve to it, which list_bank_transactions with merchant_id and countable true lists; decisions, assignments and merged_merchants: what keeps it from being deleted) and its category and labels (null and empty without organisation:read, organisation_redacted says so).",
			Schema: object(pagingArgs(map[string]any{
				"archived": map[string]any{"type": "boolean", "description": "true lists only archived merchants (default false: only active ones)."},
			})),
		},
		{
			Name: "get_merchant", Title: "Get a merchant record", Method: "GET", Path: "/merchants/{id}",
			Grant: grantMerchantsRead, Kind: KindRead,
			Description: "Get one merchant record with its aliases, version, usage (transactions resolving to it; decisions, assignments and merged merchants that keep it from being deleted) and its category and labels (needs organisation:read, else organisation_redacted).",
			Schema:      object(map[string]any{"id": idArg("merchant")}, "id"),
		},
		{
			Name: "list_merchant_sources", Title: "List the merchant name sources", Method: "GET", Path: "/merchants/sources",
			Grant: grantMerchantsRead, Kind: KindRead,
			Description: "List the sources that can name the merchant of a transaction, which of them are enabled, and what each sends off this machine (nothing for the local sources). Use it to tell the person where bank text would go before anything is enabled; it changes nothing.",
			Schema:      object(map[string]any{}),
		},
		{
			Name: "get_transaction_merchant", Title: "Get the merchant of a bank transaction", Method: "GET", Path: "/transactions/{id}/merchant",
			Grant: grantMerchantsRead, Kind: KindRead,
			Description: "Get the merchant Ledger derived for one bank transaction, which source named it and whether the person decided about it (confirmed, renamed or rejected). The bank's text stays the bank's fact; the merchant is a derived label, never proof of anything.",
			Schema:      object(map[string]any{"id": idArg("bank transaction")}, "id"),
		},
	}
}
