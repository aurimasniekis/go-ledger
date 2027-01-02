package ledgerclient

import "time"

// Enumerations of the API (checked against the OpenAPI document by tests).
const (
	KindService       = "service"
	KindServer        = "server"
	KindDomain        = "domain"
	KindSubscription  = "subscription"
	KindDebtRepayment = "debt_repayment"

	PriorityEssential = "essential"
	PriorityImportant = "important"
	PriorityFlexible  = "flexible"

	RoleAdministrator = "administrator"
	RoleReadOnly      = "read-only"

	FrequencyMonthly = "monthly"
	FrequencyAnnual  = "annual"

	ActorUser      = "user"
	ActorToken     = "token"
	ActorSystem    = "system"
	ActorAnonymous = "anonymous"

	PaymentPaid          = "paid"
	PaymentPartiallyPaid = "partially_paid"
	PaymentUpcoming      = "upcoming"
	PaymentDue           = "due"
	PaymentOverdue       = "overdue"
	PaymentCancelled     = "cancelled"
	PaymentNotRecorded   = "not_recorded"

	OverridePaid   = "paid"
	OverrideUnpaid = "unpaid"

	MatchSuggested = "suggested"
	MatchConfirmed = "confirmed"
	MatchRejected  = "rejected"
	MatchReversed  = "reversed"

	OriginAutoRule = "auto_rule"
	OriginModel    = "model_suggestion"
	OriginUser     = "user"

	TokenActive  = "active"
	TokenExpired = "expired"
	TokenRevoked = "revoked"
)

// Money is an exact amount with its currency. Amount is a decimal string that
// keeps its scale ("12.50"); never convert it to a float.
type Money struct {
	Amount   string `json:"amount"`
	Currency string `json:"currency"`
}

// Schedule is a commitment's versioned schedule spec. A monthly schedule uses
// Interval and Day; an annual one Month and Day.
type Schedule struct {
	Version   int    `json:"version"`
	Frequency string `json:"frequency"`
	Interval  *int   `json:"interval,omitempty"`
	Month     *int   `json:"month,omitempty"`
	Day       int    `json:"day"`
}

// Principal is who a request acts as, with its effective grants (GET /me).
type Principal struct {
	Kind    string   `json:"kind"`
	UserID  string   `json:"user_id"`
	TokenID *string  `json:"token_id"`
	Role    string   `json:"role"`
	Grants  []string `json:"grants"`
	// Username and DisplayName are the owning user's (DisplayName is nil when
	// none is set).
	Username    string  `json:"username"`
	DisplayName *string `json:"display_name"`
	// PasswordChangedAt is when the user's current password was set (UTC);
	// nil when the user has no password.
	PasswordChangedAt *string `json:"password_changed_at"`
	// Reporting is the reporting context: the effective zone, the reporting
	// currency (nil when none is set) and today's date in that zone.
	Reporting Reporting `json:"reporting"`
	// Appearance is what every page needs to draw itself.
	Appearance Appearance `json:"appearance"`
}

// Appearance is what a page needs to draw itself. Icons says whether a browser
// may fetch icon drawings.
type Appearance struct {
	Icons bool `json:"icons"`
}

// Reporting is the reporting context of GET /me.
type Reporting struct {
	Timezone string  `json:"timezone"`
	Currency *string `json:"currency"`
	Today    string  `json:"today"`
}

// GrantResource is one resource of the grant vocabulary.
type GrantResource struct {
	Name        string   `json:"name"`
	Description string   `json:"description"`
	Actions     []string `json:"actions"`
	AdminOnly   bool     `json:"admin_only"`
}

// GrantRole is one role with the grants it holds.
type GrantRole struct {
	Name   string   `json:"name"`
	Grants []string `json:"grants"`
}

// GrantVocabulary is the answer of GET /grants.
type GrantVocabulary struct {
	Resources []GrantResource `json:"resources"`
	Roles     []GrantRole     `json:"roles"`
}

// User is a user account.
type User struct {
	ID          string  `json:"id"`
	Username    string  `json:"username"`
	DisplayName *string `json:"display_name"`
	Role        string  `json:"role"`
	Disabled    bool    `json:"disabled"`
	DisabledAt  *string `json:"disabled_at"`
	Version     int64   `json:"version"`
	CreatedAt   string  `json:"created_at"`
	UpdatedAt   string  `json:"updated_at"`
}

// ListedUser is a user as ListUsers and GetUser return it, with its sign-in
// security. Every member is derived from recorded data, never guessed.
type ListedUser struct {
	User
	// TwoFactorEnabled: the user has an active TOTP authenticator.
	TwoFactorEnabled bool `json:"two_factor_enabled"`
	// SSOLinked: the account is linked to an OpenID Connect identity.
	SSOLinked bool `json:"sso_linked"`
	// LastSignInAt is the latest successful sign-in (UTC); nil when none is
	// recorded.
	LastSignInAt *string `json:"last_sign_in_at"`
	// PasswordChangedAt is when the current password was set (UTC); nil
	// when the user has no password.
	PasswordChangedAt *string `json:"password_changed_at"`
}

// NewUser is the body of CreateUser.
type NewUser struct {
	Username    string  `json:"username"`
	DisplayName *string `json:"display_name,omitempty"`
	Role        string  `json:"role"`
}

// Commitment is a recurring commitment definition.
type Commitment struct {
	ID        string   `json:"id"`
	Name      string   `json:"name"`
	Kind      string   `json:"kind"`
	Amount    Money    `json:"amount"`
	Schedule  Schedule `json:"schedule"`
	StartDate string   `json:"start_date"`
	EndDate   *string  `json:"end_date"`
	Priority  *string  `json:"priority"`
	Notes     *string  `json:"notes"`
	// MatchTolerance is how far a booked payment may fall short of Amount and
	// still be confirmed automatically; nil when none is set (only the exact
	// amount confirms automatically).
	MatchTolerance *Money `json:"match_tolerance"`
	// Leeway is what the user recorded about the grace the creditor allows;
	// nil when nothing was recorded, which is not the same as kind "unknown".
	Leeway    *Leeway `json:"leeway"`
	Version   int64   `json:"version"`
	CreatedAt string  `json:"created_at"`
	UpdatedAt string  `json:"updated_at"`
}

// ListedCommitment is a commitment as ListCommitments returns it, with its
// next due occurrence.
type ListedCommitment struct {
	Commitment
	// NextDue is the earliest occurrence due today or later that is still
	// owed; nil when the commitment schedules nothing more. An overdue
	// occurrence is never NextDue.
	NextDue *CommitmentNextDue `json:"next_due"`
}

// CommitmentNextDue is a commitment's next due occurrence.
type CommitmentNextDue struct {
	DueDate string `json:"due_date"`
	Amount  Money  `json:"amount"`
	// OccurrenceID is nil when the occurrence is not materialised yet.
	OccurrenceID *string `json:"occurrence_id"`
	// Status is upcoming, due or partially_paid.
	Status string `json:"status"`
}

// Leeway kinds.
const (
	LeewayUnknown  = "unknown"  // the user does not know whether any grace exists
	LeewayNone     = "none"     // the user states there is no grace
	LeewayPeriod   = "period"   // Days after each due date
	LeewayDeadline = "deadline" // until a fixed date
)

// Leeway is what the user recorded about a commitment's grace period.
// Unknown and none carry neither Days nor Until and are never zero days.
type Leeway struct {
	Kind         string  `json:"kind"`
	Days         *int    `json:"days"`
	Until        *string `json:"until"`
	Conditions   *string `json:"conditions"`
	Consequences *string `json:"consequences"`
	Source       *string `json:"source"`
}

// NewCommitment is the body of CreateCommitment.
type NewCommitment struct {
	Name      string   `json:"name"`
	Kind      string   `json:"kind"`
	Amount    Money    `json:"amount"`
	Schedule  Schedule `json:"schedule"`
	StartDate string   `json:"start_date"`
	EndDate   *string  `json:"end_date,omitempty"`
	Priority  *string  `json:"priority,omitempty"`
	Notes     *string  `json:"notes,omitempty"`
	// MatchTolerance is optional; see Commitment.MatchTolerance.
	MatchTolerance *Money `json:"match_tolerance,omitempty"`
	// Leeway is optional; see Commitment.Leeway.
	Leeway *Leeway `json:"leeway,omitempty"`
}

// Occurrence is one due date of a commitment.
type Occurrence struct {
	ID           string `json:"id"`
	CommitmentID string `json:"commitment_id"`
	Month        string `json:"month"`
	DueDate      string `json:"due_date"`
	Amount       Money  `json:"amount"`
	Version      int64  `json:"version"`
	CreatedAt    string `json:"created_at"`
	UpdatedAt    string `json:"updated_at"`
	// CancelledAt and CancelledReason are set when the occurrence was cancelled
	// instead of removed because deleted payments still refer to it. A
	// cancelled occurrence is not part of totals, overdue counts or the
	// outlook.
	CancelledAt     *string `json:"cancelled_at"`
	CancelledReason *string `json:"cancelled_reason"`
	// Payment is derived when read from payment evidence, dates and the
	// manual override. Only evidence in the occurrence's currency is counted.
	Payment PaymentState `json:"payment"`
	// AmountChange is set while a person's change of this date's expected
	// amount stands; nil otherwise.
	AmountChange *AmountChange `json:"amount_change"`
}

// AmountChange is a person's change of one date's expected amount.
// ThisDateOnly keeps it through later changes of the commitment.
type AmountChange struct {
	PreviousAmount Money  `json:"previous_amount"`
	ThisDateOnly   bool   `json:"this_date_only"`
	SetAt          string `json:"set_at"`
}

// ExpectedAmount is the body of SetExpectedAmount (the version travels as
// If-Match).
type ExpectedAmount struct {
	Amount Money `json:"amount"`
}

// ListedOccurrence is an occurrence as the list returns it: the occurrence
// plus its commitment's name and its active deferral plan (nil when none), so
// a row can be shown without a second request.
type ListedOccurrence struct {
	Occurrence
	CommitmentName string        `json:"commitment_name"`
	Deferral       *DeferralPlan `json:"deferral"`
	// CommitmentAmount is the commitment's amount today when this date still
	// expects another one; nil otherwise.
	CommitmentAmount *Money `json:"commitment_amount"`
}

// CommitmentHistoryItem is one due date of a commitment's history. LeftOver
// means a change of schedule left it over, so that it can be removed.
// LeftOverFrom is set instead while that change is still ahead: the date from
// which it can be.
type CommitmentHistoryItem struct {
	MonthSummaryItem
	LeftOver     bool    `json:"left_over"`
	LeftOverFrom *string `json:"left_over_from"`
}

// CommitmentHistory is one page of a commitment's due dates, newest first.
// LastPaid is the one paid most recently, on whichever page it is.
type CommitmentHistory struct {
	Page[CommitmentHistoryItem]
	LastPaid *CommitmentHistoryItem `json:"last_paid"`
}

// DueAmount is a due date and its amount.
type DueAmount struct {
	DueDate string `json:"due_date"`
	Amount  Money  `json:"amount"`
}

// OccurrenceChange is what an edit does to one occurrence. Outcome is
// kept_paid, kept_unpaid, kept_override, rewritten, removed or created.
type OccurrenceChange struct {
	OccurrenceID *string    `json:"occurrence_id"`
	Month        string     `json:"month"`
	Outcome      string     `json:"outcome"`
	Before       *DueAmount `json:"before"`
	After        *DueAmount `json:"after"`
	LeftOver     bool       `json:"left_over"`
	LeftOverFrom *string    `json:"left_over_from"`
	// KeptAmount is set for a stored date that keeps another amount than the
	// commitment's after the edit; nil otherwise.
	KeptAmount *KeptAmount `json:"kept_amount"`
}

// KeptAmount says what naming a kept date in apply_amount_to_occurrences
// would do to it.
type KeptAmount struct {
	NewAmount            Money  `json:"new_amount"`
	PaidAmount           Money  `json:"paid_amount"`
	StatusBefore         string `json:"status_before"`
	StatusAfter          string `json:"status_after"`
	PaidMatchesNewAmount bool   `json:"paid_matches_new_amount"`
	ThisDateOnly         bool   `json:"this_date_only"`
}

// CommitmentEditPreview is what an edit of a commitment would do.
type CommitmentEditPreview struct {
	CommitmentID       string             `json:"commitment_id"`
	Version            int64              `json:"version"`
	EffectiveFrom      string             `json:"effective_from"`
	GeneratedThrough   *string            `json:"generated_through"`
	NextAfterGenerated *DueAmount         `json:"next_after_generated"`
	Occurrences        []OccurrenceChange `json:"occurrences"`
}

// PaymentState is an occurrence's derived payment state (ADR-0031). Amounts
// are in the occurrence's currency; other currencies are only listed in
// UnconvertedCurrencies and are never converted or summed.
type PaymentState struct {
	Status                string   `json:"status"`
	DerivedStatus         string   `json:"derived_status"`
	Timing                *string  `json:"timing"`
	PaidAmount            Money    `json:"paid_amount"`
	OutstandingAmount     Money    `json:"outstanding_amount"`
	OverpaidAmount        Money    `json:"overpaid_amount"`
	ShortfallAmount       Money    `json:"shortfall_amount"`
	UnconvertedCurrencies []string `json:"unconverted_currencies"`
	EvidenceCount         int      `json:"evidence_count"`
	ManualEvidenceCount   int      `json:"manual_evidence_count"`
	BankEvidenceCount     int      `json:"bank_evidence_count"`
	// PurgedEvidenceCount counts bank evidence whose bank transaction was
	// purged (ADR-0082); EvidencePurgedAt is the latest purge, nil when none.
	PurgedEvidenceCount int     `json:"purged_evidence_count"`
	EvidencePurgedAt    *string `json:"evidence_purged_at"`
	// PendingAmount is the part of PaidAmount still pending at the bank, with
	// PendingEvidenceCount matches behind it; PurgedWhilePendingCount counts
	// those whose bank data was purged before the bank booked them (ADR-0128).
	PendingAmount           Money   `json:"pending_amount"`
	PendingEvidenceCount    int     `json:"pending_evidence_count"`
	PurgedWhilePendingCount int     `json:"purged_while_pending_count"`
	GraceUntil              *string `json:"grace_until"`
	WithinGrace             bool    `json:"within_grace"`
	// Leeway is not_recorded, unknown, none, period or deadline for an
	// overdue occurrence; nil otherwise.
	Leeway   *string          `json:"leeway"`
	Override *PaymentOverride `json:"override"`
}

// PaymentOverride is the active manual status override of an occurrence.
// Applied is false for a "paid" override whose evidence has been removed.
type PaymentOverride struct {
	Status         string  `json:"status"`
	Reason         string  `json:"reason"`
	SetAt          string  `json:"set_at"`
	Applied        bool    `json:"applied"`
	PreviousStatus *string `json:"previous_status"`
}

// ManualPayment is a payment recorded by hand for one occurrence: user data,
// never a bank fact.
type ManualPayment struct {
	ID           string  `json:"id"`
	OccurrenceID string  `json:"occurrence_id"`
	Amount       Money   `json:"amount"`
	PaidOn       string  `json:"paid_on"`
	Note         *string `json:"note"`
	Version      int64   `json:"version"`
	CreatedAt    string  `json:"created_at"`
	UpdatedAt    string  `json:"updated_at"`
	// ReplacedByMatchID is the confirmed payment match that replaces the
	// record now (it then does not count as payment); nil when none.
	ReplacedByMatchID *string `json:"replaced_by_match_id"`
}

// NewManualPayment is the body of RecordManualPayment. PaidOn is YYYY-MM-DD
// and not after today in the reporting zone; the currency must be the
// occurrence's.
type NewManualPayment struct {
	Amount Money   `json:"amount"`
	PaidOn string  `json:"paid_on"`
	Note   *string `json:"note,omitempty"`
}

// StatusOverride is the body of SetStatusOverride (the version travels as
// If-Match instead).
type StatusOverride struct {
	Status string `json:"status"`
	Reason string `json:"reason"`
}

// MatchActor is who created or decided a payment match. UserID is nil for
// the system.
type MatchActor struct {
	Kind   string  `json:"kind"`
	UserID *string `json:"user_id"`
	// Via is how the change came: session, token, mcp or system; nil for
	// changes recorded before provenance was.
	Via *string `json:"via"`
}

// MatchedBankTransaction is the bank fact a payment match refers to, as the
// provider reported it. Source is always "bank"; Amount is signed (a payment
// is negative).
type MatchedBankTransaction struct {
	Source        string  `json:"source"`
	ID            string  `json:"id"`
	AccountID     string  `json:"account_id"`
	Provider      string  `json:"provider"`
	BookingStatus string  `json:"booking_status"`
	Amount        Money   `json:"amount"`
	Date          string  `json:"date"`
	BookingDate   *string `json:"booking_date"`
	ValueDate     *string `json:"value_date"`
	// Description and Counterparty are the bank's text: nil (redacted)
	// unless the caller holds banking:read; see PaymentMatch.BankTextRedacted.
	Description        *string `json:"description"`
	Counterparty       *string `json:"counterparty"`
	NoLongerReportedAt *string `json:"no_longer_reported_at"`
	SupersededBy       *string `json:"superseded_by"`
	Countable          bool    `json:"countable"`
}

// MatchEvent is one entry of a payment match's history.
type MatchEvent struct {
	Action string     `json:"action"`
	State  string     `json:"state"`
	Amount Money      `json:"amount"`
	By     MatchActor `json:"by"`
	Reason *string    `json:"reason"`
	At     string     `json:"at"`
	// ReplacedManualPaymentIDs are the manual payments a confirmation
	// replaced; RestoredManualPaymentIDs those an unconfirm or unmatch made
	// count again. Empty for other changes.
	ReplacedManualPaymentIDs []string `json:"replaced_manual_payment_ids,omitempty"`
	RestoredManualPaymentIDs []string `json:"restored_manual_payment_ids,omitempty"`
}

// PaymentMatch links a bank transaction to an occurrence with the amount
// allocated to it. Origin says who proposed it, State the decision, and
// CountsAsEvidence whether it pays the occurrence now.
type PaymentMatch struct {
	ID           string `json:"id"`
	OccurrenceID string `json:"occurrence_id"`
	// TransactionID and Transaction are nil when the bank transaction was
	// purged; PurgedEvidence then holds the snapshot (ADR-0082).
	TransactionID    *string `json:"transaction_id"`
	Amount           Money   `json:"amount"`
	Origin           string  `json:"origin"`
	State            string  `json:"state"`
	CountsAsEvidence bool    `json:"counts_as_evidence"`
	NeedsReview      bool    `json:"needs_review"`
	// Pending is true while the match counts and the bank has not booked the
	// payment. ReviewReason says why it needs review, nil when it does not.
	// SuggestedInstead are the occurrence's open suggestions when the bank
	// dropped the payment (ADR-0128).
	Pending          bool                    `json:"pending"`
	ReviewReason     *string                 `json:"review_reason"`
	SuggestedInstead []string                `json:"suggested_instead"`
	BankTextRedacted bool                    `json:"bank_text_redacted"`
	CreatedBy        MatchActor              `json:"created_by"`
	DecidedBy        *MatchActor             `json:"decided_by"`
	DecidedAt        *string                 `json:"decided_at"`
	Reason           *string                 `json:"reason"`
	Transaction      *MatchedBankTransaction `json:"transaction"`
	PurgedEvidence   *PurgedEvidence         `json:"purged_evidence"`
	History          []MatchEvent            `json:"history"`
	// Undo is the undo the server would accept from this caller now: none,
	// unconfirm, unreject or unreject_group (the Undo constants). It can
	// change while Version does not.
	Undo string `json:"undo"`
	// UndoMatches are all the matches rejected together, for
	// UnrejectPaymentMatchGroup, when Undo is unreject_group; nil otherwise.
	UndoMatches []PaymentMatchRef `json:"undo_matches"`
	Version     int64             `json:"version"`
	// OccurrenceVersion is the occurrence's new version on create and action
	// responses; nil on reads.
	OccurrenceVersion *int64 `json:"occurrence_version,omitempty"`
	CreatedAt         string `json:"created_at"`
	UpdatedAt         string `json:"updated_at"`
}

// Values of PaymentMatch.Undo.
const (
	UndoNone          = "none"
	UndoUnconfirm     = "unconfirm"
	UndoUnreject      = "unreject"
	UndoUnrejectGroup = "unreject_group"
)

// PaymentMatchRef names a payment match and the version a change of it is
// based on.
type PaymentMatchRef struct {
	ID      string `json:"id"`
	Version int64  `json:"version"`
}

// MatchGroupDecision is the body of RejectPaymentMatchGroup and
// UnrejectPaymentMatchGroup.
type MatchGroupDecision struct {
	Matches []PaymentMatchRef `json:"matches"`
	Reason  *string           `json:"reason,omitempty"`
}

// PaymentMatchGroup is the answer to a group decision: the matches after it,
// in the order they were named, and the occurrence's new version.
type PaymentMatchGroup struct {
	OccurrenceID      string         `json:"occurrence_id"`
	OccurrenceVersion int64          `json:"occurrence_version"`
	Matches           []PaymentMatch `json:"matches"`
}

// PurgedEvidence is the evidence snapshot a payment match keeps when its bank
// transaction is purged (ADR-0082): no bank text.
type PurgedEvidence struct {
	// Amount is the transaction's signed source amount (negative for a payment).
	Amount      Money  `json:"amount"`
	BookingDate string `json:"booking_date"`
	Provider    string `json:"provider"`
	// Counted is true when the transaction counted as money moved at the purge.
	Counted  bool   `json:"counted"`
	PurgedAt string `json:"purged_at"`
	// PurgedWhilePending is true when the bank had not booked the payment yet.
	PurgedWhilePending bool `json:"purged_while_pending"`
}

// PaymentMatchingRun counts what one automatic payment-matching run did.
type PaymentMatchingRun struct {
	// Candidates counts the candidate pairs evaluated.
	Candidates int `json:"candidates"`
	// Confirmed counts matches confirmed automatically.
	Confirmed int `json:"confirmed"`
	// Suggested counts new suggestions left for review.
	Suggested int `json:"suggested"`
	// Dropped counts the engine's own suggestions dropped as no longer
	// candidates.
	Dropped int `json:"dropped"`
	// Skipped counts actions the server's guards refused.
	Skipped int `json:"skipped"`
	// RulesIncomplete is true when the matching rules were not all evaluated:
	// nothing was confirmed for the pairs they could not judge.
	RulesIncomplete bool `json:"rules_incomplete"`
	// RulesIncompleteReasons says why: evaluation_budget, time_limit,
	// cancelled, evaluation_errors or rules_skipped. Empty when complete.
	RulesIncompleteReasons []string `json:"rules_incomplete_reasons"`
}

// PaymentMatchingLatestRun is the latest finished matching run since the
// server started. Ran is false before the first one: unknown, not complete.
type PaymentMatchingLatestRun struct {
	Ran bool `json:"ran"`
	// Failed is true when the latest run ended with an error: At is when it
	// failed and Run is nil (its rule state is not known).
	Failed bool `json:"failed"`
	// At is when the run finished or failed (RFC 3339, UTC); nil when Ran is false.
	At  *string             `json:"at"`
	Run *PaymentMatchingRun `json:"run"`
}

// NewPaymentMatch is the body of CreatePaymentMatch: the user's confirmed
// match of Amount of the transaction to the occurrence.
type NewPaymentMatch struct {
	TransactionID    string  `json:"transaction_id"`
	OccurrenceID     string  `json:"occurrence_id"`
	Amount           Money   `json:"amount"`
	AllowOverpayment bool    `json:"allow_overpayment,omitempty"`
	Reason           *string `json:"reason,omitempty"`
}

// MatchDecision is the body of ConfirmPaymentMatch, RejectPaymentMatch,
// UnmatchPaymentMatch and ReversePaymentMatch (AllowOverpayment applies to
// a confirmation only). The version travels as If-Match.
type MatchDecision struct {
	AllowOverpayment bool    `json:"allow_overpayment,omitempty"`
	Reason           *string `json:"reason,omitempty"`
}

// MatchReplacement is the body of ConfirmPaymentMatchReplacing: the manual
// payments of the match's occurrence that the bank payment is (1 to 20).
type MatchReplacement struct {
	ManualPaymentIDs []string `json:"manual_payment_ids"`
	AllowOverpayment bool     `json:"allow_overpayment,omitempty"`
	Reason           *string  `json:"reason,omitempty"`
}

// MatchCorrection is the body of CorrectPaymentMatch.
type MatchCorrection struct {
	Amount           Money   `json:"amount"`
	AllowOverpayment bool    `json:"allow_overpayment,omitempty"`
	Reason           *string `json:"reason,omitempty"`
}

// APIToken describes an API token. It never includes the token itself.
type APIToken struct {
	ID         string   `json:"id"`
	Name       string   `json:"name"`
	OwnerID    string   `json:"owner_id"`
	Root       bool     `json:"root"`
	Grants     []string `json:"grants"`
	Hint       string   `json:"hint"`
	Prefix     string   `json:"prefix"`
	LastChars  string   `json:"last_chars"`
	Status     string   `json:"status"`
	CreatedAt  string   `json:"created_at"`
	ExpiresAt  *string  `json:"expires_at"`
	LastUsedAt *string  `json:"last_used_at"`
	RevokedAt  *string  `json:"revoked_at"`
	// ParentTokenID is the token that created this one through the API; nil when none.
	ParentTokenID *string `json:"parent_token_id"`
}

// NewAPIToken is the body of CreateMyToken: a name and either grants or Root.
type NewAPIToken struct {
	Name   string   `json:"name"`
	Grants []string `json:"grants,omitempty"`
	Root   bool     `json:"root,omitempty"`
	// ExpiresAt is an RFC 3339 time in the future; nil means never.
	ExpiresAt *string `json:"expires_at,omitempty"`
}

// CreatedAPIToken answers CreateMyToken. Secret is the token itself and is
// never shown again: store it at once.
type CreatedAPIToken struct {
	Secret string   `json:"secret"`
	Token  APIToken `json:"token"`
	// Warning explains a root token's power; nil for other tokens.
	Warning *string `json:"warning"`
}

// AuditEntry is one entry of the append-only audit log.
type AuditEntry struct {
	ID          string            `json:"id"`
	Action      string            `json:"action"`
	ActorKind   string            `json:"actor_kind"`
	ActorUserID *string           `json:"actor_user_id"`
	ActorToken  *string           `json:"actor_token_id"`
	TargetType  *string           `json:"target_type"`
	TargetID    *string           `json:"target_id"`
	At          string            `json:"at"`
	Details     map[string]string `json:"details"`
}

// MergePatch is a JSON Merge Patch (RFC 7396) body for an update: an absent
// key is unchanged, a nil value (sent as null) clears an optional member, and
// nested maps merge member by member. The "version" member, if present, is the
// precondition; the Update methods send the version as If-Match instead.
type MergePatch map[string]any

// BankCapabilities is what a provider application can do. Zero means not
// known, never none.
type BankCapabilities struct {
	BalanceTypes            []string `json:"balance_types"`
	PendingTransactions     bool     `json:"pending_transactions"`
	MaxConsentValidityDays  int      `json:"max_consent_validity_days"`
	MaxHistoryDays          int      `json:"max_history_days"`
	BackgroundFetchesPerDay int      `json:"background_fetches_per_day"`
}

// BankApplication is a provider application: one the configuration defines
// (Source "config": read-only, no ID, AppID or Version) or one stored through
// the API (Source "api"). Mode and Environment use the provider's own terms:
// app and developer mode are not production and sandbox. The private key is
// write-only: PrivateKeySet, PrivateKeySetAt and PrivateKeyState describe it
// (state "unreadable" when the stored key does not open), and PublicKeySHA256
// identifies it. A disabled application is listed but cannot start a
// connection.
type BankApplication struct {
	ID              *string          `json:"id"`
	Provider        string           `json:"provider"`
	Name            string           `json:"name"`
	Mode            string           `json:"mode"`
	Environment     string           `json:"environment"`
	AppID           *string          `json:"app_id"`
	BaseURL         *string          `json:"base_url"`
	Enabled         bool             `json:"enabled"`
	Source          string           `json:"source"`
	PrivateKeySet   bool             `json:"private_key_set"`
	PrivateKeySetAt *time.Time       `json:"private_key_set_at"`
	PrivateKeyState *string          `json:"private_key_state"`
	PublicKeySHA256 string           `json:"public_key_sha256"`
	AccountAccess   string           `json:"account_access"`
	Capabilities    BankCapabilities `json:"capabilities"`
	// ApplyState says whether the application's adapter is in force.
	ApplyState SettingsApplyState `json:"apply_state"`
	Version    *int64             `json:"version"`
	CreatedAt  *time.Time         `json:"created_at"`
	UpdatedAt  *time.Time         `json:"updated_at"`
}

// NewBankApplication is the body of CreateBankApplication. PrivateKey is a
// PEM-encoded RSA key, write-only. Environment defaults to production, Enabled
// to true.
type NewBankApplication struct {
	Name        string `json:"name"`
	Provider    string `json:"provider,omitempty"`
	Mode        string `json:"mode"`
	Environment string `json:"environment,omitempty"`
	AppID       string `json:"app_id"`
	BaseURL     string `json:"base_url,omitempty"`
	Enabled     *bool  `json:"enabled,omitempty"`
	PrivateKey  string `json:"private_key"`
}

// BankInstitution is a bank an application offers in a country.
type BankInstitution struct {
	ID                     string `json:"id"`
	Name                   string `json:"name"`
	Country                string `json:"country"`
	MaxConsentValidityDays int    `json:"max_consent_validity_days"`
}

// BankError says why a refresh or an account's last attempt failed. Kind is
// reconnect_required (only a new consent helps), rate_limited or retryable
// (try later), permanent or canceled. It carries no bank payload.
type BankError struct {
	Kind string `json:"kind"`
	Code string `json:"code"`
}

// BankFreshness is how current one account's data is.
type BankFreshness struct {
	State         string     `json:"state"`
	Stale         bool       `json:"stale"`
	LastSuccessAt *string    `json:"last_success_at"`
	LastAttemptAt *string    `json:"last_attempt_at"`
	LastError     *BankError `json:"last_error"`
	NoticeCode    *string    `json:"notice_code"`
}

// BankBalance is the latest balance of one type, with when Ledger obtained it.
type BankBalance struct {
	Type          string  `json:"type"`
	Amount        Money   `json:"amount"`
	ReferenceDate *string `json:"reference_date"`
	ObtainedAt    string  `json:"obtained_at"`
}

// BankAccount is an account of a connection. IdentifierHint is only the last
// four characters of the account number.
type BankAccount struct {
	ID                  string  `json:"id"`
	Name                string  `json:"name"`
	Product             string  `json:"product"`
	Currency            string  `json:"currency"`
	IdentifierHint      *string `json:"identifier_hint"`
	ProviderAccountType *string `json:"provider_account_type"`
	Purpose             string  `json:"purpose"`
	PurposeSource       string  `json:"purpose_source"`
	DefaultPurpose      string  `json:"default_purpose"`
	PurposeVersion      *int64  `json:"purpose_version"`
	// PurposeSetAt is when the person made the current purpose choice (UTC,
	// RFC 3339); nil without one.
	PurposeSetAt        *string       `json:"purpose_set_at"`
	NoLongerReported    bool          `json:"no_longer_reported"`
	TransactionsThrough *string       `json:"transactions_through"`
	Freshness           BankFreshness `json:"freshness"`
	Balances            []BankBalance `json:"balances"`
}

// BankRefreshRun is one refresh of a connection and what it stored.
type BankRefreshRun struct {
	ID                   string     `json:"id"`
	StartedAt            string     `json:"started_at"`
	FinishedAt           *string    `json:"finished_at"`
	Outcome              string     `json:"outcome"`
	Error                *BankError `json:"error"`
	AccountsFailed       int        `json:"accounts_failed"`
	TransactionsInserted int        `json:"transactions_inserted"`
	TransactionsRejected int        `json:"transactions_rejected"`
}

// BankSchedule is the background scheduler's view of a connection.
type BankSchedule struct {
	State               string  `json:"state"`
	NextAttemptAt       *string `json:"next_attempt_at"`
	ConsecutiveFailures int     `json:"consecutive_failures"`
}

// BankConnectionInstitution is the bank a connection is with.
type BankConnectionInstitution struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Country string `json:"country"`
}

// BankConnection is a connection to a bank with its accounts. Status is what
// the connection is, Freshness how current its data is; a failed refresh never
// changes stored data. NeedsReconnect is true only when a new consent is the
// way forward. While RefreshRunning is true a refresh is still going on:
// read the connection again later.
type BankConnection struct {
	ID                 string                    `json:"id"`
	Provider           string                    `json:"provider"`
	Application        string                    `json:"application"`
	Mode               string                    `json:"mode"`
	Environment        string                    `json:"environment"`
	AccountAccess      string                    `json:"account_access"`
	Institution        BankConnectionInstitution `json:"institution"`
	Status             string                    `json:"status"`
	NeedsReconnect     bool                      `json:"needs_reconnect"`
	Freshness          string                    `json:"freshness"`
	ConsentGrantedAt   *string                   `json:"consent_granted_at"`
	ConsentValidUntil  *string                   `json:"consent_valid_until"`
	ConsentExpiresSoon bool                      `json:"consent_expires_soon"`
	LastError          *BankError                `json:"last_error"`
	Accounts           []BankAccount             `json:"accounts"`
	LastRefreshRun     *BankRefreshRun           `json:"last_refresh_run"`
	// LastSuccessAt is the last successful fetch (an empty account list counts);
	// nil when none ever succeeded.
	LastSuccessAt  *string `json:"last_success_at"`
	RefreshRunning bool    `json:"refresh_running"`
	// RefreshAvailableAt is set while a refresh on request is refused (429
	// refresh_cooldown) until that time; nil when allowed now.
	RefreshAvailableAt *string       `json:"refresh_available_at"`
	Schedule           *BankSchedule `json:"schedule"`
	AsOf               string        `json:"as_of"`
	Version            int64         `json:"version"`
	CreatedAt          string        `json:"created_at"`
	UpdatedAt          string        `json:"updated_at"`
	// PreviousSessionEndFailed is only set by the completion of a reconnect.
	PreviousSessionEndFailed bool `json:"previous_session_end_failed,omitempty"`
	// SessionNotEnded is only set by a disconnect: the access at the bank was
	// not ended, because the bank application is not in force. Absent on a
	// second disconnect, which says nothing about the session.
	SessionNotEnded bool `json:"session_not_ended,omitempty"`
}

// BankConsentStart is the answer of starting or renewing a connection.
// AuthorizationURL is the bank's or provider's page: the person opens it in a
// browser and approves there. Ledger and this client never see bank
// credentials; the connection becomes active when the bank redirects to
// Ledger's callback page.
type BankConsentStart struct {
	Connection       BankConnection `json:"connection"`
	AuthorizationURL string         `json:"authorization_url"`
}

// BankPurgeInstitution is the bank of a purged connection.
type BankPurgeInstitution struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Country string `json:"country"`
}

// BankPurgeDeleted counts the bank facts and derived rows a purge deletes.
type BankPurgeDeleted struct {
	Accounts            int `json:"accounts"`
	Balances            int `json:"balances"`
	Transactions        int `json:"transactions"`
	RefreshRuns         int `json:"refresh_runs"`
	MerchantEnrichments int `json:"merchant_enrichments"`
	DerivedAssignments  int `json:"derived_assignments"`
	DerivedMatches      int `json:"derived_matches"`
	DerivedDetails      int `json:"derived_details"`
}

// BankPurgeRemovedDecisions counts the person's decisions removed with them.
type BankPurgeRemovedDecisions struct {
	MerchantDecisions  int `json:"merchant_decisions"`
	Assignments        int `json:"assignments"`
	BucketMembers      int `json:"bucket_members"`
	TransferMarks      int `json:"transfer_marks"`
	AccountPurposes    int `json:"account_purposes"`
	TransactionDetails int `json:"transaction_details"`
	IncomeLinks        int `json:"income_links"`
}

// BankPurgeKeptMatches counts the payment matches kept with an evidence
// snapshot. WithinTolerance and ReplacingManualPayments are part of
// PaidEvidence.
type BankPurgeKeptMatches struct {
	PaidEvidence            int `json:"paid_evidence"`
	WithinTolerance         int `json:"within_tolerance"`
	ReplacingManualPayments int `json:"replacing_manual_payments"`
	OtherHistory            int `json:"other_history"`
	ClosedSuggestions       int `json:"closed_suggestions"`
	Occurrences             int `json:"occurrences"`
}

// BankPurgeChanged counts the other rows a purge changes and keeps.
type BankPurgeChanged struct {
	SuggestionsSuperseded int `json:"suggestions_superseded"`
	AlertsResolved        int `json:"alerts_resolved"`
	// IncomeArrivals keep their amount and date; IncomesWithoutAccount are the
	// expected incomes that lose their account, a salary paid in parts once.
	IncomeArrivals        int `json:"income_arrivals"`
	IncomesWithoutAccount int `json:"incomes_without_account"`
}

// BankConnectionPurgePreview is what deleting a connection would do. While
// CanPurge is false, Refusals says why and Confirmation is nil.
type BankConnectionPurgePreview struct {
	ConnectionID     string                    `json:"connection_id"`
	Provider         string                    `json:"provider"`
	Application      string                    `json:"application"`
	Institution      BankPurgeInstitution      `json:"institution"`
	Status           string                    `json:"status"`
	CanPurge         bool                      `json:"can_purge"`
	Refusals         []string                  `json:"refusals"`
	Confirmation     *string                   `json:"confirmation"`
	Deleted          BankPurgeDeleted          `json:"deleted"`
	RemovedDecisions BankPurgeRemovedDecisions `json:"removed_decisions"`
	KeptMatches      BankPurgeKeptMatches      `json:"kept_matches"`
	Changed          BankPurgeChanged          `json:"changed"`
	AsOf             string                    `json:"as_of"`
	Version          int64                     `json:"version"`
}

// BankConnectionPurge is a connection that was deleted. BackupFile names the
// backup written before, in the database's directory on the server; it still
// holds the deleted data.
type BankConnectionPurge struct {
	ConnectionID     string                    `json:"connection_id"`
	Provider         string                    `json:"provider"`
	Application      string                    `json:"application"`
	Institution      BankPurgeInstitution      `json:"institution"`
	PurgedAt         string                    `json:"purged_at"`
	BackupFile       string                    `json:"backup_file"`
	Deleted          BankPurgeDeleted          `json:"deleted"`
	RemovedDecisions BankPurgeRemovedDecisions `json:"removed_decisions"`
	KeptMatches      BankPurgeKeptMatches      `json:"kept_matches"`
	Changed          BankPurgeChanged          `json:"changed"`
}

// NewBankConnection starts a connection (needs connections:write).
type NewBankConnection struct {
	Application   string `json:"application"`
	InstitutionID string `json:"institution_id"`
	// Country is an ISO 3166-1 alpha-2 code in capitals.
	Country string `json:"country"`
	// PSUType is "personal" or "business"; empty for the default.
	PSUType string `json:"psu_type,omitempty"`
	// ValidForDays is the requested consent validity; 0 for the bank's own.
	ValidForDays int `json:"valid_for_days,omitempty"`
}

// CachedRate is one cached exchange rate with its provenance and freshness
// (task FX2c). One unit of Base is worth Value units of Quote. Value is the
// exact decimal the provider published, never a float.
type CachedRate struct {
	Provider         string `json:"provider"`
	Source           string `json:"source"`
	Base             string `json:"base"`
	Quote            string `json:"quote"`
	Value            string `json:"value"`
	Date             string `json:"date"`
	RetrievedAt      string `json:"retrieved_at"`
	FirstRetrievedAt string `json:"first_retrieved_at"`
	ConfirmedThrough string `json:"confirmed_through"`
	// Stale is decision D11 evaluated now: a stale rate is never used in a
	// converted total. StaleReason is not_retrieved_recently or
	// rate_date_too_old, nil when the rate is not stale.
	Stale       bool    `json:"stale"`
	StaleReason *string `json:"stale_reason"`
	// Previous is the value the provider revised away, nil when it never did.
	Previous *RatePrevious `json:"previous"`
}

// RatePrevious is a rate value a provider revised away.
type RatePrevious struct {
	Value     string `json:"value"`
	RevisedAt string `json:"revised_at"`
}

// RatesRunError is the first failure of a refresh run: a kind and a short
// code, never a URL or a provider message.
type RatesRunError struct {
	Kind string `json:"kind"`
	Code string `json:"code"`
}

// RatesRefreshRun is one exchange-rate refresh run.
type RatesRefreshRun struct {
	Trigger    string `json:"trigger"`
	StartedAt  string `json:"started_at"`
	FinishedAt string `json:"finished_at"`
	// Outcome is succeeded, partial or failed.
	Outcome             string         `json:"outcome"`
	CurrenciesRefreshed int            `json:"currencies_refreshed"`
	Error               *RatesRunError `json:"error"`
}

// RatesStatus reports on the optional rate provider and the last refresh.
type RatesStatus struct {
	Enabled             bool             `json:"enabled"`
	Provider            string           `json:"provider"`
	Source              string           `json:"source"`
	ReportingCurrency   *string          `json:"reporting_currency"`
	RefreshAvailable    bool             `json:"refresh_available"`
	RefreshIntervalSecs int              `json:"refresh_interval_seconds"`
	RefreshAfterSecs    int              `json:"refresh_after_seconds"`
	StaleAfterDays      int              `json:"stale_after_days"`
	LastRun             *RatesRefreshRun `json:"last_run"`
	LastSuccessAt       *string          `json:"last_success_at"`
	AsOf                string           `json:"as_of"`
}

// Deferral plan types (DF1, ADR-0050).
const (
	DeferralPersonal        = "personal"
	DeferralCreditorAgreed  = "creditor_agreed"
	DeferralDocumentedGrace = "documented_grace"

	DeferralActive = "active"
	DeferralUndone = "undone"

	AdjustmentFee      = "fee"
	AdjustmentInterest = "interest"
	AdjustmentOther    = "other"
)

// DeferralAdjustment is an explicit fee, interest or other charge recorded on
// a deferral plan. It stays planned until the person marks it paid (PaidAt
// and PaidBy, reversible) or removes it (RemovedAt, after which it no longer
// counts); paying the occurrence's principal does not settle it and it is never
// payment evidence.
type DeferralAdjustment struct {
	ID        string      `json:"id"`
	Kind      string      `json:"kind"`
	Amount    Money       `json:"amount"`
	Note      *string     `json:"note"`
	CreatedAt string      `json:"created_at"`
	RemovedAt *string     `json:"removed_at"`
	PaidAt    *string     `json:"paid_at"`
	PaidBy    *MatchActor `json:"paid_by"`
}

// DeferralPlan is a plan to pay an outstanding occurrence later than its due
// date. It is never payment: OccurrenceStatus and OutstandingAmount are the
// occurrence's live state, which only payment evidence changes, and
// OverdueSince stays the original due date while it is overdue. Original* and
// OutstandingWhenPlanned are history from when the plan was made.
type DeferralPlan struct {
	ID                     string  `json:"id"`
	OccurrenceID           string  `json:"occurrence_id"`
	CommitmentID           string  `json:"commitment_id"`
	PlanType               string  `json:"plan_type"`
	State                  string  `json:"state"`
	PlannedDate            string  `json:"planned_date"`
	PlannedMonth           string  `json:"planned_month"`
	Reason                 *string `json:"reason"`
	OriginalDueDate        string  `json:"original_due_date"`
	OriginalAmount         Money   `json:"original_amount"`
	OutstandingWhenPlanned Money   `json:"outstanding_when_planned"`
	OccurrenceStatus       string  `json:"occurrence_status"`
	OutstandingAmount      Money   `json:"outstanding_amount"`
	OverdueSince           *string `json:"overdue_since"`
	GraceUntil             *string `json:"grace_until"`
	WithinGrace            bool    `json:"within_grace"`
	// Missed is true while the plan is active, its planned date has passed
	// and something planned is still unpaid: the principal or a recorded fee.
	// Derived on every read, never stored and not payment state.
	Missed bool `json:"missed"`
	// MissedReason is "principal" or "fee" while Missed, otherwise nil.
	MissedReason *string `json:"missed_reason"`
	// AdjustmentTotal sums the adjustments not removed, UnpaidAdjustmentTotal
	// the ones still planned (not removed, not marked paid).
	AdjustmentTotal       Money                `json:"adjustment_total"`
	UnpaidAdjustmentTotal Money                `json:"unpaid_adjustment_total"`
	Adjustments           []DeferralAdjustment `json:"adjustments"`
	Version               int64                `json:"version"`
	CreatedAt             string               `json:"created_at"`
	UpdatedAt             string               `json:"updated_at"`
	UndoneAt              *string              `json:"undone_at"`
}

// DeferralPlanEvent is one change in a plan's history, with the plan's type
// and planned date after it.
type DeferralPlanEvent struct {
	Action       string     `json:"action"`
	PlanVersion  int64      `json:"plan_version"`
	PlanType     string     `json:"plan_type"`
	PlannedDate  string     `json:"planned_date"`
	Reason       *string    `json:"reason"`
	AdjustmentID *string    `json:"adjustment_id"`
	By           MatchActor `json:"by"`
	At           string     `json:"at"`
}

// NewDeferralPlan defers an outstanding occurrence to PlannedDate
// (YYYY-MM-DD, after its due date).
type NewDeferralPlan struct {
	OccurrenceID string  `json:"occurrence_id"`
	PlanType     string  `json:"plan_type"`
	PlannedDate  string  `json:"planned_date"`
	Reason       *string `json:"reason,omitempty"`
}

// NewDeferralAdjustment is an explicit charge to record on a plan, in its
// currency.
type NewDeferralAdjustment struct {
	Kind   string  `json:"kind"`
	Amount Money   `json:"amount"`
	Note   *string `json:"note,omitempty"`
}

// DeferralUndo is the optional reason for undoing a plan.
type DeferralUndo struct {
	Reason *string `json:"reason,omitempty"`
}

// PaymentMatchCounts is GET /payment-matches/counts: ToReview counts the
// suggested matches and the confirmed matches that need review, each once;
// Confirmed every confirmed match; Closed the rejected and reversed ones.
type PaymentMatchCounts struct {
	ToReview  int `json:"to_review"`
	Confirmed int `json:"confirmed"`
	Closed    int `json:"closed"`
}

// Attention is GET /attention (ADR-0087): exact counts of what needs the
// person's attention. A nil member means the token lacks its grant; a zero
// count means nothing waits.
type Attention struct {
	AsOf string `json:"as_of"`
	// Matches needs commitments:read.
	Matches *struct {
		// Suggested are the matches awaiting a decision; NeedsReview the open
		// matches whose bank transaction can no longer back them. They
		// overlap: ToReview is their union, each match once.
		Suggested   int `json:"suggested"`
		NeedsReview int `json:"needs_review"`
		ToReview    int `json:"to_review"`
	} `json:"matches"`
	// SuggestionsPending and AlertsOpen need decisions:read.
	SuggestionsPending *int `json:"suggestions_pending"`
	AlertsOpen         *[]struct {
		Kind  string `json:"kind"`
		Count int    `json:"count"`
	} `json:"alerts_open"`
	// AssistantQuestions are the assistant's open questions; it needs
	// sorting:read.
	AssistantQuestions *int `json:"assistant_questions"`
	// IncomeQuestions are the payments that may be an expected income; it needs
	// income:read.
	IncomeQuestions *int `json:"income_questions"`
	// Connections needs connections:read.
	Connections *struct {
		NeedsAction     int `json:"needs_action"`
		ConsentExpiring int `json:"consent_expiring"`
	} `json:"connections"`
	// UnmatchedOutgoing needs connections:read and commitments:read.
	UnmatchedOutgoing *struct {
		Count int    `json:"count"`
		Since string `json:"since"`
	} `json:"unmatched_outgoing"`
	// Overdue is per currency, never summed (commitments:read).
	Overdue *[]struct {
		Currency string `json:"currency"`
		Count    int    `json:"count"`
		Amount   Money  `json:"amount"`
	} `json:"overdue"`
}

// Outlook is the outlook against recorded commitments (ADR-0044). Every
// amount is per currency; Converted is the only figure that combines
// currencies, and only through the rates it lists. Slice is set when the
// outlook was restricted to a bucket.
type Outlook struct {
	AsOf   string `json:"as_of"`
	Notice string `json:"notice"`
	// Slice is nil for the whole outlook.
	Slice  *OutlookSlice `json:"slice"`
	Window struct {
		From             *string `json:"from"`
		Through          string  `json:"through"`
		Truncated        bool    `json:"truncated"`
		NotRecordedCount int     `json:"not_recorded_count"`
	} `json:"window"`
	Currencies []OutlookCurrency `json:"currencies"`
	Balances   struct {
		Shown             bool   `json:"shown"`
		Note              string `json:"note"`
		StaleAfterSeconds *int64 `json:"stale_after_seconds"`
		// CountedPurposes are the purposes whose accounts are in each balance.
		CountedPurposes []string `json:"counted_purposes"`
	} `json:"balances"`
	Accounts       []OutlookAccount  `json:"accounts"`
	Converted      *OutlookConverted `json:"converted"`
	PlannedOutflow struct {
		Included bool   `json:"included"`
		Note     string `json:"note"`
	} `json:"planned_outflows"`
	Freshness struct {
		ComputedAt           string  `json:"computed_at"`
		OccurrencesChangedAt *string `json:"occurrences_changed_at"`
	} `json:"freshness"`
}

// OutlookSlice says an outlook covers one bucket only. A bucket allocates no
// money: a balance is still the whole balance of each account in it.
type OutlookSlice struct {
	Bucket          Definition `json:"bucket"`
	CommitmentCount int        `json:"commitment_count"`
	AccountCount    int        `json:"account_count"`
	Note            string     `json:"note"`
}

// OutlookCurrency is the comparison for one currency.
type OutlookCurrency struct {
	Currency            string `json:"currency"`
	StillDue            Money  `json:"still_due"`
	Overdue             Money  `json:"overdue"`
	Upcoming            Money  `json:"upcoming"`
	OverdueCount        int    `json:"overdue_count"`
	UnconvertedEvidence int    `json:"unconverted_evidence_count"`
	Balance             *Money `json:"balance"`
	BalanceLessStillDue *Money `json:"balance_less_still_due"`
	// PendingPayments are the payments confirmed while pending at the bank
	// that Balance does not have yet, also once booked; BalanceLessStillDue has
	// them taken off.
	PendingPayments *struct {
		Count  int   `json:"count"`
		Amount Money `json:"amount"`
	} `json:"pending_payments"`
	AccountCount            int     `json:"account_count"`
	StaleAccountCount       int     `json:"stale_account_count"`
	OldestBalanceObtainedAt *string `json:"oldest_balance_obtained_at"`
	OverdueMonths           []struct {
		Month  string `json:"month"`
		Count  int    `json:"count"`
		Amount Money  `json:"amount"`
	} `json:"overdue_months"`
	BalanceAsOf          *string `json:"balance_as_of"`
	PaymentsAfterBalance *struct {
		Count  int   `json:"count"`
		Amount Money `json:"amount"`
	} `json:"payments_after_balance"`
	// ByPurpose groups the usable balances by account purpose (ADR-0093): the
	// groups with CountsTowardBalance add up to Balance; the others, owed
	// included, are never in it.
	ByPurpose []OutlookPurposeGroup `json:"by_purpose"`
}

// OutlookPurposeGroup is one account purpose's balances in one currency.
// Total keeps each bank's sign; an owed group (credit cards, loans) is not
// flipped.
type OutlookPurposeGroup struct {
	Purpose                 string `json:"purpose"`
	CountsTowardBalance     bool   `json:"counts_toward_balance"`
	Owed                    bool   `json:"owed"`
	Total                   Money  `json:"total"`
	AccountCount            int    `json:"account_count"`
	StaleAccountCount       int    `json:"stale_account_count"`
	BalanceAsOf             string `json:"balance_as_of"`
	OldestBalanceObtainedAt string `json:"oldest_balance_obtained_at"`
}

// OutlookAccount is a bank account the outlook counts or shows.
type OutlookAccount struct {
	ID           string `json:"id"`
	ConnectionID string `json:"connection_id"`
	Name         string `json:"name"`
	Institution  string `json:"institution"`
	Currency     string `json:"currency"`
	// Purpose and PurposeSource are the account's effective purpose and whose
	// word it is (provider, user or not_read).
	Purpose       string `json:"purpose"`
	PurposeSource string `json:"purpose_source"`
	// ProviderAccountType is the bank's account-type code, nil when the bank
	// gave none (the default purpose is then day_to_day).
	ProviderAccountType *string `json:"provider_account_type"`
	Balances            []struct {
		Type          string  `json:"type"`
		ProviderType  string  `json:"provider_type"`
		Amount        Money   `json:"amount"`
		ReferenceDate *string `json:"reference_date"`
		ObtainedAt    string  `json:"obtained_at"`
	} `json:"balances"`
	Counted          bool    `json:"counted"`
	NotCountedReason *string `json:"not_counted_reason"`
	Freshness        struct {
		State         string  `json:"state"`
		Stale         bool    `json:"stale"`
		LastSuccessAt *string `json:"last_success_at"`
		LastAttemptAt *string `json:"last_attempt_at"`
		LastErrorKind *string `json:"last_error_kind"`
		LastErrorCode *string `json:"last_error_code"`
		NoticeCode    *string `json:"notice_code"`
	} `json:"freshness"`
}

// OutlookRate is a rate used or found too old, with its provenance.
type OutlookRate struct {
	Provider         string `json:"provider"`
	Source           string `json:"source"`
	Base             string `json:"base"`
	Quote            string `json:"quote"`
	Value            string `json:"value"`
	Date             string `json:"date"`
	RetrievedAt      string `json:"retrieved_at"`
	ConfirmedThrough string `json:"confirmed_through"`
}

// OutlookConverted is the secondary aggregate in one reporting currency. A
// currency without an acceptable rate is in Excluded, and Complete is false.
type OutlookConverted struct {
	Currency             string `json:"currency"`
	Complete             bool   `json:"complete"`
	StillDue             Money  `json:"still_due"`
	Overdue              Money  `json:"overdue"`
	Balance              *Money `json:"balance"`
	BalanceLessStillDue  *Money `json:"balance_less_still_due"`
	PendingPayments      *Money `json:"pending_payments"`
	BalanceAccounts      int    `json:"balance_account_count"`
	StaleBalanceAccounts int    `json:"stale_balance_account_count"`
	Included             []struct {
		Currency      string       `json:"currency"`
		Rate          *OutlookRate `json:"rate"`
		AgeSeconds    *int64       `json:"age_seconds"`
		FromCache     bool         `json:"from_cache"`
		RefreshFailed bool         `json:"refresh_failed"`
	} `json:"included"`
	Excluded []struct {
		Currency string       `json:"currency"`
		Status   string       `json:"status"`
		Reason   string       `json:"reason"`
		Rate     *OutlookRate `json:"rate"`
	} `json:"excluded"`
}
