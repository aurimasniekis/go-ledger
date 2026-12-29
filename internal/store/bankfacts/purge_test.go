package bankfacts_test

import (
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking/bankingtest"
	"github.com/aurimasniekis/go-ledger/internal/store/storetest"
)

// TestPurgeRefusals: the dry run writes nothing; a purge refuses a connection
// that is not disconnected, a running refresh, a missing audit entry and an
// unknown connection, deleting nothing each time; a run older than the lease
// (its process stopped) does not block.
func TestPurgeRefusals(t *testing.T) {
	e := newEnv(t, banking.ModeApp)
	conn, sess := e.connect("s")
	e.importAll(conn, sess, bankingtest.October2026())
	tables := []string{"bank_connections", "bank_accounts", "bank_transactions", "bank_balance_snapshots", "bank_refresh_runs", "audit_log"}
	counts := func() map[string]int {
		out := map[string]int{}
		for _, tb := range tables {
			out[tb] = e.count(tb)
		}
		return out
	}
	before := counts()
	same := func(what string) {
		t.Helper()
		after := counts()
		for _, tb := range tables {
			if after[tb] != before[tb] {
				t.Errorf("%s: %s has %d rows, had %d", what, tb, after[tb], before[tb])
			}
		}
	}

	plan, err := e.facts.PlanPurge(e.ctx, conn.ID, e.clock.now, 0)
	if err != nil {
		t.Fatal(err)
	}
	if plan.Accounts != 3 || plan.Balances != 3 || plan.Transactions != before["bank_transactions"] || plan.Connection.ID != conn.ID {
		t.Errorf("plan %+v", plan)
	}
	if !errors.Is(plan.Refusal(), banking.ErrPurgeConnected) {
		t.Errorf("refusal of an active connection: %v", plan.Refusal())
	}
	same("dry run")
	if _, err := e.facts.PlanPurge(e.ctx, "01JZ0000000000000000000009", e.clock.now, 0); !errors.Is(err, banking.ErrNotFound) {
		t.Errorf("plan of an unknown connection: %v", err)
	}

	got, err := e.purge(conn.ID, e.version(conn))
	if !errors.Is(err, banking.ErrPurgeConnected) || got.Connection.ID != conn.ID {
		t.Fatalf("purge of an active connection: %v (%+v)", err, got.Connection)
	}
	same("purge of an active connection")

	d, err := e.facts.DisconnectConnection(e.ctx, conn.ID, e.version(conn), e.clock.now)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := e.facts.PurgeConnection(e.ctx, banking.PurgeRequest{Connection: conn.ID, Expected: d.Version, At: e.clock.now}); err == nil {
		t.Fatal("a purge without an audit entry ran")
	}
	same("purge without audit")

	// A refresh is running (started now): refused until it is older than
	// the lease.
	if _, err := e.facts.StartRefresh(e.ctx, conn.ID, e.clock.now, 0); err != nil {
		t.Fatal(err)
	}
	before = counts()
	if _, err := e.purge(conn.ID, d.Version); !errors.Is(err, banking.ErrRefreshInProgress) {
		t.Fatalf("purge during a refresh: %v", err)
	}
	same("purge during a refresh")
	if _, err := e.facts.PurgeConnection(e.ctx, banking.PurgeRequest{Connection: "01JZ0000000000000000000009", Expected: 1, At: e.clock.now,
		Audit: func(p banking.PurgePlan) audit.Event { return banking.PurgeAudit(p, audit.System, "host", e.clock.now) }}); !errors.Is(err, banking.ErrNotFound) {
		t.Errorf("purge of an unknown connection: %v", err)
	}

	later := e.clock.now.Add(banking.DefaultRunLease + time.Second)
	done, err := e.facts.PurgeConnection(e.ctx, banking.PurgeRequest{Connection: conn.ID, Expected: d.Version, At: later,
		Audit: func(p banking.PurgePlan) audit.Event { return banking.PurgeAudit(p, audit.System, "host", later) }})
	if err != nil {
		t.Fatalf("purge after an abandoned run: %v", err)
	}
	if done.RefreshRuns != before["bank_refresh_runs"] || done.Transactions != before["bank_transactions"] {
		t.Errorf("purged %+v", done)
	}
	for _, tb := range tables[:5] {
		if n := e.count(tb); n != 0 {
			t.Errorf("%s has %d rows after the purge", tb, n)
		}
	}
	if n := e.count("audit_log"); n != before["audit_log"]+1 {
		t.Errorf("audit entries %d, want %d", n, before["audit_log"]+1)
	}
}

// TestPurgeRemovesDetailsAndFeeLinks: what Ledger shows for a purged payment
// goes with it, a person's part counted apart (ADR-0121), as do the sorting
// history and the proposals only seen in it. A fee link goes when either side
// does: a person may link a fee to a payment in another bank.
func TestPurgeRemovesDetailsAndFeeLinks(t *testing.T) {
	e := newEnv(t, banking.ModeApp)
	conn, sess := e.connect("s")
	e.importAll(conn, sess, bankingtest.October2026())
	txs := e.eurTransactions(conn)
	here, here2 := txs[0], txs[1]

	// Another bank, with one account and the same kind of payments.
	other, sess2 := e.connect("s2")
	accs, err := e.p.Accounts(e.ctx, sess2.Reference)
	if err != nil {
		t.Fatal(err)
	}
	acc := accs[0]
	acc.ExternalID = "another-account"
	ups, err := e.facts.UpsertAccounts(e.ctx, other.ID, []banking.Account{acc}, e.clock.now)
	if err != nil {
		t.Fatal(err)
	}
	keyed, err := banking.KeyTransactions(bankingtest.Standard().Accounts[0].Transactions)
	if err != nil {
		t.Fatal(err)
	}
	stored, err := e.facts.UpsertTransactions(e.ctx, ups[0].ID, keyed, e.clock.now)
	if err != nil {
		t.Fatal(err)
	}
	there, there2, there3 := stored[0].ID, stored[1].ID, stored[2].ID

	const at = "2026-11-01T09:00:00.000000000Z"
	const run, gone, kept, dismissed = "01JZ0000000000000000000430", "01JZ0000000000000000000410", "01JZ0000000000000000000411", "01JZ0000000000000000000412"
	user := "'user', NULL, 'session', '" + at + "', 'user', ''"
	model := "'system', NULL, 'system', '" + at + "', 'model', 'assistant:test'"
	proposal := "INSERT INTO commitment_proposals (id, series_key, name, amount, currency, every_months, looks_like, state, origin, created_at, updated_at) VALUES ('%s', '%[1]s', 'Gym', '20', 'EUR', 1, 'subscription', '%s', 'rule', '" + at + "', '" + at + "')"
	for _, q := range []string{
		fmt.Sprintf("INSERT INTO transaction_details VALUES ('%s', 'title', 'Mine', %s)", here.ID, user),
		fmt.Sprintf("INSERT INTO transaction_details VALUES ('%s', 'kind', 'purchase', %s)", here.ID, model),
		fmt.Sprintf("INSERT INTO transaction_details VALUES ('%s', 'title', 'Stays', %s)", there, user),
		fmt.Sprintf("INSERT INTO transaction_fee_links VALUES ('%s', '%s', %s)", here.ID, here2.ID, model),
		fmt.Sprintf("INSERT INTO transaction_fee_links VALUES ('%s', '%s', %s)", there, here.ID, user),
		fmt.Sprintf("INSERT INTO transaction_fee_links VALUES ('%s', '%s', %s)", there2, there3, user),
		"INSERT INTO sorting_runs (id, kind, trigger, state, planned, started_by_kind, started_by_via, started_at, ended_at) VALUES ('" + run + "', 'rules', 'person', 'finished', 1, 'system', 'system', '" + at + "', '" + at + "')",
		fmt.Sprintf("INSERT INTO sorting_changes VALUES ('%s', '%s', 'kind', NULL, '\"purchase\"', 'rule:test', 0)", run, here.ID),
		fmt.Sprintf("INSERT INTO assistant_answers (transaction_id, outcome, answered_at) VALUES ('%s', 'unsure', '%s')", here.ID, at),
		// Open alerts about a purged transaction and the bank's own refresh job; one about another bank's payment stays.
		alertRow("0431", "charged_twice", "transaction", string(here.ID)),
		alertRow("0432", "job_failing", "job", "bank_refresh:"+string(conn.ID)),
		alertRow("0433", "charged_twice", "transaction", string(there)),
		fmt.Sprintf(proposal, gone, "open"), fmt.Sprintf(proposal, kept, "open"), fmt.Sprintf(proposal, dismissed, "dismissed"),
		fmt.Sprintf("INSERT INTO commitment_proposal_transactions VALUES ('%s', '%s'), ('%s', '%s'), ('%s', '%s'), ('%s', '%s')", gone, here.ID, kept, here.ID, kept, there, dismissed, here.ID),
	} {
		if err := e.exec(q); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}

	plan, err := storetest.PurgeConnection(e.ctx, e.db, conn.ID, e.clock.now)
	if err != nil {
		t.Fatal(err)
	}
	// Derived: a kind, a fee link, a change, an answer and three proposal payments.
	if plan.Removed.TransactionDetails != 2 || plan.Removed.Total() != 2 || plan.DerivedDetails != 7 {
		t.Errorf("plan removed %+v, derived details %d", plan.Removed, plan.DerivedDetails)
	}
	for table, want := range map[string]int{"transaction_details": 1, "transaction_fee_links": 1, "sorting_changes": 0, "sorting_runs": 1, "assistant_answers": 0, "commitment_proposal_transactions": 1, "commitment_proposals": 2} {
		if n := e.count(table); n != want {
			t.Errorf("%s has %d rows after the purge, want %d", table, n, want)
		}
	}
	if n := e.count("commitment_proposals WHERE id = '" + gone + "'"); n != 0 {
		t.Error("an open proposal without payments was kept")
	}
	if plan.ResolvedAlerts != 2 || e.count("alerts WHERE state = 'resolved'") != 2 || e.count("alerts WHERE state = 'open' AND object_id = '"+string(there)+"'") != 1 {
		t.Errorf("alerts resolved: %d", plan.ResolvedAlerts)
	}
}

// alertRow is an open alert about an object.
func alertRow(id, kind, objectType, objectID string) string {
	return fmt.Sprintf("INSERT INTO alerts (id, kind, object_type, object_id, dedupe_key, facts, message, state, created_at)"+
		" VALUES ('01JZ000000000000000000%s', '%s', '%s', '%s', '%[1]s', '{}', 'Look.', 'open', '2026-11-01T09:00:00.000000000Z')", id, kind, objectType, objectID)
}
