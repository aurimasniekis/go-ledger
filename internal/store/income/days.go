package income

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/cashflow"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/income"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/payments"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
	"github.com/aurimasniekis/go-ledger/internal/store"
	"github.com/aurimasniekis/go-ledger/internal/store/bankfacts"
	cashflowstore "github.com/aurimasniekis/go-ledger/internal/store/cashflow"
	"github.com/aurimasniekis/go-ledger/internal/store/sqlvalue"
)

// change is one write to a day.
type change struct {
	income   income.Income
	day      string
	decision income.Decision
}

// changeDay runs do for a day at the version the caller read and increases it.
// A day that is not stored yet is stored first, at version 0 for the caller.
func (s *Store) changeDay(ctx context.Context, id string, scheduled calendar.Date, expected *int64, do func(ctx context.Context, tx *sql.Tx, c change, now time.Time) error) error {
	now := s.now().UTC()
	return s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		i, err := s.get(ctx, tx, id)
		if err != nil {
			return err
		}
		c := change{income: i}
		var version int64
		err = tx.QueryRowContext(ctx, "SELECT id, coalesce(decision, ''), version FROM expected_income_days WHERE income_id = ? AND scheduled_date = ?", id, sqlvalue.Date{Date: scheduled}).Scan(&c.day, &c.decision, &version)
		switch {
		case errors.Is(err, sql.ErrNoRows):
			d, err := s.day(ctx, tx, i, scheduled)
			if err != nil {
				return err
			}
			if d == nil {
				return income.ErrNoDay
			}
			if expected != nil && *expected != 0 {
				return &resource.VersionConflictError{Expected: *expected}
			}
			if c.day, err = s.insertDay(ctx, tx, i, *d, now); err != nil {
				return err
			}
		case err != nil:
			return err
		case expected == nil:
			return income.ErrVersionRequired
		case *expected != version:
			return &resource.VersionConflictError{Expected: *expected, Current: version}
		default:
			if _, err := tx.ExecContext(ctx, "UPDATE expected_income_days SET updated_at = ?, version = version + 1 WHERE id = ?", store.Timestamp{Time: now}, c.day); err != nil {
				return err
			}
		}
		if ok, err := s.settle(ctx, tx, i, c.day, scheduled, now); err != nil {
			return err
		} else if !ok {
			return income.ErrNoDay
		}
		return do(ctx, tx, c, now)
	})
}

// settle writes what a day of a split salary is expected with today, before it
// arrives or is answered: from then on it keeps that. It reports false for a day
// the salary does not need.
func (s *Store) settle(ctx context.Context, tx *sql.Tx, i income.Income, id string, scheduled calendar.Date, now time.Time) (bool, error) {
	d, err := s.expectedDay(ctx, tx, i, scheduled, now)
	if err != nil || d == nil {
		return i.Split == nil && err == nil, err
	}
	_, err = tx.ExecContext(ctx, "UPDATE expected_income_days SET part_amount = coalesce(part_amount, amount), part_currency = coalesce(part_currency, currency), amount = ?1 WHERE id = ?2 AND amount <> ?1", sqlvalue.Amount{Decimal: d.Amount.Amount()}, id)
	return true, err
}

// expectedDay is a day of a split salary as it is expected today, or nil: always
// for an income that is no part.
func (s *Store) expectedDay(ctx context.Context, tx *sql.Tx, i income.Income, scheduled calendar.Date, now time.Time) (*income.Day, error) {
	if i.Split == nil {
		return nil, nil
	}
	today, err := s.dateOf(ctx, now)
	if err != nil {
		return nil, err
	}
	_, incomes, err := s.split(ctx, tx, i.Split.SplitID)
	if err != nil {
		return nil, err
	}
	parts, stored, err := s.partDays(ctx, tx, incomes, i.Split.SplitID)
	if err != nil {
		return nil, err
	}
	for _, d := range income.AllDays(parts, stored, shift(scheduled, -2), shift(scheduled, 2), today) {
		if d.IncomeID == i.ID && d.Scheduled == scheduled {
			return &d, nil
		}
	}
	return nil, nil
}

// Decide implements [income.Store].
func (s *Store) Decide(ctx context.Context, actor audit.Actor, id string, scheduled calendar.Date, expected *int64, d income.Decision) error {
	if !d.Valid() {
		return &commitments.ValidationError{Errors: []commitments.FieldError{{Field: "decision", Message: "decision must be complete or skipped"}}}
	}
	return s.changeDay(ctx, id, scheduled, expected, func(ctx context.Context, tx *sql.Tx, c change, now time.Time) error {
		if _, err := tx.ExecContext(ctx, "UPDATE expected_income_days SET decision = ? WHERE id = ?", d, c.day); err != nil {
			return err
		}
		return s.event(ctx, tx, audit.ExpectedIncomeDayDecided, actor, income.TargetType, id, now, map[string]string{"day": scheduled.String(), "decision": string(d)})
	})
}

// Reopen implements [income.Store].
func (s *Store) Reopen(ctx context.Context, actor audit.Actor, id string, scheduled calendar.Date, expected int64) error {
	return s.changeDay(ctx, id, scheduled, &expected, func(ctx context.Context, tx *sql.Tx, c change, now time.Time) error {
		if c.decision == "" {
			return resource.ErrNotFound
		}
		if _, err := tx.ExecContext(ctx, "UPDATE expected_income_days SET decision = NULL WHERE id = ?", c.day); err != nil {
			return err
		}
		return s.event(ctx, tx, audit.ExpectedIncomeDayReopened, actor, income.TargetType, id, now, map[string]string{"day": scheduled.String(), "previous": string(c.decision)})
	})
}

// canBeIncome checks that the transaction is booked, incoming, in the currency
// and still stands.
func canBeIncome(ctx context.Context, tx *sql.Tx, id banking.TransactionID, currency money.Currency) error {
	var amount sqlvalue.Amount
	var cur sqlvalue.Currency
	var stands bool
	err := tx.QueryRowContext(ctx, "SELECT t.source_amount, t.source_currency, "+bankfacts.CountableSQL("t")+" FROM bank_transactions t WHERE t.id = ?", id).Scan(&amount, &cur, &stands)
	if errors.Is(err, sql.ErrNoRows) {
		return resource.ErrNotFound
	}
	if err != nil {
		return err
	}
	if !stands || amount.Sign() <= 0 || cur.Currency != currency {
		return income.ErrNotIncome
	}
	return nil
}

// ownTransfer reports whether the one rule of own transfers leaves the
// transaction out.
func ownTransfer(ctx context.Context, tx *sql.Tx, id banking.TransactionID) (bool, error) {
	var on sqlvalue.Date
	if err := tx.QueryRowContext(ctx, "SELECT coalesce(booking_date, value_date, transaction_date) FROM bank_transactions WHERE id = ?", id).Scan(&on); err != nil {
		return false, err
	}
	span, err := cashflow.PairSpan(cashflow.Span{From: on.Date, To: on.Date})
	if err != nil {
		return false, err
	}
	rows, err := cashflowstore.Rows(ctx, tx, span.From, span.To)
	if err != nil {
		return false, err
	}
	return cashflow.FindTransfers(rows).LeftOut[id] != "", nil
}

// arrived reports whether something that counts arrived for a day.
func arrived(ctx context.Context, tx *sql.Tx, day string) (bool, error) {
	rows, err := tx.QueryContext(ctx, "SELECT coalesce(a.transaction_id, '') FROM expected_income_arrivals a LEFT JOIN bank_transactions t ON t.id = a.transaction_id"+
		" WHERE a.day_id = ? AND a.state = 'confirmed' AND (a.transaction_id IS NULL OR ("+bankfacts.CountableSQL("t")+"))", day)
	if err != nil {
		return false, err
	}
	defer func() { _ = rows.Close() }()
	var ids []banking.TransactionID
	for rows.Next() {
		var id banking.TransactionID
		if err := rows.Scan(&id); err != nil {
			return false, err
		}
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		return false, err
	}
	for _, id := range ids {
		if id == "" {
			return true, nil
		}
		if own, err := ownTransfer(ctx, tx, id); err != nil || !own {
			return !own, err
		}
	}
	return false, nil
}

// taken reports whether the transaction is another day's income.
func taken(ctx context.Context, tx *sql.Tx, id banking.TransactionID, day string) (bool, error) {
	var yes bool
	err := tx.QueryRowContext(ctx, "SELECT EXISTS (SELECT 1 FROM expected_income_arrivals WHERE transaction_id = ? AND state = 'confirmed' AND day_id <> ?)", id, day).Scan(&yes)
	return yes, err
}

// SetArrival implements [income.Store].
func (s *Store) SetArrival(ctx context.Context, actor audit.Actor, id string, scheduled calendar.Date, expected *int64, transaction banking.TransactionID, st income.LinkState, payerKey string) error {
	if !st.Valid() {
		return &commitments.ValidationError{Errors: []commitments.FieldError{{Field: "state", Message: "state must be confirmed or rejected"}}}
	}
	return s.changeDay(ctx, id, scheduled, expected, func(ctx context.Context, tx *sql.Tx, c change, now time.Time) error {
		if err := s.linkable(ctx, tx, c, transaction, st); err != nil {
			return err
		}
		ts := store.Timestamp{Time: now}
		if _, err := tx.ExecContext(ctx, "INSERT INTO expected_income_arrivals (id, day_id, transaction_id, state, origin, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, 'user', ?5, ?5)"+
			" ON CONFLICT (day_id, transaction_id) DO UPDATE SET state = ?4, origin = 'user', updated_at = ?5, version = version + 1", s.newID(), c.day, transaction, st, ts); err != nil {
			return err
		}
		action := audit.ExpectedIncomeArrivalRejected
		if st == income.Confirmed {
			action = audit.ExpectedIncomeArrivalConfirmed
			if c.income.PayerKey == "" && payerKey != "" {
				// The terms stay, so updated_at does too: it says since when days are
				// worked out from them.
				if _, err := tx.ExecContext(ctx, "UPDATE expected_incomes SET payer_key = ?, version = version + 1 WHERE id = ?", payerKey, id); err != nil {
					return err
				}
				if of := c.income.Split; of != nil {
					// One salary has one payer.
					if _, err := tx.ExecContext(ctx, "UPDATE expected_incomes SET payer_key = ?, version = version + 1 WHERE split_id = ? AND payer_key IS NULL", payerKey, of.SplitID); err != nil {
						return err
					}
					if _, err := tx.ExecContext(ctx, "UPDATE expected_income_splits SET version = version + 1 WHERE id = ?", of.SplitID); err != nil {
						return err
					}
				}
			}
		}
		return s.event(ctx, tx, action, actor, income.TargetType, id, now, map[string]string{"day": scheduled.String(), "transaction_id": string(transaction), "origin": string(income.User)})
	})
}

// linkable refuses a link the rules of ADR-0126 do not allow. A refusal needs
// only a transaction that could be linked, or a link to turn around.
func (s *Store) linkable(ctx context.Context, tx *sql.Tx, c change, transaction banking.TransactionID, st income.LinkState) error {
	if st == income.Rejected {
		var linked bool
		if err := tx.QueryRowContext(ctx, "SELECT EXISTS (SELECT 1 FROM expected_income_arrivals WHERE day_id = ? AND transaction_id = ?)", c.day, transaction).Scan(&linked); err != nil || linked {
			return err
		}
	}
	var cur sqlvalue.Currency
	if err := tx.QueryRowContext(ctx, "SELECT currency FROM expected_income_days WHERE id = ?", c.day).Scan(&cur); err != nil {
		return err
	}
	if err := canBeIncome(ctx, tx, transaction, cur.Currency); err != nil || st == income.Rejected {
		return err
	}
	if used, err := taken(ctx, tx, transaction, c.day); err != nil {
		return err
	} else if used {
		return income.ErrLinkedElsewhere
	}
	if own, err := ownTransfer(ctx, tx, transaction); err != nil {
		return err
	} else if own {
		return income.ErrOwnTransfer
	}
	return nil
}

// ClearArrival implements [income.Store].
func (s *Store) ClearArrival(ctx context.Context, actor audit.Actor, id string, scheduled calendar.Date, expected int64, transaction banking.TransactionID) error {
	return s.changeDay(ctx, id, scheduled, &expected, func(ctx context.Context, tx *sql.Tx, c change, now time.Time) error {
		var previous string
		err := tx.QueryRowContext(ctx, "DELETE FROM expected_income_arrivals WHERE day_id = ? AND transaction_id = ? RETURNING state", c.day, transaction).Scan(&previous)
		if errors.Is(err, sql.ErrNoRows) {
			return resource.ErrNotFound
		}
		if err != nil {
			return err
		}
		return s.event(ctx, tx, audit.ExpectedIncomeArrivalCleared, actor, income.TargetType, id, now, map[string]string{"day": scheduled.String(), "transaction_id": string(transaction), "previous": previous})
	})
}

// LinkCertain implements [income.Store]. What was worked out may be old by
// now, so every link is checked again.
func (s *Store) LinkCertain(ctx context.Context, links []income.Link) (int, error) {
	if len(links) == 0 {
		return 0, nil
	}
	now := s.now().UTC()
	n := 0
	err := s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		n = 0
		for _, l := range links {
			ok, err := s.linkCertain(ctx, tx, l, now)
			if err != nil {
				return err
			}
			if ok {
				n++
			}
		}
		return nil
	})
	return n, err
}

func (s *Store) linkCertain(ctx context.Context, tx *sql.Tx, l income.Link, now time.Time) (bool, error) {
	var day string
	var cur sqlvalue.Currency
	err := tx.QueryRowContext(ctx, "SELECT d.id, d.currency FROM expected_income_days d WHERE d.income_id = ?1 AND d.scheduled_date = ?2 AND d.decision IS NULL"+
		" AND NOT EXISTS (SELECT 1 FROM expected_income_arrivals a WHERE a.day_id = d.id AND a.transaction_id = ?3)", l.IncomeID, sqlvalue.Date{Date: l.Scheduled}, l.TransactionID).Scan(&day, &cur)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	err = canBeIncome(ctx, tx, l.TransactionID, cur.Currency)
	if errors.Is(err, resource.ErrNotFound) || errors.Is(err, income.ErrNotIncome) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if used, err := taken(ctx, tx, l.TransactionID, day); err != nil || used {
		return false, err
	}
	// The person may have linked something to the day since: whether more of it
	// came is then theirs to say.
	if has, err := arrived(ctx, tx, day); err != nil || has {
		return false, err
	}
	i, err := s.get(ctx, tx, l.IncomeID)
	if err != nil {
		return false, err
	}
	if ok, err := s.settle(ctx, tx, i, day, l.Scheduled, now); err != nil || !ok {
		return false, err
	}
	ts := store.Timestamp{Time: now}
	if _, err := tx.ExecContext(ctx, "INSERT INTO expected_income_arrivals (id, day_id, transaction_id, state, origin, created_at, updated_at) VALUES (?1, ?2, ?3, 'confirmed', 'auto', ?4, ?4)", s.newID(), day, l.TransactionID, ts); err != nil {
		return false, err
	}
	if _, err := tx.ExecContext(ctx, "UPDATE expected_income_days SET updated_at = ?, version = version + 1 WHERE id = ?", ts, day); err != nil {
		return false, err
	}
	return true, s.event(ctx, tx, audit.ExpectedIncomeArrivalConfirmed, audit.System, income.TargetType, l.IncomeID, now,
		map[string]string{"day": l.Scheduled.String(), "transaction_id": string(l.TransactionID), "origin": string(income.Auto)})
}

// Dismissals implements [income.Store].
func (s *Store) Dismissals(ctx context.Context) ([]string, error) {
	var out []string
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT series_key FROM expected_income_dismissals ORDER BY series_key")
		if err != nil {
			return err
		}
		defer func() { _ = rows.Close() }()
		for rows.Next() {
			var k string
			if err := rows.Scan(&k); err != nil {
				return err
			}
			out = append(out, k)
		}
		return rows.Err()
	})
	return out, err
}

// Dismiss implements [income.Store].
func (s *Store) Dismiss(ctx context.Context, actor audit.Actor, key string) error {
	now := s.now().UTC()
	return s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, "INSERT INTO expected_income_dismissals (series_key, created_at) VALUES (?, ?) ON CONFLICT DO NOTHING", key, store.Timestamp{Time: now}); err != nil {
			return err
		}
		return s.event(ctx, tx, audit.ExpectedIncomeOfferDismissed, actor, income.OfferTargetType, key, now, nil)
	})
}

// Restore implements [income.Store].
func (s *Store) Restore(ctx context.Context, actor audit.Actor, key string) error {
	now := s.now().UTC()
	return s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		if err := deleteOne(ctx, tx, "DELETE FROM expected_income_dismissals WHERE series_key = ?", key); err != nil {
			return err
		}
		return s.event(ctx, tx, audit.ExpectedIncomeOfferRestored, actor, income.OfferTargetType, key, now, nil)
	})
}

func deleteOne(ctx context.Context, tx *sql.Tx, query, id string) error {
	res, err := tx.ExecContext(ctx, query, id)
	if err != nil {
		return err
	}
	n, err := res.RowsAffected()
	if err == nil && n == 0 {
		return resource.ErrNotFound
	}
	return err
}

// Choices implements [income.Store].
func (s *Store) Choices(ctx context.Context) (income.Choices, error) {
	out := income.Choices{Commitments: map[string]income.Choice{}, Occurrences: map[string]income.Choice{}}
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		read := func(query string, into map[string]income.Choice, once bool) error {
			rows, err := tx.QueryContext(ctx, query)
			if err != nil {
				return err
			}
			defer func() { _ = rows.Close() }()
			for rows.Next() {
				var id string
				c := income.Choice{Once: once}
				var on sql.Null[sqlvalue.Date]
				if err := rows.Scan(&id, &c.IncomeID, &c.IncomeName, &c.Pick, &on); err != nil {
					return err
				}
				c.Scheduled = on.V.Date
				into[id] = c
			}
			return rows.Err()
		}
		if err := read("SELECT p.commitment_id, p.income_id, i.name, p.pick, NULL FROM commitment_paid_from p JOIN expected_incomes i ON i.id = p.income_id", out.Commitments, false); err != nil {
			return err
		}
		return read("SELECT p.occurrence_id, coalesce(p.income_id, ''), coalesce(i.name, ''), '', p.scheduled_date FROM occurrence_paid_from p LEFT JOIN expected_incomes i ON i.id = p.income_id", out.Occurrences, true)
	})
	return out, err
}

// payer reads the income a choice names and checks its currency.
func (s *Store) payer(ctx context.Context, tx *sql.Tx, table, id, incomeID string) (income.Income, error) {
	var cur sqlvalue.Currency
	err := tx.QueryRowContext(ctx, "SELECT currency FROM "+table+" WHERE id = ?", id).Scan(&cur)
	if errors.Is(err, sql.ErrNoRows) {
		return income.Income{}, resource.ErrNotFound
	}
	if err != nil || incomeID == "" {
		return income.Income{}, err
	}
	i, err := s.get(ctx, tx, incomeID)
	if errors.Is(err, resource.ErrNotFound) {
		return i, income.ErrUnknownIncome
	}
	if err == nil && i.Amount.Currency() != cur.Currency {
		err = income.ErrCurrency
	}
	return i, err
}

// tryCommitment checks a choice for every time and returns it.
func (s *Store) tryCommitment(ctx context.Context, tx *sql.Tx, commitmentID, incomeID string, p income.Pick) (income.Choice, error) {
	i, err := s.payer(ctx, tx, "commitments", commitmentID, incomeID)
	return income.Choice{IncomeID: i.ID, IncomeName: i.Name, Pick: p}, err
}

// tryOccurrence checks a choice for one occurrence and returns it.
func (s *Store) tryOccurrence(ctx context.Context, tx *sql.Tx, occurrenceID, incomeID string, scheduled calendar.Date) (income.Choice, error) {
	out := income.Choice{Once: true}
	i, err := s.payer(ctx, tx, "commitment_occurrences", occurrenceID, incomeID)
	if err != nil || incomeID == "" {
		return out, err
	}
	var stored bool
	if err := tx.QueryRowContext(ctx, "SELECT EXISTS (SELECT 1 FROM expected_income_days WHERE income_id = ? AND scheduled_date = ?)", incomeID, sqlvalue.Date{Date: scheduled}).Scan(&stored); err != nil {
		return out, err
	}
	if !stored {
		if d, err := s.day(ctx, tx, i, scheduled); err != nil {
			return out, err
		} else if d == nil {
			return out, income.ErrNoDay
		}
	}
	if i.Split != nil {
		if d, err := s.expectedDay(ctx, tx, i, scheduled, s.now().UTC()); err != nil {
			return out, err
		} else if d == nil {
			return out, income.ErrNoDay
		}
	}
	out.IncomeID, out.IncomeName, out.Scheduled = i.ID, i.Name, scheduled
	return out, nil
}

// TryForCommitment implements [income.Store].
func (s *Store) TryForCommitment(ctx context.Context, commitmentID, incomeID string, p income.Pick) (out income.Choice, err error) {
	err = s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		out, err = s.tryCommitment(ctx, tx, commitmentID, incomeID, p)
		return err
	})
	return out, err
}

// TryForOccurrence implements [income.Store].
func (s *Store) TryForOccurrence(ctx context.Context, occurrenceID, incomeID string, scheduled calendar.Date) (out income.Choice, err error) {
	err = s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		out, err = s.tryOccurrence(ctx, tx, occurrenceID, incomeID, scheduled)
		return err
	})
	return out, err
}

// ChooseForCommitment implements [income.Store].
func (s *Store) ChooseForCommitment(ctx context.Context, actor audit.Actor, commitmentID, incomeID string, p income.Pick) (income.Choice, error) {
	now := s.now().UTC()
	var out income.Choice
	err := s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		var err error
		if out, err = s.tryCommitment(ctx, tx, commitmentID, incomeID, p); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "INSERT INTO commitment_paid_from (commitment_id, income_id, pick, created_at) VALUES (?1, ?2, ?3, ?4)"+
			" ON CONFLICT (commitment_id) DO UPDATE SET income_id = ?2, pick = ?3, created_at = ?4", commitmentID, incomeID, p, store.Timestamp{Time: now}); err != nil {
			return err
		}
		return s.event(ctx, tx, audit.CommitmentPaidFromSet, actor, commitments.TargetType, commitmentID, now, map[string]string{"income_id": incomeID, "pick": string(p)})
	})
	return out, err
}

// ClearCommitment implements [income.Store].
func (s *Store) ClearCommitment(ctx context.Context, actor audit.Actor, commitmentID string) error {
	now := s.now().UTC()
	return s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		if err := deleteOne(ctx, tx, "DELETE FROM commitment_paid_from WHERE commitment_id = ?", commitmentID); err != nil {
			return err
		}
		return s.event(ctx, tx, audit.CommitmentPaidFromCleared, actor, commitments.TargetType, commitmentID, now, nil)
	})
}

// ChooseForOccurrence implements [income.Store].
func (s *Store) ChooseForOccurrence(ctx context.Context, actor audit.Actor, occurrenceID, incomeID string, scheduled calendar.Date) (income.Choice, error) {
	now := s.now().UTC()
	var out income.Choice
	err := s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		var err error
		if out, err = s.tryOccurrence(ctx, tx, occurrenceID, incomeID, scheduled); err != nil {
			return err
		}
		details := map[string]string{}
		if incomeID != "" {
			details = map[string]string{"income_id": incomeID, "day": scheduled.String()}
		}
		if _, err := tx.ExecContext(ctx, "INSERT INTO occurrence_paid_from (occurrence_id, income_id, scheduled_date, created_at) VALUES (?1, ?2, ?3, ?4)"+
			" ON CONFLICT (occurrence_id) DO UPDATE SET income_id = ?2, scheduled_date = ?3, created_at = ?4", occurrenceID, orNull(incomeID), dateOrNull(out.Scheduled), store.Timestamp{Time: now}); err != nil {
			return err
		}
		return s.event(ctx, tx, audit.OccurrencePaidFromSet, actor, payments.TargetType, occurrenceID, now, details)
	})
	return out, err
}

// ClearOccurrence implements [income.Store].
func (s *Store) ClearOccurrence(ctx context.Context, actor audit.Actor, occurrenceID string) error {
	now := s.now().UTC()
	return s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		if err := deleteOne(ctx, tx, "DELETE FROM occurrence_paid_from WHERE occurrence_id = ?", occurrenceID); err != nil {
			return err
		}
		return s.event(ctx, tx, audit.OccurrencePaidFromCleared, actor, payments.TargetType, occurrenceID, now, nil)
	})
}
