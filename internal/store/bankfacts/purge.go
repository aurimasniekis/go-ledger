package bankfacts

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/store"
	sqlite "modernc.org/sqlite"
	sqlite3 "modernc.org/sqlite/lib"
)

// ---- purge (decision D8, ADR-0013 point 8, ADR-0082) ----

// The rows a purge of connection ?1 touches. Every query names the
// connection as ?1 so the plan and the purge read the same sets.
var (
	purgeAccounts     = "SELECT pa.id FROM bank_accounts pa WHERE pa.connection_id = ?1"
	purgeTransactions = "SELECT pt.id FROM bank_transactions pt WHERE pt.account_id IN (" + purgeAccounts + ")"

	// A derived payment match is one only automation ever touched: a
	// suggestion a rule or a model made, or a suggestion the engine itself
	// dropped, with no history entry by a person or a token. It is not
	// evidence (ADR-0035) and the engine can make it again: it is deleted.
	// Every other match on the purged transactions is kept with an evidence
	// snapshot (ADR-0082).
	derivedMatch = "m.transaction_id IN (" + purgeTransactions + ") AND m.origin <> 'user'" +
		" AND (m.state = 'suggested' OR (m.state = 'rejected' AND m.decided_by_kind = 'system'))" +
		" AND NOT EXISTS (SELECT 1 FROM payment_match_events e WHERE e.match_id = m.id AND e.actor_kind <> 'system')"

	// A kept match: on a purged transaction and not derived.
	keptMatch = "m.transaction_id IN (" + purgeTransactions + ") AND NOT (" + derivedMatch + ")"

	// The transaction t of a match counts as money moved (ADR-0020 point 7);
	// the snapshot records it so the match counts exactly as before.
	countableT = CountableSQL("t")

	// A confirmed match also counts while its transaction is pending: a person
	// confirmed it (ADR-0128).
	evidenceT = "(m.bank_state IS NOT 'already_paid' AND (" + countableT + " OR (m.state = 'confirmed' AND " + PendingSQL("t") + ")))"

	// Kept confirmed matches that are payment evidence now.
	paidEvidenceMatch = keptMatch + " AND m.state = 'confirmed' AND EXISTS (SELECT 1 FROM bank_transactions t WHERE t.id = m.transaction_id AND " + evidenceT + ")"

	// Categories and labels on a purged transaction or account.
	onPurgedObject = "(transaction_id IN (" + purgeTransactions + ") OR account_id IN (" + purgeAccounts + "))"

	// Fee links with a purged transaction on either side.
	purgedFeeLink = "(fee_id IN (" + purgeTransactions + ") OR payment_id IN (" + purgeTransactions + "))"

	// Pending decision suggestions about a purged transaction or account.
	pendingSuggestion = "state = 'pending' AND ((object_type = 'transaction' AND object_id IN (" + purgeTransactions + "))" +
		" OR (object_type = 'account' AND object_id IN (" + purgeAccounts + ")))"

	// Links of expected income (a) to a purged transaction that count now.
	arrivedIncome = "a.state = 'confirmed' AND EXISTS (SELECT 1 FROM bank_transactions t WHERE t.id = a.transaction_id AND t.account_id IN (" + purgeAccounts + ") AND " + countableT + ")"

	// Open alerts about the connection, its accounts, their transactions, and
	// the job that refreshes it (ADR-0125).
	openPurgedAlert = "state = 'open' AND ((object_type = 'bank_connection' AND object_id = ?1)" +
		" OR (object_type = 'bank_account' AND object_id IN (" + purgeAccounts + "))" +
		" OR (object_type = 'transaction' AND object_id IN (" + purgeTransactions + "))" +
		" OR (object_type = 'job' AND object_id = 'bank_refresh:' || ?1))"
)

// purgeReferences is every table with a foreign key to a bank table and what
// the purge does with its rows. A schema test fails when a migration adds a
// reference that is not listed here, so a new kind of user data cannot be
// silently deleted or silently block every purge.
var purgeReferences = map[string]string{
	"bank_accounts":                    "bank fact: deleted",
	"bank_balance_snapshots":           "bank fact: deleted",
	"bank_transactions":                "bank fact: deleted (superseded_by links cleared first)",
	"bank_refresh_runs":                "refresh bookkeeping: deleted",
	"bank_account_sync":                "refresh bookkeeping: deleted",
	"merchant_enrichments":             "derived (ADR-0051): deleted",
	"category_assignments":             "rule or model origin deleted (derived); user origin removed and counted in the audit entry (ADR-0082)",
	"label_assignments":                "rule or model origin deleted (derived); user origin removed and counted in the audit entry (ADR-0082)",
	"payment_matches":                  "derived suggestions deleted; every other match detached and kept with an evidence snapshot (ADR-0082)",
	"merchant_reviews":                 "user decision: removed and counted in the audit entry (ADR-0082)",
	"bucket_members":                   "user decision: removed and counted in the audit entry (ADR-0082)",
	"bank_account_purposes":            "user choice of an account's purpose (B8a): removed and counted in the audit entry (ADR-0082)",
	"transaction_transfer_marks":       "user decision: removed and counted in the audit entry (ADR-0082, ADR-0088)",
	"transaction_details":              "rule or model origin deleted (derived); user origin removed and counted in the audit entry (ADR-0082, ADR-0121)",
	"transaction_fee_links":            "as transaction_details, for a fee or a payment that goes",
	"sorting_changes":                  "derived (ADR-0122): deleted, so a run can no longer be undone for these transactions",
	"assistant_answers":                "derived (ADR-0122): deleted",
	"expected_incomes":                 "user entry (ADR-0126): kept without its account",
	"expected_income_arrivals":         "a link that counts keeps amount, currency and date without its transaction; a refusal, or a link that no longer counts, removed; both counted in the audit entry",
	"commitment_proposal_transactions": "derived (ADR-0124): deleted, with every open proposal left without a payment",
}

// purgeCounts are the plan's counting queries; the only argument is the
// connection id.
var purgeCounts = []struct {
	field func(*banking.PurgePlan) *int
	query string
}{
	{func(p *banking.PurgePlan) *int { return &p.Accounts }, "SELECT count(*) FROM bank_accounts WHERE connection_id = ?1"},
	{func(p *banking.PurgePlan) *int { return &p.Balances }, "SELECT count(*) FROM bank_balance_snapshots WHERE account_id IN (" + purgeAccounts + ")"},
	{func(p *banking.PurgePlan) *int { return &p.Transactions }, "SELECT count(*) FROM bank_transactions WHERE account_id IN (" + purgeAccounts + ")"},
	{func(p *banking.PurgePlan) *int { return &p.RefreshRuns }, "SELECT count(*) FROM bank_refresh_runs WHERE connection_id = ?1"},
	{func(p *banking.PurgePlan) *int { return &p.Enrichments }, "SELECT count(*) FROM merchant_enrichments WHERE transaction_id IN (" + purgeTransactions + ")"},
	{func(p *banking.PurgePlan) *int { return &p.DerivedAssignments }, "SELECT (SELECT count(*) FROM category_assignments WHERE origin <> 'user' AND " + onPurgedObject + ") + (SELECT count(*) FROM label_assignments WHERE origin <> 'user' AND " + onPurgedObject + ")"},
	{func(p *banking.PurgePlan) *int { return &p.DerivedDetails }, "SELECT (SELECT count(*) FROM transaction_details WHERE origin <> 'user' AND transaction_id IN (" + purgeTransactions + "))" +
		" + (SELECT count(*) FROM transaction_fee_links WHERE origin <> 'user' AND " + purgedFeeLink + ")" +
		" + (SELECT count(*) FROM sorting_changes WHERE transaction_id IN (" + purgeTransactions + "))" +
		" + (SELECT count(*) FROM assistant_answers WHERE transaction_id IN (" + purgeTransactions + "))" +
		" + (SELECT count(*) FROM commitment_proposal_transactions WHERE transaction_id IN (" + purgeTransactions + "))"},
	{func(p *banking.PurgePlan) *int { return &p.DerivedMatches }, "SELECT count(*) FROM payment_matches m WHERE " + derivedMatch},
	{func(p *banking.PurgePlan) *int { return &p.SupersededSuggestions }, "SELECT count(*) FROM decision_suggestions WHERE " + pendingSuggestion},
	{func(p *banking.PurgePlan) *int { return &p.ResolvedAlerts }, "SELECT count(*) FROM alerts WHERE " + openPurgedAlert},
	{func(p *banking.PurgePlan) *int { return &p.Snapshots.PaidEvidence }, "SELECT count(*) FROM payment_matches m WHERE " + paidEvidenceMatch},
	{func(p *banking.PurgePlan) *int { return &p.Snapshots.Tolerance }, "SELECT count(*) FROM payment_matches m WHERE " + paidEvidenceMatch + " AND m.tolerance_amount IS NOT NULL"},
	{func(p *banking.PurgePlan) *int { return &p.Snapshots.Replacing }, "SELECT count(*) FROM payment_matches m WHERE " + paidEvidenceMatch +
		" AND EXISTS (SELECT 1 FROM manual_payment_replacements r WHERE r.match_id = m.id AND r.restored_at IS NULL)"},
	{func(p *banking.PurgePlan) *int { return &p.Snapshots.ClosedSuggestions }, "SELECT count(*) FROM payment_matches m WHERE " + keptMatch + " AND m.state = 'suggested'"},
	{func(p *banking.PurgePlan) *int { return &p.Snapshots.History }, "SELECT count(*) FROM payment_matches m WHERE " + keptMatch + " AND m.state <> 'suggested' AND NOT (" + paidEvidenceMatch + ")"},
	{func(p *banking.PurgePlan) *int { return &p.Occurrences }, "SELECT count(DISTINCT m.occurrence_id) FROM payment_matches m WHERE " + keptMatch},
	{func(p *banking.PurgePlan) *int { return &p.Removed.MerchantDecisions }, "SELECT count(*) FROM merchant_reviews WHERE transaction_id IN (" + purgeTransactions + ")"},
	{func(p *banking.PurgePlan) *int { return &p.Removed.Assignments }, "SELECT (SELECT count(*) FROM category_assignments WHERE origin = 'user' AND " + onPurgedObject + ") + (SELECT count(*) FROM label_assignments WHERE origin = 'user' AND " + onPurgedObject + ")"},
	{func(p *banking.PurgePlan) *int { return &p.Removed.BucketMembers }, "SELECT count(*) FROM bucket_members WHERE account_id IN (" + purgeAccounts + ")"},
	{func(p *banking.PurgePlan) *int { return &p.Removed.TransferMarks }, "SELECT count(*) FROM transaction_transfer_marks WHERE transaction_id IN (" + purgeTransactions + ")"},
	{func(p *banking.PurgePlan) *int { return &p.Removed.TransactionDetails }, "SELECT (SELECT count(*) FROM transaction_details WHERE origin = 'user' AND transaction_id IN (" + purgeTransactions + "))" +
		" + (SELECT count(*) FROM transaction_fee_links WHERE origin = 'user' AND " + purgedFeeLink + ")"},
	{func(p *banking.PurgePlan) *int { return &p.Removed.AccountPurposes }, "SELECT count(*) FROM bank_account_purposes WHERE account_id IN (" + purgeAccounts + ")"},
	{func(p *banking.PurgePlan) *int { return &p.IncomeArrivals }, "SELECT count(*) FROM expected_income_arrivals a WHERE " + arrivedIncome},
	{func(p *banking.PurgePlan) *int { return &p.Removed.IncomeLinks }, "SELECT count(*) FROM expected_income_arrivals a WHERE a.transaction_id IN (" + purgeTransactions + ") AND NOT (" + arrivedIncome + ")"},
	{func(p *banking.PurgePlan) *int { return &p.IncomesWithoutAccount }, "SELECT count(DISTINCT coalesce(split_id, id)) FROM expected_incomes WHERE account_id IN (" + purgeAccounts + ")"},
	{func(p *banking.PurgePlan) *int { return &p.IncomeRowsWithoutAccount }, "SELECT count(*) FROM expected_incomes WHERE account_id IN (" + purgeAccounts + ")"},
}

// planTx reads the plan of a purge of id at at inside tx.
func planTx(ctx context.Context, tx *sql.Tx, id banking.ConnectionID, at time.Time, lease time.Duration) (banking.PurgePlan, error) {
	if lease <= 0 {
		lease = banking.DefaultRunLease
	}
	c, err := connectionTx(ctx, tx, "id = ?", id)
	if err != nil {
		return banking.PurgePlan{}, err
	}
	p := banking.PurgePlan{Connection: c}
	for _, q := range purgeCounts {
		if err := tx.QueryRowContext(ctx, q.query, id).Scan(q.field(&p)); err != nil {
			return banking.PurgePlan{}, fmt.Errorf("bankfacts: plan purge of connection %s: %w", id, err)
		}
	}
	var running int
	if err := tx.QueryRowContext(ctx, "SELECT count(*) FROM bank_refresh_runs WHERE connection_id = ? AND outcome = 'running' AND started_at > ?", id, ts(at.Add(-lease))).Scan(&running); err != nil {
		return banking.PurgePlan{}, fmt.Errorf("bankfacts: read running refresh runs: %w", err)
	}
	p.RefreshRunning = running > 0
	p.Fingerprint, err = purgeFingerprint(ctx, tx, p)
	return p, err
}

// purgeFingerprint identifies what plan p would do (see
// [banking.PurgePlan.Fingerprint]): two plans share it only when they show the
// same counts for the same accounts, transactions and payment matches.
func purgeFingerprint(ctx context.Context, tx *sql.Tx, p banking.PurgePlan) (string, error) {
	id := p.Connection.ID
	h := sha256.New()
	_, _ = fmt.Fprintf(h, "purge-v1\n%s\n%d\n", id, p.Connection.Version)
	for _, q := range purgeCounts {
		_, _ = fmt.Fprintf(h, "%d\n", *q.field(&p))
	}
	for _, q := range []string{
		"SELECT pa.id, 0 FROM bank_accounts pa WHERE pa.connection_id = ?1 ORDER BY pa.id",
		"SELECT t.id, 0 FROM bank_transactions t WHERE t.account_id IN (" + purgeAccounts + ") ORDER BY t.id",
		"SELECT m.id, m.version FROM payment_matches m WHERE m.transaction_id IN (" + purgeTransactions + ") ORDER BY m.id",
	} {
		if err := hashRows(ctx, tx, h, q, id); err != nil {
			return "", fmt.Errorf("bankfacts: fingerprint the purge of connection %s: %w", id, err)
		}
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

// hashRows writes the (id, version) rows of query to h.
func hashRows(ctx context.Context, tx *sql.Tx, h io.Writer, query string, id banking.ConnectionID) error {
	rows, err := tx.QueryContext(ctx, query, id)
	if err != nil {
		return err
	}
	defer func() { _ = rows.Close() }()
	_, _ = io.WriteString(h, "rows\n")
	for rows.Next() {
		var row string
		var version int64
		if err := rows.Scan(&row, &version); err != nil {
			return err
		}
		_, _ = fmt.Fprintf(h, "%s %d\n", row, version)
	}
	return rows.Err()
}

// PlanPurge implements [banking.FactStore]: the dry run. It writes nothing.
func (s *Store) PlanPurge(ctx context.Context, id banking.ConnectionID, at time.Time, lease time.Duration) (banking.PurgePlan, error) {
	if err := requireTime("purge plan", at); err != nil {
		return banking.PurgePlan{}, err
	}
	var p banking.PurgePlan
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		var err error
		p, err = planTx(ctx, tx, id, at, lease)
		return err
	})
	return p, err
}

// purgeStep is one statement of a purge. want is the number of rows the plan
// counted (-1: not counted); fk marks a delete whose foreign-key failure
// means a reference the purge does not handle ([banking.ErrPurgeBlocked]).
type purgeStep struct {
	what  string
	query string
	args  []any
	want  int
	fk    bool
}

// PurgeConnection implements [banking.FactStore] with the policy the operator
// chose, "evidence snapshot, then purge" (ADR-0082). In one write transaction
// it reads the plan, refuses at a stale version, with the plan's refusal
// (not disconnected, a refresh running) or when r.Confirmation is not the
// plan's fingerprint (ADR-0111), then:
//
//   - deletes the derived payment matches (suggestions only automation
//     touched);
//   - increases the version of every occurrence a kept match belongs to (its
//     representation changes; its payment state does not);
//   - rejects, as the system with the reason "bank evidence purged on
//     <date>", every remaining suggestion (one a person made or acted on),
//     with a history entry, since its transaction is about to disappear;
//   - detaches every kept match from its transaction, recording the evidence
//     snapshot (signed amount and currency, booking date, provider, whether
//     it counted, purge time) in the same update;
//   - clears superseded_by links between the purged transactions, moves
//     pending decision suggestions about the purged rows to superseded,
//     resolves open alerts about the connection;
//   - deletes the refresh bookkeeping, merchant enrichments, the person's
//     merchant decisions, every category and label assignment on the purged
//     transactions and accounts, their bucket memberships, the transactions'
//     details and fee links, and what sorting and proposals kept about them;
//   - deletes the transactions, balance snapshots, accounts and the
//     connection (through [store.DeleteVersioned]) and writes r.Audit's entry.
//
// Each counted statement must touch exactly the rows the plan counted, or
// nothing is written. The snapshot is taken before superseded links are
// cleared, so "counted" reflects the transaction as it was. Ending the
// provider session is the disconnect's job and happens first.
func (s *Store) PurgeConnection(ctx context.Context, r banking.PurgeRequest) (banking.PurgePlan, error) {
	if err := requireTime("purge", r.At); err != nil {
		return banking.PurgePlan{}, err
	}
	if r.Audit == nil {
		return banking.PurgePlan{}, errors.New("bankfacts: a purge is audited: PurgeRequest.Audit is required")
	}
	if s.audit == nil {
		return banking.PurgePlan{}, errors.New("bankfacts: a purge needs an audit writer (WithAudit)")
	}
	id := r.Connection
	var plan banking.PurgePlan
	err := s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		p, err := planTx(ctx, tx, id, r.At, r.Lease)
		if err != nil {
			return err
		}
		plan = p
		if refusal := p.Check(r.Expected, r.Confirmation); refusal != nil {
			return fmt.Errorf("bankfacts: purge connection %s: %w", id, refusal)
		}
		at := ts(r.At)
		note := banking.PurgedEvidenceNote + " " + r.At.UTC().Format(time.DateOnly)
		touched := map[string]int{}
		run := func(steps []purgeStep) error {
			for _, st := range steps {
				res, err := tx.ExecContext(ctx, st.query, st.args...)
				if err != nil {
					if st.fk {
						return purgeError(id, err)
					}
					return fmt.Errorf("bankfacts: purge connection %s: %s: %w", id, st.what, err)
				}
				n, err := res.RowsAffected()
				if err != nil {
					return err
				}
				touched[st.what] = int(n)
				if st.want >= 0 && int(n) != st.want {
					return fmt.Errorf("bankfacts: purge connection %s: %s: %d rows, the plan counted %d", id, st.what, n, st.want)
				}
			}
			return nil
		}
		if err := run([]purgeStep{
			{"derived payment matches", "DELETE FROM payment_matches WHERE id IN (SELECT m.id FROM payment_matches m WHERE " + derivedMatch + ")", []any{id}, p.DerivedMatches, false},
			{"occurrences of kept matches", "UPDATE commitment_occurrences SET version = version + 1, updated_at = ?2 WHERE id IN (SELECT m.occurrence_id FROM payment_matches m WHERE m.transaction_id IN (" + purgeTransactions + "))", []any{id, at}, p.Occurrences, false},
		}); err != nil {
			return err
		}
		closed, err := s.closeSuggestions(ctx, tx, id, at, note)
		if err != nil {
			return err
		}
		if closed != p.Snapshots.ClosedSuggestions {
			return fmt.Errorf("bankfacts: purge connection %s: closed suggestions: %d rows, the plan counted %d", id, closed, p.Snapshots.ClosedSuggestions)
		}
		if err := run([]purgeStep{
			{"evidence snapshots", "UPDATE payment_matches AS m SET transaction_id = NULL, evidence_purged_at = ?2, evidence_amount = t.source_amount," +
				" evidence_currency = t.source_currency, evidence_booking_date = coalesce(t.booking_date, t.value_date, t.transaction_date)," +
				" evidence_provider = t.provider, evidence_counted = CASE WHEN " + evidenceT + " THEN 1 ELSE 0 END," +
				" evidence_pending = CASE WHEN m.state = 'confirmed' AND m.bank_state IS NOT 'already_paid' AND " + PendingSQL("t") + " THEN 1 ELSE 0 END, bank_state = NULL, booked_since = NULL, pending_since = NULL, pending_on = NULL, version = m.version + 1, updated_at = ?2" +
				" FROM bank_transactions t WHERE t.id = m.transaction_id AND t.account_id IN (" + purgeAccounts + ")", []any{id, at}, p.Snapshots.Total(), false},
			{"days of income links", "UPDATE expected_income_days SET version = version + 1, updated_at = ?2 WHERE id IN (SELECT a.day_id FROM expected_income_arrivals a WHERE a.transaction_id IN (" + purgeTransactions + "))", []any{id, at}, -1, false},
			{"income links", "DELETE FROM expected_income_arrivals AS a WHERE a.transaction_id IN (" + purgeTransactions + ") AND NOT (" + arrivedIncome + ")", []any{id}, p.Removed.IncomeLinks, false},
			{"income arrivals", "UPDATE expected_income_arrivals AS a SET transaction_id = NULL, purged_amount = t.source_amount, purged_currency = t.source_currency," +
				" purged_date = coalesce(t.booking_date, t.value_date, t.transaction_date), version = a.version + 1, updated_at = ?2" +
				" FROM bank_transactions t WHERE t.id = a.transaction_id AND t.account_id IN (" + purgeAccounts + ")", []any{id, at}, p.IncomeArrivals, false},
			{"accounts of split salaries", "UPDATE expected_income_splits SET version = version + 1 WHERE id IN (SELECT split_id FROM expected_incomes WHERE account_id IN (" + purgeAccounts + "))", []any{id}, -1, false},
			// updated_at stays: it says since when days are worked out from the terms.
			{"income accounts", "UPDATE expected_incomes SET account_id = NULL, version = version + 1 WHERE account_id IN (" + purgeAccounts + ")", []any{id}, p.IncomeRowsWithoutAccount, false},
			{"superseded links", "UPDATE bank_transactions SET superseded_by = NULL WHERE superseded_by IS NOT NULL AND account_id IN (" + purgeAccounts + ")", []any{id}, -1, false},
			{"pending decision suggestions", "UPDATE decision_suggestions SET state = 'superseded', decided_at = ?2, version = version + 1 WHERE " + pendingSuggestion, []any{id, at}, p.SupersededSuggestions, false},
			{"open alerts", "UPDATE alerts SET state = 'resolved', closed_at = ?2, version = version + 1 WHERE " + openPurgedAlert, []any{id, at}, p.ResolvedAlerts, false},
			{"account refresh state", "DELETE FROM bank_account_sync WHERE account_id IN (" + purgeAccounts + ")", []any{id}, -1, true},
			{"refresh runs", "DELETE FROM bank_refresh_runs WHERE connection_id = ?1", []any{id}, p.RefreshRuns, true},
			// Merchant enrichment is derived, re-fetchable data (ADR-0051).
			{"merchant enrichments", "DELETE FROM merchant_enrichments WHERE transaction_id IN (" + purgeTransactions + ")", []any{id}, p.Enrichments, true},
			// The person's decisions on the purged facts go with them; the
			// audit entry records how many (ADR-0082).
			{"merchant decisions", "DELETE FROM merchant_reviews WHERE transaction_id IN (" + purgeTransactions + ")", []any{id}, p.Removed.MerchantDecisions, true},
			{"derived categories", "DELETE FROM category_assignments WHERE origin <> 'user' AND " + onPurgedObject, []any{id}, -1, true},
			{"derived labels", "DELETE FROM label_assignments WHERE origin <> 'user' AND " + onPurgedObject, []any{id}, -1, true},
			{"person's categories", "DELETE FROM category_assignments WHERE origin = 'user' AND " + onPurgedObject, []any{id}, -1, true},
			{"person's labels", "DELETE FROM label_assignments WHERE origin = 'user' AND " + onPurgedObject, []any{id}, -1, true},
			{"bucket memberships", "DELETE FROM bucket_members WHERE account_id IN (" + purgeAccounts + ")", []any{id}, p.Removed.BucketMembers, true},
			{"transfer marks", "DELETE FROM transaction_transfer_marks WHERE transaction_id IN (" + purgeTransactions + ")", []any{id}, p.Removed.TransferMarks, true},
			{"derived details", "DELETE FROM transaction_details WHERE origin <> 'user' AND transaction_id IN (" + purgeTransactions + ")", []any{id}, -1, true},
			{"derived fee links", "DELETE FROM transaction_fee_links WHERE origin <> 'user' AND " + purgedFeeLink, []any{id}, -1, true},
			{"sorting history", "DELETE FROM sorting_changes WHERE transaction_id IN (" + purgeTransactions + ")", []any{id}, -1, true},
			{"assistant answers", "DELETE FROM assistant_answers WHERE transaction_id IN (" + purgeTransactions + ")", []any{id}, -1, true},
			{"payments of proposals", "DELETE FROM commitment_proposal_transactions WHERE transaction_id IN (" + purgeTransactions + ")", []any{id}, -1, true},
			{"person's details", "DELETE FROM transaction_details WHERE origin = 'user' AND transaction_id IN (" + purgeTransactions + ")", []any{id}, -1, true},
			{"person's fee links", "DELETE FROM transaction_fee_links WHERE origin = 'user' AND " + purgedFeeLink, []any{id}, -1, true},
			{"account purpose choices", "DELETE FROM bank_account_purposes WHERE account_id IN (" + purgeAccounts + ")", []any{id}, p.Removed.AccountPurposes, true},
			{"transactions", "DELETE FROM bank_transactions WHERE account_id IN (" + purgeAccounts + ")", []any{id}, p.Transactions, true},
			{"balance snapshots", "DELETE FROM bank_balance_snapshots WHERE account_id IN (" + purgeAccounts + ")", []any{id}, p.Balances, true},
			{"accounts", "DELETE FROM bank_accounts WHERE connection_id = ?1", []any{id}, p.Accounts, true},
		}); err != nil {
			return err
		}
		// Assignments are counted per origin in the plan, deleted per table.
		if got := touched["derived categories"] + touched["derived labels"]; got != p.DerivedAssignments {
			return fmt.Errorf("bankfacts: purge connection %s: derived assignments: %d rows, the plan counted %d", id, got, p.DerivedAssignments)
		}
		if got := touched["person's categories"] + touched["person's labels"]; got != p.Removed.Assignments {
			return fmt.Errorf("bankfacts: purge connection %s: assignments: %d rows, the plan counted %d", id, got, p.Removed.Assignments)
		}
		if got := touched["derived details"] + touched["derived fee links"] + touched["sorting history"] + touched["assistant answers"] + touched["payments of proposals"]; got != p.DerivedDetails {
			return fmt.Errorf("bankfacts: purge connection %s: derived details: %d rows, the plan counted %d", id, got, p.DerivedDetails)
		}
		if got := touched["person's details"] + touched["person's fee links"]; got != p.Removed.TransactionDetails {
			return fmt.Errorf("bankfacts: purge connection %s: details: %d rows, the plan counted %d", id, got, p.Removed.TransactionDetails)
		}
		// A series seen only in the purged payments can be found again; one a
		// person accepted or dismissed is their decision and stays.
		if touched["payments of proposals"] > 0 {
			if _, err := tx.ExecContext(ctx, "DELETE FROM commitment_proposals WHERE state = 'open' AND NOT EXISTS (SELECT 1 FROM commitment_proposal_transactions t WHERE t.proposal_id = commitment_proposals.id)"); err != nil {
				return purgeError(id, err)
			}
		}
		if err := store.DeleteVersioned(ctx, tx, "bank_connections", string(id), r.Expected); err != nil {
			return purgeError(id, err)
		}
		return s.audit.WriteAudit(ctx, tx, r.Audit(p))
	})
	if err != nil {
		if errors.Is(err, banking.ErrPurgeConnected) || errors.Is(err, banking.ErrRefreshInProgress) {
			// The caller gets the plan that refused, to show why.
			return plan, err
		}
		return banking.PurgePlan{}, err
	}
	return plan, nil
}

// closeSuggestions rejects every suggestion left on the purged transactions
// (the derived ones are already deleted, so a person made or acted on each)
// as the system, with reason note and a history entry carrying the
// occurrence's new version, and returns how many it closed. The transition
// is the ordinary suggested -> rejected one; the snapshot follows.
func (s *Store) closeSuggestions(ctx context.Context, tx *sql.Tx, id banking.ConnectionID, at store.Timestamp, note string) (int, error) {
	type open struct {
		id, amount, currency string
		occurrenceVersion    int64
	}
	rows, err := tx.QueryContext(ctx, "SELECT m.id, m.amount, m.currency, o.version FROM payment_matches m JOIN commitment_occurrences o ON o.id = m.occurrence_id"+
		" WHERE m.transaction_id IN ("+purgeTransactions+") AND m.state = 'suggested' ORDER BY m.id", id)
	if err != nil {
		return 0, err
	}
	var list []open
	for rows.Next() {
		var o open
		if err := rows.Scan(&o.id, &o.amount, &o.currency, &o.occurrenceVersion); err != nil {
			_ = rows.Close()
			return 0, err
		}
		list = append(list, o)
	}
	if err := rows.Close(); err != nil {
		return 0, err
	}
	if err := rows.Err(); err != nil {
		return 0, err
	}
	for _, o := range list {
		if _, err := tx.ExecContext(ctx, "UPDATE payment_matches SET state = 'rejected', decided_by_kind = 'system', decided_by_user = NULL, decided_by_via = 'system',"+
			" decided_at = ?, reason = ?, updated_at = ?, version = version + 1 WHERE id = ? AND state = 'suggested'", at, note, at, o.id); err != nil {
			return 0, fmt.Errorf("bankfacts: purge connection %s: close suggestion %s: %w", id, o.id, err)
		}
		if _, err := tx.ExecContext(ctx, "INSERT INTO payment_match_events (id, match_id, action, state, amount, currency, actor_kind, actor_user, reason, at, actor_via, occurrence_version)"+
			" VALUES (?, ?, 'rejected', 'rejected', ?, ?, 'system', NULL, ?, ?, 'system', ?)", s.newID(), o.id, o.amount, o.currency, note, at, o.occurrenceVersion); err != nil {
			return 0, fmt.Errorf("bankfacts: purge connection %s: history of suggestion %s: %w", id, o.id, err)
		}
	}
	return len(list), nil
}

// purgeError reports a foreign-key violation, by SQLite's extended result
// code, as [banking.ErrPurgeBlocked]. SQLite reports a violated ON DELETE
// RESTRICT action with the trigger-class code, an unresolved plain foreign
// key with the foreign-key one; neither can come from anything else in the
// purge's deletes, which fire no triggers that raise (the derived matches it
// deletes are never confirmed or reversed, whose delete trigger raises). It is
// applied to the purge's deletes only; a failing update (the snapshot, a
// closed suggestion) is reported as it is.
//
// SQLITE_CONSTRAINT_TRIGGER is also the code of any RAISE(ABORT, ...) in a
// trigger, not only of an ON DELETE RESTRICT violation. A future BEFORE DELETE
// trigger on a bank table, or on a table the purge deletes from, that raises
// would therefore be reported as ErrPurgeBlocked too. Whoever adds such a
// trigger must revisit this mapping and the purge's statements (B1 re-review N1).
func purgeError(id banking.ConnectionID, err error) error {
	if serr, ok := errors.AsType[*sqlite.Error](err); ok && (serr.Code() == sqlite3.SQLITE_CONSTRAINT_FOREIGNKEY || serr.Code() == sqlite3.SQLITE_CONSTRAINT_TRIGGER) {
		return fmt.Errorf("bankfacts: purge connection %s: %w", id, banking.ErrPurgeBlocked)
	}
	return fmt.Errorf("bankfacts: purge connection %s: %w", id, err)
}
