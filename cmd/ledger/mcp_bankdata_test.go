package main

import (
	"strings"
	"testing"

	"github.com/aurimasniekis/go-ledger/internal/domain/authz"
	"github.com/aurimasniekis/go-ledger/internal/mcpserver"
	"github.com/aurimasniekis/go-ledger/pkg/ledgerclient"
)

// TestMCPBankDataTools covers the read tools of imported accounts, balance
// snapshots and transactions (ADR-0081): annotations and grants, the typed
// filters, paging, and the bank-text redaction of a token without banking:read.
func TestMCPBankDataTools(t *testing.T) {
	f := newMCPFixture(t, mcpOpts{})
	bank := importFakeBankInto(t, f.db)
	rent := bank.tx(t, "RENT 2026-10")

	want := []string{"list_bank_accounts", "get_bank_account", "list_bank_account_balances", "list_bank_transactions", "count_bank_transactions", "get_bank_transaction"}
	found := map[string]mcpserver.Tool{}
	for _, tl := range mcpserver.Tools() {
		found[tl.Name] = tl
	}
	for _, name := range want {
		tl, ok := found[name]
		if !ok || tl.Kind != mcpserver.KindRead || tl.Grant.Resource != authz.ResourceConnections || tl.Grant.Action != authz.ActionRead || tl.OpenWorld || tl.Method != "GET" {
			t.Errorf("%s: %+v", name, tl)
		}
	}

	plainSecret, _ := f.token(t, f.admin, "connections:read")
	textSecret, _ := f.token(t, f.admin, "connections:read", "banking:read")
	noneSecret, _ := f.token(t, f.admin, "commitments:read", "banking:read")
	plain, withText, none := f.connect(t, plainSecret), f.connect(t, textSecret), f.connect(t, noneSecret)

	accounts := decodeJSONText[ledgerclient.Page[ledgerclient.BankAccountEntry]](t, call(t, plain, "list_bank_accounts", map[string]any{"limit": 2}))
	if len(accounts.Items) != 2 || accounts.NextCursor == nil {
		t.Fatalf("accounts: %+v", accounts)
	}
	next := decodeJSONText[ledgerclient.Page[ledgerclient.BankAccountEntry]](t, call(t, plain, "list_bank_accounts", map[string]any{"limit": 2, "cursor": *accounts.NextCursor}))
	if len(next.Items) != 1 || next.NextCursor != nil {
		t.Fatalf("second page of accounts: %+v", next)
	}
	acc := accounts.Items[0]
	if one := decodeJSONText[ledgerclient.BankAccountEntry](t, call(t, plain, "get_bank_account", map[string]any{"id": acc.ID})); one.ID != acc.ID || one.Freshness.State == "" {
		t.Errorf("get_bank_account: %+v", one)
	}
	if r := call(t, plain, "get_bank_account", map[string]any{"id": "01JZ0000000000000000000999"}); !r.IsError || !strings.Contains(resultText(r), "not_found") {
		t.Errorf("unknown account: %s", resultText(r))
	}
	snaps := decodeJSONText[ledgerclient.Page[ledgerclient.BalanceSnapshot]](t, call(t, plain, "list_bank_account_balances", map[string]any{"id": rentAccountWithBalance(t, accounts, next), "order": "oldest", "type": []string{"booked", "available"}}))
	if len(snaps.Items) == 0 {
		t.Errorf("balances: %+v", snaps)
	}

	// Transactions: typed filters, and the bank text only with banking:read.
	args := map[string]any{"status": []string{"booked"}, "reported": true, "date[gte]": "2026-10-01", "date[lte]": "2026-10-31", "account_id": []string{string(rent.AccountID)}}
	redacted := call(t, plain, "list_bank_transactions", args)
	text := call(t, withText, "list_bank_transactions", args)
	rp := decodeJSONText[ledgerclient.Page[ledgerclient.BankTransaction]](t, redacted)
	tp := decodeJSONText[ledgerclient.Page[ledgerclient.BankTransaction]](t, text)
	if len(rp.Items) == 0 || len(rp.Items) != len(tp.Items) {
		t.Fatalf("transactions: %d redacted, %d with text", len(rp.Items), len(tp.Items))
	}
	var bankTexts []string
	for i, x := range rp.Items {
		y := tp.Items[i]
		for _, s := range []*string{y.Description, y.Counterparty} {
			if s != nil && *s != "" {
				bankTexts = append(bankTexts, *s)
			}
		}
		if !x.BankTextRedacted || x.Description != nil || x.Counterparty != nil || y.BankTextRedacted || y.Description == nil || x.ID != y.ID || x.Amount != y.Amount {
			t.Errorf("redaction: %+v vs %+v", x, y)
		}
	}
	// Every bank text the granted token sees must be absent from the other answer.
	if found := bankTextIn(t, []byte(resultText(redacted)), bankTexts...); len(found) != 0 {
		t.Errorf("the redacted list leaks bank text: %v", found)
	}
	// Match decisions need commitments:read, and so does filtering by them.
	for _, x := range rp.Items {
		if !x.MatchesRedacted || x.MatchState != nil || x.Matches != nil {
			t.Errorf("match redaction: %+v", x)
		}
	}
	if r := call(t, plain, "list_bank_transactions", map[string]any{"match_state": []string{"unmatched"}}); !r.IsError || !strings.Contains(resultText(r), "commitments:read") {
		t.Errorf("match_state without commitments:read: %s", resultText(r))
	}
	matchSecret, _ := f.token(t, f.admin, "connections:read", "commitments:read")
	mp := decodeJSONText[ledgerclient.Page[ledgerclient.BankTransaction]](t, call(t, f.connect(t, matchSecret), "list_bank_transactions", map[string]any{"match_state": []string{"unmatched"}}))
	for _, x := range mp.Items {
		if x.MatchesRedacted || x.MatchState == nil || *x.MatchState != "unmatched" {
			t.Errorf("match state with commitments:read: %+v", x)
		}
	}
	one := decodeJSONText[ledgerclient.BankTransaction](t, call(t, plain, "get_bank_transaction", map[string]any{"id": string(rent.ID)}))
	if !one.BankTextRedacted || one.Description != nil || one.Amount.Amount != "-800.00" || one.Links.Merchant == "" {
		t.Errorf("get_bank_transaction: %+v", one)
	}

	// A bad enum is refused by the schema; a token without connections:read by the route.
	if r := call(t, plain, "list_bank_transactions", map[string]any{"match_state": []string{"paid"}}); !r.IsError || !strings.Contains(resultText(r), "invalid arguments") {
		t.Errorf("a bad match_state: %s", resultText(r))
	}
	for _, name := range want {
		a := map[string]any{}
		if strings.HasPrefix(name, "get_") || name == "list_bank_account_balances" {
			a["id"] = acc.ID
		}
		if r := call(t, none, name, a); !r.IsError || !strings.Contains(resultText(r), "connections:read") {
			t.Errorf("%s without connections:read: %s", name, resultText(r))
		}
	}
}

// rentAccountWithBalance returns the ID of an account that has a balance.
func rentAccountWithBalance(t *testing.T, pages ...ledgerclient.Page[ledgerclient.BankAccountEntry]) string {
	t.Helper()
	for _, p := range pages {
		for _, a := range p.Items {
			if len(a.Balances) > 0 {
				return a.ID
			}
		}
	}
	t.Fatal("no account with a balance")
	return ""
}
