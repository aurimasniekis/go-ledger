package merchants

import (
	"context"
	"errors"
	"strings"
	"time"
	"unicode/utf8"

	"golang.org/x/text/unicode/norm"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
)

// EntityTargetType is the audit target type of merchant records (task M1,
// ADR-0058); the target ID is the merchant's.
const EntityTargetType = "merchant"

// Entity is a merchant record (decision D-MER 1a): a stable identifier, the
// name to show and the alias names transactions are matched by. The person's
// decisions about transactions (corrections and confirmations, ADR-0051) and
// organisation assignments (ADR-0053) refer to it by ID, so renaming it or
// adding a spelling keeps them.
type Entity struct {
	ID          string
	DisplayName string
	// Domain is the merchant's website ("shop.example"), which its logo is
	// looked up by (ADR-0121); empty when unknown. DomainOrigin says who set it.
	Domain       string
	DomainOrigin DomainOrigin
	// Aliases are the names that resolve to this merchant, sorted by key.
	Aliases []Alias
	// MergedInto is the merchant this one was merged into, empty unless it
	// was. A merged merchant is archived and keeps nothing of its own.
	MergedInto string
	// ArchivedAt is set while the merchant is archived: it is kept with
	// everything that refers to it, but nothing new is attached to it.
	ArchivedAt *time.Time
	CreatedAt  time.Time
	UpdatedAt  time.Time
	Version    int64
}

// Archived reports whether the merchant is archived (merged ones are too).
func (e Entity) Archived() bool { return e.ArchivedAt != nil }

// DomainOrigin says who set a merchant's website.
type DomainOrigin string

// Domain origins.
const (
	DomainUser  DomainOrigin = "user"
	DomainModel DomainOrigin = "model" // the assistant (ADR-0122)
)

// EntityChange is a change to a merchant's own fields; a nil member stays as it
// is. An empty Domain takes the website away.
type EntityChange struct {
	DisplayName, Domain *string
}

// AliasOrigin says how an alias came to be.
type AliasOrigin string

// Alias origins.
const (
	AliasUser     AliasOrigin = "user"     // added through the merchant API
	AliasDecision AliasOrigin = "decision" // a confirmation or correction named it
	AliasUpgrade  AliasOrigin = "upgrade"  // made by migration 0030 from earlier data
	// AliasAssistant: the assistant read the spelling in a transaction (ADR-0122).
	AliasAssistant AliasOrigin = "assistant"
)

// Alias is one name that resolves to a merchant. Key is the name as matched
// (see [AliasKey]) and is unique across all merchants.
type Alias struct {
	ID        string
	Name      string
	Key       string
	Origin    AliasOrigin
	CreatedAt time.Time
}

// AliasKey returns the key a name is matched by: Unicode NFC, white space
// collapsed to single spaces and trimmed, lower case. "Café  Shop" written
// with a combining accent and "café shop" written with the precomposed letter
// give the same key. ok is false for a name that is not valid display text
// (empty, over 200 characters, control or invisible formatting characters).
// The same function backs the SQL function ledger_merchant_key that migration
// 0030 calls, so keys made by the upgrade and by the store are identical.
func AliasKey(name string) (string, bool) {
	if !utf8.ValidString(name) {
		return "", false
	}
	k := strings.Join(strings.Fields(norm.NFC.String(name)), " ")
	k = norm.NFC.String(strings.ToLower(k))
	if checkText(k, MaxName, false) != "" {
		return "", false
	}
	return k, true
}

// NormalizeDisplayName trims a name and collapses runs of white space; it
// keeps the case and composes the text (NFC), so equal-looking names are
// stored alike.
func NormalizeDisplayName(name string) string {
	if !utf8.ValidString(name) {
		return name
	}
	return strings.Join(strings.Fields(norm.NFC.String(name)), " ")
}

// CheckName reports a field error for a display or alias name, or nil.
func CheckName(field, name string) []commitments.FieldError {
	if msg := checkText(name, MaxName, false); msg != "" {
		return []commitments.FieldError{{Field: field, Message: field + " " + msg}}
	}
	return nil
}

// MergeResult counts what a merge moved to the remaining merchant. Kept counts
// the assignments of the merged merchant that were not moved because the
// remaining one already had its own for the same category slot or label (its
// own assignment stands; see [EntityStore.Merge]).
type MergeResult struct {
	Into        Entity
	Aliases     int
	Decisions   int
	Enrichments int
	Categories  int
	Labels      int
	Kept        int
	// Replaced counts the automatic (rule or model) assignments of the
	// remaining merchant dropped because the merged one had the person's own
	// for the same slot.
	Replaced int
}

// Errors of the merchant records.
var (
	// ErrAliasTaken means the alias key already resolves to another
	// merchant: merge the two instead, or remove the alias there first.
	ErrAliasTaken = errors.New("the alias already names another merchant")
	// ErrArchived means the merchant is archived (or merged): nothing new is
	// attached to it.
	ErrArchived = errors.New("the merchant is archived")
	// ErrMerged means the merchant was merged into another and cannot change.
	ErrMerged = errors.New("the merchant was merged into another merchant")
	// ErrInUse means a decision, an organisation assignment or a merchant
	// merged into this one still refers to the merchant, so it cannot be
	// deleted (archive or merge it instead).
	ErrInUse = errors.New("decisions, assignments or merged merchants refer to the merchant: archive or merge it instead")
	// ErrMergedAway means a merchant that was merged into another cannot be
	// deleted: its id keeps resolving to the merchant it was merged into. The
	// HTTP API reports it as merchant_in_use.
	ErrMergedAway = errors.New("the merchant was merged into another merchant and its id still resolves to it, so it cannot be deleted")
	// ErrSourceChanged means the merchant to be merged away is not at the
	// version a merge named for it. The error also wraps the
	// [resource.VersionConflictError] with its versions.
	ErrSourceChanged = errors.New("the merchant to merge was changed by another request")
	// ErrMergeSelf means a merge named the same merchant twice.
	ErrMergeSelf = errors.New("a merchant cannot be merged into itself")
	// ErrNoAlias means the merchant has no such alias.
	ErrNoAlias = errors.New("the merchant has no such alias")
)

// EntityFilter selects merchants for a list.
type EntityFilter struct {
	// Archived includes archived (and merged) merchants when true; the
	// default lists active ones only.
	Archived bool
	// After is the last ID of the previous page; Limit the page size.
	After string
	Limit int
}

// EntityStore is the persistence of merchant records. Every write is one
// transaction with its audit event.
type EntityStore interface {
	ListEntities(ctx context.Context, f EntityFilter) ([]Entity, error)
	GetEntity(ctx context.Context, id string) (Entity, error)
	// CreateEntity makes a merchant; the display name is its first alias and
	// aliases are further names (ErrAliasTaken when one names another).
	CreateEntity(ctx context.Context, actor audit.Actor, displayName string, aliases []string) (Entity, error)
	// RenameEntity changes the display name and adds it as an alias when no
	// merchant has it yet (ErrAliasTaken when another merchant has it).
	RenameEntity(ctx context.Context, actor audit.Actor, id string, expected int64, displayName string) (Entity, error)
	// UpdateEntity changes the display name (as RenameEntity does), the website
	// or both, in one step.
	UpdateEntity(ctx context.Context, actor audit.Actor, id string, expected int64, change EntityChange) (Entity, error)
	SetEntityArchived(ctx context.Context, actor audit.Actor, id string, expected int64, archived bool) (Entity, error)
	// DeleteEntity removes a merchant nothing refers to (ErrInUse otherwise).
	DeleteEntity(ctx context.Context, actor audit.Actor, id string, expected int64) error
	AddAlias(ctx context.Context, actor audit.Actor, id string, name string) (Entity, error)
	RemoveAlias(ctx context.Context, actor audit.Actor, id string, aliasID string) (Entity, error)
	// Merge moves everything of merchant from into merchant into atomically
	// and leaves from archived, pointing at into. expected is into's version;
	// expectedFrom is from's, or 0 when the caller names none
	// (ErrSourceChanged when from is at another one).
	Merge(ctx context.Context, actor audit.Actor, into string, expected int64, from string, expectedFrom int64) (MergeResult, error)
	// Usage returns what uses each merchant in ids, read in one transaction
	// with a fixed number of queries however many ids there are. An id of no
	// merchant gets a zero Usage.
	Usage(ctx context.Context, ids []string) (map[string]Usage, error)
	// TransactionIDs returns the bank transactions whose resolved merchant
	// (what the transaction's merchant read shows, see [Resolve]) is one of
	// ids, sorted. An id of no merchant selects nothing.
	TransactionIDs(ctx context.Context, ids []string) ([]banking.TransactionID, error)
	// Resolved returns the resolved merchant of each transaction in ids (what
	// [Store.Get] returns, without the records behind it), in a fixed number of
	// queries. A transaction with nothing to show is absent.
	Resolved(ctx context.Context, ids []banking.TransactionID) (map[banking.TransactionID]Merchant, error)
	// Named returns the merchants whose name or spelling contains text,
	// compared as [banking.SearchKey].
	Named(ctx context.Context, text string) ([]string, error)
}

// Usage is what refers to a merchant record (ADR-0105): its "used by".
// Decisions, Assignments and MergedMerchants are what keeps the merchant from
// being deleted (see [EntityStore.DeleteEntity]); Transactions is derived and
// never blocks anything.
type Usage struct {
	// Transactions counts the bank transactions whose resolved merchant is
	// this record: the person's decision about the transaction (its own, or
	// the one it inherits from the pending transaction it superseded), else a
	// reliable identified enrichment. Superseded pending rows count too, as
	// the transaction list shows them.
	Transactions int
	// Decisions counts the person's confirmations and corrections attached to
	// the merchant.
	Decisions int
	// Assignments counts its category assignment (an explicit "no category"
	// included) and its labels; a person's stored label removal is not one.
	Assignments int
	// MergedMerchants counts the merchants merged into this one.
	MergedMerchants int
}
