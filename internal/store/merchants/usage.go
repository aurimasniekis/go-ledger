package merchants

import (
	"context"
	"database/sql"
	"encoding/json"
	"slices"

	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/merchants"
	"github.com/aurimasniekis/go-ledger/internal/store"
	"github.com/aurimasniekis/go-ledger/internal/store/bankfacts"
)

// Merchant usage (ADR-0105): what refers to a merchant record and which bank
// transactions resolve to it, for the merchant list, the merchant record and
// the transaction list's merchant_id filter. Every read here is a fixed number
// of queries per call, never one per merchant or per transaction.

// idList is a JSON array of ids for json_each: one bound parameter however
// many ids there are.
func idList[T ~string](ids []T) (string, error) {
	out := make([]string, len(ids))
	for i, id := range ids {
		out[i] = string(id)
	}
	b, err := json.Marshal(out)
	return string(b), err
}

// Usage implements [merchants.EntityStore].
func (s *Store) Usage(ctx context.Context, ids []string) (map[string]merchants.Usage, error) {
	out := make(map[string]merchants.Usage, len(ids))
	if len(ids) == 0 {
		return out, nil
	}
	list, err := idList(ids)
	if err != nil {
		return nil, err
	}
	err = s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		// The references that keep a merchant from being deleted, counted
		// the way DeleteEntity counts them, in one query.
		const in = " IN (SELECT value FROM json_each(?1))"
		rows, err := tx.QueryContext(ctx, "SELECT 'd', merchant_id, count(*) FROM merchant_reviews WHERE merchant_id"+in+" GROUP BY merchant_id"+
			" UNION ALL SELECT 'a', merchant_id, count(*) FROM category_assignments WHERE merchant_id"+in+" GROUP BY merchant_id"+
			" UNION ALL SELECT 'a', merchant_id, count(*) FROM label_assignments WHERE removed = 0 AND merchant_id"+in+" GROUP BY merchant_id"+
			" UNION ALL SELECT 'm', merged_into_id, count(*) FROM merchants WHERE merged_into_id"+in+" GROUP BY merged_into_id", list)
		if err != nil {
			return err
		}
		defer func() { _ = rows.Close() }()
		for rows.Next() {
			var kind, id string
			var n int
			if err := rows.Scan(&kind, &id, &n); err != nil {
				return err
			}
			u := out[id]
			switch kind {
			case "d":
				u.Decisions += n
			case "a":
				u.Assignments += n
			default:
				u.MergedMerchants += n
			}
			out[id] = u
		}
		if err := rows.Close(); err != nil {
			return err
		}
		if err := rows.Err(); err != nil {
			return err
		}
		byMerchant, err := s.resolvedTx(ctx, tx, ids)
		if err != nil {
			return err
		}
		countable, err := countableIDs(ctx, tx, resolvedIDs(byMerchant))
		if err != nil {
			return err
		}
		for id, txs := range byMerchant {
			u := out[id]
			u.Transactions = countedBy(txs, countable)
			out[id] = u
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	for _, id := range ids {
		if _, ok := out[id]; !ok {
			out[id] = merchants.Usage{}
		}
	}
	return out, nil
}

// TransactionIDs implements [merchants.EntityStore].
func (s *Store) TransactionIDs(ctx context.Context, ids []string) ([]banking.TransactionID, error) {
	var out []banking.TransactionID
	if len(ids) == 0 {
		return out, nil
	}
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		byMerchant, err := s.resolvedTx(ctx, tx, ids)
		if err != nil {
			return err
		}
		for _, txs := range byMerchant {
			out = append(out, txs...)
		}
		return nil
	})
	slices.Sort(out)
	return out, err
}

// queryIDs runs a query whose rows are single text values.
func queryIDs(ctx context.Context, tx *sql.Tx, q string, args ...any) ([]banking.TransactionID, error) {
	rows, err := tx.QueryContext(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []banking.TransactionID
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		out = append(out, banking.TransactionID(id))
	}
	return out, rows.Err()
}

// resolvedTx returns, for each merchant in ids that has any, the bank
// transactions whose resolved merchant it is, sorted. It is the batch form of
// resolveTx: the same [merchants.Resolve] over the same enrichment and
// decision (a transaction's own, else the most recent along the pending rows
// it superseded, as inheritedReview finds it), read in four queries.
//
// A transaction can only resolve to a merchant its enrichment or a decision
// names, so the candidates are the transactions whose enrichment or own
// decision names one of ids, and the bookings that may inherit such a
// decision; each is then resolved in full, since its own decision can name
// another merchant or none.
func (s *Store) resolvedTx(ctx context.Context, tx *sql.Tx, ids []string) (map[string][]banking.TransactionID, error) {
	want := make(map[string]bool, len(ids))
	for _, id := range ids {
		want[id] = true
	}
	list, err := idList(ids)
	if err != nil {
		return nil, err
	}
	// 1. The supersede links (pending rows a booking replaced: few).
	next, preds, err := supersedeLinks(ctx, tx)
	if err != nil {
		return nil, err
	}
	// 2. The candidates, and the bookings that may inherit their decisions
	// (inheritedReview walks back at most maxSupersedeDepth links).
	named, err := queryIDs(ctx, tx, "SELECT transaction_id FROM merchant_enrichments WHERE merchant_id IN (SELECT value FROM json_each(?1))"+
		" UNION SELECT transaction_id FROM merchant_reviews WHERE merchant_id IN (SELECT value FROM json_each(?1))", list)
	if err != nil {
		return nil, err
	}
	candidates := map[banking.TransactionID]bool{}
	for _, id := range named {
		candidates[id] = true
		cur := id
		for range maxSupersedeDepth {
			n, ok := next[cur]
			if !ok || candidates[n] {
				break
			}
			candidates[n] = true
			cur = n
		}
	}
	all, err := s.resolveBatch(ctx, tx, candidates, preds)
	if err != nil {
		return nil, err
	}
	out := map[string][]banking.TransactionID{}
	for _, id := range sortedIDs(candidates) {
		if m := all[id]; m.MerchantID != "" && want[m.MerchantID] {
			out[m.MerchantID] = append(out[m.MerchantID], id)
		}
	}
	return out, nil
}

// supersedeLinks returns the booking each superseded pending row led to, and
// the other way round.
func supersedeLinks(ctx context.Context, tx *sql.Tx) (next map[banking.TransactionID]banking.TransactionID, preds map[banking.TransactionID][]banking.TransactionID, err error) {
	rows, err := tx.QueryContext(ctx, "SELECT id, superseded_by FROM bank_transactions WHERE superseded_by IS NOT NULL ORDER BY id")
	if err != nil {
		return nil, nil, err
	}
	defer func() { _ = rows.Close() }()
	next, preds = map[banking.TransactionID]banking.TransactionID{}, map[banking.TransactionID][]banking.TransactionID{}
	for rows.Next() {
		var id, by string
		if err := rows.Scan(&id, &by); err != nil {
			return nil, nil, err
		}
		next[banking.TransactionID(id)] = banking.TransactionID(by)
		preds[banking.TransactionID(by)] = append(preds[banking.TransactionID(by)], banking.TransactionID(id))
	}
	return next, preds, rows.Err()
}

// Resolved implements [merchants.EntityStore].
func (s *Store) Resolved(ctx context.Context, ids []banking.TransactionID) (map[banking.TransactionID]merchants.Merchant, error) {
	out := map[banking.TransactionID]merchants.Merchant{}
	if len(ids) == 0 {
		return out, nil
	}
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		_, preds, err := supersedeLinks(ctx, tx)
		if err != nil {
			return err
		}
		set := make(map[banking.TransactionID]bool, len(ids))
		for _, id := range ids {
			set[id] = true
		}
		all, err := s.resolveBatch(ctx, tx, set, preds)
		if err != nil {
			return err
		}
		for id, m := range all {
			if !m.Fallback() {
				out[id] = m
			}
		}
		return nil
	})
	return out, err
}

// Named implements [merchants.EntityStore].
func (s *Store) Named(ctx context.Context, text string) ([]string, error) {
	key := banking.SearchKey(text)
	if key == "" {
		return nil, nil
	}
	var out []string
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		ids, err := queryIDs(ctx, tx, "SELECT id FROM merchants WHERE instr(ledger_search_key(display_name), ?1) > 0"+
			" UNION SELECT merchant_id FROM merchant_aliases WHERE instr(ledger_search_key(name), ?1) > 0 ORDER BY 1", key)
		for _, id := range ids {
			out = append(out, string(id))
		}
		return err
	})
	return out, err
}

// resolveBatch is resolveTx for each candidate, in two queries.
func (s *Store) resolveBatch(ctx context.Context, tx *sql.Tx, candidates map[banking.TransactionID]bool, preds map[banking.TransactionID][]banking.TransactionID) (map[banking.TransactionID]merchants.Merchant, error) {
	out := make(map[banking.TransactionID]merchants.Merchant, len(candidates))
	if len(candidates) == 0 {
		return out, nil
	}
	// The decisions a candidate may inherit are on the pending rows behind
	// it: read the candidates' and those rows' decisions together.
	lineage := map[banking.TransactionID]bool{}
	for id := range candidates {
		lineage[id] = true
		for _, p := range ancestors(id, preds) {
			lineage[p] = true
		}
	}
	candList, err := idList(sortedIDs(candidates))
	if err != nil {
		return nil, err
	}
	lineageList, err := idList(sortedIDs(lineage))
	if err != nil {
		return nil, err
	}
	// 3. The candidates' enrichments.
	enrichments := map[banking.TransactionID]*merchants.Enrichment{}
	rows, err := tx.QueryContext(ctx, "SELECT e.transaction_id, e.status, e.name, e.source, e.confidence, coalesce(e.merchant_id, ''), coalesce(m.display_name, '')"+
		" FROM merchant_enrichments e LEFT JOIN merchants m ON m.id = e.merchant_id WHERE e.transaction_id IN (SELECT value FROM json_each(?))", candList)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var e merchants.Enrichment
		var id string
		var conf sql.Null[int]
		if err := rows.Scan(&id, &e.Status, &e.Name, &e.Source, &conf, &e.MerchantID, &e.MerchantName); err != nil {
			_ = rows.Close()
			return nil, err
		}
		e.TransactionID, e.Confidence = banking.TransactionID(id), merchants.Confidence(conf.V)
		enrichments[e.TransactionID] = &e
	}
	if err := rows.Close(); err != nil {
		return nil, err
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	// 4. The decisions along their lineages.
	reviews := map[banking.TransactionID]*merchants.Review{}
	rows, err = tx.QueryContext(ctx, "SELECT r.transaction_id, r.decision, r.name, r.decided_at, coalesce(r.merchant_id, ''), coalesce(m.display_name, '')"+
		" FROM merchant_reviews r LEFT JOIN merchants m ON m.id = r.merchant_id WHERE r.transaction_id IN (SELECT value FROM json_each(?))", lineageList)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var r merchants.Review
		var id string
		var at store.Timestamp
		if err := rows.Scan(&id, &r.Decision, &r.Name, &at, &r.MerchantID, &r.MerchantName); err != nil {
			_ = rows.Close()
			return nil, err
		}
		r.TransactionID, r.DecidedAt = banking.TransactionID(id), at.Time
		reviews[r.TransactionID] = &r
	}
	if err := rows.Close(); err != nil {
		return nil, err
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for id := range candidates {
		r := reviews[id]
		if r == nil {
			for _, p := range ancestors(id, preds) {
				if pr := reviews[p]; pr != nil && (r == nil || newerReview(pr, r)) {
					r = pr
				}
			}
		}
		m := merchants.Resolve(enrichments[id], r, s.threshold)
		m.TransactionID, m.ReviewInherited = id, r != nil && r.TransactionID != id
		out[id] = m
	}
	return out, nil
}

// ancestors returns the pending rows id superseded, directly or along a chain,
// as inheritedReview walks them: breadth first, at most maxSupersedeDepth
// links back, each row once.
func ancestors(id banking.TransactionID, preds map[banking.TransactionID][]banking.TransactionID) []banking.TransactionID {
	seen := map[banking.TransactionID]bool{id: true}
	var out []banking.TransactionID
	frontier := []banking.TransactionID{id}
	for depth := 0; depth < maxSupersedeDepth && len(frontier) > 0; depth++ {
		var nextLevel []banking.TransactionID
		for _, cur := range frontier {
			for _, p := range preds[cur] {
				if seen[p] {
					continue
				}
				seen[p] = true
				out = append(out, p)
				nextLevel = append(nextLevel, p)
			}
		}
		frontier = nextLevel
	}
	return out
}

func sortedIDs(set map[banking.TransactionID]bool) []banking.TransactionID {
	out := make([]banking.TransactionID, 0, len(set))
	for id := range set {
		out = append(out, id)
	}
	slices.Sort(out)
	return out
}

// countableIDs returns the ids that are countable transactions (ADR-0105): booked,
// still reported and not superseded, the rule of the transaction list's countable
// filter. One query.
func countableIDs(ctx context.Context, tx *sql.Tx, ids []banking.TransactionID) (map[banking.TransactionID]bool, error) {
	out := map[banking.TransactionID]bool{}
	if len(ids) == 0 {
		return out, nil
	}
	list, err := idList(ids)
	if err != nil {
		return nil, err
	}
	found, err := queryIDs(ctx, tx, "SELECT id FROM bank_transactions WHERE id IN (SELECT value FROM json_each(?1)) AND "+bankfacts.CountableSQL("bank_transactions"), list)
	if err != nil {
		return nil, err
	}
	for _, id := range found {
		out[id] = true
	}
	return out, nil
}

// resolvedIDs lists the transactions of every merchant in byMerchant.
func resolvedIDs(byMerchant map[string][]banking.TransactionID) []banking.TransactionID {
	var out []banking.TransactionID
	for _, txs := range byMerchant {
		out = append(out, txs...)
	}
	return out
}

// countedBy returns how many of txs are countable.
func countedBy(txs []banking.TransactionID, countable map[banking.TransactionID]bool) int {
	n := 0
	for _, id := range txs {
		if countable[id] {
			n++
		}
	}
	return n
}
