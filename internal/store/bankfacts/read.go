package bankfacts

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"slices"
	"strings"

	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/cashflow"
	"github.com/aurimasniekis/go-ledger/internal/store"
	cashflowstore "github.com/aurimasniekis/go-ledger/internal/store/cashflow"
	"github.com/aurimasniekis/go-ledger/internal/store/sqlvalue"
)

var _ banking.Reader = (*Store)(nil)

// placingDate is the date that places a transaction (banking.Transaction.Date).
const placingDate = "coalesce(bank_transactions.booking_date, bank_transactions.value_date, bank_transactions.transaction_date)"

// matchStateSQL derives the match state (banking.TransactionMatchState).
const matchStateSQL = "CASE WHEN EXISTS (SELECT 1 FROM payment_matches m WHERE m.transaction_id = bank_transactions.id AND m.state = 'confirmed') THEN 'confirmed' " +
	"WHEN EXISTS (SELECT 1 FROM payment_matches m WHERE m.transaction_id = bank_transactions.id AND m.state = 'suggested') THEN 'suggested' ELSE 'unmatched' END"

func placeholders(n int) string { return strings.TrimSuffix(strings.Repeat("?,", n), ",") }

func inList[T ~string](col string, vals []T, where *[]string, args *[]any) {
	if len(vals) == 0 {
		return
	}
	*where = append(*where, col+" IN ("+placeholders(len(vals))+")")
	for _, v := range vals {
		*args = append(*args, string(v))
	}
}

func prefixed(cols string) string {
	parts := strings.Split(cols, ", ")
	for i, p := range parts {
		parts[i] = "bank_transactions." + p
	}
	return strings.Join(parts, ", ")
}

// CountableSQL is the countable rule (ADR-0105, [banking.StoredTransaction.Countable]) as an SQL
// condition on the bank_transactions table named alias: booked, still reported and not superseded.
// Every query that counts a payment uses it; the migrations' triggers keep their own copies.
func CountableSQL(alias string) string {
	return alias + ".booking_status = 'booked' AND " + alias + ".no_longer_reported_at IS NULL AND " + alias + ".superseded_by IS NULL"
}

// PendingSQL is the pending rule (ADR-0128, [matches.Transaction.Pending]) as an SQL condition on the
// bank_transactions table named alias: pending at the bank, still reported and not superseded. A match
// a person confirmed on such a transaction is payment evidence; it is never money moved (CountableSQL).
func PendingSQL(alias string) string {
	return alias + ".booking_status = 'pending' AND " + alias + ".no_longer_reported_at IS NULL AND " + alias + ".superseded_by IS NULL"
}

// MatchCountsSQL is the condition, on a confirmed match m of payment_matches, under which its bank evidence
// counts: the transaction is countable or pending or, once it was purged (ADR-0082), the snapshot says that it
// counted. A payment that came back after its occurrence was paid otherwise waits for a person (ADR-0128).
var MatchCountsSQL = "(m.bank_state IS NOT 'already_paid' AND CASE WHEN m.transaction_id IS NULL THEN m.evidence_counted = 1" +
	" ELSE EXISTS (SELECT 1 FROM bank_transactions t WHERE t.id = m.transaction_id AND (" + CountableSQL("t") + " OR " + PendingSQL("t") + ")) END)"

// ManualCountsSQL is the condition, on manual_payments, under which a payment recorded by hand counts: not
// deleted, and not replaced by a confirmed match that counts (ADR-0049 X5c).
var ManualCountsSQL = "deleted_at IS NULL" +
	" AND NOT EXISTS (SELECT 1 FROM manual_payment_replacements r JOIN payment_matches m ON m.id = r.match_id" +
	" WHERE r.manual_payment_id = manual_payments.id AND r.restored_at IS NULL AND NOT (m.state = 'confirmed' AND NOT " + MatchCountsSQL + "))"

// countableWhere is CountableSQL over bank_transactions.
var countableWhere = CountableSQL("bank_transactions")

// transactionWhere builds the WHERE terms of q's filters (not its cursor).
// transfers is what the own-transfer rule says; it is only read when q needs
// it ([needsTransfers]).
func transactionWhere(q banking.TransactionListQuery, transfers cashflow.Transfers) (where []string, args []any, err error) {
	if len(q.IDs) > 0 {
		// One bound parameter however many IDs a category or merchant
		// filter selected.
		list, err := json.Marshal(q.IDs)
		if err != nil {
			return nil, nil, err
		}
		where = append(where, "bank_transactions.id IN (SELECT value FROM json_each(?))")
		args = append(args, string(list))
	}
	inList("bank_transactions.account_id", q.AccountIDs, &where, &args)
	inList("bank_transactions.booking_status", q.Statuses, &where, &args)
	if !q.From.IsZero() {
		where = append(where, placingDate+" >= ?")
		args = append(args, q.From.String())
	}
	if !q.To.IsZero() {
		where = append(where, placingDate+" <= ?")
		args = append(args, q.To.String())
	}
	if q.NoLongerReported != nil {
		if *q.NoLongerReported {
			where = append(where, "bank_transactions.no_longer_reported_at IS NOT NULL")
		} else {
			where = append(where, "bank_transactions.no_longer_reported_at IS NULL")
		}
	}
	if q.Countable != nil {
		if *q.Countable {
			where = append(where, countableWhere)
		} else {
			where = append(where, "NOT ("+countableWhere+")")
		}
	}
	switch q.Direction {
	case banking.DirectionOut:
		where = append(where, "bank_transactions.source_amount GLOB '-*'")
	case banking.DirectionIn:
		where = append(where, "bank_transactions.source_amount NOT GLOB '-*'")
	}
	if len(q.MatchStates) > 0 {
		where = append(where, "("+matchStateSQL+") IN ("+placeholders(len(q.MatchStates))+")")
		for _, m := range q.MatchStates {
			args = append(args, string(m))
		}
	}
	if len(q.Transfers) > 0 {
		var alts []string
		for _, f := range q.Transfers {
			switch f {
			case banking.TransferOwn, banking.TransferNotOwn:
				alts = append(alts, "EXISTS (SELECT 1 FROM transaction_transfer_marks tm WHERE tm.transaction_id = bank_transactions.id AND tm.mark = ?)")
				args = append(args, string(f))
			case banking.TransferPossible, banking.TransferLeftOut:
				ids, err := transferIDs(transfers.Check)
				if f == banking.TransferLeftOut {
					ids, err = transferIDs(transfers.LeftOut)
				}
				if err != nil {
					return nil, nil, err
				}
				alts = append(alts, "bank_transactions.id IN (SELECT value FROM json_each(?))")
				args = append(args, ids)
			default:
				return nil, nil, fmt.Errorf("bankfacts: unknown transfer filter %q", f)
			}
		}
		where = append(where, "("+strings.Join(alts, " OR ")+")")
	}
	if q.Search != "" {
		key := banking.SearchKey(q.Search)
		found, err := idsList(q.SearchIDs)
		if err != nil {
			return nil, nil, err
		}
		where = append(where, "(instr(ledger_search_key(bank_transactions.raw_description), ?) > 0 OR instr(ledger_search_key(bank_transactions.counterparty_name), ?) > 0"+
			" OR EXISTS (SELECT 1 FROM transaction_details d WHERE d.transaction_id IN "+selfAndPending+" AND d.field IN ('title', 'branch') AND instr(ledger_search_key(d.value), ?) > 0)"+
			" OR bank_transactions.id IN (SELECT value FROM json_each(?)))")
		args = append(args, key, key, key, found)
	}
	if len(q.NotIDs) > 0 {
		list, err := idsList(q.NotIDs)
		if err != nil {
			return nil, nil, err
		}
		where = append(where, "bank_transactions.id NOT IN (SELECT value FROM json_each(?))")
		args = append(args, list)
	}
	inList("("+kindSQL+")", q.Kinds, &where, &args)
	if len(q.Origins) > 0 {
		in := " IN (" + placeholders(len(q.Origins)) + ")"
		var alts []string
		for _, src := range []string{"transaction_details o WHERE", "category_assignments o WHERE", "label_assignments o WHERE o.removed = 0 AND"} {
			alts = append(alts, "EXISTS (SELECT 1 FROM "+src+" o.transaction_id IN "+selfAndPending+" AND o.origin"+in+")")
			for _, o := range q.Origins {
				args = append(args, o)
			}
		}
		where = append(where, "("+strings.Join(alts, " OR ")+")")
	}
	inList(readingSQL, q.Readings, &where, &args)
	if q.Counted != nil {
		ids, err := transferIDs(transfers.LeftOut)
		if err != nil {
			return nil, nil, err
		}
		counted := countableWhere + " AND bank_transactions.id NOT IN (SELECT value FROM json_each(?))"
		args = append(args, ids)
		if *q.Counted {
			where = append(where, counted)
		} else {
			where = append(where, "NOT ("+counted+")")
		}
	}
	if q.SetApart != nil {
		apart := "coalesce((" + kindSQL + "), '') = 'cash'"
		if !*q.SetApart {
			apart = "NOT " + apart
		}
		where = append(where, apart)
	}
	if q.Currency != "" {
		where = append(where, "bank_transactions.source_currency = ?")
		args = append(args, q.Currency)
	}
	return where, args, nil
}

// selfAndPending is the transaction and the pending rows it superseded, whose
// details and assignments it inherits.
const selfAndPending = "(SELECT bank_transactions.id UNION ALL SELECT p.id FROM bank_transactions p WHERE p.superseded_by = bank_transactions.id)"

// kindSQL is the kind that holds for a transaction: the strongest origin's
// (organisation.CanReplace), of equal ones the transaction's own. A chain of
// more than one superseded row does not occur in practice; the item itself
// (the presentation store) follows it further.
const kindSQL = "SELECT d.value FROM transaction_details d WHERE d.field = 'kind' AND d.transaction_id IN " + selfAndPending +
	" ORDER BY CASE d.origin WHEN 'user' THEN 0 WHEN 'rule' THEN 1 ELSE 2 END, d.transaction_id <> bank_transactions.id LIMIT 1"

// readingSQL is what the assistant made of a transaction. A question that was
// answered is read.
const readingSQL = "coalesce((SELECT CASE WHEN a.outcome = 'asked' AND a.resolved_at IS NOT NULL THEN 'read' ELSE a.outcome END FROM assistant_answers a WHERE a.transaction_id = bank_transactions.id), 'waiting')"

// idsList is a JSON array of ids for json_each.
func idsList(ids []banking.TransactionID) (string, error) {
	b, err := json.Marshal(append([]banking.TransactionID{}, ids...))
	return string(b), err
}

// needsTransfers reports whether q filters by what the own-transfer rule says.
func needsTransfers(q banking.TransactionListQuery) bool {
	return q.Counted != nil || slices.Contains(q.Transfers, banking.TransferPossible) || slices.Contains(q.Transfers, banking.TransferLeftOut)
}

// transfersTx applies the one rule of own transfers ([cashflow.FindTransfers])
// to the transactions placed from from through to (a zero end is unbounded),
// from the rows of [cashflow.PairSpan] of that span, so a list, its counts and
// the figures agree. Rows outside from..to are decided from too few of their
// neighbours; every caller only asks about rows inside it.
func transfersTx(ctx context.Context, tx *sql.Tx, from, to calendar.Date) (cashflow.Transfers, error) {
	span, err := cashflow.PairSpan(cashflow.Span{From: from, To: to})
	if err != nil {
		return cashflow.Transfers{}, err
	}
	rows, err := cashflowstore.Rows(ctx, tx, span.From, span.To)
	if err != nil {
		return cashflow.Transfers{}, err
	}
	return cashflow.FindTransfers(rows), nil
}

// transferIDs is a JSON array of the IDs of a set, for json_each.
func transferIDs[V any](set map[banking.TransactionID]V) (string, error) {
	ids := make([]banking.TransactionID, 0, len(set))
	for id := range set {
		ids = append(ids, id)
	}
	slices.Sort(ids)
	return idsList(ids)
}

// ListTransactions implements [banking.Reader].
func (s *Store) ListTransactions(ctx context.Context, q banking.TransactionListQuery) ([]banking.TransactionRecord, error) {
	var out []banking.TransactionRecord
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		var transfers cashflow.Transfers
		if needsTransfers(q) {
			var err error
			if transfers, err = transfersTx(ctx, tx, q.From, q.To); err != nil {
				return err
			}
		}
		where, args, err := transactionWhere(q, transfers)
		if err != nil {
			return err
		}
		var order string
		if q.Order.ByAmount() {
			op, dir := ">", ""
			if q.Order == banking.AmountDescending {
				op, dir = "<", " DESC"
			}
			// Currency first, always ascending: amounts are compared within
			// one currency only.
			if q.AfterAmount.IsValid() {
				where = append(where, "(bank_transactions.source_currency > ? OR (bank_transactions.source_currency = ? AND (ledger_amount_key(bank_transactions.source_amount) "+op+
					" ? OR (ledger_amount_key(bank_transactions.source_amount) = ? AND bank_transactions.id "+op+" ?))))")
				cur, key := q.AfterAmount.Currency().Code(), q.AfterAmount.Amount().SortKey()
				args = append(args, cur, cur, key, key, string(q.AfterID))
			}
			order = "bank_transactions.source_currency, ledger_amount_key(bank_transactions.source_amount)" + dir + ", bank_transactions.id" + dir
		} else {
			op, dir := "<", " DESC"
			if q.Order == banking.OldestFirst {
				op, dir = ">", ""
			}
			if !q.AfterDate.IsZero() {
				where = append(where, "("+placingDate+" "+op+" ? OR ("+placingDate+" = ? AND bank_transactions.id "+op+" ?))")
				args = append(args, q.AfterDate.String(), q.AfterDate.String(), string(q.AfterID))
			}
			order = placingDate + dir + ", bank_transactions.id" + dir
		}
		query := "SELECT " + prefixed(transactionColumns) + ", (SELECT connection_id FROM bank_accounts WHERE id = bank_transactions.account_id), " + matchStateSQL + " FROM bank_transactions"
		if len(where) > 0 {
			query += " WHERE " + strings.Join(where, " AND ")
		}
		query += " ORDER BY " + order
		if q.Limit > 0 {
			query += fmt.Sprintf(" LIMIT %d", q.Limit)
		}
		rows, err := tx.QueryContext(ctx, query, args...)
		if err != nil {
			return fmt.Errorf("bankfacts: list transactions: %w", err)
		}
		defer func() { _ = rows.Close() }()
		for rows.Next() {
			var rec banking.TransactionRecord
			var state string
			t, err := scanTransactionInto(rows, &rec.ConnectionID, &state)
			if err != nil {
				return fmt.Errorf("bankfacts: read transaction: %w", err)
			}
			rec.StoredTransaction, rec.MatchState = t, banking.TransactionMatchState(state)
			out = append(out, rec)
		}
		if err := rows.Err(); err != nil {
			return err
		}
		if err := matchLinksTx(ctx, tx, out); err != nil {
			return err
		}
		if err := transferMarksTx(ctx, tx, out); err != nil {
			return err
		}
		var known *cashflow.Transfers
		if needsTransfers(q) {
			known = &transfers
		}
		return transferFlagsTx(ctx, tx, out, known)
	})
	return out, err
}

// transferFlagsTx sets PossibleOwnTransfer and LeftOutBy on the records.
// known covers them, or is nil to apply the rule to the span of their dates.
func transferFlagsTx(ctx context.Context, tx *sql.Tx, recs []banking.TransactionRecord, known *cashflow.Transfers) error {
	if len(recs) == 0 {
		return nil
	}
	if known == nil {
		from, to := recs[0].Date(), recs[0].Date()
		for _, r := range recs[1:] {
			if d := r.Date(); d.Before(from) {
				from = d
			} else if d.After(to) {
				to = d
			}
		}
		t, err := transfersTx(ctx, tx, from, to)
		if err != nil {
			return err
		}
		known = &t
	}
	for i := range recs {
		recs[i].PossibleOwnTransfer = known.Check[recs[i].ID]
		recs[i].LeftOutBy = string(known.LeftOut[recs[i].ID])
	}
	return nil
}

// transferMarksTx fills in the transfer marks of the records.
func transferMarksTx(ctx context.Context, tx *sql.Tx, recs []banking.TransactionRecord) error {
	if len(recs) == 0 {
		return nil
	}
	index := map[banking.TransactionID]int{}
	args := make([]any, 0, len(recs))
	for i, r := range recs {
		index[r.ID] = i
		args = append(args, string(r.ID))
	}
	rows, err := tx.QueryContext(ctx, "SELECT transaction_id, mark, decided_kind, decided_user, decided_via, decided_at, version FROM transaction_transfer_marks WHERE transaction_id IN ("+placeholders(len(args))+")", args...)
	if err != nil {
		return fmt.Errorf("bankfacts: list transfer marks: %w", err)
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var tid string
		var m banking.TransactionTransferMark
		var user sql.Null[string]
		var at store.Timestamp
		if err := rows.Scan(&tid, &m.Mark, &m.DecidedKind, &user, &m.DecidedVia, &at, &m.Version); err != nil {
			return fmt.Errorf("bankfacts: read transfer mark: %w", err)
		}
		m.DecidedUser, m.DecidedAt = user.V, at.Time
		recs[index[banking.TransactionID(tid)]].TransferMark = &m
	}
	return rows.Err()
}

// CountTransactions implements [banking.Reader].
func (s *Store) CountTransactions(ctx context.Context, q banking.TransactionListQuery) (banking.TransactionCounts, error) {
	var c banking.TransactionCounts
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		// The rule is needed for its own counts whatever the filters.
		transfers, err := transfersTx(ctx, tx, q.From, q.To)
		if err != nil {
			return err
		}
		where, args, err := transactionWhere(q, transfers)
		if err != nil {
			return err
		}
		possible, err := transferIDs(transfers.Check)
		if err != nil {
			return err
		}
		left, err := transferIDs(transfers.LeftOut)
		if err != nil {
			return err
		}
		query := "SELECT count(*), coalesce(sum(bank_transactions.booking_status = 'pending'), 0), " +
			"coalesce(sum((" + matchStateSQL + ") = 'suggested'), 0), coalesce(sum((" + matchStateSQL + ") = 'unmatched'), 0), " +
			"coalesce(sum(EXISTS (SELECT 1 FROM transaction_transfer_marks tm WHERE tm.transaction_id = bank_transactions.id AND tm.mark = 'own_transfer')), 0), " +
			"coalesce(sum(bank_transactions.id IN (SELECT value FROM json_each(?))), 0), " +
			"coalesce(sum(bank_transactions.id IN (SELECT value FROM json_each(?))), 0) FROM bank_transactions"
		if len(where) > 0 {
			query += " WHERE " + strings.Join(where, " AND ")
		}
		err = tx.QueryRowContext(ctx, query, append([]any{possible, left}, args...)...).Scan(&c.Total, &c.Pending, &c.Suggested, &c.Unmatched, &c.OwnTransfer, &c.PossibleOwnTransfer, &c.LeftOut)
		if err != nil {
			return fmt.Errorf("bankfacts: count transactions: %w", err)
		}
		return nil
	})
	return c, err
}

// matchLinksTx fills in the payment-match links of the records.
func matchLinksTx(ctx context.Context, tx *sql.Tx, recs []banking.TransactionRecord) error {
	if len(recs) == 0 {
		return nil
	}
	index := map[banking.TransactionID]int{}
	args := make([]any, 0, len(recs))
	for i, r := range recs {
		index[r.ID] = i
		args = append(args, string(r.ID))
	}
	rows, err := tx.QueryContext(ctx, "SELECT m.transaction_id, m.id, m.occurrence_id, m.state, m.amount, m.currency, o.commitment_id, c.name, o.due_date"+
		" FROM payment_matches m JOIN commitment_occurrences o ON o.id = m.occurrence_id JOIN commitments c ON c.id = o.commitment_id"+
		" WHERE m.transaction_id IN ("+placeholders(len(args))+") ORDER BY m.id", args...)
	if err != nil {
		return fmt.Errorf("bankfacts: list match links: %w", err)
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var tid string
		var l banking.TransactionMatchLink
		var amt sqlvalue.Amount
		var cur sqlvalue.Currency
		var due sqlvalue.Date
		if err := rows.Scan(&tid, &l.MatchID, &l.OccurrenceID, &l.State, &amt, &cur, &l.CommitmentID, &l.CommitmentName, &due); err != nil {
			return fmt.Errorf("bankfacts: read match link: %w", err)
		}
		l.DueDate = due.Date
		if l.Amount, err = sqlvalue.Money(amt, cur); err != nil {
			return err
		}
		i := index[banking.TransactionID(tid)]
		recs[i].Matches = append(recs[i].Matches, l)
	}
	return rows.Err()
}

// TransactionRecord implements [banking.Reader].
func (s *Store) TransactionRecord(ctx context.Context, id banking.TransactionID) (banking.TransactionRecord, error) {
	recs, err := s.ListTransactions(ctx, banking.TransactionListQuery{IDs: []banking.TransactionID{id}, Limit: 1})
	if err != nil {
		return banking.TransactionRecord{}, err
	}
	if len(recs) == 0 {
		return banking.TransactionRecord{}, notFound("transaction", id)
	}
	return recs[0], nil
}

// ListBalanceSnapshots implements [banking.Reader].
func (s *Store) ListBalanceSnapshots(ctx context.Context, q banking.BalanceQuery) ([]banking.StoredBalance, error) {
	where := []string{"account_id = ?"}
	args := []any{string(q.AccountID)}
	inList("balance_type", q.Types, &where, &args)
	if !q.From.IsZero() {
		where = append(where, "obtained_at >= ?")
		args = append(args, store.FormatTime(q.From))
	}
	if !q.To.IsZero() {
		where = append(where, "obtained_at < ?")
		args = append(args, store.FormatTime(q.To))
	}
	op, dir := "<", " DESC"
	if q.Oldest {
		op, dir = ">", ""
	}
	if q.After != "" {
		where = append(where, "id "+op+" ?")
		args = append(args, q.After)
	}
	query := "SELECT id, account_id, balance_type, provider_type, amount, currency, reference_date, obtained_at FROM bank_balance_snapshots WHERE " + strings.Join(where, " AND ") + " ORDER BY id" + dir
	if q.Limit > 0 {
		query += fmt.Sprintf(" LIMIT %d", q.Limit)
	}
	var out []banking.StoredBalance
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		if _, err := accountProvider(ctx, tx, q.AccountID); err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, query, args...)
		if err != nil {
			return fmt.Errorf("bankfacts: list balance snapshots: %w", err)
		}
		defer func() { _ = rows.Close() }()
		for rows.Next() {
			var b banking.StoredBalance
			var amt sqlvalue.Amount
			var cur sqlvalue.Currency
			var ref sql.Null[sqlvalue.Date]
			var obtained store.Timestamp
			if err := rows.Scan(&b.ID, &b.AccountID, &b.Type, &b.ProviderType, &amt, &cur, &ref, &obtained); err != nil {
				return fmt.Errorf("bankfacts: read balance snapshot: %w", err)
			}
			m, err := sqlvalue.Money(amt, cur)
			if err != nil {
				return err
			}
			b.Amount, b.ReferenceDate, b.ObtainedAt = m, ref.V.Date, obtained.Time
			out = append(out, b)
		}
		return rows.Err()
	})
	return out, err
}
