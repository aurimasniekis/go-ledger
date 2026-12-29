package mcpserver

import (
	"slices"

	"github.com/aurimasniekis/go-ledger/internal/domain/authz"
)

var (
	grantSettingsRead     = authz.G(authz.ResourceSettings, authz.ActionRead)
	grantSettingsWrite    = authz.G(authz.ResourceSettings, authz.ActionWrite)
	grantIntegrationsRead = authz.G(authz.ResourceIntegrations, authz.ActionRead)
	grantRulesRead        = authz.G(authz.ResourceRules, authz.ActionRead)
	grantRulesWrite       = authz.G(authz.ResourceRules, authz.ActionWrite)
)

var settingsReadAny = []authz.Grant{grantSettingsRead, grantIntegrationsRead}

// settingsGroupGrants is the grant each group needs to be read (the route's
// own per-group check): integrations:read for IntegrationGroups, settings:read
// for the rest.
func settingsGroupGrants() map[string]authz.Grant {
	m := map[string]authz.Grant{}
	for _, g := range SettingsGroups {
		m[g] = grantSettingsRead
		if slices.Contains(IntegrationGroups, g) {
			m[g] = grantIntegrationsRead
		}
	}
	return m
}

// SettingsGroups are the singleton runtime-settings groups a read tool can
// name (ADR-0066 point 8), and IntegrationGroups are those of them that need
// the integrations grant besides settings:read.
var (
	SettingsGroups    = []string{"reporting", "banking", "rates", "merchant_enrichment", "auth", "oidc", "pulse", "mcp", "logging", "alerts", "jobs", "assistant", "learning", "appearance", "logos"}
	IntegrationGroups = []string{"merchant_enrichment", "pulse", "assistant", "logos"}
)

// DecisionProviders and DecisionTasks are the keys of the keyed objects.
var (
	DecisionProviders = []string{"openrouter", "openai", "anthropic", "typesafe"}
	DecisionTasks     = []string{"categorisation", "label_suggestion", "alerts", "payment_matching"}
)

func enumStrings(desc string, vs []string) map[string]any {
	return map[string]any{"type": "string", "enum": vs, "description": desc}
}

func nullableString(desc string) map[string]any {
	return map[string]any{"type": []string{"string", "null"}, "description": desc}
}

func nullableBool(desc string) map[string]any {
	return map[string]any{"type": []string{"boolean", "null"}, "description": desc}
}

const secretNote = " Secrets never appear: a secret member is shown only as set or unset (with when and where it was set), never its value."

// settingsTools are the runtime-settings tools (task S10, ADR-0066 point 25,
// ADR-0072). Every tool is a typed call of a Management API route, so grants,
// validation, pinning (409 setting_pinned), audit and the sensitive-write gate
// are the route's. Reads cover every group and object; writes exist only for
// groups with no sensitive member in the arguments they accept, and the
// server refuses the sensitive writes from MCP whatever a client sends.
func settingsTools() []Tool {
	patchNote := " A JSON Merge Patch: only the members given change, null removes the stored value so the member falls back to configuration or the default. A member that configuration (a flag, the environment, .env or YAML) sets is pinned and refused (409 setting_pinned, naming the key and the layer, never a value). A stale version is refused with a conflict that names the current one. The change is audited with field names, never values."
	return []Tool{
		{
			Name: "list_settings_groups", Title: "List the runtime settings groups", Method: "GET", Path: "/settings",
			AnyGrants: settingsReadAny, Kind: KindRead,
			Description: "List the runtime settings groups the token may read (reporting, banking, rates, merchant_enrichment, auth, oidc, pulse, mcp, logging, alerts, assistant, learning, appearance, logos), each with its version, whether any member is pinned by configuration, and when it was last changed. Needs settings:read or integrations:read: a token lists only the groups its grants allow (settings:read the groups of settings, integrations:read merchant_enrichment, pulse, assistant and logos)." + secretNote,
			Schema:      object(map[string]any{}),
		},
		{
			Name: "get_settings_group", Title: "Get a runtime settings group", Method: "GET", Path: "/settings/{group}",
			AnyGrants: settingsReadAny, Kind: KindRead,
			ObjectGrantArg: "group", ObjectGrants: settingsGroupGrants(),
			Description: "Get one settings group: every member's effective value, where each value comes from (default, stored through the API, captured, or a configuration layer), which members are pinned by configuration (and so cannot be changed through the API), the version (needed to change it) and apply_state (whether the running process uses the values: applied, restart_required or failed with a code). The reporting zone's source captured is the zone taken at first start. The merchant_enrichment, pulse, assistant and logos groups need integrations:read, the others settings:read; a refusal names the group's grant." + secretNote,
			Schema:      object(map[string]any{"group": enumStrings("The settings group.", SettingsGroups)}, "group"),
		},
		{
			Name: "get_deployment_settings", Title: "Get the deployment settings", Method: "GET", Path: "/settings/deployment",
			Grant: grantSettingsRead, Kind: KindRead,
			Description: "Read the deployment settings (listeners, database, proxies, log format, key-encryption key and file-backed secrets) as set by configuration. They are read-only through the API and cannot be changed at runtime: only whether a secret or file is set is shown, never a value or a path.",
			Schema:      object(map[string]any{}),
		},
		{
			Name: "update_reporting_settings", Title: "Change the reporting settings", Method: "PATCH", Path: "/settings/reporting",
			Grant: grantSettingsWrite, IfMatchArg: "version", Kind: KindWrite,
			Description: "Change the reporting time zone and reporting currency. Changing the zone reclassifies due dates and monthly views: it is refused (409 reclassification_required, naming the current and the resulting zone) unless reclassify is true, which you set only when the person has explicitly said they want that. The zone change is audited with the old and new zone. A pinned member is refused (409 setting_pinned)." + patchNote,
			Schema: object(map[string]any{
				"version":    versionArg("reporting settings group"),
				"timezone":   nullableString("An IANA zone name such as Europe/Vilnius. Changing the effective zone needs reclassify true."),
				"currency":   nullableString("The reporting currency, ISO 4217, three upper-case letters."),
				"reclassify": map[string]any{"type": "boolean", "description": "Set true only when the person has explicitly asked to change the zone and accepts that due dates and monthly views are reclassified. Never stored."},
			}, "version"),
		},
		{
			Name: "update_banking_settings", Title: "Change the banking timing settings", Method: "PATCH", Path: "/settings/banking",
			Grant: grantSettingsWrite, IfMatchArg: "version", Kind: KindWrite,
			Description: "Change the bank consent lifetime, the staleness threshold and the background refresh schedule. The redirect URL and the provider base URL are sensitive (they decide where a bank sends the person and where bank data is fetched from): they cannot be changed through MCP. Durations are Go duration texts such as 5m or 720h." + patchNote,
			Schema: object(map[string]any{
				"version":                  versionArg("banking settings group"),
				"consent_ttl":              nullableString("How long a bank consent is requested for, a duration such as 2160h."),
				"stale_after":              nullableString("How old fetched data may be before it is shown as stale, a duration such as 24h."),
				"refresh.enabled":          nullableBool("Whether the background refresh runs."),
				"refresh.interval":         nullableString("How often the background refresh runs, a duration."),
				"refresh.request_cooldown": nullableString("The least time between two refreshes of one connection, a duration."),
				"refresh.max_backoff":      nullableString("The longest wait after repeated refresh failures, a duration."),
			}, "version"),
		},
		{
			Name: "update_rates_settings", Title: "Change the exchange-rate settings", Method: "PATCH", Path: "/settings/rates",
			Grant: grantSettingsWrite, IfMatchArg: "version", Kind: KindWrite,
			Description: "Change whether the exchange-rate provider is on, its source and its refresh, staleness and timeout settings. The provider's base URL is sensitive (rates are fetched from it) and cannot be changed through MCP. Durations are Go duration texts such as 24h." + patchNote,
			Schema: object(map[string]any{
				"version":          versionArg("rates settings group"),
				"enabled":          nullableBool("Whether the rate provider is on."),
				"source":           nullableString("The rate source key, for example ECB."),
				"refresh_interval": nullableString("How often rates are refreshed, a duration."),
				"stale_after":      nullableString("How old a rate may be before it is stale and unused in converted totals, a duration."),
				"timeout":          nullableString("The provider request timeout, a duration."),
			}, "version"),
		},
		{
			Name: "update_logging_settings", Title: "Change the log level", Method: "PATCH", Path: "/settings/logging",
			Grant: grantSettingsWrite, IfMatchArg: "version", Kind: KindWrite,
			Description: "Change the minimum log level; it applies at once without a restart." + patchNote,
			Schema: object(map[string]any{
				"version": versionArg("logging settings group"),
				"level":   map[string]any{"type": []string{"string", "null"}, "enum": []any{"debug", "info", "warn", "error", nil}, "description": "The minimum log level."},
			}, "version"),
		},

		{
			Name: "list_decision_providers", Title: "List the decision providers", Method: "GET", Path: "/decision-providers",
			Grant: grantIntegrationsRead, Kind: KindRead,
			Description: "List the model providers Ledger may send decision requests to (openrouter, openai, anthropic, typesafe) with their settings, sources, pinned members and apply state. The API key is write-only: only whether it is set (and when, and from where) is shown. Provider settings can be changed only with a signed-in session or the root token, never through MCP." + secretNote,
			Schema:      object(map[string]any{}),
		},
		{
			Name: "get_decision_provider", Title: "Get a decision provider", Method: "GET", Path: "/decision-providers/{provider}",
			Grant: grantIntegrationsRead, Kind: KindRead,
			Description: "Get one decision provider's settings with their sources, pinned members, version and apply state." + secretNote,
			Schema:      object(map[string]any{"provider": enumStrings("The provider.", DecisionProviders)}, "provider"),
		},
		{
			Name: "list_decision_tasks", Title: "List the decision tasks", Method: "GET", Path: "/decision-tasks",
			Grant: grantIntegrationsRead, Kind: KindRead,
			Description: "List the decision tasks (categorisation, label_suggestion, alerts, payment_matching): whether each is enabled, its provider, model, capability, timeout, monthly request budget, retries, auto-apply and its minimum-confidence floor (auto_apply_min_confidence, default 0.90: a suggestion below it stays pending for review), the fields it may send and its fallback. A task decides what leaves the process, so its settings can be changed only with a signed-in session or the root token, never through MCP.",
			Schema:      object(map[string]any{}),
		},
		{
			Name: "get_decision_task", Title: "Get a decision task", Method: "GET", Path: "/decision-tasks/{task}",
			Grant: grantIntegrationsRead, Kind: KindRead,
			Description: "Get one decision task's settings with their sources, pinned members, version and apply state.",
			Schema:      object(map[string]any{"task": enumStrings("The task.", DecisionTasks)}, "task"),
		},
		{
			Name: "list_decision_consents", Title: "List decision consents", Method: "GET", Path: "/decision-consents",
			Grant: grantIntegrationsRead, Kind: KindRead,
			Description: "List the recorded consents to send transaction details to a model provider, oldest granted first, one page at a time, each with its provider, the texts and attestations the person accepted, who granted it and whether it was revoked. Granting and revoking a consent need a signed-in session or the root token and are never available through MCP.",
			Schema:      object(pagingArgs(map[string]any{})),
		},
		{
			Name: "get_decision_consent", Title: "Get a decision consent", Method: "GET", Path: "/decision-consents/{id}",
			Grant: grantIntegrationsRead, Kind: KindRead,
			Description: "Get one decision consent with what was attested and whether it is revoked.",
			Schema:      object(map[string]any{"id": idArg("decision consent")}, "id"),
		},
		{
			Name: "get_bank_application", Title: "Get a bank provider application", Method: "GET", Path: "/bank-applications/{application}",
			Grant: grantConnectionsRead, Kind: KindRead,
			Description: "Get one bank-data provider application by name: its mode (app or developer: the provider's own terms, not production versus sandbox), environment, whether it is enabled, whether it comes from configuration or was created through the API, the SHA-256 of its public key (to compare with the provider's control panel) and its capabilities. The private key is write-only and never shown. Applications are created, changed and deleted only with a signed-in session or the root token, never through MCP." + secretNote,
			Schema:      object(map[string]any{"application": str("The application name, as returned by list_bank_applications.")}, "application"),
		},

		{
			Name: "list_rules", Title: "List matching rules", Method: "GET", Path: "/rules",
			Grant: grantRulesRead, Kind: KindRead,
			Description: "List the expression rules used for payment matching, one page at a time, each with its name, expression, purpose, confirming flag, priority, whether it is enabled or archived, its version and last_run: its outcome in the latest matching run that evaluated it (complete, incomplete or failed, with the pairs evaluated and matched, failed evaluations and reason codes), or null when no run has. A rule that is not confirming only suggests a match for a person to decide; a confirming rule can confirm a payment without a person, still subject to every matching safeguard. Expressions may hold fragments of bank text, which is why rules are administrator-only.",
			Schema: object(pagingArgs(map[string]any{
				"archived":     map[string]any{"type": "boolean", "description": "Only archived (true) or only active (false) rules; omit for both."},
				"enabled":      map[string]any{"type": "boolean", "description": "Only enabled (true) or disabled (false) rules."},
				"confirming":   map[string]any{"type": "boolean", "description": "Only confirming (true) or only suggesting (false) rules."},
				"purpose":      enumStrings("Only rules of this purpose.", []string{"matching"}),
				"name[prefix]": str("Only names starting with this text, ignoring case."),
			})),
		},
		{
			Name: "evaluate_rule", Title: "Try a rule expression on a sample", Method: "POST", Path: "/rules/evaluate",
			Grant: grantRulesWrite, Kind: KindWrite,
			Description: "Dry-run an expression on a sample transaction and occurrence and see whether it matches. Nothing is stored: no rule, suggestion or match is created or changed, and the expression and the sample are not logged or audited (only the call and its outcome are). A compile problem is a validation error on expression; an evaluation problem is a normal answer with matched false and the message. All sample members are strings (amounts as decimal text, dates as YYYY-MM-DD); omitted members are empty. It needs rules:write, as the route does.",
			Schema: object(map[string]any{
				"expression": map[string]any{"type": "string", "minLength": 1, "description": "The expr-lang expression to try."},
				"transaction": withDescription(object(map[string]any{
					"amount":       str("The transaction amount as decimal text."),
					"currency":     str("The transaction currency, ISO 4217."),
					"date":         str("The booking date, YYYY-MM-DD."),
					"status":       str("The transaction status."),
					"description":  str("The bank description text."),
					"counterparty": str("The counterparty name."),
				}), "The sample bank transaction; omitted members are empty."),
				"occurrence": withDescription(object(map[string]any{
					"commitment":   str("The commitment name."),
					"amount":       str("The occurrence amount as decimal text."),
					"currency":     str("The occurrence currency, ISO 4217."),
					"due_date":     str("The due date, YYYY-MM-DD."),
					"planned_date": str("The planned date, YYYY-MM-DD."),
				}), "The sample commitment occurrence; omitted members are empty."),
			}, "expression"),
		},
		{
			Name: "get_rule", Title: "Get a matching rule", Method: "GET", Path: "/rules/{id}",
			Grant: grantRulesRead, Kind: KindRead,
			Description: "Get one rule with its version (needed to change, archive or delete it) and last_run, its outcome in the latest matching run that evaluated it (null when none has). A matched count is of candidate pairs, not payments: the matching safeguards still decide.",
			Schema:      object(map[string]any{"id": idArg("rule")}, "id"),
		},
		{
			Name: "create_rule", Title: "Create a suggesting rule", Method: "POST", Path: "/rules",
			Grant: grantRulesWrite, Kind: KindWrite,
			Description: "Create a rule that only suggests: its matches are proposals a person must confirm. The expression is compiled when written (a problem is a validation error naming the position, never echoing bank text). A confirming rule can confirm payments without a person, so creating one is a sensitive write and is not available through MCP: confirming is always false here. Not idempotent: list_rules by name before retrying after an unclear answer.",
			Schema: object(map[string]any{
				"name":       map[string]any{"type": "string", "minLength": 1, "description": "The rule's name."},
				"expression": map[string]any{"type": "string", "minLength": 1, "description": "The expr-lang expression over the transaction and the occurrence."},
				"purpose":    enumStrings("What the rule is for.", []string{"matching"}),
				"confirming": map[string]any{"type": "boolean", "enum": []any{false}, "description": "Must be false or omitted: a confirming rule cannot be created through MCP."},
				"priority":   map[string]any{"type": "integer", "description": "Lower numbers are evaluated first (default 100)."},
				"enabled":    map[string]any{"type": "boolean", "description": "Whether the rule runs (default true)."},
			}, "name", "expression"),
		},
		{
			Name: "update_rule", Title: "Change a suggesting rule", Method: "PATCH", Path: "/rules/{id}",
			Grant: grantRulesWrite, IfMatchArg: "version", Kind: KindWrite,
			Description: "Change a rule's members (a JSON Merge Patch: only the members given change). confirming can only be set to false: turning a rule confirming on is sensitive and not available through MCP. Changing the expression, purpose or priority of a rule that is confirming, or enabling one, is also refused (403) from MCP; disabling it is allowed, and so is turning confirming off, which any rules:write token may do. A stale version is refused with a conflict that names the current one.",
			Schema: object(map[string]any{
				"id":         idArg("rule"),
				"version":    versionArg("rule"),
				"name":       map[string]any{"type": "string", "minLength": 1, "description": "The rule's name."},
				"expression": map[string]any{"type": "string", "minLength": 1, "description": "The expr-lang expression."},
				"purpose":    enumStrings("What the rule is for.", []string{"matching"}),
				"confirming": map[string]any{"type": "boolean", "enum": []any{false}, "description": "Only false: turns a confirming rule into a suggesting one."},
				"priority":   map[string]any{"type": "integer", "description": "Lower numbers are evaluated first."},
				"enabled":    map[string]any{"type": "boolean", "description": "Whether the rule runs."},
			}, "id", "version"),
		},
		{
			Name: "archive_rule", Title: "Archive a rule", Method: "POST", Path: "/rules/{id}/archive",
			Grant: grantRulesWrite, IfMatchArg: "version", Kind: KindWrite,
			Description: "Archive a rule: it stops acting and is kept. Reversible with unarchive_rule for a rule that is not confirming (unarchiving a confirming rule is sensitive and not available through MCP).",
			Schema:      object(map[string]any{"id": idArg("rule"), "version": versionArg("rule")}, "id", "version"),
		},
		{
			Name: "unarchive_rule", Title: "Unarchive a rule", Method: "POST", Path: "/rules/{id}/unarchive",
			Grant: grantRulesWrite, IfMatchArg: "version", Kind: KindWrite,
			Description: "Make an archived rule act again. Refused (403) from MCP for a confirming rule, which needs a signed-in session or the root token.",
			Schema:      object(map[string]any{"id": idArg("rule"), "version": versionArg("rule")}, "id", "version"),
		},
		{
			Name: "delete_rule", Title: "Delete a rule", Method: "DELETE", Path: "/rules/{id}",
			Grant: grantRulesWrite, IfMatchArg: "version", Kind: KindDestructive,
			Description: "Delete a rule. The suggestions it made stay and are dropped as stale by the next matching run. Destructive and not undoable (archive_rule keeps it): confirm with the person first.",
			Schema:      object(map[string]any{"id": idArg("rule"), "version": versionArg("rule")}, "id", "version"),
		},
	}
}
