package outlook_test

import (
	"context"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/outlook"
)

// TestDisconnectedBanksAreInNoTotal (ADR-0112): the accounts of a disconnected
// bank keep their last balance and are in no total, per currency, the savings
// and owed groups included; failed and reconnect-required banks count as
// before, and reconnecting counts the accounts again.
func TestDisconnectedBanksAreInNoTotal(t *testing.T) {
	e := newEnv(t)
	owned := func(id, cur string, p banking.AccountPurpose) banking.StoredAccount {
		return banking.StoredAccount{ID: banking.AccountID(id), Account: banking.Account{Name: id, Currency: money.MustParseCurrency(cur)},
			PurposeOverride: &banking.AccountPurposeOverride{Purpose: p}}
	}
	e.banks.conns = append(e.banks.conns, banking.Connection{ID: "c3", Status: banking.ConnectionActive, Institution: banking.Institution{Name: "Bank Three"}})
	e.banks.accounts["c3"] = []banking.StoredAccount{
		owned("d1", "EUR", banking.PurposeDayToDay), owned("d2", "GBP", banking.PurposeDayToDay),
		owned("d3", "EUR", banking.PurposeSavings), owned("d4", "EUR", banking.PurposeCreditCard),
	}
	for id, b := range map[banking.AccountID][2]string{"d1": {"0.20", "EUR"}, "d2": {"30.10", "GBP"}, "d3": {"500.00", "EUR"}, "d4": {"-70.00", "EUR"}} {
		e.banks.balances[id] = []banking.StoredBalance{bal(t, "b"+string(id), banking.BalanceBooked, b[0], b[1], t0.Add(-time.Hour))}
		e.banks.sync[id] = banking.AccountSync{LastSuccessAt: t0.Add(-time.Hour), LastAttemptAt: t0.Add(-time.Hour)}
	}
	build := func(statuses map[banking.ConnectionID]banking.ConnectionStatus) outlook.Outlook {
		t.Helper()
		for i := range e.banks.conns {
			e.banks.conns[i].Status = banking.ConnectionActive
			if s, ok := statuses[e.banks.conns[i].ID]; ok {
				e.banks.conns[i].Status = s
			}
		}
		o, err := e.service(t, false).Build(context.Background(), outlook.Request{Balances: true})
		if err != nil {
			t.Fatal(err)
		}
		return o
	}
	figures := func(o outlook.Outlook) string {
		out := ""
		for _, l := range o.Currencies {
			out += l.Currency.Code() + " " + str(l.Balance) + " less " + str(l.BalanceLessStillDue)
			for _, g := range l.ByPurpose {
				out += " " + string(g.Purpose) + "=" + g.Total.String()
			}
			out += "; "
		}
		return out
	}

	all := figures(build(nil))
	const want = "EUR 1200.70 EUR less 940.70 EUR day_to_day=1200.70 EUR savings=500.00 EUR credit_card=-70.00 EUR; " +
		"GBP 30.10 GBP less 22.60 GBP day_to_day=30.10 GBP; USD 10.00 USD less -10.00 USD day_to_day=10.00 USD; "
	if all != want {
		t.Fatalf("all connected:\n got %s\nwant %s", all, want)
	}
	for _, s := range []banking.ConnectionStatus{banking.ConnectionFailed, banking.ConnectionReconnectRequired} {
		if got := figures(build(map[banking.ConnectionID]banking.ConnectionStatus{"c3": s})); got != want {
			t.Errorf("a %s bank counts as before: %s", s, got)
		}
	}

	o := build(map[banking.ConnectionID]banking.ConnectionStatus{"c3": banking.ConnectionDisconnected})
	const without = "EUR 1200.50 EUR less 940.50 EUR day_to_day=1200.50 EUR; GBP <nil> less <nil>; USD 10.00 USD less -10.00 USD day_to_day=10.00 USD; "
	if got := figures(o); got != without {
		t.Errorf("one bank disconnected:\n got %s\nwant %s", got, without)
	}
	for _, a := range o.Accounts {
		if a.ConnectionID == "c3" && (a.NotCounted != outlook.NotCountedDisconnected || len(a.Balances) != 1) {
			t.Errorf("%s: not counted %q, balances %+v; want disconnected with its last balance", a.ID, a.NotCounted, a.Balances)
		}
	}

	o = build(map[banking.ConnectionID]banking.ConnectionStatus{"c1": banking.ConnectionDisconnected, "c2": banking.ConnectionDisconnected, "c3": banking.ConnectionDisconnected})
	const none = "EUR <nil> less <nil>; GBP <nil> less <nil>; USD <nil> less <nil>; "
	if got := figures(o); got != none || !o.BalancesShown {
		t.Errorf("every bank disconnected:\n got %s\nwant %s", got, none)
	}

	if got := figures(build(nil)); got != all {
		t.Errorf("reconnected:\n got %s\nwant %s", got, all)
	}
}
