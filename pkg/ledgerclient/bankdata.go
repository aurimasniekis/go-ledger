package ledgerclient

import (
	"context"
	"iter"
	"net/url"
)

// Imported bank data, read-only (ADR-0081): accounts with their latest
// balances and freshness, balance snapshots and transactions. These need
// connections:read; the bank's own text (Description, Counterparty) also needs
// banking:read and is nil without it (BankTextRedacted says so). Amounts are
// exact decimal strings with their currency and are never converted.

// BankAccountEntryInstitution is the bank an account is with.
type BankAccountEntryInstitution struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Country string `json:"country"`
}

// BankAccountEntry is an imported account with where it comes from, how
// current its data is (Freshness) and its latest balances. IdentifierHint is
// only the last four characters of the account number.
type BankAccountEntry struct {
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
	PurposeSetAt        *string                     `json:"purpose_set_at"`
	NoLongerReported    bool                        `json:"no_longer_reported"`
	TransactionsThrough *string                     `json:"transactions_through"`
	Freshness           BankFreshness               `json:"freshness"`
	Balances            []BankBalance               `json:"balances"`
	ConnectionID        string                      `json:"connection_id"`
	Provider            string                      `json:"provider"`
	ConnectionStatus    string                      `json:"connection_status"`
	Institution         BankAccountEntryInstitution `json:"institution"`
	FirstSeenAt         string                      `json:"first_seen_at"`
	LastSeenAt          string                      `json:"last_seen_at"`
	AsOf                string                      `json:"as_of"`
}

// BalanceSnapshot is one stored balance observation of an account.
// ObtainedAt is when Ledger fetched the figure; ReferenceDate the date the
// bank says it applies to.
type BalanceSnapshot struct {
	ID            string  `json:"id"`
	AccountID     string  `json:"account_id"`
	Type          string  `json:"type"`
	ProviderType  string  `json:"provider_type"`
	Amount        Money   `json:"amount"`
	ReferenceDate *string `json:"reference_date"`
	ObtainedAt    string  `json:"obtained_at"`
}

// BankTransactionProvenance says where a transaction came from.
type BankTransactionProvenance struct {
	Provider              string  `json:"provider"`
	ConnectionID          string  `json:"connection_id"`
	AccountID             string  `json:"account_id"`
	KeyKind               string  `json:"key_kind"`
	EntryReference        *string `json:"entry_reference"`
	ProviderTransactionID *string `json:"provider_transaction_id"`
	ImportedAt            string  `json:"imported_at"`
}

// BankTransactionFreshness is how current a transaction is: the account's
// freshness, the latest import that saw it and whether it is still reported.
type BankTransactionFreshness struct {
	State                string  `json:"state"`
	Stale                bool    `json:"stale"`
	AccountLastSuccessAt *string `json:"account_last_success_at"`
	LastSeenAt           string  `json:"last_seen_at"`
	Reported             bool    `json:"reported"`
	NoLongerReportedAt   *string `json:"no_longer_reported_at"`
}

// BankTransactionMatch is a payment match that refers to a transaction.
type BankTransactionMatch struct {
	ID           string `json:"id"`
	OccurrenceID string `json:"occurrence_id"`
	State        string `json:"state"`
	Amount       Money  `json:"amount"`
	// CommitmentID, CommitmentName and DueDate (YYYY-MM-DD) name the
	// occurrence the match links to.
	CommitmentID   string `json:"commitment_id"`
	CommitmentName string `json:"commitment_name"`
	DueDate        string `json:"due_date"`
}

// BankTransactionTransferMark is the person's own-transfer mark on a listed
// transaction: [TransferMark] without the transaction ID.
type BankTransactionTransferMark struct {
	Mark      string     `json:"mark"`
	Version   int64      `json:"version"`
	By        MatchActor `json:"by"`
	DecidedAt string     `json:"decided_at"`
}

// BankTransactionCategory names a transaction's effective category.
type BankTransactionCategory struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// BankTransactionLinks point at the transaction and what refers to it.
type BankTransactionLinks struct {
	Self           string `json:"self"`
	PaymentMatches string `json:"payment_matches"`
	Merchant       string `json:"merchant"`
}

// BankTransaction is a transaction as the provider reported it, apart from
// what the person decided about it. Amount is the source amount in the bank's
// currency, signed (negative is money out). MatchState is confirmed,
// suggested or unmatched, derived from Matches; MatchState and Matches are
// nil without commitments:read (MatchesRedacted says so). TransferMark is the
// person's mark (nil when unmarked) and PossibleOwnTransfer the cash flow's
// pairing suggestion; Category is nil without organisation:read
// (CategoryRedacted says so) or when none is assigned.
type BankTransaction struct {
	Source           string                    `json:"source"`
	ID               string                    `json:"id"`
	AccountID        string                    `json:"account_id"`
	ConnectionID     string                    `json:"connection_id"`
	BookingStatus    string                    `json:"booking_status"`
	ProviderStatus   string                    `json:"provider_status"`
	Amount           Money                     `json:"amount"`
	InstructedAmount *Money                    `json:"instructed_amount"`
	Date             string                    `json:"date"`
	BookingDate      *string                   `json:"booking_date"`
	ValueDate        *string                   `json:"value_date"`
	TransactionDate  *string                   `json:"transaction_date"`
	Description      *string                   `json:"description"`
	Counterparty     *string                   `json:"counterparty"`
	BankTextRedacted bool                      `json:"bank_text_redacted"`
	Countable        bool                      `json:"countable"`
	SupersededBy     *string                   `json:"superseded_by"`
	Provenance       BankTransactionProvenance `json:"provenance"`
	Freshness        BankTransactionFreshness  `json:"freshness"`
	MatchState       *string                   `json:"match_state"`
	Matches          []BankTransactionMatch    `json:"matches"`
	MatchesRedacted  bool                      `json:"matches_redacted"`
	// TransferMark, PossibleOwnTransfer, Category and CategoryRedacted: see
	// the type's comment.
	TransferMark        *BankTransactionTransferMark `json:"transfer_mark"`
	PossibleOwnTransfer bool                         `json:"possible_own_transfer"`
	// OwnTransferLeftOut is "mark", "person" or "assistant", nil when the
	// transaction is not left out as an own transfer.
	OwnTransferLeftOut  *string                      `json:"own_transfer_left_out"`
	Category            *BankTransactionCategory     `json:"category"`
	CategoryRedacted    bool                         `json:"category_redacted"`
	// Presentation is how the transaction is shown, apart from the bank's own
	// members.
	Presentation TransactionPresentation `json:"presentation"`
	Links        BankTransactionLinks    `json:"links"`
}

// BankTransactionCounts counts the transactions a [BankTransactionFilter]
// selects. Suggested and Unmatched are nil without commitments:read
// (MatchesRedacted says so).
type BankTransactionCounts struct {
	Total               int  `json:"total"`
	Pending             int  `json:"pending"`
	Suggested           *int `json:"suggested"`
	Unmatched           *int `json:"unmatched"`
	MatchesRedacted     bool `json:"matches_redacted"`
	OwnTransfer         int  `json:"own_transfer"`
	PossibleOwnTransfer int  `json:"possible_own_transfer"`
	OwnTransferLeftOut  int  `json:"own_transfer_left_out"`
}

func addBool(q url.Values, key string, v *bool) {
	if v == nil {
		return
	}
	if *v {
		q.Set(key, "true")
	} else {
		q.Set(key, "false")
	}
}

// BankAccountFilter filters ListBankAccounts; each list matches any of its
// values.
type BankAccountFilter struct {
	ListOptions
	ConnectionIDs []string
	Providers     []string
	Currencies    []string
	// Purposes keeps the accounts of any of these effective purposes
	// (day_to_day, savings, emergency_fund, credit_card, loan, investment, other).
	Purposes []string
	// NoLongerReported keeps the accounts the provider stopped returning (true)
	// or the others (false); nil keeps both.
	NoLongerReported *bool
}

// ListBankAccounts returns one page of imported accounts, in ID order.
func (c *Client) ListBankAccounts(ctx context.Context, f BankAccountFilter) (Page[BankAccountEntry], error) {
	var p Page[BankAccountEntry]
	q := url.Values{}
	f.apply(q)
	addAll(q, "connection_id", f.ConnectionIDs)
	addAll(q, "provider", f.Providers)
	addAll(q, "currency", f.Currencies)
	addAll(q, "purpose", f.Purposes)
	addBool(q, "no_longer_reported", f.NoLongerReported)
	err := c.do(ctx, request{op: opListBankAccounts, query: q}, &p)
	return p, err
}

// AllBankAccounts walks every account matching f (its Cursor is ignored).
func (c *Client) AllBankAccounts(ctx context.Context, f BankAccountFilter) iter.Seq2[BankAccountEntry, error] {
	return Walk(ctx, func(ctx context.Context, cur string) (Page[BankAccountEntry], error) {
		f.Cursor = cur
		return c.ListBankAccounts(ctx, f)
	})
}

// GetBankAccount returns one imported account.
func (c *Client) GetBankAccount(ctx context.Context, id string) (*BankAccountEntry, error) {
	var a BankAccountEntry
	if err := c.do(ctx, request{op: opGetBankAccount, pathID: id}, &a); err != nil {
		return nil, err
	}
	return &a, nil
}

// SetBankAccountPurpose records the person's word for what the account is for.
// The bank's own account-type code is never changed by it, and no total
// depends on the purpose. version is 0 for a first choice and the current
// choice's version (PurposeVersion, If-Match) to replace one; setting the
// purpose the account already has changes nothing.
func (c *Client) SetBankAccountPurpose(ctx context.Context, id, purpose string, version int64) (*BankAccountEntry, error) {
	var a BankAccountEntry
	body := struct {
		Purpose string `json:"purpose"`
	}{purpose}
	if err := c.do(ctx, request{op: opSetBankAccountPurpose, pathID: id, version: version, body: body}, &a); err != nil {
		return nil, err
	}
	return &a, nil
}

// RestoreBankAccountPurpose undoes the reset of an account's purpose: it
// chooses purpose only while the account has no choice and removedVersion, the
// version the reset took away, names the last removal; otherwise it is a
// version conflict and nothing changes.
func (c *Client) RestoreBankAccountPurpose(ctx context.Context, id, purpose string, removedVersion int64) (*BankAccountEntry, error) {
	var a BankAccountEntry
	body := struct {
		Purpose string `json:"purpose"`
	}{purpose}
	if err := c.do(ctx, request{op: opSetBankAccountPurpose, pathID: id, query: removedQuery(removedVersion), body: body}, &a); err != nil {
		return nil, err
	}
	return &a, nil
}

// ResetBankAccountPurpose falls back to the default purpose; version is the
// current choice's version (If-Match).
func (c *Client) ResetBankAccountPurpose(ctx context.Context, id string, version int64) (*BankAccountEntry, error) {
	var a BankAccountEntry
	if err := c.do(ctx, request{op: opResetBankAccountPurpose, pathID: id, version: version}, &a); err != nil {
		return nil, err
	}
	return &a, nil
}

// AccountPurposeDetail is an account's purpose with where it comes from.
type AccountPurposeDetail struct {
	AccountID           string  `json:"account_id"`
	Purpose             string  `json:"purpose"`
	PurposeSource       string  `json:"purpose_source"`
	DefaultPurpose      string  `json:"default_purpose"`
	ProviderAccountType *string `json:"provider_account_type"`
	// Version is the person's choice's version; nil without one.
	Version *int64 `json:"version"`
	// SetAt is when the person made the choice (UTC, RFC 3339); nil without one.
	SetAt *string `json:"set_at"`
}

// GetBankAccountPurpose returns an account's purpose.
func (c *Client) GetBankAccountPurpose(ctx context.Context, id string) (*AccountPurposeDetail, error) {
	var d AccountPurposeDetail
	if err := c.do(ctx, request{op: opGetBankAccountPurpose, pathID: id}, &d); err != nil {
		return nil, err
	}
	return &d, nil
}

// AccountPurposeSetting says whether accounts of a purpose count toward the
// outlook's balance (ADR-0093). Default is true until it is set. Owed purposes
// (credit_card, loan) never count.
type AccountPurposeSetting struct {
	Purpose             string  `json:"purpose"`
	CountsTowardBalance bool    `json:"counts_toward_balance"`
	Owed                bool    `json:"owed"`
	Default             bool    `json:"default"`
	SetAt               *string `json:"set_at"`
	// Version is the setting's version (If-Match to replace or reset it); nil while Default.
	Version *int64 `json:"version"`
}

// ListBankAccountPurposes returns every purpose with its counting setting.
func (c *Client) ListBankAccountPurposes(ctx context.Context) ([]AccountPurposeSetting, error) {
	var out struct {
		Items []AccountPurposeSetting `json:"items"`
	}
	if err := c.do(ctx, request{op: opListBankAccountPurposes}, &out); err != nil {
		return nil, err
	}
	return out.Items, nil
}

// SetBankAccountPurposeCounting sets whether accounts of a purpose count
// toward the balance (needs settings:write). version is 0 while the purpose has
// the default and the setting's version to replace one.
func (c *Client) SetBankAccountPurposeCounting(ctx context.Context, purpose string, counts bool, version int64) (*AccountPurposeSetting, error) {
	var s AccountPurposeSetting
	body := struct {
		Counts bool `json:"counts_toward_balance"`
	}{counts}
	if err := c.do(ctx, request{op: opSetBankAccountPurposeCounting, params: map[string]string{"purpose": purpose}, version: version, body: body}, &s); err != nil {
		return nil, err
	}
	return &s, nil
}

// ResetBankAccountPurposeCounting returns a purpose's counting setting to its
// default; version is the setting's current version.
func (c *Client) ResetBankAccountPurposeCounting(ctx context.Context, purpose string, version int64) (*AccountPurposeSetting, error) {
	var s AccountPurposeSetting
	if err := c.do(ctx, request{op: opResetBankAccountPurposeCounting, params: map[string]string{"purpose": purpose}, version: version}, &s); err != nil {
		return nil, err
	}
	return &s, nil
}

// BalanceSnapshotFilter filters ListBankAccountBalances.
type BalanceSnapshotFilter struct {
	ListOptions
	// Oldest lists the oldest snapshot first; the default is newest first. A
	// cursor is valid only with the same order and filters.
	Oldest bool
	// Types keeps the snapshots of any of these balance types (booked,
	// available, expected, other).
	Types []string
	// ObtainedFrom (inclusive) and ObtainedBefore (exclusive) bound when Ledger
	// fetched the figure, as RFC 3339 times.
	ObtainedFrom, ObtainedBefore string
}

// ListBankAccountBalances returns one page of an account's balance snapshots.
func (c *Client) ListBankAccountBalances(ctx context.Context, accountID string, f BalanceSnapshotFilter) (Page[BalanceSnapshot], error) {
	var p Page[BalanceSnapshot]
	q := url.Values{}
	f.apply(q)
	if f.Oldest {
		q.Set("order", "oldest")
	}
	addAll(q, "type", f.Types)
	setIf(q, "obtained_at[gte]", f.ObtainedFrom)
	setIf(q, "obtained_at[lt]", f.ObtainedBefore)
	err := c.do(ctx, request{op: opListBankAccountBalances, pathID: accountID, query: q}, &p)
	return p, err
}

// AllBankAccountBalances walks every snapshot matching f (its Cursor is ignored).
func (c *Client) AllBankAccountBalances(ctx context.Context, accountID string, f BalanceSnapshotFilter) iter.Seq2[BalanceSnapshot, error] {
	return Walk(ctx, func(ctx context.Context, cur string) (Page[BalanceSnapshot], error) {
		f.Cursor = cur
		return c.ListBankAccountBalances(ctx, accountID, f)
	})
}

// BankTransactionFilter filters ListBankTransactions; each list matches any of
// its values.
type BankTransactionFilter struct {
	ListOptions
	// Oldest lists the oldest transaction first; the default is newest first.
	Oldest bool
	// Order, when set, is the order by name and wins over Oldest: newest,
	// oldest, amount_asc or amount_desc. The amount orders sort by currency,
	// then by the signed amount within it; amounts of different currencies
	// are never compared.
	Order      string
	AccountIDs []string
	// From and To bound the date that places a transaction (booking date, else
	// value date, else transaction date), both inclusive, as YYYY-MM-DD.
	From, To string
	// Statuses keeps booked, pending, cancelled or other transactions.
	Statuses []string
	// Reported keeps the transactions the provider still reports (true) or
	// stopped returning (false); nil keeps both.
	Reported *bool
	// Direction keeps incoming ("in") or outgoing ("out") transactions, by the
	// sign of the source amount; empty keeps both.
	Direction string
	// MatchStates keeps confirmed, suggested or unmatched transactions.
	MatchStates []string
	// Transfers keeps own_transfer or not_own_transfer (the person's mark) or
	// possible (one side of a possible transfer) transactions.
	Transfers []string
	// CategoryIDs keeps transactions whose effective category is one of them
	// or a child of one; "none" keeps those without (needs organisation:read).
	CategoryIDs []string
	// LabelIDs keeps transactions carrying any of these labels (needs
	// organisation:read).
	LabelIDs []string
	// Kinds keeps transactions of these kinds, such as fee or refund.
	Kinds []string
	// Readings keeps transactions by where the assistant stands with them:
	// waiting, read, asked, unsure, failed or off.
	Readings []string
	// Origins keeps transactions with a value from user, rule or model (needs
	// organisation:read).
	Origins []string
	// Counted keeps what the cash flow counts (true) or the others (false).
	Counted *bool
	// SetApart keeps cash and payments read as own transfers (true) or the others (false).
	SetApart *bool
	// Currency keeps the amounts in this currency.
	Currency string
	// Countable keeps the transactions that count as a payment (booked, still reported and not superseded) when true, the others when false; nil keeps both (ADR-0105).
	Countable *bool
	// MerchantIDs keeps transactions whose resolved merchant is one of these
	// merchant records (needs merchants:read). Newest first, it is a
	// merchant's recent transactions.
	MerchantIDs []string
	// Search keeps transactions whose description, counterparty, shown title
	// or branch, or merchant (needs merchants:read) contains it, ignoring case
	// (needs banking:read). It is bank text: do not log it.
	Search string
}

// filters adds f's filters (not its paging or order) to q.
func (f BankTransactionFilter) filters(q url.Values) {
	addAll(q, "account_id", f.AccountIDs)
	setIf(q, "date[gte]", f.From)
	setIf(q, "date[lte]", f.To)
	addAll(q, "status", f.Statuses)
	addBool(q, "reported", f.Reported)
	addBool(q, "countable", f.Countable)
	setIf(q, "direction", f.Direction)
	addAll(q, "match_state", f.MatchStates)
	addAll(q, "transfer", f.Transfers)
	addAll(q, "category_id", f.CategoryIDs)
	addAll(q, "label_id", f.LabelIDs)
	addAll(q, "kind", f.Kinds)
	addAll(q, "reading", f.Readings)
	addAll(q, "origin", f.Origins)
	addBool(q, "counted", f.Counted)
	addBool(q, "set_apart", f.SetApart)
	setIf(q, "currency", f.Currency)
	addAll(q, "merchant_id", f.MerchantIDs)
	setIf(q, "q", f.Search)
}

// ListBankTransactions returns one page of imported transactions, newest first
// unless f.Oldest.
func (c *Client) ListBankTransactions(ctx context.Context, f BankTransactionFilter) (Page[BankTransaction], error) {
	var p Page[BankTransaction]
	q := url.Values{}
	f.apply(q)
	switch {
	case f.Order != "":
		q.Set("order", f.Order)
	case f.Oldest:
		q.Set("order", "oldest")
	}
	f.filters(q)
	err := c.do(ctx, request{op: opListTransactions, query: q}, &p)
	return p, err
}

// CountBankTransactions counts the transactions f selects; its paging and
// order are not sent.
func (c *Client) CountBankTransactions(ctx context.Context, f BankTransactionFilter) (*BankTransactionCounts, error) {
	q := url.Values{}
	f.filters(q)
	var out BankTransactionCounts
	if err := c.do(ctx, request{op: opCountTransactions, query: q}, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// AllBankTransactions walks every transaction matching f (its Cursor is ignored).
func (c *Client) AllBankTransactions(ctx context.Context, f BankTransactionFilter) iter.Seq2[BankTransaction, error] {
	return Walk(ctx, func(ctx context.Context, cur string) (Page[BankTransaction], error) {
		f.Cursor = cur
		return c.ListBankTransactions(ctx, f)
	})
}

// GetBankTransaction returns one imported transaction.
func (c *Client) GetBankTransaction(ctx context.Context, id string) (*BankTransaction, error) {
	var t BankTransaction
	if err := c.do(ctx, request{op: opGetTransaction, pathID: id}, &t); err != nil {
		return nil, err
	}
	return &t, nil
}
