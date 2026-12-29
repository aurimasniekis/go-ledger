package matches_test

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/matches"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/occurrences"
	"github.com/aurimasniekis/go-ledger/internal/domain/payments"
	"github.com/aurimasniekis/go-ledger/internal/store"
	"github.com/aurimasniekis/go-ledger/internal/store/storetest"
)

// Purge of bank facts (decision D8, ADR-0082) against payment matches,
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

// txs returns every EUR transaction with the description, in id order.
func (f *fixture) txs(description string) []banking.StoredTransaction {
	f.t.Helper()
	accs, err := f.facts.Accounts(f.ctx, f.conn.ID)
	if err != nil {
		f.t.Fatal(err)
	}
	var out []banking.StoredTransaction
	for _, a := range accs {
		list, err := f.facts.Transactions(f.ctx, a.ID)
		if err != nil {
			f.t.Fatal(err)
		}
		for _, t := range list {
			if t.Description == description {
				out = append(out, t)
			}
		}
	}
	return out
}

func (f *fixture) suggest(t banking.StoredTransaction, o occurrences.Occurrence, amount string, origin matches.Origin) matches.Match {
	f.t.Helper()
	ch, err := f.ms.Create(f.ctx, audit.System, matches.New{TransactionID: t.ID, OccurrenceID: o.ID, Amount: money.MustParse(amount, "EUR"), Origin: origin, State: matches.StateSuggested})
	if err != nil {
		f.t.Fatalf("suggest %s: %v", amount, err)
	}
	return ch.Match
}

// dump is a digest of every row a purge could touch, to show that a dry run
// writes nothing.
func (f *fixture) dump() string {
	f.t.Helper()
	var out []string
	for _, q := range []string{
		"SELECT group_concat(id || ':' || coalesce(transaction_id, '-') || ':' || state || ':' || version, ',') FROM (SELECT * FROM payment_matches ORDER BY id)",
		"SELECT group_concat(id || ':' || version, ',') FROM (SELECT * FROM commitment_occurrences ORDER BY id)",
		"SELECT count(*) || '/' || coalesce(max(rowid), 0) FROM payment_match_events",
		"SELECT count(*) FROM bank_transactions", "SELECT count(*) FROM bank_accounts", "SELECT count(*) FROM merchant_reviews",
		"SELECT count(*) FROM category_assignments", "SELECT count(*) FROM label_assignments", "SELECT count(*) FROM bucket_members",
		"SELECT count(*) FROM audit_log", "SELECT group_concat(state, ',') FROM decision_suggestions",
	} {
		var s sql.NullString
		if err := f.db.ReadTx(f.ctx, func(ctx context.Context, tx *sql.Tx) error { return tx.QueryRowContext(ctx, q).Scan(&s) }); err != nil {
			f.t.Fatal(err)
		}
		out = append(out, s.String)
	}
	return strings.Join(out, "|")
}

// TestPurgeSnapshotsMatchesAndKeepsPaidHistory is the operator's policy
// (ADR-0082, "evidence snapshot, then purge"): a connection with confirmed,
// tolerance-confirmed and replacing matches, a reversed and a rejected match,
// a suggestion a person acted on, a derived suggestion and the person's
// merchant and organisation decisions is purged. The dry run writes nothing;
// afterwards every occurrence's payment state is what it was, paid ones note
// the purged evidence, the kept matches carry the snapshot and their history,
// the person's decisions are gone and counted, and the database is intact.
func TestPurgeSnapshotsMatchesAndKeepsPaidHistory(t *testing.T) {
	f := newFixture(t)
	// Paid evidence: a tolerance confirmation (12.99 of 13.49, tolerance 0.50),
	// a confirmation replacing a manual payment, and a plain confirmation.
	streamingSuggestion, streaming := f.suggestion()
	streamingMatch := f.confirmAs(alice, streamingSuggestion)
	rent := f.occurrence(f.commitment("800.00", "EUR", 2).ID, "2026-10")
	recorded := f.record(rent, "800.00")
	rentMatch, err := f.replacing(alice, f.suggest(f.tx("RENT 2026-10"), rent, "800.00", matches.OriginAutoRule), false, recorded.ID)
	if err != nil {
		t.Fatal(err)
	}
	coffees := f.txs("COFFEE KIOSK")
	coffee := f.occurrence(f.commitment("3.50", "EUR", 7).ID, "2026-10")
	coffeeMatch := f.mustMatch(coffees[0], coffee, "3.50")
	// History: a reversed match and a person's rejection on one transaction.
	london := f.tx("CARD PURCHASE LONDON")
	refund := f.occurrence(f.commitment("20.00", "EUR", 12).ID, "2026-10")
	reversed := f.mustMatch(london, refund, "20.00")
	if _, err := f.ms.Reverse(f.ctx, alice, reversed.ID, reversed.Version, reason("refunded")); err != nil {
		t.Fatal(err)
	}
	fee := f.occurrence(f.commitment("3.17", "EUR", 12).ID, "2026-10")
	modelGuess := f.suggest(london, fee, "3.17", matches.OriginModel)
	if _, err := f.ms.Reject(f.ctx, alice, modelGuess.ID, modelGuess.Version, nil); err != nil {
		t.Fatal(err)
	}
	// A suggestion a person acted on (confirmed, then unconfirmed).
	snack := f.occurrence(f.commitment("3.50", "EUR", 8).ID, "2026-10")
	touched := f.confirmAs(alice, f.suggest(coffees[1], snack, "3.50", matches.OriginAutoRule))
	if _, err := f.ms.Unconfirm(f.ctx, alice, touched.ID, touched.Version, nil); err != nil {
		t.Fatal(err)
	}
	// A derived suggestion on a pending transaction.
	hotel := f.occurrence(f.commitment("70.00", "EUR", 30).ID, "2026-10")
	f.suggest(f.tx("HOTEL HOLD"), hotel, "70.00", matches.OriginAutoRule)
	// The person's merchant and organisation decisions on the purged facts.
	accs, err := f.facts.Accounts(f.ctx, f.conn.ID)
	if err != nil {
		t.Fatal(err)
	}
	at := store.Timestamp{Time: t0}
	f.mustExec("INSERT INTO merchant_reviews (transaction_id, decision, name, decided_kind, decided_user, decided_via, decided_at) VALUES (?, 'rejected', '', 'user', ?, 'session', ?)",
		string(coffees[0].ID), alice.UserID, at)
	f.mustExec("INSERT INTO category_assignments (object_type, object_id, transaction_id, category_id, origin, set_by_kind, set_by_user, set_by_via, set_at) VALUES ('transaction', ?, ?, NULL, 'user', 'user', ?, 'session', ?)",
		string(coffees[0].ID), string(coffees[0].ID), alice.UserID, at)
	f.mustExec("INSERT INTO labels (id, name, name_key, created_at, updated_at) VALUES ('01JZ00000000000000000000T1', 'Travel', 'travel', ?, ?)", at, at)
	f.mustExec("INSERT INTO label_assignments (object_type, object_id, transaction_id, label_id, origin, set_by_kind, set_by_user, set_by_via, set_at) VALUES ('transaction', ?, ?, '01JZ00000000000000000000T1', 'user', 'user', ?, 'session', ?)",
		string(london.ID), string(london.ID), alice.UserID, at)
	f.mustExec("INSERT INTO buckets (id, name, name_key, created_at, updated_at) VALUES ('01JZ00000000000000000000B1', 'Daily', 'daily', ?, ?)", at, at)
	f.mustExec("INSERT INTO bucket_members (bucket_id, object_type, object_id, account_id, added_by_kind, added_by_user, added_by_via, added_at) VALUES ('01JZ00000000000000000000B1', 'account', ?, ?, 'user', ?, 'session', ?)",
		string(accs[0].ID), string(accs[0].ID), alice.UserID, at)

	occs := map[string]occurrences.Occurrence{"streaming": streaming, "rent": rent, "coffee": coffee, "refund": refund, "fee": fee, "snack": snack, "hotel": hotel}
	before := map[string]payments.State{}
	for name, o := range occs {
		before[name] = f.state(o)
	}
	for _, name := range []string{"streaming", "rent", "coffee"} {
		if before[name].Status != payments.StatusPaid {
			t.Fatalf("%s is not paid before the purge: %+v", name, before[name])
		}
	}
	if before["streaming"].Shortfall.String() != "0.50 EUR" {
		t.Fatalf("streaming before: %+v", before["streaming"])
	}
	keptEvents := f.count("SELECT count(*) FROM payment_match_events")
	derivedEvents := f.count("SELECT count(*) FROM payment_match_events e JOIN payment_matches m ON m.id = e.match_id WHERE m.occurrence_id = ?", hotel.ID)

	// The dry run reports and writes nothing.
	if _, err := f.facts.DisconnectConnection(f.ctx, f.conn.ID, f.conn.Version, purgeAt); err != nil {
		t.Fatal(err)
	}
	digest := f.dump()
	plan, err := f.facts.PlanPurge(f.ctx, f.conn.ID, purgeAt, 0)
	if err != nil {
		t.Fatal(err)
	}
	if f.dump() != digest {
		t.Error("the dry run changed the database")
	}
	want := banking.PurgeSnapshots{PaidEvidence: 3, Tolerance: 1, Replacing: 1, History: 2, ClosedSuggestions: 1}
	if plan.Snapshots != want || plan.DerivedMatches != 1 || plan.Occurrences != 6 || plan.Refusal() != nil ||
		plan.Removed != (banking.PurgeRemovals{MerchantDecisions: 1, Assignments: 2, BucketMembers: 1}) {
		t.Fatalf("plan %+v", plan)
	}
	// What the snapshot must hold, read from the facts before they go.
	coffeeTx := coffees[0]

	got, err := storetest.PurgeConnection(f.ctx, f.db, f.conn.ID, purgeAt)
	if err != nil {
		t.Fatalf("purge: %v", err)
	}
	if got.Snapshots != plan.Snapshots || got.Removed != plan.Removed || got.DerivedMatches != 1 {
		t.Errorf("purged %+v, planned %+v", got, plan)
	}
	f.integrity()
	for table, n := range map[string]int{"bank_connections": 0, "bank_transactions": 0, "bank_accounts": 0, "merchant_reviews": 0,
		"category_assignments": 0, "label_assignments": 0, "bucket_members": 0, "labels": 1, "buckets": 1, "manual_payments": 1, "payment_matches": 6} {
		if c := f.count("SELECT count(*) FROM " + table); c != n {
			t.Errorf("%s: %d rows after the purge, want %d", table, c, n)
		}
	}
	if n := f.count("SELECT count(*) FROM payment_matches WHERE transaction_id IS NOT NULL OR evidence_purged_at IS NULL"); n != 0 {
		t.Errorf("%d kept matches without a snapshot", n)
	}
	// History entries stay: the derived suggestion's go with it, the closed
	// suggestion gains one.
	if n := f.count("SELECT count(*) FROM payment_match_events"); n != keptEvents-derivedEvents+1 {
		t.Errorf("%d history entries after the purge, want %d", n, keptEvents-derivedEvents+1)
	}

	// Every occurrence's payment state is what it was; paid ones note it.
	for name, o := range occs {
		st := f.state(o)
		if !sameState(st, before[name]) {
			t.Errorf("%s after the purge: %+v, before %+v", name, st, before[name])
		}
		wantPurged := 0
		if name == "streaming" || name == "rent" || name == "coffee" {
			wantPurged = 1
		}
		if st.PurgedEvidenceCount != wantPurged || (wantPurged == 1 && !st.EvidencePurgedAt.Equal(purgeAt)) {
			t.Errorf("%s purged evidence %d at %v, want %d", name, st.PurgedEvidenceCount, st.EvidencePurgedAt, wantPurged)
		}
	}
	if m := f.manual(rent); m[recorded.ID] != rentMatch.Match.ID {
		t.Errorf("the manual payment is no longer replaced: %+v", m)
	}

	// The kept matches: snapshot, no bank text, history, frozen.
	cm, err := f.ms.Get(f.ctx, coffeeMatch.ID)
	if err != nil {
		t.Fatal(err)
	}
	if cm.Purged == nil || cm.TransactionID != "" || cm.Transaction.ID != "" || cm.Transaction.Description != "" || !cm.CountsAsEvidence() || cm.NeedsReview() {
		t.Fatalf("coffee match after the purge: %+v", cm)
	}
	if cm.Purged.Amount.String() != coffeeTx.Amount.String() || cm.Purged.BookingDate != coffeeTx.BookingDate || cm.Purged.Provider != coffeeTx.Provider ||
		!cm.Purged.Counted || !cm.Purged.PurgedAt.Equal(purgeAt) || cm.Version != coffeeMatch.Version+1 || len(cm.History) != len(coffeeMatch.History) {
		t.Errorf("coffee snapshot %+v (version %d, history %d), transaction %+v", cm.Purged, cm.Version, len(cm.History), coffeeTx)
	}
	if sm, _ := f.ms.Get(f.ctx, streamingMatch.ID); sm.Purged == nil || sm.State != matches.StateConfirmed {
		t.Errorf("streaming match after the purge: %+v", sm)
	}
	if a, c := f.tolerance(streamingMatch.ID); a == nil || *a != "0.50" || c == nil || *c != "EUR" {
		t.Errorf("tolerance record lost: %v %v", a, c)
	}
	rv, _ := f.ms.Get(f.ctx, reversed.ID)
	if rv.State != matches.StateReversed || rv.Purged == nil || rv.CountsAsEvidence() {
		t.Errorf("reversed match after the purge: %+v", rv)
	}
	closed, _ := f.ms.Get(f.ctx, touched.ID)
	last := closed.History[len(closed.History)-1]
	if closed.State != matches.StateRejected || closed.Purged == nil || closed.DecidedBy == nil || closed.DecidedBy.Kind != audit.ActorSystem ||
		closed.Reason == nil || *closed.Reason != "bank evidence purged on 2026-11-02" || last.Action != matches.ActionRejected || last.By.Kind != audit.ActorSystem {
		t.Errorf("closed suggestion: %+v, last event %+v", closed, last)
	}
	if _, err := f.ms.Unmatch(f.ctx, alice, cm.ID, cm.Version, nil); !errors.Is(err, matches.ErrEvidencePurged) {
		t.Errorf("unmatch of a purged match: %v, want ErrEvidencePurged", err)
	}
	if _, err := f.ms.Reverse(f.ctx, alice, cm.ID, cm.Version, nil); !errors.Is(err, matches.ErrEvidencePurged) {
		t.Errorf("reverse of a purged match: %v, want ErrEvidencePurged", err)
	}
	// The database itself refuses to change a snapshot or a detached match.
	for _, q := range []string{
		"UPDATE payment_matches SET reason = 'edited' WHERE id = ?",
		"UPDATE payment_matches SET evidence_amount = '-1.00' WHERE id = ?",
		"UPDATE payment_matches SET transaction_id = (SELECT id FROM bank_transactions LIMIT 1) WHERE id = ?",
	} {
		if err := f.exec(q, cm.ID); err == nil {
			t.Errorf("%s: allowed on a purged match", q)
		}
	}

	// The audit entry counts what was snapshotted and removed, with no bank text.
	var details string
	if err := f.db.ReadTx(f.ctx, func(ctx context.Context, tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "SELECT details FROM audit_log WHERE action = 'bank_connection.purged' AND target_id = ?", string(f.conn.ID)).Scan(&details)
	}); err != nil {
		t.Fatalf("audit entry: %v", err)
	}
	for _, w := range []string{`"snapshots_paid":"3"`, `"snapshots_tolerance":"1"`, `"snapshots_replacing":"1"`, `"snapshots_history":"2"`,
		`"suggestions_closed":"1"`, `"derived_matches":"1"`, `"occurrences":"6"`, `"merchant_decisions_removed":"1"`,
		`"assignments_removed":"2"`, `"bucket_members_removed":"1"`} {
		if !strings.Contains(details, w) {
			t.Errorf("audit details %s lack %s", details, w)
		}
	}
	for _, leak := range []string{"COFFEE", "LONDON", "3.50", "800.00"} {
		if strings.Contains(details, leak) {
			t.Errorf("audit details %s name %q", details, leak)
		}
	}

	// The occurrences stay paid for regeneration too (C2): deleting the
	// commitment is still refused.
	if _, err := f.cs.Get(f.ctx, coffee.CommitmentID); err != nil {
		t.Fatal(err)
	}
}

// TestPurgeKeepsANotCountingConfirmationNotCounting: a confirmed replacing
// match whose transaction the provider no longer reports does not count and
// its manual payment counts again (X5c). After the purge the snapshot
// records that, so the same evidence counts: nothing flips to paid or unpaid.
func TestPurgeKeepsANotCountingConfirmationNotCounting(t *testing.T) {
	f := newFixture(t)
	rent := f.occurrence(f.commitment("800.00", "EUR", 2).ID, "2026-10")
	recorded := f.record(rent, "800.00")
	ch, err := f.replacing(alice, f.suggest(f.tx("RENT 2026-10"), rent, "800.00", matches.OriginAutoRule), false, recorded.ID)
	if err != nil {
		t.Fatal(err)
	}
	f.markGone(f.tx("RENT 2026-10"))
	before := f.state(rent)
	if before.Status != payments.StatusPaid || before.ManualEvidenceCount != 1 || before.BankEvidenceCount != 0 {
		t.Fatalf("before: %+v", before)
	}
	plan, err := storetest.PurgeConnection(f.ctx, f.db, f.conn.ID, purgeAt)
	if err != nil {
		t.Fatal(err)
	}
	if plan.Snapshots.PaidEvidence != 0 || plan.Snapshots.History != 1 {
		t.Errorf("plan %+v", plan.Snapshots)
	}
	after := f.state(rent)
	if !sameState(after, before) || after.ManualEvidenceCount != 1 || after.BankEvidenceCount != 0 || after.PurgedEvidenceCount != 0 {
		t.Errorf("after: %+v, before %+v", after, before)
	}
	m, _ := f.ms.Get(f.ctx, ch.Match.ID)
	if m.Purged == nil || m.Purged.Counted || m.CountsAsEvidence() || m.State != matches.StateConfirmed {
		t.Errorf("match after the purge: %+v", m)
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
	// Alerts about its transactions, accounts and refresh job go too; one
	// about something else stays.
	for i, about := range [][2]string{{"transaction", string(f.tx("COFFEE KIOSK").ID)}, {"bank_account", string(accs[0].ID)},
		{"job", "bank_refresh:" + string(f.conn.ID)}, {"job", "exchange_rates"}} {
		f.mustExec("INSERT INTO alerts (id, kind, object_type, object_id, dedupe_key, facts, message, created_at) VALUES (?, 'job_failing', ?, ?, ?, '{}', 'x', ?)",
			fmt.Sprintf("01JZ00000000000000000000B%d", i), about[0], about[1], fmt.Sprintf("k%d", i), created)
	}
	rentBefore, streamingBefore, coffeeBefore := f.state(rent), f.state(streaming), f.state(coffee)
	if rentBefore.Status != payments.StatusPaid || streamingBefore.Status == payments.StatusPaid {
		t.Fatalf("before: rent %+v streaming %+v", rentBefore, streamingBefore)
	}
	txs := f.count("SELECT count(*) FROM bank_transactions")

	plan, err := storetest.PurgeConnection(f.ctx, f.db, f.conn.ID, purgeAt)
	if err != nil {
		t.Fatal(err)
	}
	if plan.Transactions != txs || plan.DerivedMatches != 2 || plan.SupersededSuggestions != 2 || plan.ResolvedAlerts != 4 || plan.Snapshots.Total() != 0 || plan.RefreshRuns != 1 {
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
	if n := f.count("SELECT count(*) FROM alerts WHERE state = 'resolved' AND closed_at IS NOT NULL"); n != 4 {
		t.Errorf("%d alerts about the purged bank resolved, want 4", n)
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
	for _, want := range []string{`"by":"host"`, `"derived_matches":"2"`, `"suggestions_superseded":"2"`, `"alerts_resolved":"4"`} {
		if !strings.Contains(details, want) {
			t.Errorf("audit details %s lack %s", details, want)
		}
	}
	f.integrity()
}
