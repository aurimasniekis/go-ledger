package ledgerclient

import (
	"context"
	"iter"
	"net/url"
)

// IncomeSchedule says when an income is expected. Day is nil for the last working day.
type IncomeSchedule struct {
	Kind    string `json:"kind"`
	Every   int    `json:"every"`
	Day     *int   `json:"day,omitempty"`
	Weekend string `json:"weekend"`
}

// IncomeFields is what a person writes about an expected income. PayerKey takes the key of an offer.
type IncomeFields struct {
	Name          string         `json:"name"`
	Amount        Money          `json:"amount"`
	AmountKind    string         `json:"amount_kind"`
	AccountID     *string        `json:"account_id"`
	Schedule      IncomeSchedule `json:"schedule"`
	StartDate     string         `json:"start_date"`
	EndDate       *string        `json:"end_date"`
	PayerKey      *string        `json:"payer_key"`
	StartsStretch bool           `json:"starts_stretch"`
	Notes         *string        `json:"notes"`
}

// IncomeAccount names a bank account; nil without connections:read.
type IncomeAccount struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Institution string `json:"institution"`
}

// IncomeDayRef names one day of an income.
type IncomeDayRef struct {
	IncomeID  string `json:"income_id"`
	Scheduled string `json:"scheduled_date"`
	Expected  string `json:"expected_date"`
}

// ExpectedIncome is an income a person expects (ADR-0126).
type ExpectedIncome struct {
	ID string `json:"id"`
	IncomeFields
	Account   *IncomeAccount `json:"account"`
	PayerName *string        `json:"payer_name"`
	Next      *IncomeDayRef  `json:"next"`
	Version   int64          `json:"version"`
	CreatedAt string         `json:"created_at"`
	UpdatedAt string         `json:"updated_at"`
	// Split is set only on a part of a salary paid in parts.
	Split *IncomeSplitRef `json:"split,omitempty"`
}

// IncomeSplitRef is the place of an income in a salary paid in parts. Part is nil for one that is no part any more.
type IncomeSplitRef struct {
	ID    string `json:"id"`
	Part  *int   `json:"part"`
	Parts int    `json:"parts"`
}

// IncomeSplitShare is what a part is of the whole: Amount with share amount, Percent with share percent, neither with rest.
type IncomeSplitShare struct {
	Share   string  `json:"share"`
	Amount  *Money  `json:"amount"`
	Percent *string `json:"percent"`
}

// IncomeSplitPartInput is a part a person writes. IncomeID names it when a salary is changed.
type IncomeSplitPartInput struct {
	IncomeID *string `json:"income_id"`
	IncomeSplitShare
	Schedule IncomeSchedule `json:"schedule"`
}

// IncomeSplitTerms hold for every part; Amount is the whole salary.
type IncomeSplitTerms struct {
	Name          string  `json:"name"`
	Amount        Money   `json:"amount"`
	AmountKind    string  `json:"amount_kind"`
	AccountID     *string `json:"account_id"`
	StartDate     string  `json:"start_date"`
	EndDate       *string `json:"end_date"`
	PayerKey      *string `json:"payer_key"`
	StartsStretch bool    `json:"starts_stretch"`
	Notes         *string `json:"notes"`
}

// NewIncomeSplit is a salary paid in 2 to 4 parts; the last part, and only it, has share rest.
type NewIncomeSplit struct {
	IncomeSplitTerms
	Parts []IncomeSplitPartInput `json:"parts"`
}

// IncomeSplitPart is a part as it is: IncomeID is the expected income it is.
type IncomeSplitPart struct {
	IncomeID string         `json:"income_id"`
	Share    string         `json:"share"`
	Amount   Money          `json:"amount"`
	Percent  *string        `json:"percent"`
	Schedule IncomeSchedule `json:"schedule"`
	Next     *IncomeDayRef  `json:"next"`
}

// IncomeSplit is a salary paid in parts.
type IncomeSplit struct {
	ID string `json:"id"`
	IncomeSplitTerms
	Parts           []IncomeSplitPart `json:"parts"`
	FormerIncomeIDs []string          `json:"former_income_ids"`
	Account         *IncomeAccount    `json:"account"`
	PayerName       *string           `json:"payer_name"`
	Next            *IncomeDayRef     `json:"next"`
	Version         int64             `json:"version"`
	CreatedAt       string            `json:"created_at"`
	UpdatedAt       string            `json:"updated_at"`
}

// IncomeSplitCalculation asks what each part comes to.
type IncomeSplitCalculation struct {
	Amount Money              `json:"amount"`
	Parts  []IncomeSplitShare `json:"parts"`
}

// IncomeSplitAmounts are the amounts of the parts, in order.
type IncomeSplitAmounts struct {
	Amounts []Money `json:"amounts"`
}

// IncomeArrival is a payment that arrived for a day. TransactionID is nil when its bank data was deleted.
type IncomeArrival struct {
	TransactionID *string `json:"transaction_id"`
	State         string  `json:"state"`
	Origin        string  `json:"origin"`
	Amount        Money   `json:"amount"`
	Date          string  `json:"date"`
	Text          *string `json:"text"`
	Counts        bool    `json:"counts"`
}

// IncomeQuestion is a payment that may be the income of a day and waits for an answer.
type IncomeQuestion struct {
	TransactionID string  `json:"transaction_id"`
	Amount        Money   `json:"amount"`
	Date          string  `json:"date"`
	Text          *string `json:"text"`
	Pending       bool    `json:"pending"`
	KnownPayer    bool    `json:"known_payer"`
}

// IncomeDay is one day an income is expected on. Version is 0 while nothing is stored for it.
type IncomeDay struct {
	IncomeID   string         `json:"income_id"`
	Name       string         `json:"name"`
	Scheduled  string         `json:"scheduled_date"`
	Expected   string         `json:"expected_date"`
	Amount     Money          `json:"amount"`
	AmountKind string         `json:"amount_kind"`
	AccountID  *string        `json:"account_id"`
	Account    *IncomeAccount `json:"account"`
	State      string         `json:"state"`
	DaysLate   int            `json:"days_late"`
	Decision   *string        `json:"decision"`
	Arrived    Money          `json:"arrived"`
	Remaining  Money          `json:"remaining"`
	// Difference is Arrived less Amount, nil while nothing arrived; final only
	// when the day is arrived.
	Difference *Money           `json:"difference"`
	Arrivals   []IncomeArrival  `json:"arrivals"`
	Questions  []IncomeQuestion `json:"questions"`
	Version    int64            `json:"version"`
	Split      *IncomeSplitRef  `json:"split,omitempty"`
}

// IncomeDays are the days of a range.
type IncomeDays struct {
	AsOf  string      `json:"as_of"`
	From  string      `json:"from"`
	To    string      `json:"to"`
	Items []IncomeDay `json:"items"`
}

// IncomeOfferPayment is a payment an offer rests on.
type IncomeOfferPayment struct {
	TransactionID string `json:"transaction_id"`
	Date          string `json:"date"`
	Amount        Money  `json:"amount"`
}

// IncomeOffer is a regular payment that could be an expected income.
type IncomeOffer struct {
	Key       string               `json:"key"`
	PayerName string               `json:"payer_name"`
	Account   *IncomeAccount       `json:"account"`
	Payments  []IncomeOfferPayment `json:"payments"`
	NextDate  string               `json:"next_date"`
	// Draft is nil when SplitDraft is there: a salary paid in parts.
	Draft      *IncomeFields   `json:"draft"`
	SplitDraft *NewIncomeSplit `json:"split_draft,omitempty"`
}

// IncomeOffers are the open offers.
type IncomeOffers struct {
	Items []IncomeOffer `json:"items"`
}

// PaidFrom is the income a commitment or one occurrence is paid from (ADR-0127).
type PaidFrom struct {
	Scope      string  `json:"scope"`
	IncomeID   *string `json:"income_id"`
	IncomeName *string `json:"income_name"`
	Pick       *string `json:"pick"`
	Scheduled  *string `json:"scheduled_date"`
}

// EstimatePoint is an amount on a day; About is set when an about amount is part of it.
type EstimatePoint struct {
	Date   string `json:"date"`
	Amount Money  `json:"amount"`
	About  bool   `json:"about"`
}

// Estimate is what recorded income and commitments leave from today through Until (ADR-0127). It is not money that is safe to spend.
type Estimate struct {
	AsOf          string             `json:"as_of"`
	Until         string             `json:"until"`
	Notice        string             `json:"notice"`
	BalancesShown bool               `json:"balances_shown"`
	Currencies    []EstimateCurrency `json:"currencies"`
	Converted     *EstimateConverted `json:"converted"`
}

// EstimateCurrency is the estimate in one currency. Standing is nil without balances.
type EstimateCurrency struct {
	Currency     string               `json:"currency"`
	Standing     *EstimateStanding    `json:"standing"`
	Income       Money                `json:"income"`
	Payments     Money                `json:"payments"`
	AheadIn      *Money               `json:"booked_ahead_in"`
	AheadOut     *Money               `json:"booked_ahead_out"`
	About        bool                 `json:"about"`
	Days         []EstimateDay        `json:"days"`
	Stretches    []EstimateStretch    `json:"stretches"`
	Incomes      []EstimateIncome     `json:"incomes"`
	PlannedLater EstimatePlannedLater `json:"planned_later"`
	Accounts     []EstimateAccount    `json:"accounts"`
}

// EstimatePlannedLater are payments planned for after the estimate.
type EstimatePlannedLater struct {
	Total Money             `json:"total"`
	Items []EstimatePayment `json:"items"`
}

// EstimateStanding is what the accounts hold and what is left.
type EstimateStanding struct {
	Balance          Money          `json:"balance"`
	BalanceFrom      string         `json:"balance_from"`
	BalanceTo        string         `json:"balance_to"`
	BookedIn         Money          `json:"booked_in"`
	BookedOut        Money          `json:"booked_out"`
	RecordedPayments Money          `json:"recorded_payments"`
	PendingPayments  Money          `json:"pending_payments"`
	Start            Money          `json:"start"`
	End              *EstimatePoint `json:"end"`
	Lowest           *EstimatePoint `json:"lowest"`
	PaymentsFirst    *EstimatePoint `json:"payments_first"`
	Stale            bool           `json:"stale"`
}

// EstimateDay is a day on which money is expected to move.
type EstimateDay struct {
	Date     string `json:"date"`
	Income   Money  `json:"income"`
	Payments Money  `json:"payments"`
	AheadIn  *Money `json:"booked_ahead_in"`
	AheadOut *Money `json:"booked_ahead_out"`
	End      *Money `json:"end"`
	About    bool   `json:"about"`
}

// StretchStart is an income a stretch starts with.
type StretchStart struct {
	IncomeID     string `json:"income_id"`
	Name         string `json:"name"`
	Scheduled    string `json:"scheduled_date"`
	Date         string `json:"date"`
	NameWithDate bool   `json:"name_with_date"`
}

// Stretch is the time from one salary to the next.
type Stretch struct {
	From          string         `json:"from"`
	To            string         `json:"to"`
	StartsWith    []StretchStart `json:"starts_with"`
	Income        Money          `json:"income"`
	Payments      Money          `json:"payments"`
	AheadIn       *Money         `json:"booked_ahead_in"`
	AheadOut      *Money         `json:"booked_ahead_out"`
	AfterPayments *Money         `json:"after_payments"`
	InBank        *EstimatePoint `json:"in_bank"`
	Lowest        *EstimatePoint `json:"lowest"`
	About         bool           `json:"about"`
}

// EstimateStretch is a stretch with its payments.
type EstimateStretch struct {
	Stretch
	Items []EstimatePayment `json:"items"`
}

// EstimatePayment is a commitment payment in a stretch. PlacedBy says why it is there.
type EstimatePayment struct {
	OccurrenceID string    `json:"occurrence_id"`
	CommitmentID string    `json:"commitment_id"`
	Name         string    `json:"name"`
	State        string    `json:"state"`
	DueDate      string    `json:"due_date"`
	PlannedDate  *string   `json:"planned_date"`
	Date         string    `json:"date"`
	Amount       Money     `json:"amount"`
	PlannedFees  Money     `json:"planned_fees"`
	PlacedBy     string    `json:"placed_by"`
	PaidFrom     *PaidFrom `json:"paid_from"`
	SalaryDate   *string   `json:"salary_date"`
	PaymentWaits bool      `json:"payment_waits"`
}

// EstimateIncome is an expected day and how much of it counts.
type EstimateIncome struct {
	IncomeID   string         `json:"income_id"`
	Name       string         `json:"name"`
	Scheduled  string         `json:"scheduled_date"`
	Expected   string         `json:"expected_date"`
	Amount     Money          `json:"amount"`
	AmountKind string         `json:"amount_kind"`
	Arrived    Money          `json:"arrived"`
	InQuestion Money          `json:"in_question"`
	Counted    Money          `json:"counted"`
	CountsOn   *string        `json:"counts_on"`
	NotCounted *string        `json:"not_counted"`
	CheckedAt  *string        `json:"checked_at"`
	AccountID  *string        `json:"account_id"`
	Account    *IncomeAccount `json:"account"`
}

// EstimateAccount is a bank account behind a standing.
type EstimateAccount struct {
	ID               string  `json:"id"`
	Name             string  `json:"name"`
	Institution      string  `json:"institution"`
	Purpose          string  `json:"purpose"`
	Balance          *Money  `json:"balance"`
	BalanceDate      *string `json:"balance_date"`
	Counted          bool    `json:"counted"`
	NotCountedReason *string `json:"not_counted_reason"`
	State            string  `json:"state"`
	CheckedAt        *string `json:"checked_at"`
}

// EstimateIncluded is a currency in the converted figures.
type EstimateIncluded struct {
	Currency     string       `json:"currency"`
	Rate         *OutlookRate `json:"rate"`
	StartsAtZero bool         `json:"starts_at_zero"`
}

// EstimateExcluded is a currency left out of the converted figures.
type EstimateExcluded struct {
	Currency string `json:"currency"`
	Reason   string `json:"reason"`
}

// EstimateConverted is every currency in one.
type EstimateConverted struct {
	Currency string             `json:"currency"`
	Complete bool               `json:"complete"`
	End      *EstimatePoint     `json:"end"`
	Days     []*EstimatePoint   `json:"days"`
	Included []EstimateIncluded `json:"included"`
	Excluded []EstimateExcluded `json:"excluded"`
}

// OutlookPayment is an earlier payment of a commitment.
type OutlookPayment struct {
	Date    string         `json:"date"`
	Amount  Money          `json:"amount"`
	Account *IncomeAccount `json:"account"`
}

// OutlookItemPayment is a payment linked to an item, or suggested for it.
type OutlookItemPayment struct {
	State string `json:"state"`
	Kind  string `json:"kind"`
	ID    string `json:"id"`
	// Pending is true while the bank has not booked the payment.
	Pending bool `json:"pending"`
	OutlookPayment
	Text *string `json:"text"`
}

// OutlookItem is one occurrence behind the outlook totals.
type OutlookItem struct {
	OccurrenceID string               `json:"occurrence_id"`
	CommitmentID string               `json:"commitment_id"`
	Name         string               `json:"name"`
	Kind         string               `json:"kind"`
	DueDate      string               `json:"due_date"`
	State        string               `json:"state"`
	PlannedDate  *string              `json:"planned_date"`
	PlanMissed   bool                 `json:"plan_missed"`
	PlannedFees  Money                `json:"planned_fees"`
	Amount       Money                `json:"amount"`
	Paid         Money                `json:"paid"`
	Outstanding  Money                `json:"outstanding"`
	Payments     []OutlookItemPayment `json:"payments"`
	LastPayments []OutlookPayment     `json:"last_payments"`
	LastAccount  *IncomeAccount       `json:"last_account"`
}

// OutlookItemsTotal adds up the items of a currency and state.
type OutlookItemsTotal struct {
	Currency string `json:"currency"`
	State    string `json:"state"`
	Count    int    `json:"count"`
	Amount   Money  `json:"amount"`
}

// OutlookItems are the occurrences behind the outlook totals.
type OutlookItems struct {
	AsOf    string              `json:"as_of"`
	Through string              `json:"through"`
	Totals  []OutlookItemsTotal `json:"totals"`
	Items   []OutlookItem       `json:"items"`
}

// MonthStretch is a stretch within a month; Past ones have only the month to go by.
type MonthStretch struct {
	Past bool `json:"past"`
	Stretch
	OccurrenceIDs []string `json:"occurrence_ids"`
}

// MonthIncomeCurrency is a month's income in one currency.
type MonthIncomeCurrency struct {
	Currency string `json:"currency"`
	Expected Money  `json:"expected"`
	Arrived  Money  `json:"arrived"`
	// ToCome, Late and NotChecked are what is still missing, by its day's state.
	ToCome     Money          `json:"to_come"`
	Late       Money          `json:"late"`
	NotChecked Money          `json:"not_checked"`
	Stretches  []MonthStretch `json:"stretches"`
}

// MonthIncome is the expected income of a month.
type MonthIncome struct {
	Notice     string                `json:"notice"`
	Days       []IncomeDay           `json:"days"`
	Currencies []MonthIncomeCurrency `json:"currencies"`
}

// ArrivalConfirmed and ArrivalRejected answer whether a payment is an income.
const (
	ArrivalConfirmed = "confirmed"
	ArrivalRejected  = "rejected"
)

// ListExpectedIncomes returns one page of the expected incomes.
func (c *Client) ListExpectedIncomes(ctx context.Context, o ListOptions) (Page[ExpectedIncome], error) {
	q := url.Values{}
	o.apply(q)
	var p Page[ExpectedIncome]
	err := c.do(ctx, request{op: opListIncomes, query: q}, &p)
	return p, err
}

// AllExpectedIncomes walks every expected income (o.Cursor is ignored).
func (c *Client) AllExpectedIncomes(ctx context.Context, o ListOptions) iter.Seq2[ExpectedIncome, error] {
	return Walk(ctx, func(ctx context.Context, cur string) (Page[ExpectedIncome], error) {
		o.Cursor = cur
		return c.ListExpectedIncomes(ctx, o)
	})
}

// GetExpectedIncome returns one expected income.
func (c *Client) GetExpectedIncome(ctx context.Context, id string) (*ExpectedIncome, error) {
	return answer[ExpectedIncome](ctx, c, request{op: opGetIncome, pathID: id})
}

// CreateExpectedIncome records an expected income.
func (c *Client) CreateExpectedIncome(ctx context.Context, in IncomeFields) (*ExpectedIncome, error) {
	return answer[ExpectedIncome](ctx, c, request{op: opCreateIncome, body: in})
}

// UpdateExpectedIncome changes the income whose current version is version. A
// changed schedule must be sent whole.
func (c *Client) UpdateExpectedIncome(ctx context.Context, id string, version int64, patch MergePatch) (*ExpectedIncome, error) {
	return answer[ExpectedIncome](ctx, c, request{op: opUpdateIncome, pathID: id, version: version, body: patch})
}

// DeleteExpectedIncome deletes the income whose current version is version.
func (c *Client) DeleteExpectedIncome(ctx context.Context, id string, version int64) error {
	return c.do(ctx, request{op: opDeleteIncome, pathID: id, version: version}, nil)
}

// ListExpectedIncomeSplits returns one page of the salaries paid in parts.
func (c *Client) ListExpectedIncomeSplits(ctx context.Context, o ListOptions) (Page[IncomeSplit], error) {
	q := url.Values{}
	o.apply(q)
	var p Page[IncomeSplit]
	err := c.do(ctx, request{op: opListIncomeSplits, query: q}, &p)
	return p, err
}

// AllExpectedIncomeSplits walks every salary paid in parts (o.Cursor is ignored).
func (c *Client) AllExpectedIncomeSplits(ctx context.Context, o ListOptions) iter.Seq2[IncomeSplit, error] {
	return Walk(ctx, func(ctx context.Context, cur string) (Page[IncomeSplit], error) {
		o.Cursor = cur
		return c.ListExpectedIncomeSplits(ctx, o)
	})
}

// GetExpectedIncomeSplit returns one salary paid in parts.
func (c *Client) GetExpectedIncomeSplit(ctx context.Context, id string) (*IncomeSplit, error) {
	return answer[IncomeSplit](ctx, c, request{op: opGetIncomeSplit, pathID: id})
}

// CreateExpectedIncomeSplit records a salary paid in parts.
func (c *Client) CreateExpectedIncomeSplit(ctx context.Context, in NewIncomeSplit) (*IncomeSplit, error) {
	return answer[IncomeSplit](ctx, c, request{op: opCreateIncomeSplit, body: in})
}

// CalculateExpectedIncomeSplit returns what each part comes to and stores nothing.
func (c *Client) CalculateExpectedIncomeSplit(ctx context.Context, in IncomeSplitCalculation) (*IncomeSplitAmounts, error) {
	return answer[IncomeSplitAmounts](ctx, c, request{op: opCalculateIncomeSplit, body: in})
}

// UpdateExpectedIncomeSplit changes the salary whose current version is version.
// Changed parts must be sent whole, each with its income_id.
func (c *Client) UpdateExpectedIncomeSplit(ctx context.Context, id string, version int64, patch MergePatch) (*IncomeSplit, error) {
	return answer[IncomeSplit](ctx, c, request{op: opUpdateIncomeSplit, pathID: id, version: version, body: patch})
}

// DeleteExpectedIncomeSplit deletes the salary whose current version is version, with all its parts.
func (c *Client) DeleteExpectedIncomeSplit(ctx context.Context, id string, version int64) error {
	return c.do(ctx, request{op: opDeleteIncomeSplit, pathID: id, version: version}, nil)
}

// ListExpectedIncomeDays returns the days expected from from through to
// (YYYY-MM-DD; empty for this month and the next), of one income when incomeID
// is set.
func (c *Client) ListExpectedIncomeDays(ctx context.Context, from, to, incomeID string) (*IncomeDays, error) {
	q := url.Values{}
	setIf(q, "from", from)
	setIf(q, "to", to)
	setIf(q, "income_id", incomeID)
	return answer[IncomeDays](ctx, c, request{op: opListIncomeDays, query: q})
}

func dayRequest(op operation, ref IncomeDayRef, version int64, body any) request {
	return request{op: op, pathID: ref.IncomeID, version: version, body: body, params: map[string]string{"scheduled_date": ref.Scheduled}}
}

// SetExpectedIncomeDayDecision records what a person decided about a day.
// version is the day's, 0 while nothing is stored for it.
func (c *Client) SetExpectedIncomeDayDecision(ctx context.Context, day IncomeDayRef, version int64, decision string) (*IncomeDay, error) {
	return answer[IncomeDay](ctx, c, dayRequest(opSetIncomeDecision, day, version, map[string]string{"decision": decision}))
}

// ClearExpectedIncomeDayDecision opens the day again.
func (c *Client) ClearExpectedIncomeDayDecision(ctx context.Context, day IncomeDayRef, version int64) (*IncomeDay, error) {
	return answer[IncomeDay](ctx, c, dayRequest(opClearIncomeDecision, day, version, nil))
}

// SetExpectedIncomeArrival says that a transaction is the income of a day
// ([ArrivalConfirmed]) or is not ([ArrivalRejected]).
func (c *Client) SetExpectedIncomeArrival(ctx context.Context, day IncomeDayRef, version int64, transactionID, state string) (*IncomeDay, error) {
	r := dayRequest(opSetIncomeArrival, day, version, map[string]string{"state": state})
	r.params["transaction_id"] = transactionID
	return answer[IncomeDay](ctx, c, r)
}

// ClearExpectedIncomeArrival takes the answer about a transaction back.
func (c *Client) ClearExpectedIncomeArrival(ctx context.Context, day IncomeDayRef, version int64, transactionID string) (*IncomeDay, error) {
	r := dayRequest(opClearIncomeArrival, day, version, nil)
	r.params["transaction_id"] = transactionID
	return answer[IncomeDay](ctx, c, r)
}

// ListExpectedIncomeOffers returns the regular payments that could be an
// expected income. It also needs banking:read.
func (c *Client) ListExpectedIncomeOffers(ctx context.Context) (*IncomeOffers, error) {
	return answer[IncomeOffers](ctx, c, request{op: opListIncomeOffers})
}

// DismissExpectedIncomeOffer hides an offer.
func (c *Client) DismissExpectedIncomeOffer(ctx context.Context, key string) error {
	return c.do(ctx, request{op: opDismissIncomeOffer, params: map[string]string{"key": key}}, nil)
}

// RestoreExpectedIncomeOffer shows a dismissed offer again.
func (c *Client) RestoreExpectedIncomeOffer(ctx context.Context, key string) error {
	return c.do(ctx, request{op: opRestoreIncomeOffer, params: map[string]string{"key": key}}, nil)
}

// EstimateRequest says what to estimate. Until is a date (empty for the
// server's default) and Currency the one to convert to (empty for the reporting
// currency). The Try members answer as if a "Paid from" choice were saved, and
// save nothing: TryOccurrence with TryIncome and TryDay, or TryCommitment with
// TryIncome and TryPick; without a TryIncome the payment is placed by its date.
type EstimateRequest struct {
	Until, Currency                                          string
	TryOccurrence, TryCommitment, TryIncome, TryDay, TryPick string
}

// GetEstimate returns the estimate from salary to salary.
func (c *Client) GetEstimate(ctx context.Context, r EstimateRequest) (*Estimate, error) {
	q := url.Values{}
	setIf(q, "until", r.Until)
	setIf(q, "currency", r.Currency)
	setIf(q, "try_occurrence", r.TryOccurrence)
	setIf(q, "try_commitment", r.TryCommitment)
	setIf(q, "try_income", r.TryIncome)
	setIf(q, "try_day", r.TryDay)
	setIf(q, "try_pick", r.TryPick)
	return answer[Estimate](ctx, c, request{op: opGetEstimate, query: q})
}

// OutlookItemsFilter chooses the occurrences behind the outlook. State is
// overdue or upcoming; Bucket also needs organisation:read.
type OutlookItemsFilter struct{ Through, Currency, State, Bucket string }

// ListOutlookItems returns the occurrences behind the outlook totals.
func (c *Client) ListOutlookItems(ctx context.Context, f OutlookItemsFilter) (*OutlookItems, error) {
	q := url.Values{}
	setIf(q, "through", f.Through)
	setIf(q, "currency", f.Currency)
	setIf(q, "state", f.State)
	setIf(q, "bucket", f.Bucket)
	return answer[OutlookItems](ctx, c, request{op: opListOutlookItems, query: q})
}

// GetCommitmentPaidFrom returns the income a commitment is paid from (404 when
// none is chosen).
func (c *Client) GetCommitmentPaidFrom(ctx context.Context, commitmentID string) (*PaidFrom, error) {
	return answer[PaidFrom](ctx, c, request{op: opGetPaidFrom, pathID: commitmentID})
}

// SetCommitmentPaidFrom chooses the income a commitment is paid from every
// time; pick is on_or_before or after.
func (c *Client) SetCommitmentPaidFrom(ctx context.Context, commitmentID, incomeID, pick string) (*PaidFrom, error) {
	return answer[PaidFrom](ctx, c, request{op: opSetPaidFrom, pathID: commitmentID, body: map[string]string{"income_id": incomeID, "pick": pick}})
}

// ClearCommitmentPaidFrom takes the choice back.
func (c *Client) ClearCommitmentPaidFrom(ctx context.Context, commitmentID string) error {
	return c.do(ctx, request{op: opClearPaidFrom, pathID: commitmentID}, nil)
}

// SetOccurrencePaidFrom chooses the salary one occurrence is paid from; nil
// places it by its date.
func (c *Client) SetOccurrencePaidFrom(ctx context.Context, occurrenceID string, day *IncomeDayRef) (*PaidFrom, error) {
	body := map[string]*string{"income_id": nil, "scheduled_date": nil}
	if day != nil {
		body["income_id"], body["scheduled_date"] = &day.IncomeID, &day.Scheduled
	}
	return answer[PaidFrom](ctx, c, request{op: opSetPaidFromOnce, pathID: occurrenceID, body: body})
}

// ClearOccurrencePaidFrom takes the choice for one occurrence back.
func (c *Client) ClearOccurrencePaidFrom(ctx context.Context, occurrenceID string) error {
	return c.do(ctx, request{op: opClearPaidFromOnce, pathID: occurrenceID}, nil)
}
