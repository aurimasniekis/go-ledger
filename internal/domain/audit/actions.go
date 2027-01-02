package audit

import "time"

// Action names for the events the audit log records. Names are stable: they
// are read by the audit API and by people. Each is registered in [Definitions]
// with the detail fields it may carry.
const (
	SignInSucceeded Action = "auth.signin_succeeded" // Details: method, recovery_codes_remaining (method recovery_code), device (known)
	SignInFailed    Action = "auth.signin_failed"    // Details: method, reason, device (known)

	// Sessions and credentials (A2, ADR-0026). The target of a session event
	// is the session; of a password or re-authentication event, the user.
	SessionEnded           Action = "auth.session_ended"           // Details: reason (signed_out, terminated)
	OtherSessionsEnded     Action = "auth.other_sessions_ended"    // Details: sessions_ended (the user ended every session but the current one; target is the user)
	PasswordChanged        Action = "auth.password_changed"        // Details: by (self, administrator, host), sessions_ended, device_cookies_revoked
	Reauthenticated        Action = "auth.reauthenticated"         // Details: method
	ReauthenticationFailed Action = "auth.reauthentication_failed" // Details: method, reason, device (known)
	// A one-time recovery sign-in issued from the host (break-glass, A6,
	// ADR-0033); its use is auth.signin_succeeded with method
	// recovery_sign_in. The target is the user.
	RecoverySignInIssued Action = "auth.recovery_sign_in_issued" // Details: by (host), expires_at

	// Second factors (A3, ADR-0030). The target is the user.
	TwoFactorEnabled   Action = "two_factor.enabled"                    // Details: method, replaced (true, false), sessions_ended, verified_with
	TwoFactorDisabled  Action = "two_factor.disabled"                   // Details: method, by (self, administrator, host), verified_with
	RecoveryCodesReset Action = "two_factor.recovery_codes_regenerated" // Details: count, verified_with

	// Single-sign-on links (A6, ADR-0033). The target is the user.
	OIDCLinked   Action = "oidc.linked"   // Details: provider, by (self, provisioning)
	OIDCUnlinked Action = "oidc.unlinked" // Details: provider, by (self, host)

	TokenCreated   Action = "token.created"    // Details: grants, root, expires_at, parent_token_id (created by a token; never the token)
	TokenRevoked   Action = "token.revoked"    // the actor is the owner, an administrator or a token with tokens:write
	TokenWriteUsed Action = "token.write_used" // Details: method, route (the route pattern, never the URL), interactive_steps (skipped)

	MCPToolCalled Action = "mcp.tool_called" // state-changing MCP call. Details: tool, outcome

	CorrectionRecorded Action = "correction.recorded" // Details: kind
	CorrectionReversed Action = "correction.reversed" // Details: kind

	// ReportingTimezoneChanged: the reporting zone in force changed (ADR-0066
	// point 6a), by configuration at startup (actor system) or through the
	// API with reclassify (the caller). Target setting/reporting.timezone.
	ReportingTimezoneChanged Action = "settings.reporting_timezone_changed" // Details: from, to

	// Runtime settings (ADR-0066). The target is the settings group (target
	// type "setting_group", the group name). Details: group, fields (the
	// member names written or reset, comma separated). Never a value: a value
	// may be a URL with a token in it.
	SettingsUpdated Action = "settings.updated"
	SettingsReset   Action = "settings.reset"
	// DecisionProviderUpdated and DecisionTaskUpdated are SettingsUpdated for
	// the keyed decision objects (ADR-0066 points 8 and 20, task S8): the same
	// details (group, fields), never a value. A reset is SettingsReset.
	DecisionProviderUpdated Action = "decision_provider.updated"
	DecisionTaskUpdated     Action = "decision_task.updated"
	// SettingsShown is "ledger settings show" on the host: the stored layer
	// was read. The target is the group, or "*" for every group. Details:
	// group. Never a value.
	SettingsShown Action = "settings.shown"

	// Integration secrets (ADR-0066 points 12 and 20). The target is the
	// owner (a settings group: target type "setting_group"). Details:
	// owner_type, owner, secret (the member name). Resealed is the host's
	// reseal after a key-encryption key change (target "integration_secrets",
	// details: count). Never a value, a hash of one or its length.
	IntegrationSecretSet      Action = "integration_secret.set"
	IntegrationSecretCleared  Action = "integration_secret.cleared"
	IntegrationSecretResealed Action = "integration_secret.resealed"

	// Bank applications (ADR-0066 points 8 and 20, task S7). The target is
	// the application (target type "bank_application", its ULID). Details:
	// name, mode, environment (created); name, mode, fields, previous_name
	// (updated: the field names changed, and the former name on a rename);
	// name, mode (deleted). Never a value, an application id or a key: the
	// private key's own set and clear are integration_secret.set and
	// integration_secret.cleared.
	BankApplicationCreated Action = "bank_application.created"
	BankApplicationUpdated Action = "bank_application.updated"
	BankApplicationDeleted Action = "bank_application.deleted"
	// BankApplicationAdopted: a created or renamed application took a name
	// that bank connections already record (details: name, mode, environment,
	// connections: the count). Same rule: never a value.
	BankApplicationAdopted Action = "bank_application.adopted"

	// Payment matches (X1, ADR-0035). The target is the match. Details:
	// occurrence_id, transaction_id, origin, from (the state before; none
	// for a new match), currency. Never the amount, a reason or bank text.
	PaymentMatchSuggested Action = "payment_match.suggested"
	PaymentMatchConfirmed Action = "payment_match.confirmed"
	PaymentMatchRejected  Action = "payment_match.rejected"
	PaymentMatchUnmatched Action = "payment_match.unmatched"
	PaymentMatchCorrected Action = "payment_match.corrected"
	PaymentMatchReversed  Action = "payment_match.reversed"
	// PaymentMatchUnconfirmed is a confirmation taken back by the person who
	// made it, inside the undo window: the match is a suggestion again
	// (ADR-0045).
	PaymentMatchUnconfirmed Action = "payment_match.unconfirmed"
	// PaymentMatchUnrejected is a rejection taken back by the person who
	// made it, inside the undo window: the match is a suggestion again
	// (decision D-REJECT-UNDO, ADR-0045 amendment).
	PaymentMatchUnrejected Action = "payment_match.unrejected"
	// What the bank did with a payment a person confirmed while it was pending
	// (ADR-0128), recorded by the import as the system: booked as it was,
	// booked with another amount, dropped (no longer reported, cancelled or
	// taken by another match), or reported again.
	PaymentMatchBooked         Action = "payment_match.booked"
	PaymentMatchBookingChanged Action = "payment_match.booking_changed"
	PaymentMatchDropped        Action = "payment_match.dropped"
	PaymentMatchReturned       Action = "payment_match.returned"

	// Merchant decisions (E1, ADR-0051). The target is the bank transaction
	// (target type "transaction"). Details: from (the decision before: none,
	// inherited from a superseded pending transaction, confirmed, corrected or
	// rejected) and via. Never the merchant name: it is
	// free text the person typed or a source returned.
	MerchantConfirmed     Action = "merchant.confirmed"
	MerchantCorrected     Action = "merchant.corrected"
	MerchantRejected      Action = "merchant.rejected"
	MerchantReviewCleared Action = "merchant.review_cleared"

	// Transfer marks (task B6a, ADR-0088). The target is the bank transaction
	// (target type "transaction"). Details: mark (own_transfer or
	// not_own_transfer) and previous (the mark it replaced, or none) when
	// set; previous (the mark removed) when cleared; and via. Never an
	// amount, account or bank text.
	TransactionTransferMarkSet     Action = "transaction.transfer_mark_set"
	TransactionTransferMarkCleared Action = "transaction.transfer_mark_cleared"

	// Merchant records (task M1, ADR-0058, D-MER 1a). The target is the
	// merchant (target type "merchant", its id: an identifier, never a name).
	// Details: via; origin (user, decision or assistant) when created; fields when
	// updated; for a merge, merged_from (the merchant merged away) and the
	// counts of aliases, decisions, enrichments, categories and labels moved,
	// of assignments kept and of automatic assignments replaced. Never a name
	// or an alias: they derive from bank text. A delete carries label_removals, the
	// count of the person's stored label removals deleted with the merchant.
	MerchantCreated      Action = "merchant.created"
	MerchantUpdated      Action = "merchant.updated"
	MerchantArchived     Action = "merchant.archived"
	MerchantUnarchived   Action = "merchant.unarchived"
	MerchantDeleted      Action = "merchant.deleted"
	MerchantAliasAdded   Action = "merchant.alias_added"
	MerchantAliasRemoved Action = "merchant.alias_removed"
	MerchantMerged       Action = "merchant.merged"
	// A person removed a merchant's logo, or asked to look for it again
	// (ADR-0121). Details: via.
	MerchantLogoRemoved   Action = "merchant.logo_removed"
	MerchantLogoRequested Action = "merchant.logo_requested"

	// Transaction details (ADR-0121). The target is the bank transaction whose
	// title, branch or kind changed, or the fee whose payment did. Details:
	// field (details only), change (set, none: "belongs to no payment", reset),
	// origin and from (the origins of the new and the replaced value) and via;
	// never the value, which comes from bank text.
	TransactionDetailChanged  Action = "transaction.detail_changed"
	TransactionFeeLinkChanged Action = "transaction.fee_link_changed"
	// Organisation (O1, ADR-0053). A definition event targets the category,
	// label or bucket (target type "category", "label" or "bucket"); details:
	// kind, via and, as the action says, fields (the members changed, never
	// their values: names are free text) or reassigned (how many assignments
	// moved to the replacement). An assignment event targets the object
	// (target type "transaction", "commitment", "account" or "merchant"; a
	// merchant by its record's id since ADR-0058); details: kind,
	// change, origin, from (the origin of what it replaced, or none), via. An
	// automatic run records one event per object it changed.
	OrganisationDefinitionCreated    Action = "organisation.definition_created"
	OrganisationDefinitionUpdated    Action = "organisation.definition_updated"
	OrganisationDefinitionArchived   Action = "organisation.definition_archived"
	OrganisationDefinitionUnarchived Action = "organisation.definition_unarchived"
	OrganisationDefinitionDeleted    Action = "organisation.definition_deleted"
	OrganisationAssignmentChanged    Action = "organisation.assignment_changed"
	OrganisationAutomaticApplied     Action = "organisation.automatic_applied"

	// Matching rules (X2b, ADR-0072). The target is the rule (target type
	// "rule"). Details: via, confirming (whether the rule may confirm
	// automatically) and, for an update, fields (the members changed, never
	// their values: the expression may hold bank-text fragments). The audit
	// log never holds an expression, a transaction or a description.
	RuleCreated    Action = "rule.created"
	RuleUpdated    Action = "rule.updated"
	RuleArchived   Action = "rule.archived"
	RuleUnarchived Action = "rule.unarchived"
	RuleDeleted    Action = "rule.deleted"

	// Sorting (task B, ADR-0122 and ADR-0123). A rule event targets the
	// sorting rule and says who made it; a run event targets the run with its
	// kind and counts; a consent event targets the consent, an answered
	// question the transaction. Never a name, a text, an amount or a value.
	SortingRuleCreated        Action = "sorting_rule.created"
	SortingRuleUpdated        Action = "sorting_rule.updated"
	SortingRuleDeleted        Action = "sorting_rule.deleted"
	SortingRunStarted         Action = "sorting_run.started"
	SortingRunEnded           Action = "sorting_run.ended"
	SortingRunUndone          Action = "sorting_run.undone"
	SortingValueUndone        Action = "sorting_run.value_undone"
	AssistantConsentGranted   Action = "assistant.consent_granted"
	AssistantConsentRevoked   Action = "assistant.consent_revoked"
	AssistantQuestionAnswered Action = "assistant.question_answered"

	// Bank connections (B4, ADR-0040). The target is the connection. Details:
	// provider and application (names only: never a session, code, account or
	// institution), reconnect (true when the consent renewed an existing
	// connection) and, for a refresh on request, the run's outcome.
	BankConnectionStarted          Action = "bank_connection.started"
	BankConnectionReconnectStarted Action = "bank_connection.reconnect_started"
	BankConnectionConnected        Action = "bank_connection.connected"
	BankConnectionDisconnected     Action = "bank_connection.disconnected"
	BankRefreshRequested           Action = "bank_connection.refresh_requested"
	// A reconnect replaced the provider session and the old one could not be
	// ended (it may still be live at the bank). Details: provider,
	// application and the error kind, never a session reference.
	BankSessionEndFailed Action = "bank_connection.session_end_failed"
	// A person asked for an automatic matching run through the API (X2,
	// ADR-0039). The matches it wrote are audited one by one as
	// payment_match.* with the system as actor. The target is the run
	// (target ID "run"). Details: the counts.
	// A refresh that failed with reconnect-required (or similar) after the
	// connection was re-authorised or disconnected left the connection as it
	// is. Details: provider, application, kind (the failure's), status (the
	// status it would have set).
	BankStatusUpdateSkipped Action = "bank_connection.status_update_skipped"
	// A disconnected connection's bank facts were purged, by the host (decision
	// D8, ADR-0082, "ledger purge connection") or by an administrator through
	// the Management API (ADR-0111). The target is the connection,
	// which no longer exists afterwards; this entry is the lasting record.
	// Details: provider, application, by (host or api) and the counts the purge
	// removed, snapshotted or changed (payment matches kept with an evidence
	// snapshot, person decisions removed): never an account, a description or
	// an amount.
	BankConnectionPurged Action = "bank_connection.purged"
	// A person set an imported account's purpose, or handed it back to the
	// default (B8a). The target is the account (target type "bank_account").
	// Details: purpose (the new effective purpose; the default for a reset),
	// previous (the effective purpose before) and default_purpose (what the
	// bank's account type defaults to). Never an account number or name.
	BankAccountPurposeSet   Action = "bank_account.purpose_set"
	BankAccountPurposeReset Action = "bank_account.purpose_reset"
	// A person changed whether accounts of a purpose count toward the balance
	// (B8a). The target is the purpose (target type "account_purpose").
	// Details: counts (true or false) and previous (true, false or default).
	AccountPurposeCountingSet Action = "account_purpose.counting_set"
	// A person returned a purpose's counting setting to its default (B8a).
	// Details: previous (true or false, the setting that was removed).
	AccountPurposeCountingReset Action = "account_purpose.counting_reset"
	JobRunRequested             Action = "job.run_requested"    // a person started a background job (ADR-0125). Details: subject (a Ledger id), when given
	PaymentMatchingRun          Action = "payment_matching.run" // Details: confirmed, suggested, dropped, skipped, rules_incomplete (true/false; counts only, no bank text)
	// A person started a run of the category and label tasks over stored
	// transactions (ADR-0120). The target is the run (target type
	// "suggestion_run"). Details: the tasks, the start date (or "all"), how
	// many transactions were to be asked about and via: never bank text.
	DecisionSuggestionRunStarted Action = "decision_suggestion.run_started"
	// A person asked for an exchange-rate refresh through the API (FX2c,
	// ADR-0048). The target is the refresh (target type "rates", ID "refresh").
	// Details: the outcome, the number of currencies refreshed and, on failure,
	// the error kind and code: never a URL or a provider message.
	RatesRefreshRequested Action = "rates.refresh_requested"

	// Consent to send data to a decision provider for one purpose (L1,
	// ADR-0060). The target is the consent (target type "decision_consent").
	// Details: provider, purpose and the consented field names. Never the consent text or any field
	// value.
	DecisionConsentGranted Action = "decision_consent.granted"
	DecisionConsentRevoked Action = "decision_consent.revoked"

	// What became of a model's suggestion (L6, ADR-0065). The target is the
	// suggestion (target type "decision_suggestion"). Details: task, provider
	// and via; never the model, the answer or any object text.
	// auto_applied is the system applying a categorisation the operator opted
	// in to auto-apply; reverted is a person taking that back.
	DecisionSuggestionAccepted    Action = "decision_suggestion.accepted"
	DecisionSuggestionRejected    Action = "decision_suggestion.rejected"
	DecisionSuggestionCorrected   Action = "decision_suggestion.corrected"
	DecisionSuggestionAutoApplied Action = "decision_suggestion.auto_applied"
	DecisionSuggestionReverted    Action = "decision_suggestion.reverted"
	DecisionSuggestionDismissed   Action = "decision_suggestion.dismissed"

	// In-app alerts (L6, ADR-0065). The target is the alert (target type
	// "alert"). Details: kind (and for a close, how) and via; never facts.
	AlertRaised Action = "alert.raised"
	AlertClosed Action = "alert.closed"
)

// Fixed value sets for detail fields that are not identifiers.
var (
	signInMethods = []string{"password", "totp", "recovery_code", "oidc", "recovery_sign_in"}
	// Reasons never say which part was wrong beyond the stage: a failed
	// password and an unknown username are both invalid_credentials.
	// identity_not_linked: an OIDC identity linked to no account (and no
	// provisioning); identity_mismatch: an OIDC re-authentication returned
	// another identity than the linked one.
	signInReasons = []string{"invalid_credentials", "invalid_second_factor", "account_disabled", "locked_out", "identity_not_linked", "identity_mismatch"}
	// "requested" is a stdio call: the server saw the write and the tool
	// name the client asserted, not the outcome (the route's own answer).
	mcpOutcomes = []string{"succeeded", "failed", "denied", "requested"}
	// A session ended by its own user signing out, or terminated from
	// another session of the same user. Sessions ended by a password change
	// are counted in auth.password_changed instead.
	sessionEndReasons = []string{"signed_out", "terminated"}
	passwordChangedBy = []string{"self", "administrator", "host"}
	correctionKinds   = []string{"match", "unmatch", "payment_status", "categorisation", "other"}
	accountPurposes   = []string{"day_to_day", "savings", "emergency_fund", "credit_card", "loan", "investment", "other"}
	overrideStatuses  = []string{"paid", "unpaid"}
	overrideOrNone    = []string{"none", "paid", "unpaid"}
	refreshOutcomes   = []string{"running", "succeeded", "partial", "failed", "interrupted"}
	matchOrigins      = []string{"auto_rule", "model_suggestion", "user"}
	matchFromStates   = []string{"none", "suggested", "confirmed", "rejected", "reversed"}
	matchVias         = []string{string(ViaSession), string(ViaToken), string(ViaMCP), string(ViaSystem)}
	transferMarks     = []string{"own_transfer", "not_own_transfer"}
	// Decision providers and purposes (ADR-0060); the decisions package
	// cannot be imported here, its test checks the lists agree.
	decisionProviders = []string{"openrouter", "openai", "anthropic", "typesafe"}
	decisionPurposes  = []string{"categorisation", "label_suggestion", "alerts", "payment_matching"}
	alertKinds        = []string{"consent_expiring", "commitment_amount_changed", "unmatched_overdue", "commitment_due_soon", "bank_refresh_failing", "budget_near", "budget_over", "unusual_payment", "recurring_found", "contract_ending", "assistant_stopped", "low_balance", "charged_twice", "job_failing", "income_late", "income_different"}
)

func suggestionFields() []Field {
	return []Field{f("task", decisionPurposes...), f("provider", decisionProviders...), f("via", matchVias...)}
}

func deferralFields(extra ...Field) []Field {
	return append([]Field{f("occurrence_id"), f("plan_type", "personal", "creditor_agreed", "documented_grace"), f("planned_date"), f("currency"), f("via", matchVias...)}, extra...)
}

func matchFields() []Field {
	return []Field{f("occurrence_id"), f("transaction_id"), f("origin", matchOrigins...), f("from", matchFromStates...), f("currency"), f("via", matchVias...)}
}

// groupMatchFields are [matchFields] plus the occurrence version of a group
// decision, the same for all its matches: what tells its entries apart.
func groupMatchFields() []Field {
	return append(matchFields(), f("occurrence_version"))
}

func definitionFields(extra ...Field) []Field {
	return append([]Field{f("kind", "category", "label", "bucket"), f("via", matchVias...)}, extra...)
}

func ruleFields(extra ...Field) []Field {
	return append([]Field{f("confirming", "true", "false"), f("via", matchVias...)}, extra...)
}

func merchantFields() []Field {
	return []Field{f("from", "none", "inherited", "confirmed", "corrected", "rejected"), f("via", matchVias...), f("merchant_id")}
}

// Field declares one allowed detail field. Enum, when set, lists the only
// accepted values.
type Field struct {
	Name string
	Enum []string
}

func accountPurposeFields() []Field {
	return []Field{f("purpose", accountPurposes...), f("previous", accountPurposes...), f("default_purpose", accountPurposes...)}
}

func f(name string, enum ...string) Field { return Field{Name: name, Enum: enum} }

// Definitions is every action the log accepts and the detail fields each may
// carry. A new action is added here in the change that raises it.
var Definitions = map[Action][]Field{
	UserCreated:     {f("username"), f("role")},
	UserUpdated:     {f("fields")},
	UserRoleChanged: {f("from"), f("to")},
	UserDisabled:    nil,
	UserEnabled:     nil,

	// device=known: the attempt came from a browser with a valid device
	// cookie and counted against it, not the username (decision D23-1b).
	SignInSucceeded: {f("method", signInMethods...), f("recovery_codes_remaining"), f("device", "known")},
	SignInFailed:    {f("method", signInMethods...), f("reason", signInReasons...), f("device", "known")},

	SessionEnded:           {f("reason", sessionEndReasons...)},
	OtherSessionsEnded:     {f("sessions_ended")},
	PasswordChanged:        {f("by", passwordChangedBy...), f("sessions_ended"), f("device_cookies_revoked")},
	Reauthenticated:        {f("method", signInMethods...)},
	ReauthenticationFailed: {f("method", signInMethods...), f("reason", signInReasons...), f("device", "known")},
	RecoverySignInIssued:   {f("by", "host"), f("expires_at")},

	// verified_with: the current second factor the user proved for the change
	// (decision D26-1a); absent when TOTP was not enabled before, or from the host.
	TwoFactorEnabled:   {f("method", "totp"), f("replaced", "true", "false"), f("sessions_ended"), f("verified_with", "totp", "recovery_code")},
	TwoFactorDisabled:  {f("method", "totp"), f("by", passwordChangedBy...), f("verified_with", "totp", "recovery_code")},
	RecoveryCodesReset: {f("count"), f("verified_with", "totp", "recovery_code")},

	OIDCLinked:   {f("provider"), f("by", "self", "provisioning")},
	OIDCUnlinked: {f("provider"), f("by", "self", "host")},

	// parent_token_id: the root token of the root account that created this
	// token (decision D25); absent for a session or the host.
	TokenCreated: {f("grants"), f("root", "true", "false"), f("expires_at"), f("parent_token_id")},
	// cascaded_from: the parent token whose revocation revoked this one (D25-1).
	TokenRevoked: {f("cascaded_from")},
	// interactive_steps records that the request skipped two-factor and
	// recent re-authentication, which API tokens do by design (ADR-0029).
	TokenWriteUsed: {f("method"), f("route"), f("interactive_steps", "skipped")},

	MCPToolCalled: {f("tool"), f("outcome", mcpOutcomes...)},

	CorrectionRecorded: {f("kind", correctionKinds...)},
	CorrectionReversed: {f("kind", correctionKinds...)},

	ReportingTimezoneChanged:  {f("from"), f("to")},
	SettingsUpdated:           {f("group"), f("fields")},
	SettingsReset:             {f("group"), f("fields")},
	DecisionProviderUpdated:   {f("group"), f("fields")},
	DecisionTaskUpdated:       {f("group"), f("fields")},
	SettingsShown:             {f("group")},
	IntegrationSecretSet:      {f("owner_type", "setting_group", "decision_provider", "bank_application"), f("owner"), f("secret")},
	IntegrationSecretCleared:  {f("owner_type", "setting_group", "decision_provider", "bank_application"), f("owner"), f("secret")},
	IntegrationSecretResealed: {f("count")},

	BankApplicationCreated: {f("name"), f("mode", "app", "developer"), f("environment", "production", "sandbox")},
	BankApplicationUpdated: {f("name"), f("mode", "app", "developer"), f("fields"), f("previous_name")},
	BankApplicationDeleted: {f("name"), f("mode", "app", "developer")},
	BankApplicationAdopted: {f("name"), f("mode", "app", "developer"), f("environment", "production", "sandbox"), f("connections")},

	CommitmentCreated: {f("kind"), f("currency")},
	CommitmentUpdated: {f("fields")},
	CommitmentDeleted: {f("kind"), f("unpaid_occurrences_removed"), f("cancelled_referenced"), f("archived")},

	BudgetCreated:     {f("currency")},
	BudgetUpdated:     {f("from_month"), f("ended", "true", "false")},
	BudgetDeleted:     {f("currency")},
	ContractSet:       {f("kind", "lease", "loan", "installments", "fixed_term")},
	ContractRemoved:   {f("kind", "lease", "loan", "installments", "fixed_term")},
	ProposalAccepted:  {f("commitment_id")},
	ProposalDismissed: {},

	ExpectedIncomeCreated:          {f("currency")},
	ExpectedIncomeUpdated:          {f("fields")},
	ExpectedIncomeDeleted:          {f("currency")},
	ExpectedIncomeDayDecided:       {f("day"), f("decision", "complete", "skipped")},
	ExpectedIncomeDayReopened:      {f("day"), f("previous", "complete", "skipped")},
	ExpectedIncomeArrivalConfirmed: {f("day"), f("transaction_id"), f("origin", "auto", "user")},
	ExpectedIncomeArrivalRejected:  {f("day"), f("transaction_id"), f("origin", "auto", "user")},
	ExpectedIncomeArrivalCleared:   {f("day"), f("transaction_id"), f("previous", "confirmed", "rejected")},
	ExpectedIncomeOfferDismissed:   {},
	ExpectedIncomeOfferRestored:    {},
	ExpectedIncomeSplitCreated:     {f("currency"), f("parts")},
	ExpectedIncomeSplitUpdated:     {f("fields")},
	ExpectedIncomeSplitDeleted:     {f("currency"), f("parts")},
	CommitmentPaidFromSet:          {f("income_id"), f("pick", "on_or_before", "after")},
	CommitmentPaidFromCleared:      {},
	OccurrencePaidFromSet:          {f("income_id"), f("day")},
	OccurrencePaidFromCleared:      {},

	OccurrencesRegenerated:     {f("effective_from"), f("created"), f("updated"), f("removed"), f("kept_paid"), f("kept_history"), f("removed_out_of_range"), f("kept_override"), f("cancelled_referenced")},
	OccurrencesLeftOverRemoved: {f("first_month"), f("last_month"), f("removed"), f("cancelled_referenced")},

	OccurrenceAmountChanged:      {f("currency"), f("scope", "date", "commitment")},
	OccurrenceAmountChangeUndone: {f("currency")},

	ManualPaymentRecorded:          {f("payment_id"), f("currency")},
	ManualPaymentDeleted:           {f("payment_id"), f("amount"), f("currency")},
	ManualPaymentReplaced:          {f("payment_id"), f("match_id"), f("amount"), f("currency"), f("via", matchVias...)},
	ManualPaymentRestored:          {f("payment_id"), f("match_id"), f("amount"), f("currency"), f("via", matchVias...), f("by", "unconfirmed", "unmatched")},
	OccurrenceStatusOverridden:     {f("status", overrideStatuses...), f("previous", overrideOrNone...)},
	OccurrenceStatusOverrideUndone: {f("undone", overrideStatuses...), f("restored", overrideOrNone...)},

	PaymentMatchSuggested:   matchFields(),
	PaymentMatchConfirmed:   groupMatchFields(),
	PaymentMatchRejected:    groupMatchFields(),
	PaymentMatchUnmatched:   groupMatchFields(),
	PaymentMatchCorrected:   matchFields(),
	PaymentMatchReversed:    matchFields(),
	PaymentMatchUnconfirmed: matchFields(),
	PaymentMatchUnrejected:  groupMatchFields(),

	PaymentMatchBooked:         matchFields(),
	PaymentMatchBookingChanged: matchFields(),
	PaymentMatchDropped:        matchFields(),
	PaymentMatchReturned:       matchFields(),

	MerchantConfirmed:              merchantFields(),
	MerchantCorrected:              merchantFields(),
	MerchantRejected:               merchantFields(),
	MerchantReviewCleared:          merchantFields(),
	TransactionTransferMarkSet:     {f("mark", transferMarks...), f("previous", append([]string{"none"}, transferMarks...)...), f("via", matchVias...)},
	TransactionTransferMarkCleared: {f("previous", transferMarks...), f("via", matchVias...)},
	MerchantCreated:                {f("via", matchVias...), f("origin", "user", "decision", "assistant")},
	MerchantUpdated:                {f("via", matchVias...), f("fields")},
	MerchantLogoRemoved:            {f("via", matchVias...)},
	MerchantLogoRequested:          {f("via", matchVias...)},
	MerchantArchived:               {f("via", matchVias...)},
	MerchantUnarchived:             {f("via", matchVias...)},
	MerchantDeleted:                {f("via", matchVias...), f("label_removals")},
	MerchantAliasAdded:             {f("via", matchVias...)},
	MerchantAliasRemoved:           {f("via", matchVias...)},
	MerchantMerged:                 {f("via", matchVias...), f("merged_from"), f("aliases"), f("decisions"), f("categories"), f("labels"), f("kept"), f("enrichments"), f("replaced"), f("sorting_rules")},
	TransactionDetailChanged: {f("field", "title", "branch", "kind"), f("change", "set", "reset"), f("origin", "user", "rule", "model"),
		f("from", "none", "user", "rule", "model"), f("via", matchVias...)},
	TransactionFeeLinkChanged: {f("change", "set", "none", "reset"), f("origin", "user", "rule", "model"),
		f("from", "none", "user", "rule", "model"), f("via", matchVias...)},
	OrganisationDefinitionCreated:    definitionFields(),
	OrganisationDefinitionUpdated:    definitionFields(f("fields")),
	OrganisationDefinitionArchived:   definitionFields(),
	OrganisationDefinitionUnarchived: definitionFields(),
	OrganisationDefinitionDeleted:    definitionFields(f("reassigned"), f("sorting_rules")),
	OrganisationAssignmentChanged: {f("kind", "category", "label", "bucket"), f("change", "set", "none", "reset", "added", "removed"),
		f("origin", "user", "rule", "model"), f("from", "none", "user", "rule", "model"), f("via", matchVias...),
		f("label"), f("replaced"), f("replaced_origin", "rule", "model"), f("replaced_source")},
	OrganisationAutomaticApplied: {f("origin", "rule", "model"), f("category", "true", "false"), f("labels"), f("via", matchVias...)},
	RuleCreated:                  ruleFields(),
	RuleUpdated:                  ruleFields(f("fields")),
	RuleArchived:                 ruleFields(),
	RuleUnarchived:               ruleFields(),
	RuleDeleted:                  ruleFields(),
	SortingRuleCreated:           {f("made_by", "person", "learned"), f("via", matchVias...)},
	SortingRuleUpdated:           {f("made_by", "person", "learned"), f("via", matchVias...)},
	SortingRuleDeleted:           {f("made_by", "person", "learned"), f("via", matchVias...)},
	SortingRunStarted:            {f("kind", "rules", "assistant"), f("trigger", "refresh", "person"), f("planned"), f("via", matchVias...)},
	SortingRunEnded:              {f("kind", "rules", "assistant"), f("state", "finished", "stopped", "failed", "interrupted"), f("done"), f("changed"), f("via", matchVias...)},
	SortingRunUndone:             {f("kind", "rules", "assistant"), f("restored"), f("left"), f("removed"), f("kept"), f("via", matchVias...)},
	SortingValueUndone:           {f("kind", "rules", "assistant"), f("restored"), f("left"), f("via", matchVias...)},
	AssistantConsentGranted:      {f("fields"), f("text_version"), f("via", matchVias...)},
	AssistantConsentRevoked:      {f("via", matchVias...)},
	AssistantQuestionAnswered:    {f("answer", "category", "label", "kind", "text"), f("via", matchVias...)},
	DeferralPlanCreated:          deferralFields(),
	DeferralPlanRevised:          deferralFields(f("fields")),
	DeferralPlanUndone:           deferralFields(),
	DeferralAdjustmentAdded:      deferralFields(f("adjustment_id"), f("kind", "fee", "interest", "other")),
	DeferralAdjustmentRemoved:    deferralFields(f("adjustment_id"), f("kind", "fee", "interest", "other")),
	DeferralAdjustmentPaid:       deferralFields(f("adjustment_id"), f("kind", "fee", "interest", "other")),
	DeferralAdjustmentUnpaid:     deferralFields(f("adjustment_id"), f("kind", "fee", "interest", "other")),

	BankConnectionStarted:          {f("provider"), f("application")},
	BankConnectionReconnectStarted: {f("provider"), f("application")},
	BankConnectionConnected:        {f("provider"), f("application"), f("reconnect", "true", "false")},
	BankConnectionDisconnected:     {f("provider"), f("application"), f("session_not_ended", "true")},
	BankRefreshRequested:           {f("provider"), f("application"), f("outcome", refreshOutcomes...)},
	JobRunRequested:                {f("subject")},
	BankSessionEndFailed:           {f("provider"), f("application"), f("kind", "reconnect_required", "rate_limited", "retryable", "permanent", "canceled")},
	BankStatusUpdateSkipped:        {f("provider"), f("application"), f("kind", "reconnect_required", "rate_limited", "retryable", "permanent", "canceled"), f("status", "reconnect_required", "failed")},
	BankConnectionPurged: {f("provider"), f("application"), f("by", "host", "api"), f("accounts"), f("balances"), f("transactions"), f("refresh_runs"),
		f("enrichments"), f("derived_assignments"), f("derived_matches"), f("derived_details"), f("suggestions_superseded"), f("alerts_resolved"),
		f("snapshots_paid"), f("snapshots_tolerance"), f("snapshots_replacing"), f("snapshots_history"), f("suggestions_closed"), f("occurrences"),
		f("merchant_decisions_removed"), f("assignments_removed"), f("bucket_members_removed"), f("transfer_marks_removed"), f("account_purposes_removed"), f("transaction_details_removed"),
		f("income_arrivals_kept"), f("income_links_removed"), f("incomes_without_account")},
	BankAccountPurposeSet:         accountPurposeFields(),
	BankAccountPurposeReset:       accountPurposeFields(),
	AccountPurposeCountingSet:     {f("counts", "true", "false"), f("previous", "true", "false", "default")},
	AccountPurposeCountingReset:   {f("previous", "true", "false")},
	PaymentMatchingRun:            {f("confirmed"), f("suggested"), f("dropped"), f("skipped"), f("rules_incomplete", "true", "false")},
	DecisionSuggestionRunStarted:  {f("tasks"), f("from"), f("transactions"), f("via", matchVias...)},
	DecisionConsentGranted:        {f("provider", decisionProviders...), f("purpose", decisionPurposes...), f("fields"), f("attestations"), f("via", matchVias...)},
	DecisionConsentRevoked:        {f("provider", decisionProviders...), f("purpose", decisionPurposes...), f("fields"), f("attestations"), f("via", matchVias...)},
	DecisionSuggestionAccepted:    suggestionFields(),
	DecisionSuggestionRejected:    suggestionFields(),
	DecisionSuggestionCorrected:   suggestionFields(),
	DecisionSuggestionAutoApplied: suggestionFields(),
	DecisionSuggestionReverted:    suggestionFields(),
	DecisionSuggestionDismissed:   suggestionFields(),
	AlertRaised:                   {f("kind", alertKinds...), f("via", matchVias...)},
	AlertClosed:                   {f("kind", alertKinds...), f("how", "dismissed", "resolved"), f("via", matchVias...)},
	RatesRefreshRequested:         {f("outcome", "succeeded", "partial", "failed", "cancelled"), f("refreshed"), f("error_kind", "unavailable", "rate_limited", "permanent", "internal"), f("error_code")},
}

// SignIn returns a sign-in event. An actor of kind anonymous means no account
// matched; the attempted username is never recorded (it may be a mistyped
// password).
func SignIn(actor Actor, ok bool, method, reason string, at time.Time) Event {
	if ok {
		return Event{Action: SignInSucceeded, Actor: actor, TargetType: "user", TargetID: actor.UserID, At: at, Details: map[string]string{"method": method}}
	}
	return Event{Action: SignInFailed, Actor: actor, TargetType: "user", TargetID: actor.UserID, At: at, Details: map[string]string{"method": method, "reason": reason}}
}

// ForToken returns an event about an API token (created, revoked).
func ForToken(a Action, actor Actor, tokenID string, details map[string]string, at time.Time) Event {
	return Event{Action: a, Actor: actor, TargetType: "token", TargetID: tokenID, At: at, Details: details}
}

// MCPCall returns the event for a state-changing MCP tool call made with a
// token; the actor carries the token identity.
func MCPCall(actor Actor, tool, outcome string, at time.Time) Event {
	return Event{Action: MCPToolCalled, Actor: actor, TargetType: "mcp_tool", TargetID: tool, At: at, Details: map[string]string{"tool": tool, "outcome": outcome}}
}
