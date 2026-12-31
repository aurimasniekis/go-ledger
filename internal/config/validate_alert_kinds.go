package config

import (
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
)

// validate checks alerts.kinds.*.
func (k AlertKinds) validate(pulseEnabled bool, bad func(key, msg string)) {
	base := func(kind string, pulse string) {
		switch pulse {
		case AlertPulseDefault, AlertPulseOff, "":
		case AlertPulseOn:
			if !pulseEnabled {
				bad("alerts.kinds."+kind+".pulse", "pulse needs events.pulse.enabled to be true")
			}
		default:
			bad("alerts.kinds."+kind+".pulse", "must be default, on or off")
		}
	}
	within := func(key string, v, low, high int) {
		if v < low || v > high {
			bad("alerts.kinds."+key, "is out of range")
		}
	}
	base("consent_expiring", k.ConsentExpiring.Pulse)
	within("consent_expiring.days", k.ConsentExpiring.Days, 0, 365)
	base("commitment_amount_changed", k.AmountChanged.Pulse)
	base("unmatched_overdue", k.UnmatchedOverdue.Pulse)
	within("unmatched_overdue.days", k.UnmatchedOverdue.Days, 1, 90)
	base("commitment_due_soon", k.DueSoon.Pulse)
	within("commitment_due_soon.days", k.DueSoon.Days, 1, 60)
	base("bank_refresh_failing", k.BankRefreshFailing.Pulse)
	within("bank_refresh_failing.hours", k.BankRefreshFailing.Hours, 1, 720)
	base("budget_near", k.BudgetNear.Pulse)
	within("budget_near.percent", k.BudgetNear.Percent, 1, 99)
	base("budget_over", k.BudgetOver.Pulse)
	base("unusual_payment", k.UnusualPayment.Pulse)
	within("unusual_payment.times", k.UnusualPayment.Times, 2, 100)
	base("recurring_found", k.RecurringFound.Pulse)
	base("contract_ending", k.ContractEnding.Pulse)
	within("contract_ending.days", k.ContractEnding.Days, 1, 365)
	base("assistant_stopped", k.AssistantStopped.Pulse)
	base("low_balance", k.LowBalance.Pulse)
	base("charged_twice", k.ChargedTwice.Pulse)
	within("charged_twice.days", k.ChargedTwice.Days, 1, 14)
	base("job_failing", k.JobFailing.Pulse)
	within("job_failing.times", k.JobFailing.Times, 1, 20)
	base("income_late", k.IncomeLate.Pulse)
	within("income_late.days", k.IncomeLate.Days, 1, 30)
	base("income_different", k.IncomeDifferent.Pulse)
	within("income_different.percent", k.IncomeDifferent.Percent, 1, 100)
	if _, err := money.ParseCurrency(k.LowBalance.Currency); err != nil {
		bad("alerts.kinds.low_balance.currency", "must be an ISO 4217 currency code")
	} else if m, err := money.Parse(k.LowBalance.Amount, k.LowBalance.Currency); err != nil || m.Sign() < 0 {
		bad("alerts.kinds.low_balance.amount", "must be a decimal amount of at least 0")
	}
}
