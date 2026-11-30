package banking

import (
	"context"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
)

// Read model of imported bank facts (ADR-0081). It answers list questions the
// provider-facing [FactStore] does not: transactions across accounts with
// filters, and balance snapshots in pages. Nothing here writes, and nothing
// here holds a user correction: the payment-match links are a read-only join
// so a client can tell a matched transaction from an unmatched one.

// TransactionMatchState is the match state of a transaction, derived from its
// payment matches (ADR-0035): confirmed when any match is confirmed,
// otherwise suggested when any is suggested, otherwise unmatched (a
// transaction with only rejected or reversed matches is unmatched).
type TransactionMatchState string

// Transaction match states.
const (
	MatchStateConfirmed TransactionMatchState = "confirmed"
	MatchStateSuggested TransactionMatchState = "suggested"
	MatchStateUnmatched TransactionMatchState = "unmatched"
)

// Valid reports whether s is a known match state.
func (s TransactionMatchState) Valid() bool {
	return s == MatchStateConfirmed || s == MatchStateSuggested || s == MatchStateUnmatched
}

// TransactionDirection is the money direction of a transaction: the sign of
// its source amount.
type TransactionDirection string

// Transaction directions.
const (
	DirectionIn  TransactionDirection = "in"
	DirectionOut TransactionDirection = "out"
)

// Valid reports whether d is a known direction.
func (d TransactionDirection) Valid() bool { return d == DirectionIn || d == DirectionOut }

// TransactionOrder is the order of a transaction list: by the date that
// places the transaction (booking, else value, else transaction date), then
// by ID.
type TransactionOrder string

// Transaction orders. NewestFirst is the default.
const (
	NewestFirst TransactionOrder = "newest"
	OldestFirst TransactionOrder = "oldest"
)

// TransactionListQuery selects transactions. Zero fields do not filter. After
// (AfterDate, AfterID) is the last item of the previous page in Order.
type TransactionListQuery struct {
	IDs        []TransactionID
	AccountIDs []AccountID
	// From and To bound the placing date, both inclusive.
	From, To         calendar.Date
	Statuses         []BookingStatus
	NoLongerReported *bool
	MatchStates      []TransactionMatchState
	// Direction keeps only incoming or outgoing transactions, by the sign of
	// the source amount; empty keeps both. A zero amount is incoming.
	Direction TransactionDirection
	Order     TransactionOrder
	AfterDate calendar.Date
	AfterID   TransactionID
	Limit     int
}

// TransactionMatchLink is a payment match that refers to a transaction: just
// enough to link to it. The decision itself is the payment match resource.
type TransactionMatchLink struct {
	MatchID      string
	OccurrenceID string
	State        string
	Amount       money.Money
}

// TransactionRecord is a stored transaction with its connection and its
// payment-match links.
type TransactionRecord struct {
	StoredTransaction
	ConnectionID ConnectionID
	MatchState   TransactionMatchState
	Matches      []TransactionMatchLink
}

// BalanceQuery selects the balance snapshots of one account, newest first
// unless Oldest. After is the ID of the last snapshot of the previous page.
type BalanceQuery struct {
	AccountID AccountID
	Types     []BalanceType
	// From and To bound obtained_at: From inclusive, To exclusive. Zero means
	// unbounded.
	From, To time.Time
	Oldest   bool
	After    string
	Limit    int
}

// Reader reads bank facts for lists. The bank facts store implements it.
type Reader interface {
	// ListTransactions returns up to q.Limit transactions in q.Order.
	ListTransactions(ctx context.Context, q TransactionListQuery) ([]TransactionRecord, error)
	// TransactionRecord returns one transaction; [ErrNotFound] when none.
	TransactionRecord(ctx context.Context, id TransactionID) (TransactionRecord, error)
	// ListBalanceSnapshots returns up to q.Limit snapshots of one account;
	// [ErrNotFound] when the account does not exist.
	ListBalanceSnapshots(ctx context.Context, q BalanceQuery) ([]StoredBalance, error)
}
