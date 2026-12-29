package mcpserver

// merchantWriteTools are the merchant changes (task P-MCP3, ADR-0076): the merchant records, their
// aliases, merging two records and the person's decision about the merchant of one bank transaction.
// They need the administrator-only merchants:write grant, like the routes, and every change is
// audited by the route's own audit entries. A merchant is a grouping label only: none of these tools
// changes a bank fact, an amount or a payment state. Merging and deleting cannot be undone, so they
// carry the destructive annotation and must be used on the person's instruction only.
func merchantWriteTools() []Tool {
	const person = " Use it only on the person's instruction."
	rec := func(version bool) map[string]any {
		p := map[string]any{"id": idArg("merchant record")}
		if version {
			p["version"] = versionArg("merchant record")
		}
		return p
	}
	return []Tool{
		{
			Name: "create_merchant", Title: "Create a merchant record", Method: "POST", Path: "/merchants",
			Grant: grantMerchantsWrite, Kind: KindWrite,
			Description: "Create a merchant record with a display name and optional alias names that transactions are matched by. An alias already used by another merchant is refused (merchant_alias_taken). Not idempotent: calling it again with the same display name is refused with merchant_alias_taken, which means the first call worked: read list_merchants instead of retrying." + person,
			Schema: object(map[string]any{
				"display_name": str("The name to show, 1 to 200 characters."),
				"aliases":      map[string]any{"type": "array", "items": str("An alias name; matching ignores case, accents and spacing."), "description": "Optional alias names."},
			}, "display_name"),
		},
		{
			Name: "update_merchant", Title: "Change a merchant record", Method: "PATCH", Path: "/merchants/{id}",
			Grant: grantMerchantsWrite, IfMatchArg: "version", Kind: KindWrite,
			Description: "Change the display name or the website (domain) of a merchant record (a JSON Merge Patch). The website only serves to find the merchant's logo while logos are on. The new name is also added as an alias, so transactions match it; a name another merchant has is refused with merchant_alias_taken. A stale version is refused with version_conflict naming the current one." + person,
			Schema: object(withProps(rec(true), map[string]any{"display_name": str("The new display name, 1 to 200 characters. It cannot be cleared."),
				"domain": map[string]any{"type": []string{"string", "null"}, "description": "The merchant's website, such as shop.example; a pasted address is cut down to its host name. null takes it away."}}), "id", "version"),
		},
		{
			Name: "archive_merchant", Title: "Archive a merchant record", Method: "POST", Path: "/merchants/{id}/archive",
			Grant: grantMerchantsWrite, IfMatchArg: "version", Kind: KindWrite,
			Description: "Archive a merchant record: nothing new is attached to it and it leaves the default list; existing assignments stay. Reversible with unarchive_merchant." + person,
			Schema:      object(rec(true), "id", "version"),
		},
		{
			Name: "unarchive_merchant", Title: "Unarchive a merchant record", Method: "POST", Path: "/merchants/{id}/unarchive",
			Grant: grantMerchantsWrite, IfMatchArg: "version", Kind: KindWrite,
			Description: "Make an archived merchant record active again. A merged-away record cannot be unarchived." + person,
			Schema:      object(rec(true), "id", "version"),
		},
		{
			Name: "delete_merchant", Title: "Delete a merchant record", Method: "DELETE", Path: "/merchants/{id}",
			Grant: grantMerchantsWrite, IfMatchArg: "version", Kind: KindDestructive,
			Description: "Delete a merchant record. Refused (merchant_in_use) while decisions or active assignments (including an explicit 'no category') refer to it; stored label removals do not block and go with it: archive_merchant or merge_merchants keeps them. Destructive and not undoable: confirm with the person first." + person,
			Schema:      object(rec(true), "id", "version"),
		},
		{
			Name: "add_merchant_alias", Title: "Add an alias to a merchant record", Method: "POST", Path: "/merchants/{id}/aliases",
			Grant: grantMerchantsWrite, Kind: KindWrite,
			Description: "Add an alias name that transactions are matched to this merchant by. An alias another merchant already has is refused (merchant_alias_taken); an archived or merged merchant takes none (merchant_archived). Idempotent for an alias the merchant already has." + person,
			Schema:      object(withProps(rec(false), map[string]any{"name": str("The alias name, 1 to 200 characters.")}), "id", "name"),
		},
		{
			Name: "remove_merchant_alias", Title: "Remove an alias from a merchant record", Method: "DELETE", Path: "/merchants/{id}/aliases/{alias_id}",
			Grant: grantMerchantsWrite, Kind: KindDestructive,
			Description: "Remove an alias from a merchant record: transactions are no longer matched to the merchant by that name. Add it again with add_merchant_alias. Confirm with the person first." + person,
			Schema:      object(withProps(rec(false), map[string]any{"alias_id": idArg("alias")}), "id", "alias_id"),
		},
		{
			Name: "merge_merchants", Title: "Merge a merchant record into another", Method: "POST", Path: "/merchants/{id}/merge",
			Grant: grantMerchantsWrite, IfMatchArg: "version", Kind: KindDestructive,
			Description: "Merge the merchant record named by merchant_id into the record id (the one that stays): its aliases, decisions and assignments move to id and it becomes a merged-away record that cannot be reused. Where both have a category, or both have a label of the same kind, the kept record's stays unless only the merged-away record's is the person's own; the assignments dropped are counted in the response (kept and replaced). version is the version of id, the record that stays; merchant_version, the version of merchant_id as you read it, is optional but send it: a record renamed, archived or given another alias since is then refused (version_conflict with field merchant_version, showing that record as it is now) instead of merged. Merging cannot be undone: confirm with the person first, naming both records." + person,
			Schema: object(withProps(rec(true), map[string]any{"merchant_id": idArg("merchant record to merge into this one (it goes away)"),
				"merchant_version": map[string]any{"type": "integer", "minimum": 1, "description": "The version of the merchant_id record as returned by a read. When the record has another one, nothing is merged."}}), "id", "version", "merchant_id"),
		},
		{
			Name: "set_transaction_merchant_decision", Title: "Decide the merchant of a bank transaction", Method: "PUT", Path: "/transactions/{id}/merchant/review",
			Grant: grantMerchantsWrite, Kind: KindWrite,
			Description: "Record the person's decision about the merchant of one bank transaction: confirmed (the derived name is right), corrected (name, or merchant_id of an active record, is the merchant) or rejected (the transaction has no known merchant). Last write wins; the audit log keeps the history. The bank's text is never changed and the decision moves no amount or payment state. Never decide on the person's behalf from a similarity score." + person,
			Schema: object(map[string]any{
				"id":          idArg("bank transaction"),
				"decision":    map[string]any{"type": "string", "enum": []string{"confirmed", "corrected", "rejected"}, "description": "What the person decided."},
				"name":        str("The merchant name the person gave; for corrected."),
				"merchant_id": idArg("merchant record the person chose; for corrected"),
			}, "id", "decision"),
		},
		{
			Name: "clear_transaction_merchant_decision", Title: "Withdraw the merchant decision of a bank transaction", Method: "DELETE", Path: "/transactions/{id}/merchant/review",
			Grant: grantMerchantsWrite, Kind: KindDestructive,
			Description: "Remove the person's decision about the merchant of a bank transaction, handing it back to automatic naming. The decision cannot be restored except by deciding again. It is refused with review_inherited when the decision is inherited from the pending transaction this booking superseded: tell the person and do not clear that other transaction's decision on your own. Confirm with the person first." + person,
			Schema:      object(map[string]any{"id": idArg("bank transaction")}, "id"),
		},
	}
}
