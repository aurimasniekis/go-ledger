package bankfacts_test

import (
	"errors"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking/bankingtest"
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
