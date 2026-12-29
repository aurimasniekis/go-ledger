package alerts_test

import (
	"context"
	"errors"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/alerts"
	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
)

func date(s string) calendar.Date {
	d, err := calendar.ParseDate(s)
	if err != nil {
		panic(err)
	}
	return d
}

func eur(s string) money.Money { return money.MustParse(s, "EUR") }

// memory is an alert store: one open or dismissed alert per key.
type memory struct {
	alerts.Store
	list []alerts.Alert
}

func (m *memory) Raise(_ context.Context, _ audit.Actor, c alerts.Condition) (alerts.Alert, bool, error) {
	for _, a := range m.list {
		if a.Key == c.Key && a.State != alerts.StateResolved {
			return a, false, nil
		}
	}
	a := alerts.Alert{ID: strconv.Itoa(len(m.list)), Condition: c, State: alerts.StateOpen}
	m.list = append(m.list, a)
	return a, true, nil
}

func (m *memory) Close(_ context.Context, _ audit.Actor, id string, to alerts.State) (alerts.Alert, error) {
	i, _ := strconv.Atoi(id)
	if m.list[i].State != alerts.StateOpen {
		return alerts.Alert{}, alerts.ErrNotOpen
	}
	m.list[i].State = to
	return m.list[i], nil
}

func (m *memory) List(_ context.Context, state alerts.State, _ int) ([]alerts.Alert, error) {
	var out []alerts.Alert
	for _, a := range m.list {
		if a.State == state {
			out = append(out, a)
		}
	}
	return out, nil
}

func (m *memory) open() []string {
	var out []string
	for _, a := range m.list {
		if a.State == alerts.StateOpen {
			out = append(out, string(a.Kind)+" "+a.ObjectID)
		}
	}
	slices.Sort(out)
	return out
}

// world is every source beyond the months.
type world struct {
	conns     []banking.Connection
	last      map[banking.ConnectionID]time.Time
	accounts  []alerts.EverydayAccount
	payments  []alerts.Payment
	budgets   []alerts.BudgetUse
	proposals []alerts.Proposal
	contracts []alerts.Contract
	stop      alerts.AssistantStop
	failing   []alerts.FailingJob
	asked     int
	broken    bool
}

func (w *world) Connections(context.Context) ([]banking.Connection, error) { return w.conns, nil }
func (w *world) LastSuccess(_ context.Context, id banking.ConnectionID) (time.Time, error) {
	return w.last[id], nil
}
func (w *world) Everyday(context.Context) ([]alerts.EverydayAccount, error) { return w.accounts, nil }
func (w *world) Since(context.Context, calendar.Date) ([]alerts.Payment, error) {
	return slices.Clone(w.payments), nil
}
func (w *world) Use(context.Context, calendar.YearMonth, calendar.Date) ([]alerts.BudgetUse, error) {
	return w.budgets, nil
}
func (w *world) Open(context.Context) ([]alerts.Proposal, error) {
	if w.broken {
		return nil, errors.New("unreadable")
	}
	return w.proposals, nil
}
func (w *world) Ending(context.Context) ([]alerts.Contract, error)  { return w.contracts, nil }
func (w *world) Stop(context.Context) (alerts.AssistantStop, error) { return w.stop, nil }
func (w *world) Failing(_ context.Context, times int) ([]alerts.FailingJob, error) {
	w.asked = times
	return w.failing, nil
}

var now = time.Date(2026, 3, 20, 12, 0, 0, 0, time.UTC)

func detector(w *world, m *memory, set alerts.Settings) *alerts.Detector {
	return &alerts.Detector{Alerts: alerts.New(m, nil), Store: m, Connections: w, Refreshes: w, Balances: w, Payments: w, Budgets: w,
		Proposals: w, Contracts: w, Assistant: w, Jobs: w, Zone: calendar.MustLoadZone("UTC"),
		Today: func() (calendar.Date, error) { return date("2026-03-20"), nil }, Now: func() time.Time { return now },
		Settings: func() alerts.Settings { return set }}
}

func allOn() alerts.Settings {
	s := alerts.Defaults()
	for k, v := range s {
		v.Enabled = true
		if k == alerts.KindLowBalance {
			v.Amount = eur("200.00")
		}
		s[k] = v
	}
	return s
}

func run(t *testing.T, d *alerts.Detector) alerts.Report {
	t.Helper()
	rep, err := d.Run(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	return rep
}

func TestEveryKindHasItsSentences(t *testing.T) {
	seen := map[alerts.Kind]bool{}
	for _, i := range alerts.Infos() {
		if i.Title == "" || !strings.HasSuffix(i.Raised, ".") || !strings.HasSuffix(i.Cleared, ".") || i.Group == "" || seen[i.Kind] {
			t.Errorf("%s: incomplete or twice: %+v", i.Kind, i)
		}
		seen[i.Kind] = true
		if strings.Contains(i.Raised, "{value}") != (i.Unit != alerts.UnitNone) {
			t.Errorf("%s: the sentence and the unit disagree", i.Kind)
		}
		if i.Unit != alerts.UnitNone && i.Unit != alerts.UnitAmount && (i.Default < i.Min || i.Default > i.Max) {
			t.Errorf("%s: default %d outside %d to %d", i.Kind, i.Default, i.Min, i.Max)
		}
	}
	if len(seen) != 14 {
		t.Errorf("%d kinds, want 14", len(seen))
	}
}

func TestBalanceAndBankKinds(t *testing.T) {
	w := &world{
		conns: []banking.Connection{{ID: "bank", Status: banking.ConnectionActive}, {ID: "fine", Status: banking.ConnectionActive}, {ID: "gone", Status: banking.ConnectionDisconnected}},
		last:  map[banking.ConnectionID]time.Time{"bank": now.Add(-48 * time.Hour), "fine": now.Add(-47 * time.Hour), "gone": now.Add(-500 * time.Hour)},
		accounts: []alerts.EverydayAccount{
			{ID: "low", Balances: []alerts.BalancePoint{{Date: date("2026-03-01"), Amount: eur("500.00")}, {Date: date("2026-03-18"), Amount: eur("199.99")}}},
			{ID: "enough", Balances: []alerts.BalancePoint{{Date: date("2026-03-18"), Amount: eur("200.00")}}},
			{ID: "other-currency", Balances: []alerts.BalancePoint{{Date: date("2026-03-18"), Amount: money.MustParse("1.00", "GBP")}}},
		},
	}
	m := &memory{}
	d := detector(w, m, allOn())
	run(t, d)
	if got, want := m.open(), []string{"bank_refresh_failing bank", "low_balance low"}; !slices.Equal(got, want) {
		t.Fatalf("open %v, want %v", got, want)
	}
	if rep := run(t, d); rep.Raised != 0 || rep.Resolved != 0 {
		t.Errorf("a second run changed %+v", rep)
	}

	// Dismissed stays dismissed while the same trouble lasts.
	low := slices.IndexFunc(m.list, func(a alerts.Alert) bool { return a.Kind == alerts.KindLowBalance })
	if _, err := m.Close(context.Background(), audit.System, strconv.Itoa(low), alerts.StateDismissed); err != nil {
		t.Fatal(err)
	}
	w.accounts[0].Balances = append(w.accounts[0].Balances, alerts.BalancePoint{Date: date("2026-03-19"), Amount: eur("10.00")})
	if rep := run(t, d); rep.Raised != 0 {
		t.Errorf("a dismissed alert was raised again: %+v", rep)
	}
	// Recovered and fallen again is a new one.
	w.accounts[0].Balances = append(w.accounts[0].Balances, alerts.BalancePoint{Date: date("2026-03-19"), Amount: eur("900.00")},
		alerts.BalancePoint{Date: date("2026-03-20"), Amount: eur("5.00")})
	w.last["bank"] = now
	if rep := run(t, d); rep.Raised != 1 || rep.Resolved != 1 {
		t.Errorf("after recovering: %+v, open %v", rep, m.open())
	}
}

func TestPaymentKinds(t *testing.T) {
	pay := func(id, shop, on, amount string) alerts.Payment {
		return alerts.Payment{TransactionID: id, MerchantID: shop, Date: date(on), Amount: eur(amount)}
	}
	history := func(shop string, n int) []alerts.Payment {
		var out []alerts.Payment
		for i := range n {
			out = append(out, pay(shop+strconv.Itoa(i), shop, "2026-01-0"+strconv.Itoa(i+1), "1"+strconv.Itoa(i)+".00"))
		}
		return out
	}
	w := &world{}
	// The middle one of 10 to 14 is 12, so more than 36 is unusual.
	w.payments = append(history("a", 5), pay("big", "a", "2026-03-10", "36.01"))
	w.payments = append(append(w.payments, history("b", 5)...), pay("not-quite", "b", "2026-03-10", "36.00"))
	w.payments = append(append(w.payments, history("c", 4)...), pay("too-few", "c", "2026-03-10", "900.00"))
	w.payments = append(w.payments, pay("d1", "d", "2026-03-10", "7.50"), pay("d2", "d", "2026-03-12", "7.50"),
		pay("e1", "e", "2026-03-10", "7.50"), pay("e2", "e", "2026-03-13", "7.50"),
		pay("f1", "f", "2026-03-10", "7.50"), pay("f2", "g", "2026-03-10", "7.50"),
		pay("old1", "h", "2026-01-10", "7.50"), pay("old2", "h", "2026-01-10", "7.50"))
	m := &memory{}
	run(t, detector(w, m, allOn()))
	if got, want := m.open(), []string{"charged_twice d2", "unusual_payment big"}; !slices.Equal(got, want) {
		t.Fatalf("open %v, want %v", got, want)
	}
}

func TestPlanningKinds(t *testing.T) {
	w := &world{
		budgets: []alerts.BudgetUse{
			{ID: "near", Used: eur("80.00"), Limit: eur("100.00")}, {ID: "under", Used: eur("79.99"), Limit: eur("100.00")},
			{ID: "full", Used: eur("100.00"), Limit: eur("100.00")}, {ID: "over", Used: eur("100.01"), Limit: eur("100.00")},
		},
		proposals: []alerts.Proposal{{ID: "p1", MerchantID: "shop", Amount: eur("9.99")}, {ID: "p2", Amount: eur("5.00")}},
		contracts: []alerts.Contract{{CommitmentID: "soon", EndsOn: date("2026-05-19")}, {CommitmentID: "later", EndsOn: date("2026-05-20")},
			{CommitmentID: "ended", EndsOn: date("2026-03-19")}, {CommitmentID: "today", EndsOn: date("2026-03-20")}},
		stop:    alerts.AssistantStop{Stopped: true, Reason: "spend_limit"},
		failing: []alerts.FailingJob{{Job: "bank_refresh", Title: "Bank refresh", Subject: "bank", Times: 3}, {Job: "exchange_rates", Title: "Exchange rates", Times: 4}},
	}
	m := &memory{}
	d := detector(w, m, allOn())
	run(t, d)
	want := []string{"assistant_stopped assistant", "budget_near full", "budget_near near", "budget_over over", "contract_ending soon", "contract_ending today",
		"job_failing bank_refresh:bank", "job_failing exchange_rates", "recurring_found p2", "recurring_found shop"}
	if got := m.open(); !slices.Equal(got, want) {
		t.Fatalf("open %v, want %v", got, want)
	}
	if w.asked != 3 {
		t.Errorf("job_failing asked for %d runs in a row, want 3", w.asked)
	}
	// Going over replaces the nearly-used alert; the rest clears with its cause.
	w.budgets = []alerts.BudgetUse{{ID: "near", Used: eur("101.00"), Limit: eur("100.00")}}
	w.proposals, w.contracts, w.failing, w.stop = nil, nil, nil, alerts.AssistantStop{}
	run(t, d)
	if got := m.open(); !slices.Equal(got, []string{"budget_over near"}) {
		t.Errorf("after: %v", got)
	}
	for _, k := range alerts.Kinds() {
		if d.Available(k) && d.LastChecked(k).IsZero() {
			t.Errorf("%s has no last check", k)
		}
	}
}

func TestSwitchedOffAndUnreadableKinds(t *testing.T) {
	w := &world{proposals: []alerts.Proposal{{ID: "p1", Amount: eur("5.00")}}, contracts: []alerts.Contract{{CommitmentID: "c", EndsOn: date("2026-03-21")}}}
	m := &memory{}
	set := allOn()
	d := detector(w, m, set)
	run(t, d)
	if len(m.open()) != 2 {
		t.Fatalf("open %v", m.open())
	}
	// A read that fails resolves nothing.
	w.broken, w.proposals = true, nil
	if _, err := d.Run(context.Background()); err == nil {
		t.Fatal("the failed read was not reported")
	}
	if len(m.open()) != 2 {
		t.Errorf("open %v", m.open())
	}
	// Switching off resolves at the next check.
	off := set[alerts.KindContractEnding]
	off.Enabled = false
	set[alerts.KindContractEnding] = off
	w.broken = false
	w.proposals = []alerts.Proposal{{ID: "p1", Amount: eur("5.00")}}
	run(t, d)
	if got := m.open(); !slices.Equal(got, []string{"recurring_found p1"}) {
		t.Errorf("open %v", got)
	}
}

func TestDefaultsKeepTheNoisyKindsOff(t *testing.T) {
	var off []alerts.Kind
	for _, k := range alerts.Kinds() {
		if !alerts.Defaults()[k].Enabled {
			off = append(off, k)
		}
	}
	slices.Sort(off)
	want := []alerts.Kind{alerts.KindChargedTwice, alerts.KindDueSoon, alerts.KindLowBalance, alerts.KindUnusualPayment}
	slices.Sort(want)
	if !slices.Equal(off, want) {
		t.Errorf("off by default: %v, want %v", off, want)
	}
}

func TestDueSoonBounds(t *testing.T) {
	today := date("2026-03-20")
	for due, want := range map[string]bool{"2026-03-19": false, "2026-03-20": true, "2026-03-23": true, "2026-03-24": false} {
		if _, ok := alerts.DueSoon("o", date(due), today, eur("1.00"), 3); ok != want {
			t.Errorf("due %s: %v", due, ok)
		}
	}
	if _, ok := alerts.DueSoon("o", today, today, eur("0.00"), 3); ok {
		t.Error("a paid occurrence is not due")
	}
}

// The alert says which reason stopped the assistant, and never one that did not.
func TestAssistantStoppedSaysWhy(t *testing.T) {
	seen := map[string]string{}
	for reason, words := range map[string]string{"credential_refused": "credential", "billing": "billing", "rate_limited": "rate limit",
		"limit_daily": "daily limit", "limit_monthly_cost": "monthly cost limit"} {
		c, ok := alerts.AssistantStopped(alerts.AssistantStop{Stopped: true, Reason: reason})
		if !ok || !strings.Contains(c.Message, words) || seen[c.Message] != "" {
			t.Errorf("%s: %q (as %s)", reason, c.Message, seen[c.Message])
		}
		seen[c.Message] = reason
	}
	if c, _ := alerts.AssistantStopped(alerts.AssistantStop{Stopped: true, Reason: "new"}); c.Message != "The assistant stopped." {
		t.Errorf("an unknown reason: %q", c.Message)
	}
}
