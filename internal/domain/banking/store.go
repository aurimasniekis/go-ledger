package banking

import (
	"context"
	"errors"
	"strconv"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
)

// ErrNotFound is returned when a connection or account does not exist.
var ErrNotFound = errors.New("banking: not found")

// ErrRefreshInProgress is returned by StartRefresh while another refresh of
// the connection is running.
var ErrRefreshInProgress = errors.New("banking: a refresh of this connection is already running")

// ErrPurgeBlocked is returned when bank facts cannot be purged because a row
// the purge does not handle still refers to them (a foreign key it did not
// expect; ADR-0082 lists what it handles).
var ErrPurgeBlocked = errors.New("banking: bank facts are still referenced by user data")

// ErrPurgeConnected is returned by a purge of a connection that is not
// disconnected: access to the bank is ended first, then the facts are
// purged (ADR-0082).
var ErrPurgeConnected = errors.New("banking: disconnect the connection before purging its bank facts")

// ErrPurgeChanged is returned by a purge whose [PurgeRequest.Confirmation] is
// not the fingerprint of the plan it would carry out: what would be deleted
// or kept changed since the person saw the preview (ADR-0111).
var ErrPurgeChanged = errors.New("banking: the purge preview is out of date")

// IDs are ULIDs assigned by the store; they are Ledger's stable identifiers,
// independent of provider identifiers.
type (
	ConnectionID  string
	AccountID     string
	TransactionID string
)

// NewConnection is a connection whose consent has just been started.
type NewConnection struct {
	Capabilities Capabilities
	Institution  Institution
	// ConsentState is the State sent in the [ConsentRequest]; the redirect is
	// matched back to the connection by it. Unique while pending.
	ConsentState string
}

// Connection is a bank link: one institution through one provider
// application. Its mode and account access are recorded when it is created,
// so they stay visible even if the configuration changes later.
type Connection struct {
	ID            ConnectionID
	Provider      string
	Application   string
	Mode          Mode
	Environment   Environment
	AccountAccess AccountAccess
	Institution   Institution
	Status        ConnectionStatus
	// Session is the provider session reference, zero until consent
	// completes.
	Session Sensitive
	// ConsentValidUntil is when the user must re-authorise; zero until
	// consent completes.
	ConsentValidUntil time.Time
	ConsentGrantedAt  time.Time
	// LastErrorKind and LastErrorCode describe the failure that set the
	// current status, if any. They hold no payload.
	LastErrorKind ErrorKind
	LastErrorCode string
	CreatedAt     time.Time
	UpdatedAt     time.Time
	// Version increments on every change (optimistic concurrency, M1).
	Version int64
}

// StoredAccount is an account as stored.
type StoredAccount struct {
	ID           AccountID
	ConnectionID ConnectionID
	Provider     string
	Account
	FirstSeenAt time.Time
	LastSeenAt  time.Time
	// NoLongerReportedAt is set when the provider stopped returning the
	// account (B2); zero otherwise. Accounts are never hard-deleted except by
	// purge.
	NoLongerReportedAt time.Time
	// PurposeOverride is the person's choice of the account's purpose, or nil.
	// It is stored apart from the bank's facts above, so an import never
	// touches it.
	PurposeOverride *AccountPurposeOverride
}

// TypeRead reports whether an import has stored the bank's account type for
// the account. It is false for an account from before the type was stored that
// has not been imported since ([PurposeSourceNotRead]).
func (a StoredAccount) TypeRead() bool { return a.Purpose != "" }

// AccountPurposeOverride is the person's choice of an account's purpose. It is
// kept apart from the bank's fact and survives every import.
type AccountPurposeOverride struct {
	Purpose AccountPurpose
	SetBy   audit.Actor
	SetAt   time.Time
	// Version is the optimistic-concurrency version of the choice (ADR-0011).
	Version int64
}

// DefaultPurpose is the purpose the provider's type code maps to; [PurposeOther]
// when the code is present but does not map, [PurposeDayToDay] when the
// provider reported no usable type (ADR-0093). An account whose type has
// not been read yet ([StoredAccount.TypeRead]) defaults to [PurposeDayToDay],
// so it keeps counting in the balance as before.
func (a StoredAccount) DefaultPurpose() AccountPurpose {
	if a.Purpose == "" {
		return PurposeDayToDay
	}
	return a.Purpose
}

// EffectivePurpose is the kind to show and group by: the person's correction when
// there is one, else the provider's.
func (a StoredAccount) EffectivePurpose() AccountPurpose {
	if a.PurposeOverride != nil {
		return a.PurposeOverride.Purpose
	}
	return a.DefaultPurpose()
}

// PurposeSource says whether [StoredAccount.EffectivePurpose] is the person's word,
// the provider's, or the default of an account whose type is not read yet.
func (a StoredAccount) PurposeSource() PurposeSource {
	switch {
	case a.PurposeOverride != nil:
		return PurposeSourceUser
	case !a.TypeRead():
		return PurposeSourceNotRead
	}
	return PurposeSourceProvider
}

// PurposeSetting says whether accounts of a purpose count toward the balance.
// Nothing reads it for a total yet (task B8b).
type PurposeSetting struct {
	Purpose             AccountPurpose
	CountsTowardBalance bool
	// Default is true while the person has not set it: the purpose's default
	// applies.
	Default bool
	// SetAt is when the person set it; zero while Default.
	SetAt time.Time
	// Version is the setting's version; 0 while Default (nothing to quote).
	Version int64
}

// ErrNoChoice is returned when a reset names a purpose choice or counting
// setting that does not exist (the account or purpose already has the default).
var ErrNoChoice = errors.New("banking: no such choice to reset")

// AccountPurposeStore records the person's choice of an account's purpose and
// the per-purpose counting settings (task B8a). The bank facts are never
// changed by it. Both are versioned like the own-transfer mark (ADR-0088):
// created with expected 0, replaced or reset with the current version, a stale
// one returning a *resource.VersionConflictError naming the current version (0:
// none). Every change is audited in the same transaction
// (bank_account.purpose_set, bank_account.purpose_reset,
// account_purpose.counting_set, account_purpose.counting_reset).
// internal/store/bankfacts implements it.
type AccountPurposeStore interface {
	// SetAccountPurpose records purpose (which must be valid) as the person's
	// choice; [ErrNotFound] for an unknown account. expected is the version of
	// the choice it replaces, 0 for a first choice. Setting the purpose the
	// account already has is a no-op: no audit entry, no new version.
	SetAccountPurpose(ctx context.Context, actor audit.Actor, id AccountID, purpose AccountPurpose, at time.Time, expected int64) error
	// RestoreAccountPurpose makes the choice again, undoing its removal at
	// version removed: only while the account has no choice and that was the
	// last removal, else a *resource.RemovalSupersededError.
	RestoreAccountPurpose(ctx context.Context, actor audit.Actor, id AccountID, purpose AccountPurpose, at time.Time, removed int64) error
	// ResetAccountPurpose removes the choice at version expected, falling back
	// to the default purpose; [ErrNoChoice] when the account has none.
	ResetAccountPurpose(ctx context.Context, actor audit.Actor, id AccountID, at time.Time, expected int64) error
	// PurposeSettings lists every purpose, in display order, with its setting.
	PurposeSettings(ctx context.Context) ([]PurposeSetting, error)
	// SetPurposeCounting records whether accounts of purpose count toward the
	// balance (purpose must be valid). expected is the version of the setting it
	// replaces, 0 while the purpose has the default. Setting the value it
	// already has is a no-op: no audit entry, no new version; so is setting the
	// default value while the purpose has the default (nothing is stored).
	// counts true is refused for an owed purpose ([AccountPurpose.Owed]).
	SetPurposeCounting(ctx context.Context, actor audit.Actor, purpose AccountPurpose, counts bool, at time.Time, expected int64) error
	// ResetPurposeCounting returns the purpose to its default at version
	// expected; [ErrNoChoice] when it already has the default.
	ResetPurposeCounting(ctx context.Context, actor audit.Actor, purpose AccountPurpose, at time.Time, expected int64) error
}

// StoredBalance is one balance observation. Balances are append-only: every
// fetch adds a snapshot stamped with when it was obtained.
type StoredBalance struct {
	ID        string
	AccountID AccountID
	Balance
	ObtainedAt time.Time
}

// StoredTransaction is a transaction as stored.
type StoredTransaction struct {
	ID        TransactionID
	AccountID AccountID
	Provider  string
	KeyedTransaction
	// ImportedAt is when Ledger first stored the transaction; it never
	// changes. LastSeenAt is the latest fetch that reported it.
	ImportedAt time.Time
	LastSeenAt time.Time
	// NoLongerReportedAt is set (by B2) when a fetch covering the
	// transaction's date no longer returned it (decision D8: never
	// hard-deleted).
	NoLongerReportedAt time.Time
	// SupersededBy points at the booked transaction a pending one became,
	// when B2 can tell; empty otherwise.
	SupersededBy TransactionID
}

// Countable reports whether the transaction may count as money moved:
// booked, still reported by the provider and not superseded. Pending,
// cancelled, superseded and no-longer-reported rows are kept as facts but
// must stay out of totals, balances projections and automatic payment
// confirmation (ADR-0013 limitations, decision D8), so a pending hold that
// later books under another key is never counted twice.
func (t StoredTransaction) Countable() bool {
	return t.Status == StatusBooked && t.NoLongerReportedAt.IsZero() && t.SupersededBy == ""
}

// Outcome is what an upsert did with one item.
type Outcome string

const (
	OutcomeInserted  Outcome = "inserted"
	OutcomeUpdated   Outcome = "updated"
	OutcomeUnchanged Outcome = "unchanged"
	// OutcomeKeptBooked: the provider reported as pending a transaction
	// already stored as booked. The booked fact is kept and only LastSeenAt
	// moves.
	OutcomeKeptBooked Outcome = "kept_booked"
	// OutcomeMoved: an account known through another connection of the same
	// provider is now reported by this one; it was re-pointed, keeping its
	// id and history.
	OutcomeMoved Outcome = "moved"
)

// AccountUpsert is the result for one account.
type AccountUpsert struct {
	ID      AccountID
	Outcome Outcome
}

// TransactionUpsert is the result for one transaction.
type TransactionUpsert struct {
	ID      TransactionID
	Outcome Outcome
}

// PurgedEvidenceNote is the reason recorded on a payment-match suggestion a
// person had touched and the purge closed, and the wording of the note shown
// with every match whose bank evidence was purged: "bank evidence purged on"
// and the UTC date.
const PurgedEvidenceNote = "bank evidence purged on"

// PurgePlan is what purging one connection's bank facts removes, keeps as a
// snapshot and changes (decision D8, ADR-0082: "evidence snapshot, then
// purge", the operator's decision). [FactStore.PlanPurge] reads it without
// writing anything; [FactStore.PurgeConnection] returns the plan it carried
// out, every count being what it removed or changed.
type PurgePlan struct {
	// Connection is the connection as it was read, with the version a
	// purge must name.
	Connection Connection
	// Bank facts and the refresh bookkeeping under them (deleted).
	Accounts, Balances, Transactions, RefreshRuns int
	// Derived rows that automation or a source can make again (deleted):
	// merchant enrichments, categories and labels a rule or a model assigned
	// (ADR-0053), and payment-match suggestions only automation ever touched.
	Enrichments, DerivedAssignments, DerivedMatches int
	// DerivedDetails: titles, branches, kinds and fee links a rule or a model
	// set (ADR-0121), the sorting history and assistant answers (ADR-0122)
	// and the payments of commitment proposals (ADR-0124).
	DerivedDetails int
	// Pending decision suggestions about a purged transaction or account
	// (moved to superseded, kept as history) and open alerts about the
	// connection (resolved).
	SupersededSuggestions, ResolvedAlerts int
	// IncomeArrivals are the links of expected income that count now, kept with
	// the amount, currency and date; IncomesWithoutAccount the expected incomes
	// that lose their account, a salary paid in parts counted once (ADR-0126).
	IncomeArrivals, IncomesWithoutAccount int
	// IncomeRowsWithoutAccount are the stored incomes behind that count, each
	// part for itself: what the deletion checks its changed rows against.
	IncomeRowsWithoutAccount int
	// Snapshots are the payment matches kept, detached from their purged
	// transaction, with a minimal immutable evidence snapshot.
	Snapshots PurgeSnapshots
	// Removed is the person's decisions on the purged facts that are removed
	// with them; the audit entry records the counts.
	Removed PurgeRemovals
	// Occurrences is the number of occurrences whose matches are snapshotted
	// (their version increases; their payment state does not change).
	Occurrences int
	// RefreshRunning is true while a refresh run of the connection younger
	// than the lease is running.
	RefreshRunning bool
	// Fingerprint identifies exactly this plan (SHA-256, hex): the connection
	// and its version, every count above, the accounts and transactions to
	// delete, and each payment match on them with its version. A purge asked
	// for with it as [PurgeRequest.Confirmation] runs only while it still
	// holds (ADR-0111). It carries no bank data.
	Fingerprint string
}

// PurgeSnapshots counts the payment matches on purged transactions that are
// kept with an evidence snapshot (amount and currency, booking date, provider,
// purge time; no description, counterparty or provider identifier).
type PurgeSnapshots struct {
	// PaidEvidence: confirmed matches that count as payment evidence now
	// (booked, still reported, not superseded), confirmed within a
	// tolerance or replacing a manual payment included. Their occurrences
	// stay paid exactly as before.
	PaidEvidence int
	// Tolerance and Replacing are the PaidEvidence matches confirmed within
	// a recorded tolerance, and those replacing a manual payment (subsets).
	Tolerance, Replacing int
	// History: the other kept matches: reversed, rejected (by a person or
	// the engine after a person acted), and confirmed matches whose
	// transaction did not count at the purge (they keep not counting).
	History int
	// ClosedSuggestions: suggestions a person had made or acted on (a user's
	// suggestion, an unconfirmed or corrected one). The purge rejects them,
	// as the system with the reason PurgedEvidenceNote, before the snapshot:
	// a suggestion whose transaction is gone can never be decided.
	ClosedSuggestions int
}

// Total is the number of matches kept with a snapshot.
func (s PurgeSnapshots) Total() int { return s.PaidEvidence + s.History + s.ClosedSuggestions }

// PurgeRemovals counts the person's decisions on purged facts that are
// removed with them (ADR-0082).
type PurgeRemovals struct {
	// MerchantDecisions: merchant confirmations, corrections and rejections
	// of a purged transaction (ADR-0051).
	MerchantDecisions int
	// Assignments: categories and labels a person set, cleared or removed on
	// a purged transaction or account (ADR-0053).
	Assignments int
	// BucketMembers: purged accounts in a person's buckets (ADR-0053).
	BucketMembers int
	// TransferMarks: own-transfer marks of a purged transaction (ADR-0088).
	TransferMarks int
	// AccountPurposes: the person's purpose choices of purged accounts (B8a).
	AccountPurposes int
	// TransactionDetails: titles, branches, kinds and fee links a person set
	// on a purged transaction (ADR-0121).
	TransactionDetails int
	// IncomeLinks: refusals of a purged transaction as an expected income, and
	// links that no longer count (ADR-0126).
	IncomeLinks int
}

// Total is the number of removed decisions.
func (r PurgeRemovals) Total() int {
	return r.MerchantDecisions + r.Assignments + r.BucketMembers + r.TransferMarks + r.AccountPurposes + r.TransactionDetails + r.IncomeLinks
}

// Refusal is why the plan cannot be carried out, or nil: the connection is
// not disconnected ([ErrPurgeConnected]) or a refresh is running
// ([ErrRefreshInProgress]). A dry run reports every reason; this names the
// first.
func (p PurgePlan) Refusal() error {
	switch {
	case p.Connection.Status != ConnectionDisconnected:
		return ErrPurgeConnected
	case p.RefreshRunning:
		return ErrRefreshInProgress
	}
	return nil
}

// Check reports why a purge at version expected, confirmed with confirmation,
// may not carry out the plan: a version conflict, the plan's
// [PurgePlan.Refusal], or [ErrPurgeChanged]. An empty confirmation is the host
// command's, which reads and carries out the plan under the instance lock
// (ADR-0082).
func (p PurgePlan) Check(expected int64, confirmation string) error {
	if p.Connection.Version != expected {
		return &resource.VersionConflictError{Expected: expected, Current: p.Connection.Version}
	}
	if err := p.Refusal(); err != nil {
		return err
	}
	if confirmation != "" && confirmation != p.Fingerprint {
		return ErrPurgeChanged
	}
	return nil
}

// PurgeAudit is the audit entry of a purge carried out as plan: action
// bank_connection.purged on the connection, the provider and application
// names, who ran it (by) and the counts. It names no account, description or
// amount.
func PurgeAudit(plan PurgePlan, actor audit.Actor, by string, at time.Time) audit.Event {
	n := strconv.Itoa
	return audit.Event{Action: audit.BankConnectionPurged, Actor: actor, TargetType: "bank_connection", TargetID: string(plan.Connection.ID), At: at,
		Details: map[string]string{
			"provider": plan.Connection.Provider, "application": plan.Connection.Application, "by": by,
			"accounts": n(plan.Accounts), "balances": n(plan.Balances), "transactions": n(plan.Transactions), "refresh_runs": n(plan.RefreshRuns),
			"enrichments": n(plan.Enrichments), "derived_assignments": n(plan.DerivedAssignments), "derived_matches": n(plan.DerivedMatches), "derived_details": n(plan.DerivedDetails),
			"suggestions_superseded": n(plan.SupersededSuggestions), "alerts_resolved": n(plan.ResolvedAlerts),
			"snapshots_paid": n(plan.Snapshots.PaidEvidence), "snapshots_tolerance": n(plan.Snapshots.Tolerance),
			"snapshots_replacing": n(plan.Snapshots.Replacing), "snapshots_history": n(plan.Snapshots.History),
			"suggestions_closed": n(plan.Snapshots.ClosedSuggestions), "occurrences": n(plan.Occurrences),
			"merchant_decisions_removed": n(plan.Removed.MerchantDecisions), "assignments_removed": n(plan.Removed.Assignments),
			"bucket_members_removed": n(plan.Removed.BucketMembers), "transfer_marks_removed": n(plan.Removed.TransferMarks), "account_purposes_removed": n(plan.Removed.AccountPurposes),
			"transaction_details_removed": n(plan.Removed.TransactionDetails),
			"income_arrivals_kept":        n(plan.IncomeArrivals), "income_links_removed": n(plan.Removed.IncomeLinks), "incomes_without_account": n(plan.IncomesWithoutAccount),
		}}
}

// PurgeRequest asks for one connection's bank facts to be purged.
type PurgeRequest struct {
	Connection ConnectionID
	// Expected is the connection version the person saw in the dry run.
	Expected int64
	// Confirmation is the [PurgePlan.Fingerprint] of the preview the person
	// confirmed; when set, a plan that differs is refused with
	// [ErrPurgeChanged].
	Confirmation string
	// At is when the purge happens (UTC); Lease is how long a running
	// refresh run blocks it (<= 0 means [DefaultRunLease]).
	At    time.Time
	Lease time.Duration
	// Audit builds the purge's audit entry from the plan carried out; it is
	// written in the purge's transaction and is required.
	Audit func(PurgePlan) audit.Event
}

// FactStore persists bank facts. internal/store/bankfacts implements it.
// Each method is one write transaction.
//
// Idempotency keys:
//   - account: (provider, external id); an account moves between
//     connections of one provider rather than being duplicated;
//   - transaction: (account, [KeyedTransaction.Key]);
//   - balance: none; every call appends snapshots.
type FactStore interface {
	CreateConnection(ctx context.Context, c NewConnection, at time.Time) (Connection, error)
	Connection(ctx context.Context, id ConnectionID) (Connection, error)
	ConnectionByConsentState(ctx context.Context, state string) (Connection, error)
	Connections(ctx context.Context) ([]Connection, error)
	// ActivateConnection records a completed consent: status active, the
	// session and its validity. It also serves re-authorisation.
	ActivateConnection(ctx context.Context, id ConnectionID, s Session, at time.Time) (Connection, error)
	// SetConnectionStatus records a status change and, for a failure, the
	// error kind and provider code of cause (nil clears them).
	SetConnectionStatus(ctx context.Context, id ConnectionID, status ConnectionStatus, cause error, at time.Time) (Connection, error)
	// SetConnectionStatusForSession is SetConnectionStatus for a run that
	// started with session and grantedAt (the connection's ConsentGrantedAt):
	// inside the same transaction it changes nothing when the connection has
	// since been re-authorised (either differs) or disconnected, so a stale
	// failure cannot undo a reconnect or a disconnect. It never touches the
	// consent state of a reconnect in flight. When nothing is applied, ev (may
	// be nil) is written in that transaction. It returns the stored connection
	// and whether the change was applied.
	SetConnectionStatusForSession(ctx context.Context, id ConnectionID, session Sensitive, grantedAt time.Time, status ConnectionStatus, cause error, at time.Time, ev AuditFunc) (Connection, bool, error)

	UpsertAccounts(ctx context.Context, id ConnectionID, accounts []Account, seenAt time.Time) ([]AccountUpsert, error)
	Accounts(ctx context.Context, id ConnectionID) ([]StoredAccount, error)

	AddBalances(ctx context.Context, id AccountID, balances []Balance, obtainedAt time.Time) error
	Balances(ctx context.Context, id AccountID) ([]StoredBalance, error)
	// LatestBalances returns the newest snapshot of each balance type, at a
	// cost that does not grow with the history.
	LatestBalances(ctx context.Context, id AccountID) ([]StoredBalance, error)

	UpsertTransactions(ctx context.Context, id AccountID, txs []KeyedTransaction, seenAt time.Time) ([]TransactionUpsert, error)
	Transactions(ctx context.Context, id AccountID) ([]StoredTransaction, error)

	// DisconnectConnection is the user-initiated disconnect. It applies only
	// when the connection still has version expected (optimistic
	// concurrency, M1), failing with a *resource.VersionConflictError
	// otherwise. Ending the provider session is the caller's job.
	DisconnectConnection(ctx context.Context, id ConnectionID, expected int64, at time.Time) (Connection, error)

	// StartRefresh records the start of a refresh run of a connection. While
	// a run of the connection is running and started less than lease ago it
	// fails with [ErrRefreshInProgress] (another engine is refreshing). A
	// running run older than lease (its process stopped) is first finished as
	// [RefreshInterrupted]. lease <= 0 means [DefaultRunLease].
	StartRefresh(ctx context.Context, id ConnectionID, at time.Time, lease time.Duration) (RefreshRun, error)
	// FinishRefresh records how run ended: its outcome (not running), error
	// kind and code, counts and FinishedAt.
	FinishRefresh(ctx context.Context, run RefreshRun) (RefreshRun, error)
	// RefreshRuns lists a connection's runs, newest first, at most limit
	// (limit <= 0: all).
	RefreshRuns(ctx context.Context, id ConnectionID, limit int) ([]RefreshRun, error)
	// LastFetchedRunAt returns when the latest run of the connection that
	// fetched something ended: one that succeeded (also with an empty account
	// list) or was partial. It is zero when there is none.
	LastFetchedRunAt(ctx context.Context, id ConnectionID) (time.Time, error)

	// MarkAccountsNoLongerReported marks the connection's accounts that are
	// not in reported as no longer reported (decision D8: never deleted),
	// and returns how many it newly marked.
	MarkAccountsNoLongerReported(ctx context.Context, id ConnectionID, reported []AccountID, at time.Time) (int, error)

	// BeginAccountRefresh records the start of an account's refresh and
	// returns its refresh state.
	BeginAccountRefresh(ctx context.Context, id AccountID, at time.Time) (AccountSync, error)
	// EndAccountRefresh records the end of an account's refresh: with a nil
	// cause a success at at (clearing the last error), otherwise the
	// cause's kind and provider code. notice is the account's notice code
	// ([NoticeTransactionsRejected]) or empty; it replaces the previous one.
	// Bank facts are not touched, so a failure leaves the last good data in
	// place.
	EndAccountRefresh(ctx context.Context, id AccountID, cause error, notice string, at time.Time) (AccountSync, error)
	// AccountSync returns an account's refresh state; zero timestamps if it
	// was never refreshed.
	AccountSync(ctx context.Context, id AccountID) (AccountSync, error)

	// ImportTransactionWindow stores one complete window in one write
	// transaction: it upserts every transaction like
	// [FactStore.UpsertTransactions] (also clearing a superseded link of a
	// row that is reported again), marks the account's other transactions
	// dated inside the window no longer reported, links a newly unreported
	// pending transaction to the one booked transaction of the window with
	// the same entry reference (also one that stopped being reported in an
	// earlier window or refresh and is still unlinked), and advances the account's
	// TransactionsThrough to w.To. Nothing is written if any step fails.
	ImportTransactionWindow(ctx context.Context, id AccountID, w TransactionWindow, seenAt time.Time) (WindowResult, error)

	// PlanPurge reports what [FactStore.PurgeConnection] would remove,
	// snapshot and change at time at, and whether it is refused, writing
	// nothing (the dry run).
	PlanPurge(ctx context.Context, id ConnectionID, at time.Time, lease time.Duration) (PurgePlan, error)

	// PurgeConnection deletes a connection and every bank fact under it in
	// one transaction with its audit entry. It is the only path that deletes
	// bank facts (decision D8: explicit purge), applies only at version
	// r.Expected like [FactStore.DisconnectConnection], and refuses with the
	// plan's [PurgePlan.Refusal] (nothing written) while the connection is
	// not disconnected or a refresh runs. Payment matches on the purged
	// transactions are kept with an evidence snapshot (ADR-0082), so paid
	// history stays paid.
	PurgeConnection(ctx context.Context, r PurgeRequest) (PurgePlan, error)
}
