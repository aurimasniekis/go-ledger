package bankfacts

import (
	"context"
	"database/sql"
	"fmt"
	"strings"

	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/store"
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

// ListTransactions implements [banking.Reader].
func (s *Store) ListTransactions(ctx context.Context, q banking.TransactionListQuery) ([]banking.TransactionRecord, error) {
	var where []string
	var args []any
	inList("bank_transactions.id", q.IDs, &where, &args)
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
	op, dir := "<", " DESC"
	if q.Order == banking.OldestFirst {
		op, dir = ">", ""
	}
	if !q.AfterDate.IsZero() {
		where = append(where, "("+placingDate+" "+op+" ? OR ("+placingDate+" = ? AND bank_transactions.id "+op+" ?))")
		args = append(args, q.AfterDate.String(), q.AfterDate.String(), string(q.AfterID))
	}
	query := "SELECT " + prefixed(transactionColumns) + ", (SELECT connection_id FROM bank_accounts WHERE id = bank_transactions.account_id), " + matchStateSQL + " FROM bank_transactions"
	if len(where) > 0 {
		query += " WHERE " + strings.Join(where, " AND ")
	}
	query += " ORDER BY " + placingDate + dir + ", bank_transactions.id" + dir
	if q.Limit > 0 {
		query += fmt.Sprintf(" LIMIT %d", q.Limit)
	}
	var out []banking.TransactionRecord
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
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
		return matchLinksTx(ctx, tx, out)
	})
	return out, err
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
	rows, err := tx.QueryContext(ctx, "SELECT transaction_id, id, occurrence_id, state, amount, currency FROM payment_matches WHERE transaction_id IN ("+placeholders(len(args))+") ORDER BY id", args...)
	if err != nil {
		return fmt.Errorf("bankfacts: list match links: %w", err)
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var tid string
		var l banking.TransactionMatchLink
		var amt sqlvalue.Amount
		var cur sqlvalue.Currency
		if err := rows.Scan(&tid, &l.MatchID, &l.OccurrenceID, &l.State, &amt, &cur); err != nil {
			return fmt.Errorf("bankfacts: read match link: %w", err)
		}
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
