package alerts

import (
	"context"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
)

// The reads of the detectors beyond connections, commitments and months. A
// detector without its source checks nothing: it neither raises nor resolves.

// Refreshes tells when a connection last gave data.
type Refreshes interface {
	// LastSuccess is zero when it never did.
	LastSuccess(ctx context.Context, id banking.ConnectionID) (time.Time, error)
}

// BalancePoint is the counted balance of an account as one fetch gave it.
type BalancePoint struct {
	Date   calendar.Date
	Amount money.Money
}

// EverydayAccount is an account for day-to-day spending with its counted
// balances, oldest first.
type EverydayAccount struct {
	ID       string
	Balances []BalancePoint
}

// Balances reads the everyday accounts.
type Balances interface {
	Everyday(ctx context.Context) ([]EverydayAccount, error)
}

// Payment is a booked payment out of an account to a known merchant; Amount is
// positive. Own transfers are left out.
type Payment struct {
	TransactionID string
	MerchantID    string
	Date          calendar.Date
	Amount        money.Money
}

// Payments reads the payments placed on from or later.
type Payments interface {
	Since(ctx context.Context, from calendar.Date) ([]Payment, error)
}

// BudgetUse is how much of one budget a month has used.
type BudgetUse struct {
	ID    string
	Used  money.Money
	Limit money.Money
}

// Budgets reads the budgets of a month.
type Budgets interface {
	Use(ctx context.Context, month calendar.YearMonth, today calendar.Date) ([]BudgetUse, error)
}

// Proposal is a series that looks like a commitment and waits for the person.
type Proposal struct {
	ID         string
	MerchantID string // empty when unknown
	Amount     money.Money
}

// Proposals reads the open proposals.
type Proposals interface {
	Open(ctx context.Context) ([]Proposal, error)
}

// Contract is a commitment with a contract and an end date.
type Contract struct {
	CommitmentID string
	EndsOn       calendar.Date
}

// Contracts reads the contracts that have an end.
type Contracts interface {
	Ending(ctx context.Context) ([]Contract, error)
}

// AssistantStop says that the assistant's last run was stopped by its
// provider: a refused token or a reached limit.
type AssistantStop struct {
	Stopped bool
	// Reason is a code.
	Reason string
	// Since identifies the stretch of trouble: the last run that finished
	// before it, empty when none did.
	Since string
}

// Assistant reads how the assistant's last run ended.
type Assistant interface {
	Stop(ctx context.Context) (AssistantStop, error)
}

// FailingJob is a job whose last runs all failed.
type FailingJob struct {
	Job   string
	Title string
	// Subject is what the runs were about, such as a connection; empty for a
	// job as a whole.
	Subject string
	// Times is how many runs failed in a row.
	Times int
	// Since identifies the stretch: the last run that did not fail, empty when
	// none is kept.
	Since string
}

// IncomeDay is one day of an expected income as it stands.
type IncomeDay struct {
	IncomeID string
	// Scheduled names the day; Expected is the day it was to come.
	Scheduled calendar.Date
	Expected  calendar.Date
	Amount    money.Money
	// Now is what the income is expected with at present: for a part of a split
	// salary the present amount of the part.
	Now money.Money
	// Arrived is what counts of the linked payments, Missing what is still
	// expected (zero when the day is done).
	Arrived money.Money
	Missing money.Money
	// Done: nothing more is expected. Skipped: it does not come this time.
	Done    bool
	Skipped bool
	// Question: a booked transaction waits for the person's answer.
	Question bool
	// Checked is the day the income's account was last read; zero when never.
	Checked calendar.Date
	// Ended: the income's last day is past.
	Ended bool
}

// Incomes reads the days of expected income from from through today, by
// income and then by day, storing nothing.
type Incomes interface {
	Days(ctx context.Context, from, today calendar.Date) ([]IncomeDay, error)
}

// Jobs reads the jobs that failed at least times in a row.
type Jobs interface {
	Failing(ctx context.Context, times int) ([]FailingJob, error)
}
