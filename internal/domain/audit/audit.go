// Package audit defines audit events (ADR-0021, ADR-0025): who did what to
// which object. store.AuditWriter is the port features write through, in the
// same transaction as the change they record; store.AuditLog implements it
// with the append-only audit_log table and serves the admin read API.
//
// An event never carries secrets, request bodies or free-form user content:
// every action declares the few detail fields it may carry (see [Validate]),
// and a writer refuses anything else.
package audit

import (
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/authz"
)

// ActorKind says what kind of actor made a change.
type ActorKind string

// Actor kinds.
const (
	ActorUser   ActorKind = "user"   // a signed-in user
	ActorToken  ActorKind = "token"  // an API token (HTTP or MCP); interactive steps such as 2FA were skipped
	ActorSystem ActorKind = "system" // the server itself or a host CLI command (bootstrap, break-glass)
	// ActorAnonymous is nobody who could be identified: a failed sign-in
	// whose username matches no account.
	ActorAnonymous ActorKind = "anonymous"
)

// Actor is who made a change.
type Actor struct {
	Kind ActorKind
	// UserID is the user, or the token's owner; empty for the system.
	UserID string
	// TokenID is set for token actors.
	TokenID string
	// Via is how the actor reached the server, when the caller knows it
	// (decision D42 3a); empty means the default of [Actor.Channel].
	Via Via
}

// Via is the provenance of a change: how its actor reached the server. A
// token acts as its owner whether it calls the Management API directly or
// through the MCP server (decision D33); Via keeps the two apart.
type Via string

// Provenances.
const (
	ViaSession Via = "session" // a signed-in browser session
	ViaToken   Via = "token"   // an API token calling the Management API directly
	ViaMCP     Via = "mcp"     // an API token calling through the MCP server
	ViaSystem  Via = "system"  // the server itself or a host CLI command
)

// Vias lists the provenances.
func Vias() []Via { return []Via{ViaSession, ViaToken, ViaMCP, ViaSystem} }

// Channel is how the actor reached the server: Via when set, otherwise what
// the kind implies (a user a session, a token the API, the system itself).
// Empty for an anonymous actor.
func (a Actor) Channel() Via {
	if a.Via != "" {
		return a.Via
	}
	switch a.Kind {
	case ActorUser:
		return ViaSession
	case ActorToken:
		return ViaToken
	case ActorSystem:
		return ViaSystem
	}
	return ""
}

// viaFits reports whether a provenance fits an actor kind: a session is a
// user's, the API and MCP a token's, system the system's.
func viaFits(v Via, k ActorKind) bool {
	switch v {
	case ViaSession:
		return k == ActorUser
	case ViaToken, ViaMCP:
		return k == ActorToken
	case ViaSystem:
		return k == ActorSystem
	}
	return false
}

// System is the actor of changes made by the server or a host CLI command.
var System = Actor{Kind: ActorSystem}

// ActorOf returns the actor for a principal.
func ActorOf(p authz.Principal) Actor {
	if p.Kind == authz.PrincipalToken {
		return Actor{Kind: ActorToken, UserID: p.UserID, TokenID: p.TokenID}
	}
	return Actor{Kind: ActorUser, UserID: p.UserID}
}

// Action names an audited change. Names are stable: they are read by the
// audit API and by people.
type Action string

// User management actions.
const (
	UserCreated     Action = "user.created"      // Details: username, role
	UserUpdated     Action = "user.updated"      // Details: fields (comma-separated names of changed profile fields)
	UserRoleChanged Action = "user.role_changed" // Details: from, to
	UserDisabled    Action = "user.disabled"
	UserEnabled     Action = "user.enabled"
)

// Commitment actions (task C1). Details never carry names or notes.
const (
	CommitmentCreated Action = "commitment.created" // Details: kind, currency
	CommitmentUpdated Action = "commitment.updated" // Details: fields (comma-separated names of changed fields)
	CommitmentDeleted Action = "commitment.deleted" // Details: kind, unpaid_occurrences_removed

	// Spending (ADR-0124). No entry carries an amount or a name.
	BudgetCreated     Action = "budget.created"                // Details: currency
	BudgetUpdated     Action = "budget.updated"                // Details: from_month, ended
	BudgetDeleted     Action = "budget.deleted"                // Details: currency
	ContractSet       Action = "contract.set"                  // Details: kind; the target is the commitment
	ContractRemoved   Action = "contract.removed"              // Details: kind
	ProposalAccepted  Action = "commitment_proposal.accepted"  // Details: commitment_id
	ProposalDismissed Action = "commitment_proposal.dismissed" // No details.

	// Expected income (ADR-0126). The target is the income; day is the
	// scheduled date. No entry carries an amount, a name or bank text.
	ExpectedIncomeCreated          Action = "expected_income.created"           // Details: currency
	ExpectedIncomeUpdated          Action = "expected_income.updated"           // Details: fields
	ExpectedIncomeDeleted          Action = "expected_income.deleted"           // Details: currency
	ExpectedIncomeDayDecided       Action = "expected_income.day_decided"       // Details: day, decision
	ExpectedIncomeDayReopened      Action = "expected_income.day_reopened"      // Details: day, previous
	ExpectedIncomeArrivalConfirmed Action = "expected_income.arrival_confirmed" // Details: day, transaction_id, origin
	ExpectedIncomeArrivalRejected  Action = "expected_income.arrival_rejected"  // Details: day, transaction_id, origin
	ExpectedIncomeArrivalCleared   Action = "expected_income.arrival_cleared"   // Details: day, transaction_id, previous
	ExpectedIncomeOfferDismissed   Action = "expected_income.offer_dismissed"   // No details; the target is the offer's key.
	ExpectedIncomeOfferRestored    Action = "expected_income.offer_restored"    // No details.

	// A salary paid in parts, written as one (ADR-0126 point 10).
	ExpectedIncomeSplitCreated Action = "expected_income_split.created" // Details: currency, parts
	ExpectedIncomeSplitUpdated Action = "expected_income_split.updated" // Details: fields
	ExpectedIncomeSplitDeleted Action = "expected_income_split.deleted" // Details: currency, parts

	// The income a commitment is paid from (ADR-0127). The target is the
	// commitment or the occurrence.
	CommitmentPaidFromSet     Action = "commitment.paid_from_set"     // Details: income_id, pick
	CommitmentPaidFromCleared Action = "commitment.paid_from_cleared" // No details.
	OccurrencePaidFromSet     Action = "occurrence.paid_from_set"     // Details: income_id, day; none for "by its date"
	OccurrencePaidFromCleared Action = "occurrence.paid_from_cleared" // No details.

	// OccurrencesRegenerated records changed commitment terms reaching stored
	// occurrences (task C2, ADR-0027); the target is the commitment.
	// Details: effective_from, created, updated, removed, kept_paid (counts).
	OccurrencesRegenerated Action = "occurrences.regenerated"
	// OccurrencesLeftOverRemoved records a person removing due dates left over
	// by a change of schedule (ADR-0027); the target is the commitment.
	// Details: months, removed, cancelled_referenced.
	OccurrencesLeftOverRemoved Action = "occurrences.left_over_removed"
	// OccurrenceAmountChanged records a change of the expected amount of one
	// occurrence by a person (ADR-0129); the target is the occurrence. Details:
	// currency, scope (date, commitment). OccurrenceAmountChangeUndone is its
	// undo.
	OccurrenceAmountChanged      Action = "occurrence.amount_changed"
	OccurrenceAmountChangeUndone Action = "occurrence.amount_change_undone"
)

// Payment-state actions (task C3, ADR-0031). The target is the occurrence.
// Details never carry notes or override reasons, nor amounts, except the
// amount of a deleted manual payment (decision D26-3a).
const (
	ManualPaymentRecorded Action = "manual_payment.recorded" // Details: payment_id, currency
	ManualPaymentDeleted  Action = "manual_payment.deleted"  // Details: payment_id, amount, currency
	// A manual payment marked replaced by a confirmed bank match, and one
	// that counts again because that confirmation was undone (D45,
	// ADR-0049). The target is the occurrence. Details: payment_id, match_id,
	// amount, currency, via and, for a restoration, the change that did it
	// (unconfirmed or unmatched).
	ManualPaymentReplaced          Action = "manual_payment.replaced"
	ManualPaymentRestored          Action = "manual_payment.restored"
	OccurrenceStatusOverridden     Action = "occurrence.status_overridden"      // Details: status, previous (none, paid, unpaid)
	OccurrenceStatusOverrideUndone Action = "occurrence.status_override_undone" // Details: undone, restored (none, paid, unpaid)
)

// Deferral plans (DF1, ADR-0050). The target is the plan. Details:
// occurrence_id, plan_type, planned_date, currency, via and, for a revision,
// fields (the changed field names); for an adjustment, adjustment_id and
// kind. Never a reason, a note or an amount.
const (
	DeferralPlanCreated       Action = "deferral_plan.created"
	DeferralPlanRevised       Action = "deferral_plan.revised"
	DeferralPlanUndone        Action = "deferral_plan.undone"
	DeferralAdjustmentAdded   Action = "deferral_plan.adjustment_added"
	DeferralAdjustmentRemoved Action = "deferral_plan.adjustment_removed"
	DeferralAdjustmentPaid    Action = "deferral_plan.adjustment_paid"
	DeferralAdjustmentUnpaid  Action = "deferral_plan.adjustment_unpaid"
)

// Event is one audited change.
type Event struct {
	Action     Action
	Actor      Actor
	TargetType string // for example "user"
	TargetID   string
	At         time.Time
	Details    map[string]string
}
