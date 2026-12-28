package sorting

import (
	"context"
	"database/sql"
	"errors"
	"slices"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
	"github.com/aurimasniekis/go-ledger/internal/domain/sorting"
	"github.com/aurimasniekis/go-ledger/internal/store"
	"github.com/aurimasniekis/go-ledger/internal/store/sqlvalue"
)

const ruleTarget = "sorting_rule"

// rulesTx returns every rule, oldest first.
func rulesTx(ctx context.Context, tx *sql.Tx) ([]sorting.Rule, error) {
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

func ruleTx(ctx context.Context, tx *sql.Tx, id string) (rule sorting.Rule, all []sorting.Rule, err error) {
	if all, err = rulesTx(ctx, tx); err != nil {
		return rule, nil, err
	}
	i := slices.IndexFunc(all, func(r sorting.Rule) bool { return r.ID == id })
	if i < 0 {
		return rule, all, resource.ErrNotFound
	}
	return all[i], all, nil
}

// Rules returns every rule, oldest first. There are few: they are what a
// person taught Ledger.
func (s *Store) Rules(ctx context.Context) ([]sorting.Rule, error) {
	var out []sorting.Rule
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) (err error) {
		out, err = rulesTx(ctx, tx)
		return err
	})
	return out, err
}

// Rule returns one rule or [resource.ErrNotFound].
func (s *Store) Rule(ctx context.Context, id string) (sorting.Rule, error) {
	var out sorting.Rule
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) (err error) {
		out, _, err = ruleTx(ctx, tx, id)
		return err
	})
	return out, err
}

// Uses returns how many transactions have their category or title from each
// rule now.
func (s *Store) Uses(ctx context.Context) (map[string]int, error) {
	out := map[string]int{}
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		return each(ctx, tx, func(scan func(...any) error) error {
			var id string
			var n int
			if err := scan(&id, &n); err != nil {
				return err
			}
			out[id] = n
			return nil
		}, "SELECT substr(source, 6), count(DISTINCT id) FROM (SELECT source, object_id AS id FROM category_assignments WHERE object_type = 'transaction' AND source GLOB 'rule:*'"+
			" UNION ALL SELECT source, transaction_id FROM transaction_details WHERE field = 'title' AND source GLOB 'rule:*'"+
			" UNION ALL SELECT source, object_id FROM label_assignments WHERE object_type = 'transaction' AND source GLOB 'rule:*') GROUP BY source")
	})
	return out, err
}

// checkRefs reports what the fields name that does not exist or takes nothing
// new.
func checkRefs(ctx context.Context, tx *sql.Tx, f sorting.Fields) error {
	var errs []commitments.FieldError
	check := func(field, q, id string) error {
		if id == "" {
			return nil
		}
		n, err := count(ctx, tx, q, id)
		if err == nil && n == 0 {
			errs = append(errs, commitments.FieldError{Field: field, Message: "names nothing that is in use"})
		}
		return err
	}
	const merchant = "SELECT count(*) FROM merchants WHERE id = ? AND archived_at IS NULL AND merged_into_id IS NULL"
	err := errors.Join(
		check("match.merchant_id", merchant, f.Match.MerchantID),
		check("set.merchant_id", merchant, f.Set.MerchantID),
		check("set.category_id", "SELECT count(*) FROM categories WHERE id = ? AND archived_at IS NULL", f.Set.CategoryID))
	for _, id := range f.Set.LabelIDs {
		err = errors.Join(err, check("set.label_ids", "SELECT count(*) FROM labels WHERE id = ? AND archived_at IS NULL", id))
	}
	if err != nil {
		return err
	}
	return commitments.Validation(errs)
}

func ruleArgs(f sorting.Fields) []any {
	var currency, from, below any
	for m, to := range map[*money.Money]*any{f.Match.AmountFrom: &from, f.Match.AmountBelow: &below} {
		if m != nil {
			*to, currency = sqlvalue.Amount{Decimal: m.Amount()}, sqlvalue.Currency{Currency: m.Currency()}
		}
	}
	kind := "merchant"
	if f.Match.Words != "" {
		kind = "text"
	}
	return []any{kind, nullable(f.Match.MerchantID), nullable(f.Match.Words), nullable(string(f.Match.Direction)), currency, from, below,
		nullable(f.Set.CategoryID), nullable(f.Set.MerchantID), nullable(f.Set.Title), f.Enabled}
}

func putLabels(ctx context.Context, tx *sql.Tx, id string, labels []string) error {
	if _, err := tx.ExecContext(ctx, "DELETE FROM sorting_rule_labels WHERE rule_id = ?", id); err != nil {
		return err
	}
	for _, l := range labels {
		if _, err := tx.ExecContext(ctx, "INSERT INTO sorting_rule_labels (rule_id, label_id) VALUES (?, ?)", id, l); err != nil {
			return err
		}
	}
	return nil
}

// SaveRules makes rules and takes away the ones they replace, all or nothing.
// A rule that contradicts one that stays is a [*sorting.ConflictError].
func (s *Store) SaveRules(ctx context.Context, actor audit.Actor, fields []sorting.Fields, by sorting.MadeBy, replaces []string) ([]sorting.Rule, error) {
	fields = slices.Clone(fields)
	for i := range fields {
		fields[i] = fields[i].Normalized()
		if err := commitments.Validation(fields[i].Validate()); err != nil {
			return nil, err
		}
	}
	at := s.time()
	var out []sorting.Rule
	err := s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		out = nil
		for _, id := range replaces {
			r, _, err := ruleTx(ctx, tx, id)
			if err != nil {
				return err
			}
			if err := s.deleteRule(ctx, tx, actor, r, at); err != nil {
				return err
			}
		}
		for _, f := range fields {
			all, err := rulesTx(ctx, tx)
			if err != nil {
				return err
			}
			if err := checkRefs(ctx, tx, f); err != nil {
				return err
			}
			if r, ok := sorting.Conflict("", f, all); ok {
				return &sorting.ConflictError{Rule: r}
			}
			id := s.newID()
			if _, err := tx.ExecContext(ctx, "INSERT INTO sorting_rules (id, made_by, created_at, updated_at, match_kind, merchant_id, text_key, direction, currency, amount_from, amount_below, set_category_id, set_merchant_id, set_title, enabled)"+
				" VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", append([]any{id, string(by), ts(at), ts(at)}, ruleArgs(f)...)...); err != nil {
				return err
			}
			if err := putLabels(ctx, tx, id, f.Set.LabelIDs); err != nil {
				return err
			}
			if err := s.event(ctx, tx, audit.SortingRuleCreated, actor, ruleTarget, id, at, map[string]string{"made_by": string(by)}); err != nil {
				return err
			}
			r, _, err := ruleTx(ctx, tx, id)
			if err != nil {
				return err
			}
			out = append(out, r)
		}
		return nil
	})
	return out, err
}

// UpdateRule changes a rule. A learned rule that a person changes is theirs.
func (s *Store) UpdateRule(ctx context.Context, actor audit.Actor, id string, expected int64, change func(sorting.Fields) sorting.Fields) (sorting.Rule, error) {
	at := s.time()
	var out sorting.Rule
	err := s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		cur, all, err := ruleTx(ctx, tx, id)
		if err != nil {
			return err
		}
		if cur.Version != expected {
			return &resource.VersionConflictError{Expected: expected, Current: cur.Version}
		}
		f := change(cur.Fields).Normalized()
		if err := commitments.Validation(f.Validate()); err != nil {
			return err
		}
		if err := checkRefs(ctx, tx, f); err != nil {
			return err
		}
		if r, ok := sorting.Conflict(id, f, all); ok {
			return &sorting.ConflictError{Rule: r}
		}
		if _, err := store.UpdateVersioned(ctx, tx, "sorting_rules", "made_by = 'person', updated_at = ?, match_kind = ?, merchant_id = ?, text_key = ?, direction = ?, currency = ?, amount_from = ?, amount_below = ?,"+
			" set_category_id = ?, set_merchant_id = ?, set_title = ?, enabled = ?", id, expected, append([]any{ts(at)}, ruleArgs(f)...)...); err != nil {
			return err
		}
		if err := putLabels(ctx, tx, id, f.Set.LabelIDs); err != nil {
			return err
		}
		if err := s.event(ctx, tx, audit.SortingRuleUpdated, actor, ruleTarget, id, at, map[string]string{"made_by": string(sorting.MadeByPerson)}); err != nil {
			return err
		}
		out, _, err = ruleTx(ctx, tx, id)
		return err
	})
	return out, err
}

func (s *Store) deleteRule(ctx context.Context, tx *sql.Tx, actor audit.Actor, r sorting.Rule, at time.Time) error {
	if err := store.DeleteVersioned(ctx, tx, "sorting_rules", r.ID, r.Version); err != nil {
		return err
	}
	return s.event(ctx, tx, audit.SortingRuleDeleted, actor, ruleTarget, r.ID, at, map[string]string{"made_by": string(r.MadeBy)})
}

// DeleteRule deletes a rule. What it gave to transactions stays.
func (s *Store) DeleteRule(ctx context.Context, actor audit.Actor, id string, expected int64) error {
	return s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		r, _, err := ruleTx(ctx, tx, id)
		if err != nil {
			return err
		}
		if r.Version != expected {
			return &resource.VersionConflictError{Expected: expected, Current: r.Version}
		}
		return s.deleteRule(ctx, tx, actor, r, s.time())
	})
}

// allIDs lists the transactions that count, newest first.
func allIDs(ctx context.Context, tx *sql.Tx, where string, args ...any) ([]string, error) {
	return texts(ctx, tx, "SELECT t.id FROM bank_transactions t WHERE t.superseded_by IS NULL AND t.booking_status <> 'cancelled'"+where+" ORDER BY "+placingDate+" DESC, t.id DESC", args...)
}

// chunk is how many transactions are read or changed at once.
const chunk = 200

// Try says what rules, saved or not, would do to the stored transactions.
// tried take the place of rules with the same ID and of replaced.
func (s *Store) Try(ctx context.Context, tried []sorting.Rule, replaced []string) (sorting.Preview, error) {
	var out sorting.Preview
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		for i := range tried {
			tried[i].Fields = tried[i].Normalized()
			if err := commitments.Validation(tried[i].Validate()); err != nil {
				return err
			}
			if err := checkRefs(ctx, tx, tried[i].Fields); err != nil {
				return err
			}
		}
		rules, err := rulesTx(ctx, tx)
		if err != nil {
			return err
		}
		ids, err := allIDs(ctx, tx, "")
		if err != nil {
			return err
		}
		var all []sorting.Stored
		for part := range slices.Chunk(ids, chunk) {
			got, err := s.load(ctx, tx, part)
			if err != nil {
				return err
			}
			for _, id := range part {
				if st := got[id]; st != nil {
					all = append(all, *st)
				}
			}
		}
		out = sorting.Try(tried, rules, replaced, all)
		return nil
	})
	return out, err
}

// choices returns the categories that people chose, by merchant.
func (s *Store) choices(ctx context.Context, tx *sql.Tx, merchantID string) (map[string][]sorting.Choice, error) {
	at := map[string]store.Timestamp{}
	var ids []string
	// A choice on a pending transaction counts for the booked one.
	err := each(ctx, tx, func(scan func(...any) error) error {
		var id string
		var when store.Timestamp
		if err := scan(&id, &when); err != nil {
			return err
		}
		ids = append(ids, id)
		at[id] = when
		return nil
	}, "WITH RECURSIVE up (id, next, at, depth) AS (SELECT t.id, t.superseded_by, c.set_at, 0 FROM category_assignments c JOIN bank_transactions t ON t.id = c.object_id WHERE c.object_type = 'transaction' AND c.origin = 'user'"+
		" UNION SELECT t.id, t.superseded_by, up.at, up.depth + 1 FROM up JOIN bank_transactions t ON t.id = up.next WHERE up.depth < 8)"+
		" SELECT id, max(at) FROM up WHERE next IS NULL GROUP BY id ORDER BY id")
	if err != nil {
		return nil, err
	}
	said := map[string]string{}
	err = each(ctx, tx, func(scan func(...any) error) error {
		var id, after string
		if err := scan(&id, &after); err != nil {
			return err
		}
		if held, err := parse(after); err != nil {
			return err
		} else if len(held) > 0 {
			said[id] = held[0].Value
		}
		return nil
	}, "SELECT transaction_id, after_value FROM sorting_changes WHERE field = 'category' ORDER BY run_id")
	if err != nil {
		return nil, err
	}
	accepted, err := texts(ctx, tx, "SELECT object_id FROM decision_suggestions WHERE object_type = 'transaction' AND task = 'categorisation' AND state = 'accepted'")
	if err != nil {
		return nil, err
	}
	out := map[string][]sorting.Choice{}
	for part := range slices.Chunk(ids, chunk) {
		got, err := s.load(ctx, tx, part)
		if err != nil {
			return nil, err
		}
		for _, id := range part {
			st := got[id]
			if st == nil || st.MerchantID == "" || merchantID != "" && st.MerchantID != merchantID || st.Category.Origin != "user" {
				continue
			}
			c := sorting.Choice{TransactionID: id, Amount: st.Amount, CategoryID: st.Category.Value, How: sorting.HowByHand, At: at[id].Time}
			switch v, ok := said[id]; {
			case ok && v == c.CategoryID, !ok && slices.Contains(accepted, id):
				c.How = sorting.HowAccepted
			case ok:
				c.How = sorting.HowCorrected
			}
			out[st.MerchantID] = append(out[st.MerchantID], c)
		}
	}
	return out, nil
}

// Learn says what the category a person just chose for a transaction teaches.
func (s *Store) Learn(ctx context.Context, transactionID string) (sorting.Lesson, error) {
	var out sorting.Lesson
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		got, err := s.load(ctx, tx, []string{transactionID})
		if err != nil {
			return err
		}
		st := got[transactionID]
		if st == nil {
			return resource.ErrNotFound
		}
		if st.MerchantID == "" || st.Category.Origin != "user" {
			return nil
		}
		all, err := s.choices(ctx, tx, st.MerchantID)
		if err != nil {
			return err
		}
		mine := all[st.MerchantID]
		i := slices.IndexFunc(mine, func(c sorting.Choice) bool { return c.TransactionID == transactionID })
		if i < 0 {
			return nil
		}
		rules, err := rulesTx(ctx, tx)
		if err != nil {
			return err
		}
		out = sorting.Learn(st.MerchantID, mine[i], mine, rules)
		return nil
	})
	return out, err
}

// Proposals returns the rules that earlier choices add up to.
func (s *Store) Proposals(ctx context.Context) ([]sorting.Proposal, error) {
	var out []sorting.Proposal
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		out = nil
		all, err := s.choices(ctx, tx, "")
		if err != nil {
			return err
		}
		rules, err := rulesTx(ctx, tx)
		if err != nil {
			return err
		}
		for id, choices := range all {
			f, ok := sorting.Ready(id, choices, rules)
			if !ok {
				continue
			}
			var name string
			err := tx.QueryRowContext(ctx, "SELECT display_name FROM merchants WHERE id = ? AND archived_at IS NULL", id).Scan(&name)
			if noRows(err) {
				continue
			}
			if err != nil {
				return err
			}
			out = append(out, sorting.Proposal{Fields: f, MerchantName: name, Choices: len(choices)})
		}
		slices.SortFunc(out, func(a, b sorting.Proposal) int {
			if a.Choices != b.Choices {
				return b.Choices - a.Choices
			}
			return compare(a.MerchantName, b.MerchantName)
		})
		return nil
	})
	return out, err
}
