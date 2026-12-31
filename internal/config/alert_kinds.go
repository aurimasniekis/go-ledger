package config

// The settings of each alert kind (ADR-0125), the keyed groups
// alert_kinds.<kind>. Every kind has its own type because the defaults differ.

// AlertKinds configures each alert kind.
type AlertKinds struct {
	ConsentExpiring    AlertConsentExpiring    `cfg:"consent_expiring"`
	AmountChanged      AlertAmountChanged      `cfg:"commitment_amount_changed"`
	UnmatchedOverdue   AlertUnmatchedOverdue   `cfg:"unmatched_overdue"`
	DueSoon            AlertDueSoon            `cfg:"commitment_due_soon"`
	BankRefreshFailing AlertBankRefreshFailing `cfg:"bank_refresh_failing"`
	BudgetNear         AlertBudgetNear         `cfg:"budget_near"`
	BudgetOver         AlertBudgetOver         `cfg:"budget_over"`
	UnusualPayment     AlertUnusualPayment     `cfg:"unusual_payment"`
	RecurringFound     AlertRecurringFound     `cfg:"recurring_found"`
	ContractEnding     AlertContractEnding     `cfg:"contract_ending"`
	AssistantStopped   AlertAssistantStopped   `cfg:"assistant_stopped"`
	LowBalance         AlertLowBalance         `cfg:"low_balance"`
	ChargedTwice       AlertChargedTwice       `cfg:"charged_twice"`
	JobFailing         AlertJobFailing         `cfg:"job_failing"`
	IncomeLate         AlertIncomeLate         `cfg:"income_late"`
	IncomeDifferent    AlertIncomeDifferent    `cfg:"income_different"`
}

// Values of an alert kind's pulse member.
const (
	AlertPulseDefault = "default"
	AlertPulseOn      = "on"
	AlertPulseOff     = "off"
)

// AlertConsentExpiring configures the consent_expiring alert.
type AlertConsentExpiring struct {
	Enabled bool   `cfg:"enabled" default:"true" desc:"Raise this alert. Switching it off resolves the open ones at the next check."`
	Pulse   string `cfg:"pulse" default:"default" desc:"Also send it to Pulse: on, off, or default (on when alerts.channels lists pulse). Needs events.pulse.enabled."`
	Days    int    `cfg:"days" default:"0" desc:"How many days before a consent ends (1 to 365); 0 uses alerts.consent_horizon_days."`
}

// AlertAmountChanged configures the commitment_amount_changed alert.
type AlertAmountChanged struct {
	Enabled bool   `cfg:"enabled" default:"true" desc:"Raise this alert. Switching it off resolves the open ones at the next check."`
	Pulse   string `cfg:"pulse" default:"default" desc:"Also send it to Pulse: on, off, or default (on when alerts.channels lists pulse). Needs events.pulse.enabled."`
}

// AlertUnmatchedOverdue configures the unmatched_overdue alert.
type AlertUnmatchedOverdue struct {
	Enabled bool   `cfg:"enabled" default:"true" desc:"Raise this alert. Switching it off resolves the open ones at the next check."`
	Pulse   string `cfg:"pulse" default:"default" desc:"Also send it to Pulse: on, off, or default (on when alerts.channels lists pulse). Needs events.pulse.enabled."`
	Days    int    `cfg:"days" default:"3" desc:"How many days overdue before it is raised (1 to 90)."`
}

// AlertDueSoon configures the commitment_due_soon alert.
type AlertDueSoon struct {
	Enabled bool   `cfg:"enabled" default:"false" desc:"Raise this alert. Switching it off resolves the open ones at the next check."`
	Pulse   string `cfg:"pulse" default:"default" desc:"Also send it to Pulse: on, off, or default (on when alerts.channels lists pulse). Needs events.pulse.enabled."`
	Days    int    `cfg:"days" default:"3" desc:"How many days before the due date (1 to 60)."`
}

// AlertBankRefreshFailing configures the bank_refresh_failing alert.
type AlertBankRefreshFailing struct {
	Enabled bool   `cfg:"enabled" default:"true" desc:"Raise this alert. Switching it off resolves the open ones at the next check."`
	Pulse   string `cfg:"pulse" default:"default" desc:"Also send it to Pulse: on, off, or default (on when alerts.channels lists pulse). Needs events.pulse.enabled."`
	Hours   int    `cfg:"hours" default:"48" desc:"How many hours without new data (1 to 720)."`
}

// AlertBudgetNear configures the budget_near alert.
type AlertBudgetNear struct {
	Enabled bool   `cfg:"enabled" default:"true" desc:"Raise this alert. Switching it off resolves the open ones at the next check."`
	Pulse   string `cfg:"pulse" default:"default" desc:"Also send it to Pulse: on, off, or default (on when alerts.channels lists pulse). Needs events.pulse.enabled."`
	Percent int    `cfg:"percent" default:"80" desc:"The share of a budget used, in percent (1 to 99)."`
}

// AlertBudgetOver configures the budget_over alert.
type AlertBudgetOver struct {
	Enabled bool   `cfg:"enabled" default:"true" desc:"Raise this alert. Switching it off resolves the open ones at the next check."`
	Pulse   string `cfg:"pulse" default:"default" desc:"Also send it to Pulse: on, off, or default (on when alerts.channels lists pulse). Needs events.pulse.enabled."`
}

// AlertUnusualPayment configures the unusual_payment alert.
type AlertUnusualPayment struct {
	Enabled bool   `cfg:"enabled" default:"false" desc:"Raise this alert. Switching it off resolves the open ones at the next check."`
	Pulse   string `cfg:"pulse" default:"default" desc:"Also send it to Pulse: on, off, or default (on when alerts.channels lists pulse). Needs events.pulse.enabled."`
	Times   int    `cfg:"times" default:"3" desc:"How many times the usual amount at a shop (2 to 100)."`
}

// AlertRecurringFound configures the recurring_found alert.
type AlertRecurringFound struct {
	Enabled bool   `cfg:"enabled" default:"true" desc:"Raise this alert. Switching it off resolves the open ones at the next check."`
	Pulse   string `cfg:"pulse" default:"default" desc:"Also send it to Pulse: on, off, or default (on when alerts.channels lists pulse). Needs events.pulse.enabled."`
}

// AlertContractEnding configures the contract_ending alert.
type AlertContractEnding struct {
	Enabled bool   `cfg:"enabled" default:"true" desc:"Raise this alert. Switching it off resolves the open ones at the next check."`
	Pulse   string `cfg:"pulse" default:"default" desc:"Also send it to Pulse: on, off, or default (on when alerts.channels lists pulse). Needs events.pulse.enabled."`
	Days    int    `cfg:"days" default:"60" desc:"How many days before a contract ends (1 to 365)."`
}

// AlertAssistantStopped configures the assistant_stopped alert.
type AlertAssistantStopped struct {
	Enabled bool   `cfg:"enabled" default:"true" desc:"Raise this alert. Switching it off resolves the open ones at the next check."`
	Pulse   string `cfg:"pulse" default:"default" desc:"Also send it to Pulse: on, off, or default (on when alerts.channels lists pulse). Needs events.pulse.enabled."`
}

// AlertLowBalance configures the low_balance alert.
type AlertLowBalance struct {
	Enabled  bool   `cfg:"enabled" default:"false" desc:"Raise this alert. Switching it off resolves the open ones at the next check."`
	Pulse    string `cfg:"pulse" default:"default" desc:"Also send it to Pulse: on, off, or default (on when alerts.channels lists pulse). Needs events.pulse.enabled."`
	Amount   string `cfg:"amount" default:"200" desc:"The balance below which an everyday account is reported, a decimal amount."`
	Currency string `cfg:"currency" default:"EUR" desc:"The currency of amount (ISO 4217); accounts in another currency are not checked."`
}

// AlertChargedTwice configures the charged_twice alert.
type AlertChargedTwice struct {
	Enabled bool   `cfg:"enabled" default:"false" desc:"Raise this alert. Switching it off resolves the open ones at the next check."`
	Pulse   string `cfg:"pulse" default:"default" desc:"Also send it to Pulse: on, off, or default (on when alerts.channels lists pulse). Needs events.pulse.enabled."`
	Days    int    `cfg:"days" default:"2" desc:"How many days apart the two payments may be (1 to 14)."`
}

// AlertJobFailing configures the job_failing alert.
type AlertJobFailing struct {
	Enabled bool   `cfg:"enabled" default:"true" desc:"Raise this alert. Switching it off resolves the open ones at the next check."`
	Pulse   string `cfg:"pulse" default:"default" desc:"Also send it to Pulse: on, off, or default (on when alerts.channels lists pulse). Needs events.pulse.enabled."`
	Times   int    `cfg:"times" default:"3" desc:"How many failed runs in a row (1 to 20)."`
}

// AlertIncomeLate configures the income_late alert.
type AlertIncomeLate struct {
	Enabled bool   `cfg:"enabled" default:"true" desc:"Raise this alert. Switching it off resolves the open ones at the next check."`
	Pulse   string `cfg:"pulse" default:"default" desc:"Also send it to Pulse: on, off, or default (on when alerts.channels lists pulse). Needs events.pulse.enabled."`
	Days    int    `cfg:"days" default:"3" desc:"How many days past its day before an expected income is reported (1 to 30)."`
}

// AlertIncomeDifferent configures the income_different alert.
type AlertIncomeDifferent struct {
	Enabled bool   `cfg:"enabled" default:"true" desc:"Raise this alert. Switching it off resolves the open ones at the next check."`
	Pulse   string `cfg:"pulse" default:"default" desc:"Also send it to Pulse: on, off, or default (on when alerts.channels lists pulse). Needs events.pulse.enabled."`
	Percent int    `cfg:"percent" default:"10" desc:"By how many percent, either way, an income must differ from the expected amount (1 to 100)."`
}
