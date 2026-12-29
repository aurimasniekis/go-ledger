package ledgerclient

import (
	"context"
	"net/url"
	"strconv"
)

// Transfer marks (ADR-0088): the person's decision on whether a bank
// transaction moved money between their own accounts.
const (
	TransferMarkOwn    = "own_transfer"
	TransferMarkNotOwn = "not_own_transfer"
)

// DateSpan is a range of dates, both ends inclusive (YYYY-MM-DD).
type DateSpan struct {
	From string `json:"from"`
	To   string `json:"to"`
}

// CashFlowTransferDetection says whether own transfers are recognised
// without the person's mark: never, today.
type CashFlowTransferDetection struct {
	Automatic bool   `json:"automatic"`
	Note      string `json:"note"`
}

// CashFlowFlow is a number of transactions and the money they moved; both
// amounts are zero or more.
type CashFlowFlow struct {
	Count    int   `json:"count"`
	MoneyIn  Money `json:"money_in"`
	MoneyOut Money `json:"money_out"`
}

// CashFlowWeek is one Monday-start week of a span, cut at the span's ends
// (ADR-0094): the same counted transactions as the totals.
type CashFlowWeek struct {
	From     string `json:"from"`
	To       string `json:"to"`
	Count    int    `json:"count"`
	MoneyIn  Money  `json:"money_in"`
	MoneyOut Money  `json:"money_out"`
}

// CashFlowPairSide is one side of a possible own transfer.
type CashFlowPairSide struct {
	TransactionID string `json:"transaction_id"`
	AccountID     string `json:"account_id"`
	Date          string `json:"date"`
}

// CashFlowPair is a possible own transfer: a suggestion only.
type CashFlowPair struct {
	Amount Money            `json:"amount"`
	Out    CashFlowPairSide `json:"out"`
	In     CashFlowPairSide `json:"in"`
}

// CashFlowPossible are the period's transactions in a possible own-transfer
// pair; they still count until the person marks them.
type CashFlowPossible struct {
	Count    int            `json:"count"`
	MoneyIn  Money          `json:"money_in"`
	MoneyOut Money          `json:"money_out"`
	Pairs    []CashFlowPair `json:"pairs"`
}

// CashFlowExcluded counts the period's transactions that do not count, by
// reason.
type CashFlowExcluded struct {
	Pending          int `json:"pending"`
	Cancelled        int `json:"cancelled"`
	Other            int `json:"other"`
	Superseded       int `json:"superseded"`
	NoLongerReported int `json:"no_longer_reported"`
}

// CashFlowCoverage says how complete a currency's figures can be.
type CashFlowCoverage struct {
	Accounts                       int `json:"accounts"`
	StaleAccounts                  int `json:"stale_accounts"`
	AccountsWithoutCounterpartyIDs int `json:"accounts_without_counterparty_ids"`
	HistoryStartsAfterMonthStart   int `json:"history_starts_after_month_start"`
	HistoryStartsAfterCompareStart int `json:"history_starts_after_compare_start"`
}

// CashFlowOwnTransfers is what was left out as own transfers; ByAssistant is
// the part of it the assistant's kind of payment left out.
type CashFlowOwnTransfers struct {
	CashFlowFlow
	ByAssistant CashFlowFlow `json:"by_assistant"`
}

// CashFlowCurrency is the cash flow of one currency.
type CashFlowCurrency struct {
	Currency                 string               `json:"currency"`
	MoneyIn                  Money                `json:"money_in"`
	MoneyOut                 Money                `json:"money_out"`
	TransactionCount         int                  `json:"transaction_count"`
	PreviousMoneyIn          Money                `json:"previous_money_in"`
	PreviousMoneyOut         Money                `json:"previous_money_out"`
	PreviousTransactionCount int                  `json:"previous_transaction_count"`
	Weekly                   []CashFlowWeek       `json:"weekly"`
	PreviousWeekly           []CashFlowWeek       `json:"previous_weekly"`
	OwnTransfersExcluded     CashFlowOwnTransfers `json:"own_transfers_excluded"`
	PossibleOwnTransfers     CashFlowPossible     `json:"possible_own_transfers"`
	Excluded                 CashFlowExcluded     `json:"excluded"`
	Coverage                 CashFlowCoverage     `json:"coverage"`
}

// CashFlow is money in and money out of one month per currency (ADR-0088):
// never converted, never added across currencies, never money that is safe
// to spend (show Notice with it).
type CashFlow struct {
	Month             string                    `json:"month"`
	AsOf              string                    `json:"as_of"`
	PartialMonth      bool                      `json:"partial_month"`
	Period            DateSpan                  `json:"period"`
	CompareTo         DateSpan                  `json:"compare_to"`
	TransferDetection CashFlowTransferDetection `json:"transfer_detection"`
	Currencies        []CashFlowCurrency        `json:"currencies"`
	Notice            string                    `json:"notice"`
}

// TransferMark is the person's own-transfer mark of a bank transaction.
type TransferMark struct {
	TransactionID string     `json:"transaction_id"`
	Mark          string     `json:"mark"`
	By            MatchActor `json:"by"`
	DecidedAt     string     `json:"decided_at"`
	Version       int64      `json:"version"`
}

// TransferMarkInput is the body of SetTransactionTransferMark.
type TransferMarkInput struct {
	Mark string `json:"mark"`
}

// GetCashFlow returns money in and money out of month (YYYY-MM; "" for the
// current month in the reporting time zone).
func (c *Client) GetCashFlow(ctx context.Context, month string) (*CashFlow, error) {
	q := url.Values{}
	setIf(q, "month", month)
	var out CashFlow
	if err := c.do(ctx, request{op: opGetCashFlow, query: q}, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// GetTransactionTransferMark returns a transaction's mark (404 when none).
func (c *Client) GetTransactionTransferMark(ctx context.Context, transactionID string) (*TransferMark, error) {
	var m TransferMark
	if err := c.do(ctx, request{op: opGetTransferMark, pathID: transactionID}, &m); err != nil {
		return nil, err
	}
	return &m, nil
}

// SetTransactionTransferMark marks a booked transaction as an own transfer
// or as not one. version is 0 for a new mark and the current mark's version
// (If-Match) to replace one.
func (c *Client) SetTransactionTransferMark(ctx context.Context, transactionID, mark string, version int64) (*TransferMark, error) {
	var m TransferMark
	if err := c.do(ctx, request{op: opSetTransferMark, pathID: transactionID, version: version, body: TransferMarkInput{Mark: mark}}, &m); err != nil {
		return nil, err
	}
	return &m, nil
}

// RestoreTransactionTransferMark undoes the removal of a mark: it sets mark
// only while the transaction has none and removedVersion, the version the
// removal took away, names the last removal; otherwise it is a version
// conflict and nothing changes.
func (c *Client) RestoreTransactionTransferMark(ctx context.Context, transactionID, mark string, removedVersion int64) (*TransferMark, error) {
	var m TransferMark
	req := request{op: opSetTransferMark, pathID: transactionID, query: removedQuery(removedVersion), body: TransferMarkInput{Mark: mark}}
	if err := c.do(ctx, req, &m); err != nil {
		return nil, err
	}
	return &m, nil
}

// removedQuery names the removal a create undoes (removed_version).
func removedQuery(version int64) url.Values {
	return url.Values{"removed_version": {strconv.FormatInt(version, 10)}}
}

// ClearTransactionTransferMark removes the mark whose current version is
// version.
func (c *Client) ClearTransactionTransferMark(ctx context.Context, transactionID string, version int64) error {
	return c.do(ctx, request{op: opClearTransferMark, pathID: transactionID, version: version}, nil)
}
