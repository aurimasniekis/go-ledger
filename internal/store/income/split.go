package income

import (
	"cmp"
	"context"
	"database/sql"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/income"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
	"github.com/aurimasniekis/go-ledger/internal/store"
	"github.com/aurimasniekis/go-ledger/internal/store/sqlvalue"
)

// splits reads the salaries paid in parts, by ID. What they share is read from
// the first part, and the whole is what the parts add up to.
func (s *Store) splits(ctx context.Context, tx *sql.Tx) ([]income.Split, map[string]income.Income, error) {
	all, err := s.list(ctx, tx)
	if err != nil {
		return nil, nil, err
	}
	parts, byID := map[string][]income.Income{}, map[string]income.Income{}
	for _, i := range all {
		if i.Split != nil {
			parts[i.Split.SplitID] = append(parts[i.Split.SplitID], i)
			byID[i.ID] = i
		}
	}
	rows, err := tx.QueryContext(ctx, "SELECT id, version, created_at, updated_at FROM expected_income_splits ORDER BY id")
	if err != nil {
		return nil, nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []income.Split
	for rows.Next() {
		var sp income.Split
		var created, updated store.Timestamp
		if err := rows.Scan(&sp.ID, &sp.Version, &created, &updated); err != nil {
			return nil, nil, err
		}
		sp.CreatedAt, sp.UpdatedAt = created.Time, updated.Time
		of := parts[sp.ID]
		slices.SortFunc(of, func(a, b income.Income) int {
			return cmp.Or(cmp.Compare(a.Split.Part, b.Split.Part), strings.Compare(a.ID, b.ID))
		})
		for _, i := range of {
			if i.Split.Part == 0 {
				sp.Former = append(sp.Former, i.ID)
				continue
			}
			if len(sp.Parts) == 0 {
				sp.Fields = i.Fields
				sp.Schedule = income.Schedule{}
			} else if sp.Amount, err = sp.Amount.Add(i.Amount); err != nil {
				return nil, nil, fmt.Errorf("income: whole of salary %s: %w", sp.ID, err)
			}
			sp.Parts = append(sp.Parts, income.Part{IncomeID: i.ID, Share: i.Split.Share, Percent: i.Split.Percent, Amount: i.Amount, Schedule: i.Schedule})
		}
		out = append(out, sp)
	}
	return out, byID, rows.Err()
}

func (s *Store) split(ctx context.Context, tx *sql.Tx, id string) (income.Split, map[string]income.Income, error) {
	all, incomes, err := s.splits(ctx, tx)
	if err != nil {
		return income.Split{}, nil, err
	}
	for _, sp := range all {
		if sp.ID == id {
			return sp, incomes, nil
		}
	}
	return income.Split{}, nil, resource.ErrNotFound
}

// Splits implements [income.Store].
func (s *Store) Splits(ctx context.Context) ([]income.Split, error) {
	var out []income.Split
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) (err error) {
		out, _, err = s.splits(ctx, tx)
		return err
	})
	return out, err
}

// Split implements [income.Store].
func (s *Store) Split(ctx context.Context, id string) (income.Split, error) {
	var out income.Split
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) (err error) {
		out, _, err = s.split(ctx, tx, id)
		return err
	})
	return out, err
}

// checkSplit validates the fields and returns the terms of each part.
func checkSplit(ctx context.Context, tx *sql.Tx, f income.SplitFields) ([]income.Fields, error) {
	if errs := f.Validate(); len(errs) > 0 {
		return nil, &commitments.ValidationError{Errors: errs}
	}
	terms := f.Incomes()
	return terms, check(ctx, tx, terms[0])
}

// setPart records the place of an income in its salary.
func setPart(ctx context.Context, tx *sql.Tx, id string, n int, p income.Part) error {
	var percent any
	if p.Share == income.SharePercent {
		percent = p.Percent.String()
	}
	_, err := tx.ExecContext(ctx, "UPDATE expected_incomes SET part = ?, share = ?, percent = ? WHERE id = ?", n, p.Share, percent, id)
	return err
}

func splitDetails(sp income.Split) map[string]string {
	return map[string]string{"currency": sp.Amount.Currency().Code(), "parts": strconv.Itoa(len(sp.Parts))}
}

// CreateSplit implements [income.Store].
func (s *Store) CreateSplit(ctx context.Context, actor audit.Actor, f income.SplitFields) (income.Split, error) {
	now := s.now().UTC()
	id, ts := s.newID(), store.Timestamp{Time: now}
	var out income.Split
	err := s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		terms, err := checkSplit(ctx, tx, f)
		if err != nil {
			return err
		}
		if _, errs := (income.Split{}).Place(f.Parts); len(errs) > 0 {
			return &commitments.ValidationError{Errors: errs}
		}
		if _, err := tx.ExecContext(ctx, "INSERT INTO expected_income_splits (id, created_at, updated_at) VALUES (?, ?, ?)", id, ts, ts); err != nil {
			return err
		}
		for n, t := range terms {
			i, err := s.insert(ctx, tx, t, id, now)
			if err != nil {
				return err
			}
			if err := setPart(ctx, tx, i.ID, n+1, f.Parts[n]); err != nil {
				return err
			}
			if err := s.storeDays(ctx, tx, i, nil, i.Since, i.Since, now); err != nil {
				return err
			}
		}
		if out, _, err = s.split(ctx, tx, id); err != nil {
			return err
		}
		return s.event(ctx, tx, audit.ExpectedIncomeSplitCreated, actor, income.SplitTargetType, id, now, splitDetails(out))
	})
	return out, err
}

// UpdateSplit implements [income.Store]. Every part follows the rule of
// [Store.Update]: only days after today that nothing was said about change.
func (s *Store) UpdateSplit(ctx context.Context, actor audit.Actor, id string, expected int64, f income.SplitFields) (income.Split, error) {
	now := s.now().UTC()
	today, err := s.dateOf(ctx, now)
	if err != nil {
		return income.Split{}, err
	}
	var out income.Split
	err = s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		old, incomes, err := s.split(ctx, tx, id)
		if err != nil {
			return err
		}
		if _, err := store.UpdateVersioned(ctx, tx, "expected_income_splits", "updated_at = ?", id, expected, store.Timestamp{Time: now}); err != nil {
			return err
		}
		terms, err := checkSplit(ctx, tx, f)
		if err != nil {
			return err
		}
		parts, errs := old.Place(f.Parts)
		if len(errs) > 0 {
			return &commitments.ValidationError{Errors: errs}
		}
		// What was there before the change, with the days that are near.
		for _, i := range incomes {
			if i.Split.SplitID != id {
				continue
			}
			stored, err := s.storedDays(ctx, tx, i.ID)
			if err != nil {
				return err
			}
			if err := s.storeDays(ctx, tx, i, stored, shift(i.Since, 1), today, now); err != nil {
				return err
			}
		}
		before, had, err := s.partDays(ctx, tx, incomes, id)
		if err != nil {
			return err
		}
		nothing := income.Nothing(before, had, today)
		// The places are given anew: two parts may have changed theirs.
		if _, err := tx.ExecContext(ctx, "UPDATE expected_incomes SET part = NULL, share = NULL, percent = NULL WHERE split_id = ?", id); err != nil {
			return err
		}
		kept := map[string]bool{}
		for n, p := range parts {
			var i income.Income
			if p.IncomeID == "" {
				if i, err = s.insert(ctx, tx, terms[n], id, now); err == nil {
					// The salary was there before: like every change, from tomorrow on.
					err = s.storeDays(ctx, tx, i, nil, shift(today, 1), today, now)
				}
			} else {
				was := incomes[p.IncomeID]
				i, err = s.change(ctx, tx, was, was.Version, terms[n], today, now)
			}
			if err != nil {
				return err
			}
			kept[i.ID] = true
			if err := setPart(ctx, tx, i.ID, n+1, p); err != nil {
				return err
			}
		}
		for _, p := range old.Parts {
			if !kept[p.IncomeID] {
				// A day the salary did not need does not come back without its part.
				for _, d := range had[p.IncomeID] {
					if nothing(p.IncomeID, d.Scheduled) {
						if _, err := tx.ExecContext(ctx, "DELETE FROM expected_income_days WHERE income_id = ? AND scheduled_date = ?", p.IncomeID, sqlvalue.Date{Date: d.Scheduled}); err != nil {
							return err
						}
					}
				}
				if err := s.endPart(ctx, tx, incomes[p.IncomeID], today, now); err != nil {
					return err
				}
			}
		}
		if out, incomes, err = s.split(ctx, tx, id); err != nil {
			return err
		}
		if changedTerms(old, out) {
			if err := s.replan(ctx, tx, before, had, incomes, id, today); err != nil {
				return err
			}
		}
		return s.event(ctx, tx, audit.ExpectedIncomeSplitUpdated, actor, income.SplitTargetType, id, now, map[string]string{"fields": changedSplit(old, out)})
	})
	return out, err
}

// partDays returns the present and former parts of a salary with their stored
// days.
func (s *Store) partDays(ctx context.Context, tx *sql.Tx, incomes map[string]income.Income, id string) ([]income.Income, map[string][]income.Day, error) {
	var parts []income.Income
	stored := map[string][]income.Day{}
	for _, i := range incomes {
		if i.Split.SplitID != id {
			continue
		}
		days, err := s.storedDays(ctx, tx, i.ID)
		if err != nil {
			return nil, nil, err
		}
		parts, stored[i.ID] = append(parts, i), days
	}
	return parts, stored, nil
}

// replan applies [income.Replanned] to the days of a changed salary.
func (s *Store) replan(ctx context.Context, tx *sql.Tx, before []income.Income, had map[string][]income.Day, incomes map[string]income.Income, id string, today calendar.Date) error {
	_, stored, err := s.partDays(ctx, tx, incomes, id)
	if err != nil {
		return err
	}
	for _, r := range income.Replanned(before, had, stored, today) {
		day := sqlvalue.Date{Date: r.Scheduled}
		if r.Anew {
			i := incomes[r.IncomeID]
			_, err = tx.ExecContext(ctx, "UPDATE expected_income_days SET amount = ?, currency = ?, amount_kind = ?, part_amount = NULL, part_currency = NULL, whole_amount = NULL, whole_currency = NULL, terms_at = NULL WHERE income_id = ? AND scheduled_date = ?",
				sqlvalue.Amount{Decimal: i.Amount.Amount()}, i.Amount.Currency().Code(), i.Kind, r.IncomeID, day)
		} else {
			_, err = tx.ExecContext(ctx, "UPDATE expected_income_days SET part_amount = ?, part_currency = ?, whole_amount = ?, whole_currency = ?, terms_at = ? WHERE income_id = ? AND scheduled_date = ?",
				sqlvalue.Amount{Decimal: r.Planned.Part.Amount()}, r.Planned.Part.Currency().Code(), sqlvalue.Amount{Decimal: r.Planned.Whole.Amount()}, r.Planned.Whole.Currency().Code(), store.Timestamp{Time: r.Planned.At}, r.IncomeID, day)
		}
		if err != nil {
			return err
		}
	}
	return nil
}

// endPart ends an income the salary no longer has with the last day it was
// expected on through today, so that nothing more is expected of it.
func (s *Store) endPart(ctx context.Context, tx *sql.Tx, i income.Income, today calendar.Date, now time.Time) error {
	stored, err := s.storedDays(ctx, tx, i.ID)
	if err != nil {
		return err
	}
	if err := s.storeDays(ctx, tx, i, stored, shift(i.Since, 1), today, now); err != nil {
		return err
	}
	var last sql.Null[sqlvalue.Date]
	if err := tx.QueryRowContext(ctx, "SELECT max(scheduled_date) FROM expected_income_days WHERE income_id = ? AND expected_date <= ?", i.ID, sqlvalue.Date{Date: today}).Scan(&last); err != nil {
		return err
	}
	f := i.Fields
	end := shift(today, -1)
	if last.Valid {
		end = last.V.Date
	}
	if f.End.IsZero() || end.Before(f.End) {
		f.End = end
	}
	if f.End.Before(f.Start) {
		f.Start = f.End
	}
	_, err = s.change(ctx, tx, i, i.Version, f, today, now)
	return err
}

// changedTerms reports whether a change can touch what days are expected with.
func changedTerms(a, b income.Split) bool {
	return !a.Amount.Identical(b.Amount) || a.Kind != b.Kind || a.Start != b.Start || a.End != b.End || !sameParts(a, b)
}

func sameParts(a, b income.Split) bool {
	return slices.EqualFunc(a.Parts, b.Parts, func(x, y income.Part) bool {
		return x.IncomeID == y.IncomeID && x.Share == y.Share && x.Percent.Equal(y.Percent) && x.Schedule == y.Schedule && x.Amount.Equal(y.Amount)
	})
}

func changedSplit(a, b income.Split) string {
	out := changedFields(a.Fields, b.Fields)
	if sameParts(a, b) {
		return out
	}
	return strings.TrimPrefix(out+",parts", ",")
}

// DeleteSplit implements [income.Store]. The parts, present and former, go with
// the salary.
func (s *Store) DeleteSplit(ctx context.Context, actor audit.Actor, id string, expected int64) error {
	now := s.now().UTC()
	return s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		cur, _, err := s.split(ctx, tx, id)
		if err != nil {
			return err
		}
		if err := store.DeleteVersioned(ctx, tx, "expected_income_splits", id, expected); err != nil {
			return err
		}
		return s.event(ctx, tx, audit.ExpectedIncomeSplitDeleted, actor, income.SplitTargetType, id, now, splitDetails(cur))
	})
}
