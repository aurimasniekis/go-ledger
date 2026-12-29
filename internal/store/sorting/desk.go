package sorting

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"strings"

	"github.com/aurimasniekis/go-ledger/internal/assistant"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/merchants"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/domain/organisation"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
	"github.com/aurimasniekis/go-ledger/internal/domain/sorting"
	merchantstore "github.com/aurimasniekis/go-ledger/internal/store/merchants"
	"github.com/aurimasniekis/go-ledger/internal/store/sortingrules"
	"github.com/aurimasniekis/go-ledger/internal/store/sqlvalue"
)

// feeDays is how far a fee may be from its payment.
const feeDays = 10

// commitmentDays is how far an occurrence may be from a payment.
const commitmentDays = 20

// desk is what one session reaches. It decides again what may be written, in
// the transaction that writes.
type desk struct {
	*Book
	session string
	ids     map[string]bool
}

func (d *desk) source() string { return sorting.SessionSource(d.session) }

// FindMerchants implements [assistant.Desk].
func (d *desk) FindMerchants(ctx context.Context, text string) ([]assistant.Merchant, error) {
	var out []assistant.Merchant
	key := sorting.WordsKey(text)
	err := d.s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		all, err := spellings(ctx, tx)
		if err != nil {
			return err
		}
		out = nil
		// The same name first, then a name in the text, then the text in a name.
		for _, fits := range []func(string) bool{
			func(k string) bool { return k == key },
			func(k string) bool { return sorting.ContainsWords(key, k) },
			func(k string) bool { return len(key) >= 3 && strings.Contains(k, key) },
		} {
			for _, a := range all {
				if len(out) < 8 && fits(a.key) && !slices.ContainsFunc(out, func(m assistant.Merchant) bool { return m.ID == a.id }) {
					out = append(out, assistant.Merchant{ID: a.id, Name: a.name})
				}
			}
		}
		out, err = withUsual(ctx, tx, out)
		return err
	})
	return out, err
}

// similarWindow is how many of the latest transactions are compared by words.
const similarWindow = 1000

// Similar implements [assistant.Desk].
func (d *desk) Similar(ctx context.Context, transactionID string) ([]assistant.Similar, error) {
	var out []assistant.Similar
	err := d.s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		out = nil
		got, err := d.s.load(ctx, tx, []string{transactionID})
		if err != nil {
			return err
		}
		st := got[transactionID]
		if st == nil {
			return resource.ErrNotFound
		}
		ids, err := allIDs(ctx, tx, "")
		if err != nil {
			return err
		}
		ids = slices.DeleteFunc(ids[:min(len(ids), similarWindow)], func(id string) bool { return id == transactionID || d.ids[id] })
		if d.o.SkipTransfers {
			if ids, err = d.s.withoutTransfers(ctx, tx, ids, len(ids)); err != nil {
				return err
			}
		}
		if got, err = d.s.load(ctx, tx, ids); err != nil {
			return err
		}
		best := closest(st, ids, got)
		for _, id := range best {
			o := got[id]
			s := assistant.Similar{ID: id, Text: o.Text, Amount: o.Amount, Date: o.Date, Title: o.Title.Value, Merchant: o.MerchantName, CategoryID: o.Category.Value, SetBy: string(o.Category.Origin)}
			out = append(out, s)
		}
		return nil
	})
	return out, err
}

// closest returns the five transactions most like st: the same merchant
// counts most, then the words they share, a rare word more than a common one.
func closest(st *sorting.Stored, ids []string, all map[string]*sorting.Stored) []string {
	words := func(s *sorting.Stored) []string {
		w := strings.FieldsFunc(sorting.WordsKey(s.Text), func(r rune) bool { return (r < 'a' || r > 'z') && r <= 127 })
		w = slices.DeleteFunc(w, func(x string) bool { return len(x) < 4 })
		slices.Sort(w)
		return slices.Compact(w)
	}
	seen := map[string]int{}
	texts := map[string][]string{}
	for _, id := range ids {
		texts[id] = words(all[id])
		for _, w := range texts[id] {
			seen[w]++
		}
	}
	mine := words(st)
	score := map[string]int{}
	var out []string
	for _, id := range ids {
		if m := all[id].MerchantID; m != "" && m == st.MerchantID {
			score[id] = 1_000_000
		}
		for _, w := range texts[id] {
			// A word in more than a third of all texts says nothing.
			if slices.Contains(mine, w) && 3*seen[w] <= len(ids)+3 {
				score[id] += 10_000 / seen[w]
			}
		}
		if score[id] > 0 {
			out = append(out, id)
		}
	}
	slices.SortStableFunc(out, func(a, b string) int { return score[b] - score[a] })
	return out[:min(len(out), 5)]
}

// OpenCommitments implements [assistant.Desk].
func (d *desk) OpenCommitments(ctx context.Context, transactionID string) ([]assistant.Commitment, error) {
	var out []assistant.Commitment
	err := d.s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		out = nil
		got, err := d.s.load(ctx, tx, []string{transactionID})
		if err != nil {
			return err
		}
		st := got[transactionID]
		if st == nil {
			return resource.ErrNotFound
		}
		if st.Amount.Sign() >= 0 {
			return nil
		}
		from, err := st.Date.AddDays(-commitmentDays)
		if err != nil {
			return err
		}
		to, err := st.Date.AddDays(commitmentDays)
		if err != nil {
			return err
		}
		return each(ctx, tx, func(scan func(...any) error) error {
			var c assistant.Commitment
			var amount sqlvalue.Amount
			var due sqlvalue.Date
			if err := scan(&c.ID, &c.Name, &amount, &due); err != nil {
				return err
			}
			var err error
			c.Due = due.Date
			c.Amount, err = money.New(amount.Decimal, st.Amount.Currency())
			out = append(out, c)
			return err
		}, "SELECT o.id, c.name, o.amount, o.due_date FROM commitment_occurrences o JOIN commitments c ON c.id = o.commitment_id"+
			" WHERE c.deleted_at IS NULL AND o.cancelled_at IS NULL AND o.currency = ? AND o.due_date BETWEEN ? AND ?"+
			" AND NOT EXISTS (SELECT 1 FROM payment_matches m WHERE m.occurrence_id = o.id AND (m.state = 'confirmed' OR m.transaction_id = ?))"+
			" AND NOT EXISTS (SELECT 1 FROM manual_payments p WHERE p.occurrence_id = o.id AND p.deleted_at IS NULL)"+
			" ORDER BY abs(julianday(o.due_date) - julianday(?)), o.id LIMIT 10",
			st.Amount.Currency().Code(), from.String(), to.String(), transactionID, st.Date.String())
	})
	return out, err
}

// Save implements [assistant.Desk].
func (d *desk) Save(ctx context.Context, answers []assistant.Answer) ([]assistant.Refusal, error) {
	var refused []assistant.Refusal
	links := map[string]string{}
	err := d.s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		refused = nil
		clear(links)
		if err := d.check(ctx, tx); err != nil {
			return err
		}
		var ids []string
		for _, a := range answers {
			if !d.ids[a.TransactionID] {
				return errors.New("sorting: an answer for a transaction outside the batch")
			}
			ids = append(ids, a.TransactionID)
			if a.FeeOf != "" {
				ids = append(ids, a.FeeOf)
			}
		}
		got, err := d.s.load(ctx, tx, ids)
		if err != nil {
			return err
		}
		rules, err := sortingrules.All(ctx, tx)
		if err != nil {
			return err
		}
		k := keeper{desk: d, writer: writer{tx: tx, actor: d.o.Run.StartedBy, run: d.o.Run.ID, at: d.s.time()}, sorter: sorting.NewSorter(rules), all: got}
		for _, a := range answers {
			st := got[a.TransactionID]
			if st == nil {
				continue // purged since
			}
			k.refuse = func(f assistant.Field, why string) {
				refused = append(refused, assistant.Refusal{TransactionID: a.TransactionID, Field: f, Reason: why})
			}
			if err := k.keep(ctx, st, a); err != nil {
				return err
			}
			if a.CommitmentID != "" {
				links[a.TransactionID] = a.CommitmentID
			}
			outcome := "read"
			if a.Unsure {
				outcome = "unsure"
			}
			if err := answer(ctx, tx, a.TransactionID, d.session, outcome, k.at); err != nil {
				return err
			}
		}
		return recount(ctx, tx, d.o.Run.ID)
	})
	if err != nil {
		return nil, err
	}
	// A suggestion is an addition of its own: without it the answers hold.
	for id, occurrence := range links {
		if d.o.Suggest == nil || d.o.Suggest(ctx, id, occurrence) != nil {
			refused = append(refused, assistant.Refusal{TransactionID: id, Field: assistant.FieldCommitment, Reason: "could not be linked"})
		}
	}
	return refused, nil
}

// keeper writes one answer.
type keeper struct {
	*desk
	writer
	sorter sorting.Sorter
	all    map[string]*sorting.Stored
	refuse func(assistant.Field, string)
}

const (
	whyStands  = "is decided already; leave it out"
	whyUnknown = "cannot be used any more"
)

func (k keeper) keep(ctx context.Context, st *sorting.Stored, a assistant.Answer) error {
	if a.MerchantID != "" || a.MerchantName != "" {
		if err := k.merchant(ctx, st, a); err != nil {
			return err
		}
	}
	// The merchant can be what a rule waits for, and a rule goes before the
	// assistant.
	if _, err := k.rules(ctx, st, k.sorter, nil); err != nil {
		return err
	}
	for _, v := range []struct {
		f     sorting.Field
		value string
	}{{sorting.FieldTitle, a.Title}, {sorting.FieldBranch, a.Branch}, {sorting.FieldKind, a.Kind}, {sorting.FieldCategory, a.CategoryID}} {
		if err := k.give(ctx, st, v.f, v.value); err != nil {
			return err
		}
	}
	for _, id := range a.LabelIDs {
		if err := k.give(ctx, st, sorting.FieldLabels, id); err != nil {
			return err
		}
	}
	for _, name := range a.NewLabels {
		if err := k.newLabel(ctx, st, name); err != nil {
			return err
		}
	}
	if a.FeeOf != "" {
		return k.feeOf(ctx, st, a.FeeOf)
	}
	return nil
}

// give writes a value of the assistant, or says why not. A rule that has just
// given another value is no mistake of the assistant's.
func (k keeper) give(ctx context.Context, st *sorting.Stored, f sorting.Field, value string) error {
	if value == "" {
		return nil
	}
	held := st.Of(f)
	if f == sorting.FieldLabels {
		held = st.Label(value)
	}
	if held.Value == value || held.Origin == organisation.OriginRule {
		return nil
	}
	ok, err := k.set(ctx, st, f, value, organisation.OriginModel, k.source())
	if err == nil && !ok {
		k.refuse(assistant.Field(f), whyStands)
	}
	return err
}

func (k keeper) created(ctx context.Context, kind, id string) error {
	_, err := k.tx.ExecContext(ctx, "INSERT INTO sorting_created (run_id, object_type, object_id) VALUES (?, ?, ?) ON CONFLICT DO NOTHING", k.run, kind, id)
	return err
}

func (k keeper) newLabel(ctx context.Context, st *sorting.Stored, name string) error {
	made, err := count(ctx, k.tx, "SELECT count(*) FROM sorting_created WHERE run_id = ? AND object_type = 'label'", k.run)
	if err != nil {
		return err
	}
	known, err := count(ctx, k.tx, "SELECT count(*) FROM labels WHERE name_key = ?", organisation.NameKey(organisation.NormalizeName(name)))
	if err != nil {
		return err
	}
	if known == 0 && (k.o.NoNewLabels || made >= maxRunLabels) {
		k.refuse(assistant.FieldLabels, "would create a label, and no more may be created now")
		return nil
	}
	var invalid *commitments.ValidationError
	l, isNew, err := k.s.org.CreateLabelTx(ctx, k.tx, k.actor, name, k.at)
	switch {
	case errors.Is(err, organisation.ErrArchived), errors.As(err, &invalid):
		k.refuse(assistant.FieldLabels, whyUnknown)
		return nil
	case err != nil:
		return err
	}
	if isNew {
		if err := k.created(ctx, "label", l.ID); err != nil {
			return err
		}
	}
	return k.give(ctx, st, sorting.FieldLabels, l.ID)
}

// merchant finds or makes the merchant of an answer and gives it to the
// transaction, with a new spelling and its website.
func (k keeper) merchant(ctx context.Context, st *sorting.Stored, a assistant.Answer) error {
	if st.MerchantOrigin == organisation.OriginUser || st.MerchantOrigin == organisation.OriginRule {
		k.refuse(assistant.FieldMerchant, whyStands)
		return nil
	}
	var e merchants.Entity
	var err error
	isNew := false
	if a.MerchantID != "" {
		e, err = merchantstore.ActiveTx(ctx, k.tx, a.MerchantID)
	} else if e, err = merchantstore.ByNameTx(ctx, k.tx, a.MerchantName); errors.Is(err, resource.ErrNotFound) {
		isNew = true
		e, err = k.s.merchants.CreateTx(ctx, k.tx, k.actor, a.MerchantName, k.at)
	}
	var invalid *commitments.ValidationError
	if errors.Is(err, resource.ErrNotFound) || errors.Is(err, merchants.ErrArchived) || errors.As(err, &invalid) {
		k.refuse(assistant.FieldMerchant, whyUnknown)
		return nil
	}
	if err != nil {
		return err
	}
	if slices.Contains(st.Turned[sorting.FieldMerchant], e.ID) {
		k.refuse(assistant.FieldMerchant, "was turned down by the person before")
		return nil
	}
	if isNew {
		if err := k.created(ctx, "merchant", e.ID); err != nil {
			return err
		}
	}
	if st.MerchantID != e.ID || st.MerchantOrigin == "" {
		if _, err := k.set(ctx, st, sorting.FieldMerchant, e.ID, organisation.OriginModel, k.source()); err != nil {
			return err
		}
	}
	if a.Website != "" {
		res, err := k.tx.ExecContext(ctx, "UPDATE merchants SET domain = ?, domain_origin = 'model' WHERE id = ? AND domain IS NULL AND domain_origin IS NULL", a.Website, e.ID)
		if err != nil {
			return err
		}
		if n, err := res.RowsAffected(); err != nil {
			return err
		} else if n > 0 {
			if err := k.created(ctx, "merchant_domain", e.ID); err != nil {
				return err
			}
		}
	}
	if a.Spelling == "" {
		return nil
	}
	return k.spelling(ctx, st, e, a.Spelling)
}

// maxUnknown is how many payments without a merchant may have a spelling
// before it counts as a common word.
const maxUnknown = 3

// spelling adds another way a shop is written, unless payments of other shops
// have it too: then it is a common word, and it would tie them all to this
// one.
func (k keeper) spelling(ctx context.Context, st *sorting.Stored, e merchants.Entity, name string) error {
	if !sorting.ContainsWords(st.Text, name) {
		k.refuse(assistant.FieldMerchant, "has a spelling that is not in the text of this transaction")
		return nil
	}
	others, unknown := 0, 0
	err := each(ctx, k.tx, func(scan func(...any) error) error {
		var text, merchant string
		if err := scan(&text, &merchant); err != nil {
			return err
		}
		if merchant != e.ID && sorting.ContainsWords(text, name) {
			if merchant == "" {
				unknown++
			} else {
				others++
			}
		}
		return nil
	}, "SELECT t.raw_description, coalesce(r.merchant_id, m.merchant_id, '') FROM bank_transactions t LEFT JOIN merchant_enrichments m ON m.transaction_id = t.id"+
		" LEFT JOIN merchant_reviews r ON r.transaction_id = t.id WHERE t.superseded_by IS NULL AND t.id <> ?", st.ID)
	if err != nil {
		return err
	}
	if others > 0 || unknown > maxUnknown {
		k.refuse(assistant.FieldMerchant, "has a spelling that other payments have too")
		return nil
	}
	id, err := k.s.merchants.AddSpellingTx(ctx, k.tx, k.actor, e, name, k.at)
	if errors.Is(err, merchants.ErrAliasTaken) {
		k.refuse(assistant.FieldMerchant, "has a spelling of another merchant")
		return nil
	}
	if err != nil || id == "" {
		return err
	}
	return k.created(ctx, "merchant_alias", id)
}

// feeOf ties a fee to its payment: money out, in the same account, a few days
// apart.
func (k keeper) feeOf(ctx context.Context, st *sorting.Stored, payment string) error {
	p := k.all[payment]
	if p == nil {
		k.refuse(assistant.FieldFeeOf, whyUnknown)
		return nil
	}
	near, err := count(ctx, k.tx, "SELECT count(*) FROM bank_transactions f JOIN bank_transactions p ON p.account_id = f.account_id WHERE f.id = ? AND p.id = ? AND p.superseded_by IS NULL"+
		" AND abs(julianday(coalesce(f.booking_date, f.value_date, f.transaction_date)) - julianday(coalesce(p.booking_date, p.value_date, p.transaction_date))) <= ?", st.ID, payment, feeDays)
	if err != nil {
		return err
	}
	if near == 0 || st.Amount.Sign() >= 0 {
		k.refuse(assistant.FieldFeeOf, "is not in the same account a few days apart, or this is not money paid")
		return nil
	}
	return k.give(ctx, st, sorting.FieldFeeOf, payment)
}

// Ask implements [assistant.Desk].
func (d *desk) Ask(ctx context.Context, q assistant.Question) error {
	options := make([]sorting.Option, 0, len(q.Options))
	for _, o := range q.Options {
		options = append(options, sorting.Option{CategoryID: o.CategoryID, LabelID: o.LabelID, Kind: o.Kind, Text: o.Text})
	}
	raw, err := json.Marshal(options)
	if err != nil {
		return err
	}
	return d.s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		if err := d.check(ctx, tx); err != nil {
			return err
		}
		if !d.ids[q.TransactionID] {
			return errors.New("sorting: a question about a transaction outside the batch")
		}
		at := ts(d.s.time())
		if _, err := tx.ExecContext(ctx, "INSERT INTO assistant_answers (transaction_id, outcome, session_id, question, options, asked_at, answered_at) VALUES (?, 'asked', ?, ?, ?, ?, ?)"+
			" ON CONFLICT (transaction_id) DO UPDATE SET outcome = 'asked', attempts = assistant_answers.attempts + (assistant_answers.session_id IS NOT excluded.session_id), session_id = excluded.session_id,"+
			" question = excluded.question, options = excluded.options, asked_at = excluded.asked_at, resolved_at = NULL, answered_at = excluded.answered_at",
			q.TransactionID, d.session, q.Text, string(raw), at, at); err != nil {
			return err
		}
		return recount(ctx, tx, d.o.Run.ID)
	})
}

// Propose implements [assistant.Desk].
func (d *desk) Propose(ctx context.Context, p assistant.Proposal) error {
	if d.o.Propose == nil {
		return errors.New("sorting: proposals are not available")
	}
	return d.o.Propose(ctx, p)
}
