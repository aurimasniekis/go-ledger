package sorting

import (
	"context"
	"database/sql"
	"encoding/json"
	"slices"

	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/merchants"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/organisation"
	"github.com/aurimasniekis/go-ledger/internal/domain/presentation"
	"github.com/aurimasniekis/go-ledger/internal/domain/sorting"
	"github.com/aurimasniekis/go-ledger/internal/store"
	"github.com/aurimasniekis/go-ledger/internal/store/sqlvalue"
)

// placingDate is the day a transaction counts for, as in the cash flow.
const placingDate = "coalesce(t.booking_date, t.value_date, t.transaction_date)"

// line lists, for every transaction in the JSON list ?1, itself (depth 0) and
// the pending ones it replaced: what was set on those holds for it too.
const line = "WITH RECURSIVE line (root, id, depth) AS (SELECT value, value, 0 FROM json_each(?1)" +
	" UNION SELECT l.root, t.id, l.depth + 1 FROM line l JOIN bank_transactions t ON t.superseded_by = l.id WHERE l.depth < 8) "

// load returns the transactions with what holds for them now, in a fixed
// number of queries. Unknown ones are left out.
func (s *Store) load(ctx context.Context, tx *sql.Tx, ids []string) (map[string]*sorting.Stored, error) {
	list, err := jsonIDs(ids)
	if err != nil {
		return nil, err
	}
	out := make(map[string]*sorting.Stored, len(ids))
	err = each(ctx, tx, func(scan func(...any) error) error {
		st := &sorting.Stored{Turned: map[sorting.Field][]string{}}
		var amount sqlvalue.Amount
		var currency sqlvalue.Currency
		var date sqlvalue.Date
		if err := scan(&st.ID, &st.Text, &st.Counterparty, &amount, &currency, &date); err != nil {
			return err
		}
		st.Date = date.Date
		if st.Amount, err = money.New(amount.Decimal, currency.Currency); err != nil {
			return err
		}
		out[st.ID] = st
		return nil
	}, "SELECT t.id, t.raw_description, t.counterparty_name, t.source_amount, t.source_currency, "+placingDate+
		" FROM bank_transactions t WHERE t.id IN (SELECT value FROM json_each(?1))", list)
	if err != nil {
		return nil, err
	}

	// Rows come nearest first. A farther one wins only where the nearer could
	// not have replaced it.
	nearest := func(cur *sorting.Held, next sorting.Held) {
		if cur.Origin == "" || !organisation.CanReplace(cur.Origin, next.Origin) {
			*cur = next
		}
	}
	values := func(q string, put func(st *sorting.Stored, field string, h sorting.Held)) error {
		return each(ctx, tx, func(scan func(...any) error) error {
			var root, field string
			var h sorting.Held
			var value sql.Null[string]
			var depth int
			if err := scan(&root, &depth, &field, &value, &h.Origin, &h.Source); err != nil {
				return err
			}
			h.Value, h.Inherited = value.V, depth > 0
			if st := out[root]; st != nil {
				put(st, field, h)
			}
			return nil
		}, line+q+" ORDER BY l.root, l.depth, l.id", list)
	}
	err = values("SELECT l.root, l.depth, d.field, d.value, d.origin, d.source FROM line l JOIN transaction_details d ON d.transaction_id = l.id",
		func(st *sorting.Stored, field string, h sorting.Held) {
			switch presentation.Field(field) {
			case presentation.FieldTitle:
				nearest(&st.Title, h)
			case presentation.FieldBranch:
				nearest(&st.Branch, h)
			case presentation.FieldKind:
				nearest(&st.Kind, h)
			}
		})
	if err != nil {
		return nil, err
	}
	err = values("SELECT l.root, l.depth, '', d.payment_id, d.origin, d.source FROM line l JOIN transaction_fee_links d ON d.fee_id = l.id",
		func(st *sorting.Stored, _ string, h sorting.Held) { nearest(&st.FeeOf, h) })
	if err != nil {
		return nil, err
	}
	err = values("SELECT l.root, l.depth, '', d.category_id, d.origin, d.source FROM line l JOIN category_assignments d ON d.object_type = 'transaction' AND d.object_id = l.id",
		func(st *sorting.Stored, _ string, h sorting.Held) { nearest(&st.Category, h) })
	if err != nil {
		return nil, err
	}

	// A label the person took off is a row of theirs without the label.
	labels := map[string]map[string]sorting.Held{}
	err = values("SELECT l.root, l.depth, d.label_id, CASE d.removed WHEN 0 THEN d.label_id END, d.origin, d.source FROM line l JOIN label_assignments d ON d.object_type = 'transaction' AND d.object_id = l.id",
		func(st *sorting.Stored, label string, h sorting.Held) {
			if labels[st.ID] == nil {
				labels[st.ID] = map[string]sorting.Held{}
			}
			cur := labels[st.ID][label]
			nearest(&cur, h)
			labels[st.ID][label] = cur
		})
	if err != nil {
		return nil, err
	}
	for id, held := range labels {
		st := out[id]
		for label, h := range held {
			if h.Value == "" {
				st.RemovedLabels = append(st.RemovedLabels, label)
			} else {
				st.Labels = append(st.Labels, h)
			}
		}
		slices.Sort(st.RemovedLabels)
		slices.SortFunc(st.Labels, func(a, b sorting.Held) int { return compare(a.Value, b.Value) })
	}
	if err := s.loadMerchants(ctx, tx, list, out); err != nil {
		return nil, err
	}
	// A payment of two commitments with different categories takes neither.
	mixed := map[string]bool{}
	err = each(ctx, tx, func(scan func(...any) error) error {
		var id, commitment, category string
		if err := scan(&id, &commitment, &category); err != nil {
			return err
		}
		st := out[id]
		switch {
		case st == nil:
		case st.Commitment != nil && st.Commitment.Value != category:
			mixed[id] = true
		case st.Commitment == nil:
			st.Commitment = &sorting.Held{Value: category, Origin: organisation.OriginRule, Source: sorting.CommitmentSource(commitment)}
		}
		return nil
	}, "SELECT DISTINCT m.transaction_id, o.commitment_id, a.category_id FROM payment_matches m JOIN commitment_occurrences o ON o.id = m.occurrence_id"+
		" JOIN category_assignments a ON a.object_type = 'commitment' AND a.object_id = o.commitment_id JOIN categories c ON c.id = a.category_id AND c.archived_at IS NULL"+
		" WHERE m.state = 'confirmed' AND m.transaction_id IN (SELECT value FROM json_each(?1)) ORDER BY m.transaction_id, o.commitment_id", list)
	if err != nil {
		return nil, err
	}
	for id := range mixed {
		out[id].Commitment = nil
	}
	return out, loadTurned(ctx, tx, list, out)
}

func compare(a, b string) int {
	switch {
	case a < b:
		return -1
	case a > b:
		return 1
	}
	return 0
}

// loadMerchants reads the merchants with the rules of the merchant pages: the
// person's decision, of the transaction or else the latest of the ones it
// replaced, then the answer.
func (s *Store) loadMerchants(ctx context.Context, tx *sql.Tx, list string, out map[string]*sorting.Stored) error {
	type decision struct {
		merchants.Review
		own bool
	}
	reviews := map[string]decision{}
	err := each(ctx, tx, func(scan func(...any) error) error {
		var root string
		var depth int
		var r merchants.Review
		var id string
		var at store.Timestamp
		if err := scan(&root, &depth, &id, &r.Decision, &r.Name, &r.MerchantID, &r.MerchantName, &at); err != nil {
			return err
		}
		r.TransactionID, r.DecidedAt = banking.TransactionID(id), at.Time
		cur, ok := reviews[root]
		if !ok || !cur.own && r.DecidedAt.After(cur.DecidedAt) {
			reviews[root] = decision{r, depth == 0}
		}
		return nil
	}, line+"SELECT l.root, l.depth, l.id, r.decision, r.name, coalesce(r.merchant_id, ''), coalesce(m.display_name, ''), r.decided_at"+
		" FROM line l JOIN merchant_reviews r ON r.transaction_id = l.id LEFT JOIN merchants m ON m.id = r.merchant_id ORDER BY l.root, l.depth, l.id", list)
	if err != nil {
		return err
	}
	answers := map[string]*merchants.Enrichment{}
	err = each(ctx, tx, func(scan func(...any) error) error {
		var e merchants.Enrichment
		var id string
		var confidence sql.Null[int]
		if err := scan(&id, &e.Status, &e.Name, &e.Source, &confidence, &e.MerchantID, &e.MerchantName); err != nil {
			return err
		}
		e.TransactionID, e.Confidence = banking.TransactionID(id), merchants.Confidence(confidence.V)
		answers[id] = &e
		return nil
	}, "SELECT e.transaction_id, e.status, e.name, e.source, e.confidence, coalesce(e.merchant_id, ''), coalesce(m.display_name, '')"+
		" FROM merchant_enrichments e LEFT JOIN merchants m ON m.id = e.merchant_id WHERE e.transaction_id IN (SELECT value FROM json_each(?1))", list)
	if err != nil {
		return err
	}
	for id, st := range out {
		var review *merchants.Review
		if r, ok := reviews[id]; ok {
			review = &r.Review
		}
		m := merchants.Resolve(answers[id], review, s.threshold)
		st.MerchantID, st.MerchantName = m.MerchantID, m.Name
		switch {
		case m.IdentitySource == "user" || m.State == merchants.StateRejected:
			st.MerchantOrigin = organisation.OriginUser
		case m.IdentitySource == merchants.SourceRule:
			st.MerchantOrigin = organisation.OriginRule
		case m.IdentitySource == merchants.SourceAssistant:
			st.MerchantOrigin = organisation.OriginModel
		}
	}
	return nil
}

// loadTurned reads what a person undid or turned down as a suggestion.
func loadTurned(ctx context.Context, tx *sql.Tx, list string, out map[string]*sorting.Stored) error {
	add := func(id string, f sorting.Field, values ...string) {
		if st := out[id]; st != nil {
			for _, v := range values {
				if !slices.Contains(st.Turned[f], v) {
					st.Turned[f] = append(st.Turned[f], v)
				}
			}
		}
	}
	err := each(ctx, tx, func(scan func(...any) error) error {
		var root, field, after string
		if err := scan(&root, &field, &after); err != nil {
			return err
		}
		held, err := parse(after)
		if err != nil {
			return err
		}
		for _, h := range held {
			add(root, sorting.Field(field), h.Value)
		}
		return nil
	}, line+"SELECT l.root, c.field, c.after_value FROM line l JOIN sorting_changes c ON c.transaction_id = l.id AND c.undone = 1", list)
	if err != nil {
		return err
	}
	return each(ctx, tx, func(scan func(...any) error) error {
		var root, task, raw string
		if err := scan(&root, &task, &raw); err != nil {
			return err
		}
		var d struct {
			Choice  *string
			Choices []string
		}
		if err := json.Unmarshal([]byte(raw), &d); err != nil {
			return err
		}
		switch {
		case task == "label_suggestion":
			add(root, sorting.FieldLabels, d.Choices...)
		case d.Choice != nil:
			add(root, sorting.FieldCategory, *d.Choice)
		}
		return nil
	}, line+"SELECT l.root, d.task, d.decision FROM line l JOIN decision_suggestions d ON d.object_type = 'transaction' AND d.object_id = l.id"+
		" WHERE d.state = 'rejected' AND d.task IN ('categorisation', 'label_suggestion')", list)
}

// record is one value in sorting_changes: what it was or became, and where it
// comes from.
type record struct {
	Value     string              `json:"value"`
	Origin    organisation.Origin `json:"origin,omitempty"`
	Source    string              `json:"source,omitempty"`
	Inherited bool                `json:"inherited,omitempty"`
}

func parse(raw string) ([]record, error) {
	var out []record
	err := json.Unmarshal([]byte(raw), &out)
	return out, err
}
