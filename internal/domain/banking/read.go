package banking

import (
	"context"
	"slices"
	"strings"
	"time"

	"golang.org/x/text/unicode/norm"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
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

// TransactionOrder is the order of a transaction list. The date orders go by
// the date that places the transaction (booking, else value, else transaction
// date), then by ID. The amount orders go by currency, then by the signed
// source amount within it, then by ID: amounts of different currencies are
// never compared (ADR-0099).
type TransactionOrder string

// Transaction orders. NewestFirst is the default.
const (
	NewestFirst      TransactionOrder = "newest"
	OldestFirst      TransactionOrder = "oldest"
	AmountAscending  TransactionOrder = "amount_asc"
	AmountDescending TransactionOrder = "amount_desc"
)

// ByAmount reports whether o is one of the amount orders.
func (o TransactionOrder) ByAmount() bool { return o == AmountAscending || o == AmountDescending }

// TransferFilter selects transactions by the person's transfer mark (ADR-0088)
// or by what the own-transfer rule says of them.
type TransferFilter string

// Transfer filters.
const (
	TransferOwn      TransferFilter = "own_transfer"
	TransferNotOwn   TransferFilter = "not_own_transfer"
	TransferPossible TransferFilter = "possible"
	// TransferLeftOut: left out of money in, money out and spending as a
	// move between own accounts, by a mark or by the two proofs.
	TransferLeftOut TransferFilter = "left_out"
)

// Valid reports whether f is a known transfer filter.
func (f TransferFilter) Valid() bool {
	return f == TransferOwn || f == TransferNotOwn || f == TransferPossible || f == TransferLeftOut
}

// MaxSearchLength bounds the search text of a transaction list, in bytes.
const MaxSearchLength = 200

// SearchKey is the form bank text is compared in by the transaction search:
// composed (NFC), lower case, runs of white space as one space, trimmed. A
// search matches when the key of the search text is part of the key of the
// description or the counterparty.
func SearchKey(s string) string {
	s = strings.ToValidUTF8(s, "")
	return norm.NFC.String(strings.ToLower(strings.Join(strings.Fields(norm.NFC.String(s)), " ")))
}

// TransactionListQuery selects transactions. Zero fields do not filter. After
// (AfterDate, AfterID) is the last item of the previous page in Order.
type TransactionListQuery struct {
	IDs        []TransactionID
	AccountIDs []AccountID
	// From and To bound the placing date, both inclusive.
	From, To         calendar.Date
	Statuses         []BookingStatus
	NoLongerReported *bool
	// Countable keeps the transactions that count as a payment (booked, still
	// reported, not superseded; [StoredTransaction.Countable]) when true, the
	// others when false; nil keeps both (ADR-0105).
	Countable   *bool
	MatchStates []TransactionMatchState
	// Direction keeps only incoming or outgoing transactions, by the sign of
	// the source amount; empty keeps both. A zero amount is incoming.
	Direction TransactionDirection
	// Transfers keeps the transactions any of the filters selects: marked
	// own_transfer, marked not_own_transfer, or one side of a possible
	// transfer (the cash flow's pairing, ADR-0088).
	Transfers []TransferFilter
	// Search keeps the transactions whose description or counterparty
	// contains it, compared as [SearchKey]. It is bank text: never log it.
	Search string
	// SearchIDs are transactions the search finds by something else than their
	// own text (their merchant's name): they are kept too.
	SearchIDs []TransactionID
	// NotIDs leaves transactions out (those with a category, for the filter
	// "without one").
	NotIDs []TransactionID
	// Kinds keeps the transactions of these kinds, Origins those where the
	// title, branch, kind, category or a label comes from one of these origins,
	// and Readings those the assistant has read with one of these results
	// (ADR-0121); empty keeps all.
	Kinds, Origins []string
	Readings       []TransactionReading
	// Counted keeps what the cash flow counts when true: countable and not
	// marked own_transfer; the others when false.
	Counted *bool
	// SetApart keeps cash and payments read as own transfers when true, the
	// others when false: what a spending line by category or merchant leaves out
	// (ADR-0124).
	SetApart *bool
	// Currency keeps the amounts in this currency; empty keeps all.
	Currency string
	Order    TransactionOrder
	// AfterDate (date orders) or AfterAmount (amount orders), with AfterID,
	// is the last item of the previous page.
	AfterDate   calendar.Date
	AfterAmount money.Money
	AfterID     TransactionID
	Limit       int
}

// TransactionReading is where the assistant stands with a transaction
// (ADR-0122).
type TransactionReading string

// Readings. ReadingWaiting and ReadingOff both mean that no answer is stored:
// which of the two depends on whether the assistant is on.
const (
	ReadingWaiting TransactionReading = "waiting"
	ReadingRead    TransactionReading = "read"
	ReadingAsked   TransactionReading = "asked"
	ReadingUnsure  TransactionReading = "unsure"
	ReadingFailed  TransactionReading = "failed"
	ReadingOff     TransactionReading = "off"
)

// Valid reports whether r is a reading.
func (r TransactionReading) Valid() bool { return slices.Contains(TransactionReadings(), r) }

// TransactionReadings returns every reading.
func TransactionReadings() []TransactionReading {
	return []TransactionReading{ReadingWaiting, ReadingRead, ReadingAsked, ReadingUnsure, ReadingFailed, ReadingOff}
}

// TransactionMatchLink is a payment match that refers to a transaction: just
// enough to link to it. The decision itself is the payment match resource.
type TransactionMatchLink struct {
	MatchID      string
	OccurrenceID string
	State        string
	Amount       money.Money
	// CommitmentID, CommitmentName and DueDate describe the occurrence the
	// match links to, so a list can name it without another request.
	CommitmentID   string
	CommitmentName string
	DueDate        calendar.Date
}

// TransactionTransferMark is the person's transfer mark of a transaction
// (ADR-0088), read alongside the bank fact; it is never part of it.
type TransactionTransferMark struct {
	Mark        string
	DecidedKind audit.ActorKind
	DecidedUser string
	DecidedVia  audit.Via
	DecidedAt   time.Time
	Version     int64
}

// TransactionRecord is a stored transaction with its connection and its
// payment-match links.
type TransactionRecord struct {
	StoredTransaction
	ConnectionID ConnectionID
	MatchState   TransactionMatchState
	Matches      []TransactionMatchLink
	// TransferMark is nil when the person has not marked the transaction.
	TransferMark *TransactionTransferMark
	// PossibleOwnTransfer is true when the transaction still counts and may
	// be an own transfer: a suggestion only, never a mark.
	PossibleOwnTransfer bool
	// LeftOutBy says who left it out as an own transfer: "mark", "person" or
	// "assistant"; "" when it is not left out.
	LeftOutBy string
}

// TransactionCounts counts the transactions a [TransactionListQuery] selects,
// whatever its order, cursor and limit: all of them, the pending ones, the
// suggested and unmatched ones (match state), the ones marked own_transfer
// the ones that may be an own transfer and the ones left out as one.
type TransactionCounts struct {
	Total               int
	Pending             int
	Suggested           int
	Unmatched           int
	OwnTransfer         int
	PossibleOwnTransfer int
	LeftOut             int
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
	// CountTransactions counts what q selects; its order, cursor and limit
	// are ignored.
	CountTransactions(ctx context.Context, q TransactionListQuery) (TransactionCounts, error)
	// TransactionRecord returns one transaction; [ErrNotFound] when none.
	TransactionRecord(ctx context.Context, id TransactionID) (TransactionRecord, error)
	// TransactionsByID returns those of the named transactions that exist, in
	// no particular order.
	TransactionsByID(ctx context.Context, ids []TransactionID) ([]StoredTransaction, error)
	// ListBalanceSnapshots returns up to q.Limit snapshots of one account;
	// [ErrNotFound] when the account does not exist.
	ListBalanceSnapshots(ctx context.Context, q BalanceQuery) ([]StoredBalance, error)
}
