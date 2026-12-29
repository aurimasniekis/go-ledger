package proposals

import (
	"context"
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
)

// TargetType is the audit target type of proposals.
const TargetType = "commitment_proposal"

// Origin is who found a series.
type Origin string

// Origins.
const (
	OriginRule  Origin = "rule"
	OriginModel Origin = "model"
)

// State of a proposal.
type State string

// States.
const (
	StateOpen      State = "open"
	StateAccepted  State = "accepted"
	StateDismissed State = "dismissed"
)

// Proposal is a stored proposal.
type Proposal struct {
	ID          string
	SeriesKey   string
	Name        string
	MerchantID  string
	Amount      money.Money
	EveryMonths int
	Looks       Looks
	Origin      Origin
	State       State
	// CommitmentID is the commitment an accepted one became.
	CommitmentID string
	// TransactionIDs are the payments of the series, oldest first.
	TransactionIDs []banking.TransactionID
	Version        int64
	CreatedAt      time.Time
	UpdatedAt      time.Time
}

// Key is the stored series key of a series: its payee, currency and first
// payment, so that two series of one payee have keys of their own.
func Key(s Series) string {
	k := s.Key
	// The store bounds a key at 200 characters; the parts after the payee
	// take 31.
	if r := []rune(k); len(r) > 160 {
		k = string(r[:160])
	}
	return k + "|" + s.Amount.Currency().Code() + "|" + string(s.Payments[0].ID)
}

// payee is the part of a stored key before its currency and first payment.
func payee(seriesKey string) string {
	if i := strings.LastIndexByte(seriesKey, '|'); i >= 0 {
		seriesKey = seriesKey[:i]
	}
	return seriesKey
}

// Change is what bringing the stored proposals up to date writes.
type Change struct {
	Create []Proposal
	// Update holds open proposals whose amount or payments changed.
	Update []Proposal
}

// Reconcile compares the series found with the stored proposals. A series that
// shares a payment with a proposal, or has its payee, currency and an amount
// within 10 % of it, is that proposal: a dismissed or accepted one stays as it
// is, so it does not come back, and an open one takes the new payments.
func Reconcile(stored []Proposal, found []Series) Change {
	var out Change
	used := map[string]bool{}
	for _, s := range found {
		ids := make([]banking.TransactionID, len(s.Payments))
		for i, p := range s.Payments {
			ids[i] = p.ID
		}
		at := slices.IndexFunc(stored, func(p Proposal) bool {
			if used[p.ID] {
				return false
			}
			if slices.ContainsFunc(p.TransactionIDs, func(id banking.TransactionID) bool { return slices.Contains(ids, id) }) {
				return true
			}
			return payee(p.SeriesKey) == payee(Key(s)) && Same(p.Amount, s.Amount)
		})
		if at < 0 {
			out.Create = append(out.Create, Proposal{SeriesKey: Key(s), Name: s.Name, MerchantID: s.MerchantID, Amount: s.Amount,
				EveryMonths: s.EveryMonths, Looks: s.Looks, Origin: OriginRule, State: StateOpen, TransactionIDs: ids})
			continue
		}
		p := stored[at]
		used[p.ID] = true
		if p.State != StateOpen || p.Amount.Equal(s.Amount) && slices.Equal(p.TransactionIDs, ids) {
			continue
		}
		p.Amount, p.TransactionIDs = s.Amount, ids
		out.Update = append(out.Update, p)
	}
	return out
}

var (
	// ErrNotOpen: only an open proposal can be accepted or dismissed.
	ErrNotOpen = errors.New("the proposal was accepted or dismissed already")
	// ErrUnknownCommitment: the commitment named on accepting does not exist.
	ErrUnknownCommitment = errors.New("there is no such commitment")
)

// Store keeps proposals.
type Store interface {
	// List returns every proposal, newest first.
	List(ctx context.Context) ([]Proposal, error)
	Get(ctx context.Context, id string) (Proposal, error)
	// Apply writes a reconciliation. It is derived data: not audited.
	Apply(ctx context.Context, c Change) error
	// Dismiss and Accept decide an open proposal; [ErrNotOpen] otherwise. A
	// stale expected version is a *resource.VersionConflictError. Both are
	// audited. Accept records the commitment the person saved from it.
	Dismiss(ctx context.Context, actor audit.Actor, id string, expected int64) (Proposal, error)
	Accept(ctx context.Context, actor audit.Actor, id string, expected int64, commitmentID string) (Proposal, error)
}
