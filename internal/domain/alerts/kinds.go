package alerts

import (
	"slices"

	"github.com/aurimasniekis/go-ledger/internal/domain/money"
)

// The kinds added by ADR-0125, beside the three of ADR-0065.
const (
	KindDueSoon            Kind = "commitment_due_soon"
	KindBankRefreshFailing Kind = "bank_refresh_failing"
	KindBudgetNear         Kind = "budget_near"
	KindBudgetOver         Kind = "budget_over"
	KindUnusualPayment     Kind = "unusual_payment"
	KindRecurringFound     Kind = "recurring_found"
	KindContractEnding     Kind = "contract_ending"
	KindAssistantStopped   Kind = "assistant_stopped"
	KindLowBalance         Kind = "low_balance"
	KindChargedTwice       Kind = "charged_twice"
	KindJobFailing         Kind = "job_failing"
)

// The kinds about expected income (ADR-0126).
const (
	KindIncomeLate      Kind = "income_late"
	KindIncomeDifferent Kind = "income_different"
)

// The object types added by ADR-0125. A recurring cost whose merchant is not
// known is about its proposal.
const (
	ObjectBudget      ObjectType = "budget"
	ObjectMerchant    ObjectType = "merchant"
	ObjectTransaction ObjectType = "transaction"
	ObjectBankAccount ObjectType = "bank_account"
	ObjectProposal    ObjectType = "commitment_proposal"
	ObjectJob         ObjectType = "job"
	// ObjectIncome is an expected income; its alerts are one per day.
	ObjectIncome ObjectType = "expected_income"
)

// ObjectTypes lists what an alert can be about.
func ObjectTypes() []ObjectType {
	return []ObjectType{ObjectBankConnection, ObjectBankAccount, ObjectCommitment, ObjectOccurrence, ObjectProposal, ObjectBudget, ObjectMerchant, ObjectTransaction, ObjectJob, ObjectIncome}
}

// Group is the heading a kind is listed under.
type Group string

// Groups.
const (
	GroupMoney       Group = "money"
	GroupCommitments Group = "commitments"
	GroupBanks       Group = "banks_and_ledger"
)

// Unit is what the one value of a kind counts.
type Unit string

// Units. A kind without a value has no unit.
const (
	UnitNone    Unit = ""
	UnitDays    Unit = "days"
	UnitHours   Unit = "hours"
	UnitPercent Unit = "percent"
	UnitTimes   Unit = "times"
	UnitAmount  Unit = "amount"
)

// Info is what a person is told about a kind. The list is code: a new kind
// needs a detector, its sentences and a settings group.
type Info struct {
	Kind  Kind
	Group Group
	Title string
	// Raised says when the alert appears; {value} stands for the setting.
	Raised string
	// Cleared says when it goes away by itself.
	Cleared string
	Unit    Unit
	// Default is the value when nothing is set (not used for an amount).
	Default  int
	Min, Max int
	// On is whether the kind is on until someone decides.
	On bool
}

var infos = []Info{
	{Kind: KindBudgetNear, Group: GroupMoney, Title: "Budget nearly used", Raised: "When {value} of a budget is used.",
		Cleared: "Goes away with the new month, when the budget is raised, or when it goes over.", Unit: UnitPercent, Default: 80, Min: 1, Max: 99, On: true},
	{Kind: KindBudgetOver, Group: GroupMoney, Title: "Budget over", Raised: "When more than a budget is used.",
		Cleared: "Goes away with the new month or when the budget is raised.", On: true},
	{Kind: KindUnusualPayment, Group: GroupMoney, Title: "Unusually large payment", Raised: "When a payment is more than {value} what is usual at that shop, after 5 earlier ones.",
		Cleared: "Goes away after 30 days.", Unit: UnitTimes, Default: 3, Min: 2, Max: 100},
	{Kind: KindLowBalance, Group: GroupMoney, Title: "Low balance", Raised: "When an everyday account falls below {value}. Accounts in another currency are not checked.",
		Cleared: "Goes away when the balance is back above it.", Unit: UnitAmount},
	{Kind: KindChargedTwice, Group: GroupMoney, Title: "Charged twice", Raised: "When the same shop takes the same amount twice within {value}.",
		Cleared: "Goes away after 30 days or when the bank takes one back.", Unit: UnitDays, Default: 2, Min: 1, Max: 14},
	{Kind: KindIncomeLate, Group: GroupMoney, Title: "Salary is late", Raised: "When an expected income is more than {value} past its day and the bank, read since, shows it has not come.",
		Cleared: "Goes away when it arrives, when you skip or close the day, or when the income ends.", Unit: UnitDays, Default: 3, Min: 1, Max: 30, On: true},
	{Kind: KindIncomeDifferent, Group: GroupMoney, Title: "Income differs", Raised: "When an expected income arrives more than {value} above or below the expected amount.",
		Cleared: "Goes away when the amount or the link changes, or the next one is as expected.", Unit: UnitPercent, Default: 10, Min: 1, Max: 100, On: true},
	{Kind: KindUnmatchedOverdue, Group: GroupCommitments, Title: "Overdue, no payment found", Raised: "When a commitment is {value} overdue and no payment was found.",
		Cleared: "Goes away when a payment is recorded or matched.", Unit: UnitDays, Default: 3, Min: 1, Max: 90, On: true},
	{Kind: KindDueSoon, Group: GroupCommitments, Title: "Due soon", Raised: "When a commitment is due within {value} and not paid.",
		Cleared: "Goes away when it is paid or the due date passes.", Unit: UnitDays, Default: 3, Min: 1, Max: 60},
	{Kind: KindAmountChanged, Group: GroupCommitments, Title: "Price changed", Raised: "When a payment differs from what the commitment expects.",
		Cleared: "Goes away when the commitment is updated or a later payment is as expected.", On: true},
	{Kind: KindContractEnding, Group: GroupCommitments, Title: "Contract ends soon", Raised: "When a contract ends within {value}.",
		Cleared: "Goes away when it has ended or its end date changes.", Unit: UnitDays, Default: 60, Min: 1, Max: 365, On: true},
	{Kind: KindRecurringFound, Group: GroupCommitments, Title: "New recurring cost found", Raised: "When a series of payments looks like a commitment.",
		Cleared: "Goes away when you add it or dismiss the suggestion.", On: true},
	{Kind: KindConsentExpiring, Group: GroupBanks, Title: "Bank consent ends", Raised: "When a bank's consent ends within {value}, or has ended.",
		Cleared: "Goes away when the bank is reconnected.", Unit: UnitDays, Default: 14, Min: 1, Max: 365, On: true},
	{Kind: KindBankRefreshFailing, Group: GroupBanks, Title: "Bank refresh fails", Raised: "When a bank has given no new data for {value}.",
		Cleared: "Goes away with the next successful refresh.", Unit: UnitHours, Default: 48, Min: 1, Max: 720, On: true},
	{Kind: KindJobFailing, Group: GroupBanks, Title: "A job keeps failing", Raised: "When a job fails {value} in a row, for one bank or as a whole.",
		Cleared: "Goes away when it next succeeds.", Unit: UnitTimes, Default: 3, Min: 1, Max: 20, On: true},
	{Kind: KindAssistantStopped, Group: GroupBanks, Title: "The assistant stopped", Raised: "When Anthropic refuses the assistant's credential or its billing, or a limit is reached.",
		Cleared: "Goes away when a later run finishes, or when the assistant is switched off.", On: true},
}

// Infos lists the kinds in the order they are shown.
func Infos() []Info { return slices.Clone(infos) }

// Kinds lists every kind.
func Kinds() []Kind {
	out := make([]Kind, len(infos))
	for i, k := range infos {
		out[i] = k.Kind
	}
	return out
}

// Lookup returns what is said about a kind.
func Lookup(k Kind) (Info, bool) {
	for _, i := range infos {
		if i.Kind == k {
			return i, true
		}
	}
	return Info{}, false
}

// Setting is one kind's settings in force.
type Setting struct {
	Enabled bool
	// Pulse also sends a newly raised alert to Pulse.
	Pulse bool
	// Value is the one number of the kind.
	Value int
	// Amount is the threshold of a kind whose value is an amount.
	Amount money.Money
}

// Settings holds every kind's settings.
type Settings map[Kind]Setting

// Defaults are the settings when nothing is set.
func Defaults() Settings {
	out := Settings{}
	for _, i := range infos {
		out[i.Kind] = Setting{Enabled: i.On, Value: i.Default}
	}
	return out
}
