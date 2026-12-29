// Package sortingrules reads the sorting rules (ADR-0123) for the stores that
// must respect them: the rules of a category or a label that is replaced, or of
// a merchant that is merged, move along, and nothing a rule uses is deleted.
package sortingrules

import (
	"context"
	"database/sql"
	"slices"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/sorting"
	"github.com/aurimasniekis/go-ledger/internal/store"
	"github.com/aurimasniekis/go-ledger/internal/store/sqlvalue"
)

// All returns every rule, oldest first.
func All(ctx context.Context, tx *sql.Tx) ([]sorting.Rule, error) {
	out := []sorting.Rule{}
	err := each(ctx, tx, func(scan func(...any) error) error {
		var r sorting.Rule
		var direction, currency sql.Null[string]
		var from, below sql.Null[sqlvalue.Amount]
		var created, updated store.Timestamp
		if err := scan(&r.ID, &r.Match.MerchantID, &r.Match.Words, &direction, &currency, &from, &below, &r.Set.CategoryID, &r.Set.MerchantID, &r.Set.Title,
			&r.MadeBy, &r.Enabled, &r.Version, &created, &updated, &r.MerchantName, &r.SetMerchantName); err != nil {
			return err
		}
		r.Match.Direction = sorting.Direction(direction.V)
		for _, limit := range []struct {
			v  sql.Null[sqlvalue.Amount]
			to **money.Money
		}{{from, &r.Match.AmountFrom}, {below, &r.Match.AmountBelow}} {
			if !limit.v.Valid {
				continue
			}
			c, err := money.ParseCurrency(currency.V)
			if err != nil {
				return err
			}
			m, err := money.New(limit.v.V.Decimal, c)
			if err != nil {
				return err
			}
			*limit.to = &m
		}
		r.CreatedAt, r.UpdatedAt = created.Time, updated.Time
		out = append(out, r)
		return nil
	}, "SELECT r.id, coalesce(r.merchant_id, ''), coalesce(r.text_key, ''), r.direction, r.currency, r.amount_from, r.amount_below, coalesce(r.set_category_id, ''), coalesce(r.set_merchant_id, ''),"+
		" coalesce(r.set_title, ''), r.made_by, r.enabled, r.version, r.created_at, r.updated_at, coalesce(m.display_name, ''), coalesce(s.display_name, '')"+
		" FROM sorting_rules r LEFT JOIN merchants m ON m.id = r.merchant_id LEFT JOIN merchants s ON s.id = r.set_merchant_id ORDER BY r.id")
	if err != nil {
		return nil, err
	}
	labels := map[string][]string{}
	err = each(ctx, tx, func(scan func(...any) error) error {
		var rule, label string
		if err := scan(&rule, &label); err != nil {
			return err
		}
		labels[rule] = append(labels[rule], label)
		return nil
	}, "SELECT rule_id, label_id FROM sorting_rule_labels ORDER BY rule_id, label_id")
	for i := range out {
		out[i].Set.LabelIDs = labels[out[i].ID]
	}
	return out, err
}

func each(ctx context.Context, tx *sql.Tx, f func(scan func(...any) error) error, q string, args ...any) error {
	rows, err := tx.QueryContext(ctx, q, args...)
	if err != nil {
		return err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		if err := f(rows.Scan); err != nil {
			return err
		}
	}
	return rows.Err()
}

// Using returns the rules that use the category, the label or the merchant with
// this id, oldest first.
func Using(ctx context.Context, tx *sql.Tx, id string) ([]string, error) {
	var ids []string
	err := each(ctx, tx, func(scan func(...any) error) error {
		var rule string
		if err := scan(&rule); err != nil {
			return err
		}
		ids = append(ids, rule)
		return nil
	}, "SELECT id FROM sorting_rules WHERE set_category_id = ?1 OR merchant_id = ?1 OR set_merchant_id = ?1"+
		" UNION SELECT rule_id FROM sorting_rule_labels WHERE label_id = ?1 ORDER BY 1", id)
	return ids, err
}

// Unused returns a [*sorting.InUseError] that names the rules that use the
// merchant with this id; nil when none does.
func Unused(ctx context.Context, tx *sql.Tx, id string) error {
	ids, err := Using(ctx, tx, id)
	if err == nil && len(ids) > 0 {
		err = &sorting.InUseError{RuleIDs: ids}
	}
	return err
}

// Replace puts one category or label in the place of another in every rule and
// returns how many rules that were. One that then says the same as another rule
// is removed. When one contradicts another, it is a [*sorting.ConflictError]
// and the caller must roll back.
func Replace(ctx context.Context, tx *sql.Tx, from, to string, at time.Time) (int, error) {
	ids, err := Using(ctx, tx, from)
	if err != nil || len(ids) == 0 {
		return 0, err
	}
	if _, err := tx.ExecContext(ctx, "UPDATE sorting_rules SET set_category_id = CASE WHEN set_category_id = ?1 THEN ?2 ELSE set_category_id END, updated_at = ?3, version = version + 1"+
		" WHERE set_category_id = ?1 OR id IN (SELECT rule_id FROM sorting_rule_labels WHERE label_id = ?1)", from, to, store.Timestamp{Time: at}); err != nil {
		return 0, err
	}
	if _, err := tx.ExecContext(ctx, "INSERT OR IGNORE INTO sorting_rule_labels (rule_id, label_id) SELECT rule_id, ? FROM sorting_rule_labels WHERE label_id = ?", to, from); err != nil {
		return 0, err
	}
	if _, err := tx.ExecContext(ctx, "DELETE FROM sorting_rule_labels WHERE label_id = ?", from); err != nil {
		return 0, err
	}
	rules, err := All(ctx, tx)
	if err != nil {
		return 0, err
	}
	for _, id := range ids {
		i := slices.IndexFunc(rules, func(r sorting.Rule) bool { return r.ID == id })
		if slices.ContainsFunc(rules, func(r sorting.Rule) bool { return r.ID != id && sorting.Same(r.Fields, rules[i].Fields) }) {
			if _, err := tx.ExecContext(ctx, "DELETE FROM sorting_rules WHERE id = ?", id); err != nil {
				return 0, err
			}
			rules = slices.Delete(rules, i, i+1)
			continue
		}
		if other, ok := sorting.Conflict(id, rules[i].Fields, rules); ok {
			return 0, &sorting.ConflictError{Rule: other}
		}
	}
	return len(ids), nil
}

// MoveMerchant gives the rules of one merchant to another and returns how many
// moved. When a moved rule then contradicts another one, it is a
// [*sorting.ConflictError] and the caller must roll back.
func MoveMerchant(ctx context.Context, tx *sql.Tx, from, into string, at time.Time) (int, error) {
	res, err := tx.ExecContext(ctx, "UPDATE sorting_rules SET merchant_id = CASE WHEN merchant_id = ?1 THEN ?2 ELSE merchant_id END,"+
		" set_merchant_id = CASE WHEN set_merchant_id = ?1 THEN ?2 ELSE set_merchant_id END, updated_at = ?3, version = version + 1 WHERE merchant_id = ?1 OR set_merchant_id = ?1",
		from, into, store.Timestamp{Time: at})
	if err != nil {
		return 0, err
	}
	n, err := res.RowsAffected()
	if err != nil || n == 0 {
		return 0, err
	}
	rules, err := All(ctx, tx)
	if err != nil {
		return 0, err
	}
	for _, r := range rules {
		if r.Match.MerchantID != into {
			continue
		}
		if other, ok := sorting.Conflict(r.ID, r.Fields, rules); ok {
			return 0, &sorting.ConflictError{Rule: other}
		}
	}
	return int(n), nil
}
