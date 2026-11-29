package matches_test

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"testing"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/matches"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/payments"
	"github.com/aurimasniekis/go-ledger/internal/store"
	"github.com/aurimasniekis/go-ledger/internal/store/storetest"
)

// Purge of bank facts (decision D8, ADR-0081) against payment matches,
// occurrence payment state, decision suggestions and alerts.

func (f *fixture) count(query string, args ...any) int {
	f.t.Helper()
	var n int
	if err := f.db.ReadTx(f.ctx, func(ctx context.Context, tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, query, args...).Scan(&n)
	}); err != nil {
		f.t.Fatal(err)
	}
	return n
}

// integrity fails the test on any foreign-key violation or corruption.
func (f *fixture) integrity() {
	f.t.Helper()
	if n := f.count("SELECT count(*) FROM pragma_foreign_key_check"); n != 0 {
		f.t.Errorf("%d foreign-key violations", n)
	}
	var ok string
	if err := f.db.ReadTx(f.ctx, func(ctx context.Context, tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "PRAGMA integrity_check").Scan(&ok)
	}); err != nil || ok != "ok" {
		f.t.Errorf("integrity_check: %q %v", ok, err)
	}
}

// TestPurgeRefusedByMatchesThatAreUserData: a person's confirmed match (paid
// evidence) and a person's rejection both block the purge; nothing is
// deleted, detached or changed, and the paid occurrence stays paid.
func TestPurgeRefusedByMatchesThatAreUserData(t *testing.T) {
	f := newFixture(t)
	streaming := f.occurrence(f.commitment("12.99", "EUR", 5).ID, "2026-10")
	rent := f.occurrence(f.commitment("800.00", "EUR", 2).ID, "2026-10")
	coffee := f.occurrence(f.commitment("3.50", "EUR", 7).ID, "2026-10")
	f.mustMatch(f.tx("STREAMING SERVICE"), streaming, "12.99")
	if _, err := f.ms.Create(f.ctx, audit.System, matches.New{TransactionID: f.tx("RENT 2026-10").ID, OccurrenceID: rent.ID,
		Amount: money.MustParse("800.00", "EUR"), Origin: matches.OriginAutoRule, State: matches.StateSuggested}); err != nil {
		t.Fatal(err)
	}
	s, err := f.ms.Create(f.ctx, audit.System, matches.New{TransactionID: f.tx("COFFEE KIOSK").ID, OccurrenceID: coffee.ID,
		Amount: money.MustParse("3.50", "EUR"), Origin: matches.OriginModel, State: matches.StateSuggested})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.ms.Reject(f.ctx, alice, s.Match.ID, s.Match.Version, nil); err != nil {
		t.Fatal(err)
	}
	if st := f.state(streaming); st.Status != payments.StatusPaid {
		t.Fatalf("before: %+v", st)
	}
	before := f.count("SELECT count(*) FROM bank_transactions")

	plan, err := f.facts.PlanPurge(f.ctx, f.conn.ID, purgeAt, 0)
	if err != nil {
		t.Fatal(err)
	}
	if plan.DerivedMatches != 1 || plan.Blockers.PaidEvidence != 1 || plan.Blockers.MatchDecisions != 1 || plan.Blockers.Total() != 2 {
		t.Errorf("plan %+v", plan)
	}
	got, err := storetest.PurgeConnection(f.ctx, f.db, f.conn.ID, purgeAt)
	if !errors.Is(err, banking.ErrPurgeBlocked) {
		t.Fatalf("purge: %v, want ErrPurgeBlocked", err)
	}
	if got.Blockers != plan.Blockers || got.Connection.Status != banking.ConnectionDisconnected {
		t.Errorf("refused plan %+v", got)
	}
	if n := f.count("SELECT count(*) FROM payment_matches"); n != 3 {
		t.Errorf("%d matches after a refused purge, want 3", n)
	}
	if f.count("SELECT count(*) FROM bank_transactions") != before || f.count("SELECT count(*) FROM bank_connections") != 1 {
		t.Error("a refused purge deleted bank facts")
	}
	if n := f.count("SELECT count(*) FROM audit_log WHERE action = 'bank_connection.purged'"); n != 0 {
		t.Errorf("a refused purge was audited %d times", n)
	}
	if st := f.state(streaming); st.Status != payments.StatusPaid {
		t.Errorf("after a refused purge: %+v", st)
	}

	// Unmatching does not open the way: the history of a confirmed match is
	// never deleted, so paid history stays and keeps blocking.
	m, _ := f.ms.List(f.ctx, matches.ListFilter{OccurrenceIDs: []string{streaming.ID}})
	if _, err := f.ms.Unmatch(f.ctx, alice, m[0].ID, m[0].Version, nil); err != nil {
		t.Fatal(err)
	}
	if plan, _ = f.facts.PlanPurge(f.ctx, f.conn.ID, purgeAt, 0); plan.Blockers.Total() == 0 {
		t.Errorf("an unmatched confirmed match no longer blocks: %+v", plan.Blockers)
	}
	f.integrity()
}

// TestPurgeRemovesDerivedRowsAndKeepsPaidOccurrences: with only derived rows
// on the facts, the purge deletes them with the facts, supersedes pending
// suggestions, resolves the connection's alerts and writes one audit entry;
// a manually paid occurrence stays paid, one that only had a suggestion
// keeps its status, and no foreign key dangles.
func TestPurgeRemovesDerivedRowsAndKeepsPaidOccurrences(t *testing.T) {
	f := newFixture(t)
	rent := f.occurrence(f.commitment("800.00", "EUR", 2).ID, "2026-10")
	streaming := f.occurrence(f.commitment("12.99", "EUR", 5).ID, "2026-10")
	coffee := f.occurrence(f.commitment("3.50", "EUR", 7).ID, "2026-10")
	if _, _, err := f.ps.RecordManual(f.ctx, alice, rent.ID, payments.NewManual{Amount: money.MustParse("800.00", "EUR"), PaidOn: d("2026-10-02")}, d("2026-11-01")); err != nil {
		t.Fatal(err)
	}
	if _, err := f.ms.Create(f.ctx, audit.System, matches.New{TransactionID: f.tx("STREAMING SERVICE").ID, OccurrenceID: streaming.ID,
		Amount: money.MustParse("12.99", "EUR"), Origin: matches.OriginAutoRule, State: matches.StateSuggested}); err != nil {
		t.Fatal(err)
	}
	dropped, err := f.ms.Create(f.ctx, audit.System, matches.New{TransactionID: f.tx("COFFEE KIOSK").ID, OccurrenceID: coffee.ID,
		Amount: money.MustParse("3.50", "EUR"), Origin: matches.OriginAutoRule, State: matches.StateSuggested})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.ms.Reject(f.ctx, audit.System, dropped.Match.ID, dropped.Match.Version, nil); err != nil {
		t.Fatal(err)
	}
	accs, err := f.facts.Accounts(f.ctx, f.conn.ID)
	if err != nil {
		t.Fatal(err)
	}
	created := store.Timestamp{Time: t0}
	suggest := func(id, objectType, objectID string) {
		f.mustExec("INSERT INTO decision_suggestions (id, task, provider, model, object_type, object_id, decision, auto_apply, created_at) VALUES (?, 'categorisation', 'openai', 'm', ?, ?, '{}', 0, ?)",
			id, objectType, objectID, created)
	}
	suggest("01JZ00000000000000000000S1", "transaction", string(f.tx("COFFEE KIOSK").ID))
	suggest("01JZ00000000000000000000S2", "account", string(accs[0].ID))
	suggest("01JZ00000000000000000000S3", "merchant", "01JZ00000000000000000000M1")
	f.mustExec("INSERT INTO alerts (id, kind, object_type, object_id, dedupe_key, facts, message, created_at) VALUES ('01JZ00000000000000000000A1', 'consent_expiring', 'bank_connection', ?, 'consent:x', '{}', 'Consent expires soon', ?)",
		string(f.conn.ID), created)
	rentBefore, streamingBefore, coffeeBefore := f.state(rent), f.state(streaming), f.state(coffee)
	if rentBefore.Status != payments.StatusPaid || streamingBefore.Status == payments.StatusPaid {
		t.Fatalf("before: rent %+v streaming %+v", rentBefore, streamingBefore)
	}
	txs := f.count("SELECT count(*) FROM bank_transactions")

	plan, err := storetest.PurgeConnection(f.ctx, f.db, f.conn.ID, purgeAt)
	if err != nil {
		t.Fatal(err)
	}
	if plan.Transactions != txs || plan.DerivedMatches != 2 || plan.SupersededSuggestions != 2 || plan.ResolvedAlerts != 1 || plan.Blockers.Total() != 0 || plan.RefreshRuns != 1 {
		t.Errorf("plan %+v", plan)
	}
	for table, want := range map[string]int{
		"bank_connections": 0, "bank_accounts": 0, "bank_transactions": 0, "bank_balance_snapshots": 0, "bank_refresh_runs": 0, "bank_account_sync": 0,
		"payment_matches": 0, "payment_match_events": 0, "payment_match_rules": 0, "manual_payments": 1, "commitment_occurrences": f.count("SELECT count(*) FROM commitment_occurrences"),
	} {
		if n := f.count("SELECT count(*) FROM " + table); n != want {
			t.Errorf("%s: %d rows after the purge, want %d", table, n, want)
		}
	}
	if n := f.count("SELECT count(*) FROM decision_suggestions WHERE state = 'superseded' AND decided_at IS NOT NULL AND version = 2"); n != 2 {
		t.Errorf("%d superseded suggestions, want 2", n)
	}
	if n := f.count("SELECT count(*) FROM decision_suggestions WHERE id = '01JZ00000000000000000000S3' AND state = 'pending'"); n != 1 {
		t.Error("a suggestion about something else changed")
	}
	if n := f.count("SELECT count(*) FROM alerts WHERE state = 'resolved' AND closed_at IS NOT NULL"); n != 1 {
		t.Error("the connection's alert is not resolved")
	}
	// Paid history and statuses: the manual payment still pays rent; the
	// occurrences that only had suggestions are as they were.
	if st := f.state(rent); st.Status != rentBefore.Status || st.Status != payments.StatusPaid {
		t.Errorf("rent after the purge: %+v", st)
	}
	if st := f.state(streaming); st.Status != streamingBefore.Status {
		t.Errorf("streaming after the purge: %+v, before %+v", st, streamingBefore)
	}
	if st := f.state(coffee); st.Status != coffeeBefore.Status {
		t.Errorf("coffee after the purge: %+v, before %+v", st, coffeeBefore)
	}
	// One audit entry, by the host, with the counts; the audit entries of
	// the deleted suggestions stay.
	var details string
	if err := f.db.ReadTx(f.ctx, func(ctx context.Context, tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "SELECT details FROM audit_log WHERE action = 'bank_connection.purged' AND target_id = ? AND actor_kind = 'system'", string(f.conn.ID)).Scan(&details)
	}); err != nil {
		t.Fatalf("audit entry: %v", err)
	}
	for _, want := range []string{`"by":"host"`, `"derived_matches":"2"`, `"suggestions_superseded":"2"`, `"alerts_resolved":"1"`} {
		if !strings.Contains(details, want) {
			t.Errorf("audit details %s lack %s", details, want)
		}
	}
	f.integrity()
}
