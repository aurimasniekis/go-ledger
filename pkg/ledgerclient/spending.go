package ledgerclient

import (
	"context"
	"iter"
	"net/url"
)

// SpendingLook is how a category, label or merchant is named beside a figure.
type SpendingLook struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Color string `json:"color,omitempty"`
	Icon  string `json:"icon,omitempty"`
	// LogoURL is Ledger's own address of a merchant's stored logo.
	LogoURL string `json:"logo_url,omitempty"`
}

// SpendingAmounts are money out and money back, both positive, and how many
// transactions.
type SpendingAmounts struct {
	MoneyOut  Money  `json:"money_out"`
	MoneyBack Money  `json:"money_back"`
	Count     int    `json:"count"`
	Payments  int    `json:"payments"`
	Average   *Money `json:"average"`
}

// SpendingChange is how an amount stands against another: more, less or same.
type SpendingChange struct {
	Direction string `json:"direction"`
	Amount    Money  `json:"amount"`
}

// SpendingMonth is one month of a span or a line.
type SpendingMonth struct {
	Month string `json:"month"`
	SpendingAmounts
}

// SpendingLine is a category, label or merchant, or a line set apart (Kind).
type SpendingLine struct {
	Category *SpendingLook `json:"category,omitempty"`
	Label    *SpendingLook `json:"label,omitempty"`
	Merchant *SpendingLook `json:"merchant,omitempty"`
	Kind     string        `json:"kind,omitempty"`
	ParentID *string       `json:"parent_id"`
	SpendingAmounts
	Months []SpendingMonth `json:"months"`
	Usual  *Money          `json:"usual"`
	Change *SpendingChange `json:"change"`
}

// SpendingDay is one date's money out and the month's through it.
type SpendingDay struct {
	Date     string `json:"date"`
	MoneyOut Money  `json:"money_out"`
	Total    Money  `json:"total"`
}

// SpendingPrevious is the month before a single month.
type SpendingPrevious struct {
	Month     string         `json:"month"`
	MoneyOut  Money          `json:"money_out"`
	ToSameDay Money          `json:"to_same_day"`
	Change    SpendingChange `json:"change"`
	Days      []SpendingDay  `json:"days"`
}

// SpendingLeft is money left out as moves between own accounts.
type SpendingLeft struct {
	MoneyOut  Money `json:"money_out"`
	MoneyBack Money `json:"money_back"`
	Count     int   `json:"count"`
}

// SpendingOwnTransfers is what was left out as own transfers; ByAssistant is
// the part of it the assistant's kind of payment left out.
type SpendingOwnTransfers struct {
	SpendingLeft
	ByAssistant SpendingLeft `json:"by_assistant"`
}

// SpendingCurrency is the spending of one currency.
type SpendingCurrency struct {
	Currency string `json:"currency"`
	SpendingAmounts
	Months               []SpendingMonth `json:"months"`
	Lines                []SpendingLine  `json:"lines"`
	Uncategorised        SpendingLine    `json:"uncategorised"`
	SetApart             []SpendingLine  `json:"set_apart"`
	PossibleOwnTransfers int             `json:"possible_own_transfers"`
	// OwnTransfersLeftOut are in no line and not in the total.
	OwnTransfersLeftOut SpendingOwnTransfers `json:"own_transfers_left_out"`
	Days                []SpendingDay        `json:"days,omitempty"`
	Previous            *SpendingPrevious    `json:"previous,omitempty"`
}

// SpendingCoverage says how complete the figures can be.
type SpendingCoverage struct {
	HistoryFrom              *string `json:"history_from"`
	Accounts                 int     `json:"accounts"`
	StaleAccounts            int     `json:"stale_accounts"`
	AccountsWithShortHistory int     `json:"accounts_with_short_history"`
}

// Spending is what was spent over whole months, per currency (ADR-0124):
// never converted or added across currencies.
type Spending struct {
	From        string             `json:"from"`
	To          string             `json:"to"`
	Through     string             `json:"through"`
	GroupBy     string             `json:"group_by"`
	Overlapping bool               `json:"overlapping"`
	Currencies  []SpendingCurrency `json:"currencies"`
	Coverage    SpendingCoverage   `json:"coverage"`
	Notice      string             `json:"notice"`
}

// SpendingFilter selects spending; the zero value is the current month by
// category.
type SpendingFilter struct {
	From, To   string
	GroupBy    string
	AccountIDs []string
	Currency   string
	// CategoryID, LabelID and MerchantID keep one group only; "none" keeps
	// what has none.
	CategoryID, LabelID, MerchantID string
}

// GetSpending returns what was spent.
func (c *Client) GetSpending(ctx context.Context, f SpendingFilter) (*Spending, error) {
	q := url.Values{}
	setIf(q, "from", f.From)
	setIf(q, "to", f.To)
	setIf(q, "group_by", f.GroupBy)
	for _, id := range f.AccountIDs {
		q.Add("account_id", id)
	}
	setIf(q, "currency", f.Currency)
	setIf(q, "category_id", f.CategoryID)
	setIf(q, "label_id", f.LabelID)
	setIf(q, "merchant_id", f.MerchantID)
	var out Spending
	if err := c.do(ctx, request{op: opGetSpending, query: q}, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// BudgetAmount is what a budget is from a month on; nil ends it.
type BudgetAmount struct {
	FromMonth string `json:"from_month"`
	Amount    *Money `json:"amount"`
}

// BudgetStanding is how a month stands against its budget.
type BudgetStanding struct {
	Used       Money  `json:"used"`
	Left       Money  `json:"left"`
	State      string `json:"state"`
	DaysPassed int    `json:"days_passed"`
	Days       int    `json:"days"`
}

// Budget is a monthly limit for a category or a label; never money set aside
// or safe to spend.
type Budget struct {
	ID       string         `json:"id"`
	Category *SpendingLook  `json:"category"`
	Label    *SpendingLook  `json:"label"`
	Currency string         `json:"currency"`
	Amounts  []BudgetAmount `json:"amounts"`
	// Notify says whether the budget alerts speak of this budget.
	Notify      bool            `json:"notify"`
	Month       string          `json:"month"`
	Amount      *Money          `json:"amount"`
	Standing    *BudgetStanding `json:"standing"`
	AverageUsed *Money          `json:"average_used"`
	Version     int64           `json:"version"`
	CreatedAt   string          `json:"created_at"`
	UpdatedAt   string          `json:"updated_at"`
}

// BudgetTotal adds up the budgets of one currency that do not overlap.
type BudgetTotal struct {
	Currency string `json:"currency"`
	Amount   Money  `json:"amount"`
	Used     Money  `json:"used"`
	Left     Money  `json:"left"`
}

// BudgetPage is a page of budgets judged for one month.
type BudgetPage struct {
	Month      string        `json:"month"`
	Items      []Budget      `json:"items"`
	NextCursor *string       `json:"next_cursor"`
	Totals     []BudgetTotal `json:"totals"`
	Notice     string        `json:"notice"`
}

// NewBudget makes a budget; name exactly one of CategoryID and LabelID.
type NewBudget struct {
	CategoryID string `json:"category_id,omitempty"`
	LabelID    string `json:"label_id,omitempty"`
	FromMonth  string `json:"from_month,omitempty"`
	Amount     Money  `json:"amount"`
	// Notify nil means yes.
	Notify *bool `json:"notify,omitempty"`
}

// BudgetChange changes a budget from a month on; a nil Amount ends it.
type BudgetChange struct {
	FromMonth string `json:"from_month,omitempty"`
	Amount    *Money `json:"amount"`
	// Notify nil leaves the alerts switch as it is.
	Notify *bool `json:"notify,omitempty"`
}

// ListBudgets lists budgets judged for month (YYYY-MM; "" for the current one).
func (c *Client) ListBudgets(ctx context.Context, month string, o ListOptions) (*BudgetPage, error) {
	q := url.Values{}
	o.apply(q)
	setIf(q, "month", month)
	var out BudgetPage
	if err := c.do(ctx, request{op: opListBudgets, query: q}, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// GetBudget returns one budget.
func (c *Client) GetBudget(ctx context.Context, id string) (*Budget, error) {
	return c.budget(ctx, request{op: opGetBudget, pathID: id})
}

// CreateBudget makes a budget.
func (c *Client) CreateBudget(ctx context.Context, n NewBudget) (*Budget, error) {
	return c.budget(ctx, request{op: opCreateBudget, body: n})
}

// UpdateBudget changes the budget whose current version is version.
func (c *Client) UpdateBudget(ctx context.Context, id string, version int64, ch BudgetChange) (*Budget, error) {
	return c.budget(ctx, request{op: opUpdateBudget, pathID: id, version: version, body: ch})
}

// DeleteBudget removes a budget and its history.
func (c *Client) DeleteBudget(ctx context.Context, id string, version int64) error {
	return c.do(ctx, request{op: opDeleteBudget, pathID: id, version: version}, nil)
}

func (c *Client) budget(ctx context.Context, req request) (*Budget, error) {
	var out Budget
	if err := c.do(ctx, req, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// RecurringCost is one commitment's cost over twelve months.
type RecurringCost struct {
	CommitmentID string   `json:"commitment_id"`
	Name         string   `json:"name"`
	Kind         string   `json:"kind"`
	Amount       Money    `json:"amount"`
	Schedule     Schedule `json:"schedule"`
	EndDate      *string  `json:"end_date"`
	Year         Money    `json:"year"`
	NextDate     *string  `json:"next_date"`
}

// RecurringGroup is a group of commitments of one currency.
type RecurringGroup struct {
	Key          *string         `json:"key"`
	Group        *SpendingLook   `json:"group"`
	Year         Money           `json:"year"`
	AverageMonth Money           `json:"average_month"`
	Costs        []RecurringCost `json:"costs"`
	// SharePermille is the group's part of the year; nil when groups overlap.
	SharePermille *int `json:"share_permille"`
}

// RecurringMonth is what falls due in one month.
type RecurringMonth struct {
	Month                string   `json:"month"`
	Monthly              Money    `json:"monthly"`
	LessOften            Money    `json:"less_often"`
	LessOftenCommitments []string `json:"less_often_commitments"`
}

// RecurringCurrency is the recurring costs of one currency.
type RecurringCurrency struct {
	Currency     string           `json:"currency"`
	Year         Money            `json:"year"`
	AverageMonth Money            `json:"average_month"`
	Months       []RecurringMonth `json:"months"`
	Groups       []RecurringGroup `json:"groups"`
	// Upcoming is nil when nothing falls due any more.
	Upcoming *RecurringUpcoming `json:"upcoming"`
}

// RecurringUpcoming is the next payments to fall due, of all commitments
// together, and what those listed come to.
type RecurringUpcoming struct {
	Total Money `json:"total"`
	Items []struct {
		CommitmentID string `json:"commitment_id"`
		Name         string `json:"name"`
		Date         string `json:"date"`
		Amount       Money  `json:"amount"`
	} `json:"items"`
}

// RecurringCosts is what the commitments' schedules come to in twelve months.
type RecurringCosts struct {
	From        string              `json:"from"`
	To          string              `json:"to"`
	GroupBy     string              `json:"group_by"`
	Overlapping bool                `json:"overlapping"`
	Currencies  []RecurringCurrency `json:"currencies"`
	Notice      string              `json:"notice"`
}

// GetRecurringCosts returns the recurring costs grouped by kind (""),
// category, label or bucket.
func (c *Client) GetRecurringCosts(ctx context.Context, groupBy string) (*RecurringCosts, error) {
	q := url.Values{}
	setIf(q, "group_by", groupBy)
	var out RecurringCosts
	if err := c.do(ctx, request{op: opGetRecurringCosts, query: q}, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// ContractPayment is one payment of a contract's calendar.
type ContractPayment struct {
	OccurrenceID *string `json:"occurrence_id"`
	Month        string  `json:"month"`
	Date         string  `json:"date"`
	Amount       Money   `json:"amount"`
	Number       int     `json:"number"`
	Status       string  `json:"status"`
	Outstanding  Money   `json:"outstanding"`
}

// ContractFigures are what a contract comes to as of today.
type ContractFigures struct {
	Paid                Money             `json:"paid"`
	PaidPending         Money             `json:"paid_pending"`
	Left                Money             `json:"left"`
	CalculatedTotal     *Money            `json:"calculated_total"`
	Difference          *Money            `json:"difference"`
	ProgressPermille    int               `json:"progress_permille"`
	PaidCount           int               `json:"paid_count"`
	Count               int               `json:"count"`
	MonthsLeft          int               `json:"months_left"`
	DaysLeft            int               `json:"days_left"`
	Unrecorded          int               `json:"unrecorded"`
	MarkedWithoutAmount int               `json:"marked_without_amount"`
	OtherCurrency       int               `json:"other_currency"`
	Payments            []ContractPayment `json:"payments"`
	Next                *ContractPayment  `json:"next"`
}

// CommitmentContract is what a contract adds to a commitment.
type CommitmentContract struct {
	CommitmentID    string           `json:"commitment_id"`
	Kind            string           `json:"kind"`
	SignedOn        *string          `json:"signed_on"`
	PaidBeforeCount *int             `json:"paid_before_count"`
	Total           *Money           `json:"total"`
	Deposit         *Money           `json:"deposit"`
	Final           *Money           `json:"final"`
	PaidBefore      *Money           `json:"paid_before"`
	Version         int64            `json:"version"`
	CreatedAt       string           `json:"created_at"`
	UpdatedAt       string           `json:"updated_at"`
	Figures         *ContractFigures `json:"figures"`
}

// CommitmentContractInput replaces a whole contract; what is nil is not known.
type CommitmentContractInput struct {
	Kind            string  `json:"kind"`
	SignedOn        *string `json:"signed_on,omitempty"`
	PaidBeforeCount *int    `json:"paid_before_count,omitempty"`
	Total           *Money  `json:"total,omitempty"`
	Deposit         *Money  `json:"deposit,omitempty"`
	Final           *Money  `json:"final,omitempty"`
	PaidBefore      *Money  `json:"paid_before,omitempty"`
}

// GetCommitmentContract returns a commitment's contract (404 when none).
func (c *Client) GetCommitmentContract(ctx context.Context, commitmentID string) (*CommitmentContract, error) {
	return c.contract(ctx, request{op: opGetContract, pathID: commitmentID})
}

// SetCommitmentContract sets a commitment's contract. version is 0 for a new
// one and the current one's (If-Match) to replace it.
func (c *Client) SetCommitmentContract(ctx context.Context, commitmentID string, version int64, in CommitmentContractInput) (*CommitmentContract, error) {
	return c.contract(ctx, request{op: opSetContract, pathID: commitmentID, version: version, body: in})
}

// DeleteCommitmentContract removes the contract; the commitment stays.
func (c *Client) DeleteCommitmentContract(ctx context.Context, commitmentID string, version int64) error {
	return c.do(ctx, request{op: opDeleteContract, pathID: commitmentID, version: version}, nil)
}

func (c *Client) contract(ctx context.Context, req request) (*CommitmentContract, error) {
	var out CommitmentContract
	if err := c.do(ctx, req, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// ProposalPayment is one payment of a proposed series.
type ProposalPayment struct {
	TransactionID string `json:"transaction_id"`
	AccountID     string `json:"account_id"`
	Date          string `json:"date"`
	Amount        Money  `json:"amount"`
	Description   string `json:"description"`
}

// ProposalDraft is the commitment a proposal would be.
type ProposalDraft struct {
	Name      string   `json:"name"`
	Kind      string   `json:"kind"`
	Amount    Money    `json:"amount"`
	Schedule  Schedule `json:"schedule"`
	StartDate *string  `json:"start_date"`
}

// CommitmentProposal is a series of payments that looks like a commitment.
type CommitmentProposal struct {
	ID           string            `json:"id"`
	Name         string            `json:"name"`
	Merchant     *SpendingLook     `json:"merchant"`
	Amount       Money             `json:"amount"`
	EveryMonths  int               `json:"every_months"`
	LooksLike    string            `json:"looks_like"`
	Origin       string            `json:"origin"`
	State        string            `json:"state"`
	CommitmentID *string           `json:"commitment_id"`
	Payments     []ProposalPayment `json:"payments"`
	Draft        ProposalDraft     `json:"draft"`
	Version      int64             `json:"version"`
	CreatedAt    string            `json:"created_at"`
	UpdatedAt    string            `json:"updated_at"`
}

// AcceptProposal names the commitment a proposal became.
type AcceptProposal struct {
	CommitmentID string `json:"commitment_id"`
}

// CommitmentProposalFilter selects proposals; no State means the open ones.
type CommitmentProposalFilter struct {
	ListOptions
	State []string
}

// ListCommitmentProposals lists proposals, newest first.
func (c *Client) ListCommitmentProposals(ctx context.Context, f CommitmentProposalFilter) (Page[CommitmentProposal], error) {
	q := url.Values{}
	f.apply(q)
	for _, s := range f.State {
		q.Add("state", s)
	}
	var p Page[CommitmentProposal]
	err := c.do(ctx, request{op: opListProposals, query: q}, &p)
	return p, err
}

// AllCommitmentProposals walks every proposal matching f.
func (c *Client) AllCommitmentProposals(ctx context.Context, f CommitmentProposalFilter) iter.Seq2[CommitmentProposal, error] {
	return Walk(ctx, func(ctx context.Context, cur string) (Page[CommitmentProposal], error) {
		f.Cursor = cur
		return c.ListCommitmentProposals(ctx, f)
	})
}

// AcceptCommitmentProposal records that the proposal became the commitment.
func (c *Client) AcceptCommitmentProposal(ctx context.Context, id string, version int64, commitmentID string) (*CommitmentProposal, error) {
	return c.proposal(ctx, request{op: opAcceptProposal, pathID: id, version: version, body: AcceptProposal{CommitmentID: commitmentID}})
}

// DismissCommitmentProposal dismisses the proposal for good.
func (c *Client) DismissCommitmentProposal(ctx context.Context, id string, version int64) (*CommitmentProposal, error) {
	return c.proposal(ctx, request{op: opDismissProposal, pathID: id, version: version})
}

func (c *Client) proposal(ctx context.Context, req request) (*CommitmentProposal, error) {
	var out CommitmentProposal
	if err := c.do(ctx, req, &out); err != nil {
		return nil, err
	}
	return &out, nil
}
