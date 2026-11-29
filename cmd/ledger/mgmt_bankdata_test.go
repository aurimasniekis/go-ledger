package main

import (
	"strings"
	"testing"

	"github.com/aurimasniekis/go-ledger/internal/domain/banking/bankingtest"
	"github.com/aurimasniekis/go-ledger/pkg/ledgerclient"
)

// TestCLIBankDataReads drives the read commands for imported accounts, balance
// snapshots and transactions through the real handlers (ADR-0081).
func TestCLIBankDataReads(t *testing.T) {
	c := newCLIFixture(t)
	bank := importFakeBank(t, c.api)
	rent := bank.tx(t, "RENT 2026-10")

	var accounts ledgerclient.Page[ledgerclient.BankAccountEntry]
	c.json(adminToken, &accounts, "bank", "accounts", "--limit", "2")
	if len(accounts.Items) != 2 || accounts.NextCursor == nil {
		t.Fatalf("first page of accounts: %+v", accounts)
	}
	var all ledgerclient.Page[ledgerclient.BankAccountEntry]
	c.json(adminToken, &all, "bank", "accounts", "--all", "--limit", "1")
	if len(all.Items) != 3 {
		t.Fatalf("--all: %d accounts", len(all.Items))
	}
	var withBalance ledgerclient.BankAccountEntry
	for _, a := range all.Items {
		if len(a.Balances) > 0 {
			withBalance = a
		}
	}
	rc, out, errb := c.run(adminToken, "bank", "accounts")
	if rc != 0 || !strings.Contains(out, "FRESHNESS") || !strings.Contains(out, "unknown") || !strings.Contains(out, withBalance.ID) || strings.Contains(out, bankingtest.SyntheticIBANEUR) {
		t.Fatalf("accounts text: %d %s %s", rc, out, errb)
	}
	c.json(adminToken, &accounts, "bank", "accounts", "--currency", "XXX", "--no-longer-reported", "false")
	if len(accounts.Items) != 1 {
		t.Errorf("filters: %d", len(accounts.Items))
	}
	c.fail(adminToken, 2, "--no-longer-reported must be true or false", "bank", "accounts", "--no-longer-reported", "yes")
	c.fail(adminToken, 2, "cannot be combined", "bank", "accounts", "--all", "--cursor", "x")
	c.fail(adminToken, 1, "currency", "bank", "accounts", "--currency", "eur")

	if rc, out, errb = c.run(adminToken, "bank", "account", withBalance.ID); rc != 0 || !strings.Contains(out, "freshness:") || !strings.Contains(out, "balances:") || !strings.Contains(out, withBalance.Name) {
		t.Fatalf("account: %d %s %s", rc, out, errb)
	}
	c.fail(adminToken, 1, "not_found", "bank", "account", "01JZ0000000000000000000999")
	c.fail(adminToken, 2, "an object ID is required", "bank", "account")

	var snaps ledgerclient.Page[ledgerclient.BalanceSnapshot]
	c.json(adminToken, &snaps, "bank", "balances", withBalance.ID, "--type", "booked", "--oldest", "--all")
	if len(snaps.Items) == 0 || snaps.Items[0].AccountID != withBalance.ID {
		t.Fatalf("balances: %+v", snaps)
	}
	if rc, out, errb = c.run(adminToken, "bank", "balances", withBalance.ID); rc != 0 || !strings.Contains(out, "OBTAINED AT") {
		t.Fatalf("balances text: %d %s %s", rc, out, errb)
	}
	c.fail(adminToken, 2, "an account ID is required", "bank", "balances")
	c.fail(adminToken, 1, "type", "bank", "balances", withBalance.ID, "--type", "x")

	var txs ledgerclient.Page[ledgerclient.BankTransaction]
	c.json(adminToken, &txs, "transactions", "list", "--all", "--limit", "2")
	if len(txs.Items) < 4 {
		t.Fatalf("transactions: %d", len(txs.Items))
	}
	for i := 1; i < len(txs.Items); i++ {
		if txs.Items[i-1].Date < txs.Items[i].Date {
			t.Errorf("not newest first at %d", i)
		}
	}
	var pending ledgerclient.Page[ledgerclient.BankTransaction]
	c.json(adminToken, &pending, "transactions", "list", "--status", "pending", "--reported", "true", "--match-state", "unmatched", "--account-id", string(rent.AccountID), "--from", "2026-01-01", "--to", "2026-12-31")
	for _, x := range pending.Items {
		if x.BookingStatus != "pending" || x.AccountID != string(rent.AccountID) {
			t.Errorf("filtered: %+v", x)
		}
	}
	rc, out, errb = c.run(adminToken, "transactions", "list")
	if rc != 0 || !strings.Contains(out, "RENT 2026-10") || !strings.Contains(out, "-800.00 EUR") {
		t.Fatalf("transactions text: %d %s %s", rc, out, errb)
	}
	rc, out, errb = c.run(adminToken, "transactions", "get", string(rent.ID))
	if rc != 0 || !strings.Contains(out, "match state:") || !strings.Contains(out, "unmatched") || !strings.Contains(out, "-800.00 EUR") || !strings.Contains(out, "imported at:") {
		t.Fatalf("transactions get: %d %s %s", rc, out, errb)
	}
	c.fail(adminToken, 2, "--reported must be true or false", "transactions", "list", "--reported", "1")
	c.fail(adminToken, 1, "date", "transactions", "list", "--from", "yesterday")
	c.fail(adminToken, 1, "not_found", "transactions", "get", "01JZ0000000000000000000999")
}
