package alerts

// The conditions of the kinds of ADR-0125, and their detectors. A message is
// Ledger's own wording of exact facts; it names no shop.

import (
	"context"
	"fmt"
	"slices"
	"strconv"
	"strings"

	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
)

// recentDays is how long a payment is looked at for the kinds about payments.
const recentDays = 30

// earlierPayments is how many earlier payments at a shop make one usual.
const earlierPayments = 5

func moneyFacts(prefix string, m money.Money, facts map[string]string) {
	facts[prefix+"amount"], facts[prefix+"currency"] = m.Amount().String(), m.Currency().String()
}

func plural(n int, one string) string {
	if n == 1 {
		return "1 " + one
	}
	return strconv.Itoa(n) + " " + one + "s"
}

// DueSoon is the condition for an unpaid occurrence due within days, today
// included.
func DueSoon(occurrenceID string, due, today calendar.Date, outstanding money.Money, days int) (Condition, bool) {
	if !outstanding.IsValid() || outstanding.Sign() <= 0 || due.IsZero() || due.Before(today) || today.DaysUntil(due) > days {
		return Condition{}, false
	}
	facts := map[string]string{"due_date": due.String()}
	moneyFacts("", outstanding, facts)
	return Condition{Kind: KindDueSoon, ObjectType: ObjectOccurrence, ObjectID: occurrenceID, Key: "commitment_due_soon:" + occurrenceID + ":" + due.String(),
		Facts: facts, Message: fmt.Sprintf("Due on %s: %s is not paid yet.", due, outstanding)}, true
}

func (d *Detector) refreshFailing(ctx context.Context, _ calendar.Date, set Settings, f found) error {
	conns, err := d.Connections.Connections(ctx)
	if err != nil {
		return err
	}
	hours := set[KindBankRefreshFailing].Value
	for _, c := range conns {
		switch c.Status {
		case banking.ConnectionActive, banking.ConnectionReconnectRequired, banking.ConnectionFailed:
		default:
			continue
		}
		last, err := d.Refreshes.LastSuccess(ctx, c.ID)
		if err != nil {
			return err
		}
		// A bank that never gave data counts from when it was connected.
		since := last
		if since.IsZero() {
			since = c.ConsentGrantedAt
		}
		if since.IsZero() || d.now().Sub(since).Hours() < float64(hours) {
			continue
		}
		date, err := d.Zone.DateOf(since)
		if err != nil {
			return err
		}
		msg := fmt.Sprintf("No new data from this bank since %s.", date)
		if last.IsZero() {
			msg = fmt.Sprintf("No data from this bank since it was connected on %s.", date)
		}
		id := string(c.ID)
		f.add(KindBankRefreshFailing, Condition{Kind: KindBankRefreshFailing, ObjectType: ObjectBankConnection, ObjectID: id,
			Key: "bank_refresh_failing:" + id + ":" + strconv.FormatInt(since.Unix(), 10), Facts: map[string]string{"since": date.String()}, Message: msg}, true)
	}
	return nil
}

// LowBalance is the condition for an account whose latest counted balance in
// the threshold's currency is below it. The key names the day it fell, so a
// balance that recovers and falls again is new.
func LowBalance(a EverydayAccount, threshold money.Money) (Condition, bool) {
	if !threshold.IsValid() {
		return Condition{}, false
	}
	var fell calendar.Date
	var latest money.Money
	for _, p := range a.Balances {
		if p.Amount.Currency() != threshold.Currency() {
			continue
		}
		latest = p.Amount
		if p.Amount.Amount().Cmp(threshold.Amount()) >= 0 {
			fell = calendar.Date{}
		} else if fell.IsZero() {
			fell = p.Date
		}
	}
	if fell.IsZero() {
		return Condition{}, false
	}
	facts := map[string]string{"below_since": fell.String()}
	moneyFacts("balance_", latest, facts)
	moneyFacts("threshold_", threshold, facts)
	return Condition{Kind: KindLowBalance, ObjectType: ObjectBankAccount, ObjectID: a.ID,
		Key: "low_balance:" + a.ID + ":" + normalised(threshold) + ":" + fell.String(), Facts: facts,
		Message: fmt.Sprintf("The balance is %s, below %s.", latest, threshold)}, true
}

func (d *Detector) lowBalance(ctx context.Context, _ calendar.Date, set Settings, f found) error {
	accounts, err := d.Balances.Everyday(ctx)
	if err != nil {
		return err
	}
	for _, a := range accounts {
		cond, ok := LowBalance(a, set[KindLowBalance].Amount)
		f.add(KindLowBalance, cond, ok)
	}
	return nil
}

// Unusual is the condition for a payment more than times the middle one of the
// earlier payments to the same merchant in the same currency.
func Unusual(p Payment, earlier []money.Money, times int) (Condition, bool) {
	if len(earlier) < earlierPayments || times < 1 {
		return Condition{}, false
	}
	sorted := slices.Clone(earlier)
	slices.SortFunc(sorted, func(a, b money.Money) int { return a.Amount().Cmp(b.Amount()) })
	// The lower middle one, so no amount is ever divided or rounded.
	usual := sorted[(len(sorted)-1)/2]
	limit := usual
	for range times - 1 {
		sum, err := limit.Add(usual)
		if err != nil {
			return Condition{}, false
		}
		limit = sum
	}
	if p.Amount.Amount().Cmp(limit.Amount()) <= 0 {
		return Condition{}, false
	}
	facts := map[string]string{"date": p.Date.String(), "merchant_id": p.MerchantID}
	moneyFacts("", p.Amount, facts)
	moneyFacts("usual_", usual, facts)
	return Condition{Kind: KindUnusualPayment, ObjectType: ObjectTransaction, ObjectID: p.TransactionID, Key: "unusual_payment:" + p.TransactionID,
		Facts: facts, Message: fmt.Sprintf("A payment of %s on %s is far above the usual %s there.", p.Amount, p.Date, usual)}, true
}

// Twice is the condition for two payments of the same amount to the same
// merchant at most days apart; the alert is about the later one.
func Twice(first, second Payment, days int) (Condition, bool) {
	if first.MerchantID != second.MerchantID || first.TransactionID == second.TransactionID || first.Amount.Currency() != second.Amount.Currency() ||
		!first.Amount.Equal(second.Amount) || second.Date.Before(first.Date) || first.Date.DaysUntil(second.Date) > days {
		return Condition{}, false
	}
	facts := map[string]string{"date": second.Date.String(), "first_date": first.Date.String(), "first_transaction_id": first.TransactionID, "merchant_id": second.MerchantID}
	moneyFacts("", second.Amount, facts)
	when := "on the same day"
	if n := first.Date.DaysUntil(second.Date); n > 0 {
		when = plural(n, "day") + " apart"
	}
	return Condition{Kind: KindChargedTwice, ObjectType: ObjectTransaction, ObjectID: second.TransactionID, Key: "charged_twice:" + second.TransactionID,
		Facts: facts, Message: fmt.Sprintf("%s was taken twice, %s.", second.Amount, when)}, true
}

func (d *Detector) paymentBased(ctx context.Context, today calendar.Date, set Settings, f found) error {
	from, err := today.AddDays(-400)
	if err != nil {
		return err
	}
	list, err := d.Payments.Since(ctx, from)
	if err != nil {
		return err
	}
	slices.SortFunc(list, func(a, b Payment) int {
		if c := a.Date.Compare(b.Date); c != 0 {
			return c
		}
		return strings.Compare(a.TransactionID, b.TransactionID)
	})
	recent, err := today.AddDays(-recentDays)
	if err != nil {
		return err
	}
	byShop := map[string][]Payment{}
	for _, p := range list {
		key := p.MerchantID + " " + p.Amount.Currency().Code()
		before := byShop[key]
		if !p.Date.Before(recent) {
			earlier := make([]money.Money, 0, len(before))
			for _, e := range before {
				if e.Date.Before(p.Date) {
					earlier = append(earlier, e.Amount)
				}
			}
			cond, ok := Unusual(p, earlier, set[KindUnusualPayment].Value)
			f.add(KindUnusualPayment, cond, ok)
			// The nearest earlier one of the same amount, once.
			for i := len(before) - 1; i >= 0; i-- {
				if cond, ok := Twice(before[i], p, set[KindChargedTwice].Value); ok {
					f.add(KindChargedTwice, cond, ok)
					break
				}
			}
		}
		byShop[key] = append(before, p)
	}
	return nil
}

// Budget is the condition of one budget in a month: over when more than the
// limit is used, else near when percent of it is.
func Budget(b BudgetUse, month calendar.YearMonth, percent int) (Condition, bool) {
	if !b.Used.IsValid() || !b.Limit.IsValid() || b.Used.Currency() != b.Limit.Currency() || b.Limit.Sign() <= 0 || b.Used.Sign() <= 0 {
		return Condition{}, false
	}
	facts := map[string]string{"month": month.String()}
	moneyFacts("used_", b.Used, facts)
	moneyFacts("limit_", b.Limit, facts)
	c := Condition{ObjectType: ObjectBudget, ObjectID: b.ID, Facts: facts}
	switch {
	case b.Used.Amount().Cmp(b.Limit.Amount()) > 0:
		c.Kind, c.Message = KindBudgetOver, fmt.Sprintf("%s of the %s budget is used in %s.", b.Used, b.Limit, month)
	case reaches(b.Used, b.Limit, percent):
		c.Kind, c.Message = KindBudgetNear, fmt.Sprintf("%s of the %s budget is used in %s.", b.Used, b.Limit, month)
	default:
		return Condition{}, false
	}
	c.Key = string(c.Kind) + ":" + b.ID + ":" + month.String()
	return c, true
}

// reaches reports used*100 >= limit*percent, exactly.
func reaches(used, limit money.Money, percent int) bool {
	u, l := used.Amount(), limit.Amount()
	return u.Mul(money.NewDecimal(100, 0)).Cmp(l.Mul(money.NewDecimal(int64(percent), 0))) >= 0
}

func (d *Detector) budgets(ctx context.Context, today calendar.Date, set Settings, f found) error {
	month := today.YearMonth()
	list, err := d.Budgets.Use(ctx, month, today)
	if err != nil {
		return err
	}
	for _, b := range list {
		if cond, ok := Budget(b, month, set[KindBudgetNear].Value); ok {
			f.add(cond.Kind, cond, ok)
		}
	}
	return nil
}

func (d *Detector) recurring(ctx context.Context, _ calendar.Date, _ Settings, f found) error {
	list, err := d.Proposals.Open(ctx)
	if err != nil {
		return err
	}
	for _, p := range list {
		facts := map[string]string{"proposal_id": p.ID}
		moneyFacts("", p.Amount, facts)
		c := Condition{Kind: KindRecurringFound, ObjectType: ObjectProposal, ObjectID: p.ID, Key: "recurring_found:" + p.ID, Facts: facts,
			Message: fmt.Sprintf("A series of payments of %s looks like a commitment.", p.Amount)}
		if p.MerchantID != "" {
			c.ObjectType, c.ObjectID = ObjectMerchant, p.MerchantID
		}
		f.add(KindRecurringFound, c, true)
	}
	return nil
}

// ContractEnding is the condition for a contract that ends within days, today
// included.
func ContractEnding(c Contract, today calendar.Date, days int) (Condition, bool) {
	if c.EndsOn.IsZero() || c.EndsOn.Before(today) || today.DaysUntil(c.EndsOn) > days {
		return Condition{}, false
	}
	return Condition{Kind: KindContractEnding, ObjectType: ObjectCommitment, ObjectID: c.CommitmentID, Key: "contract_ending:" + c.CommitmentID + ":" + c.EndsOn.String(),
		Facts: map[string]string{"ends_on": c.EndsOn.String()}, Message: fmt.Sprintf("The contract ends on %s.", c.EndsOn)}, true
}

func (d *Detector) contracts(ctx context.Context, today calendar.Date, set Settings, f found) error {
	list, err := d.Contracts.Ending(ctx)
	if err != nil {
		return err
	}
	for _, c := range list {
		cond, ok := ContractEnding(c, today, set[KindContractEnding].Value)
		f.add(KindContractEnding, cond, ok)
	}
	return nil
}

// stopped says why the assistant stopped, by the code of the reason.
var stopped = map[string]string{
	"credential_refused": "The assistant stopped: Anthropic refused its credential.",
	"billing":            "The assistant stopped: Anthropic refused for a billing reason, such as no credit.",
	"rate_limited":       "The assistant stopped: Anthropic's rate limit was reached. It goes on by itself.",
	"limit_daily":        "The assistant stopped: its daily limit of transactions was reached. It goes on the next day.",
	"limit_monthly_cost": "The assistant stopped: its monthly cost limit was reached.",
}

// AssistantStopped is the condition for an assistant its provider or a limit
// stopped.
func AssistantStopped(stop AssistantStop) (Condition, bool) {
	msg, ok := stopped[stop.Reason]
	if !ok {
		msg = "The assistant stopped."
	}
	return Condition{Kind: KindAssistantStopped, ObjectType: ObjectJob, ObjectID: "assistant", Key: "assistant_stopped:" + stop.Since,
		Facts: map[string]string{"reason": stop.Reason}, Message: msg}, stop.Stopped
}

func (d *Detector) assistant(ctx context.Context, _ calendar.Date, _ Settings, f found) error {
	stop, err := d.Assistant.Stop(ctx)
	if err != nil {
		return err
	}
	cond, ok := AssistantStopped(stop)
	f.add(KindAssistantStopped, cond, ok)
	return nil
}

func (d *Detector) jobs(ctx context.Context, _ calendar.Date, set Settings, f found) error {
	list, err := d.Jobs.Failing(ctx, set[KindJobFailing].Value)
	if err != nil {
		return err
	}
	for _, j := range list {
		id, facts := j.Job, map[string]string{"job": j.Job}
		if j.Subject != "" {
			id, facts["subject"] = j.Job+":"+j.Subject, j.Subject
		}
		f.add(KindJobFailing, Condition{Kind: KindJobFailing, ObjectType: ObjectJob, ObjectID: id, Key: "job_failing:" + id + ":" + j.Since, Facts: facts,
			Message: fmt.Sprintf("%s failed %s in a row.", j.Title, plural(j.Times, "time"))}, true)
	}
	return nil
}
