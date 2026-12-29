package sorting

import (
	"cmp"
	"context"
	"database/sql"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/assistant"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/commitments"
	"github.com/aurimasniekis/go-ledger/internal/domain/organisation"
	"github.com/aurimasniekis/go-ledger/internal/domain/presentation"
	"github.com/aurimasniekis/go-ledger/internal/domain/sorting"
	"github.com/aurimasniekis/go-ledger/internal/store/sortingrules"
)

func fieldErr(field, message string) error {
	return commitments.Validation([]commitments.FieldError{{Field: field, Message: message}})
}

// What a session is given at most.
const (
	maxAttempts    = 3 // the first and two more
	maxCorrections = 20
	maxKnown       = 40
	maxRunLabels   = 3
)

// BookOptions say what a run of the assistant may see and do.
type BookOptions struct {
	Run sorting.Run
	// NewSince limits the run to transactions imported since then; nil for a
	// run a person started. From is the first day, nil for all.
	NewSince *time.Time
	From     *calendar.Date
	// SendCounterparty and SkipTransfers are the person's choices about what
	// leaves Ledger.
	SendCounterparty, SkipTransfers bool
	// Off are the fields the person switched off, NoNewLabels the switch for
	// creating labels.
	Off         []assistant.Field
	NoNewLabels bool
	// Consent is what must hold while the run goes on.
	Consent Terms
	// Suggest makes a payment suggestion, Propose a proposed commitment. Nil
	// means that it cannot be done.
	Suggest func(ctx context.Context, transactionID, occurrenceID string) error
	Propose func(ctx context.Context, p assistant.Proposal) error
}

// Terms are what a consent must cover.
type Terms struct {
	Fields      []string
	TextVersion int
}

// Book gives a run of the assistant its transactions and records what comes
// back.
type Book struct {
	s     *Store
	o     BookOptions
	given map[string]bool
}

var (
	_ assistant.Book = (*Book)(nil)
	_ assistant.Desk = (*desk)(nil)
)

// Book returns the book of a run.
func (s *Store) Book(o BookOptions) *Book { return &Book{s: s, o: o, given: map[string]bool{}} }

// waitingSQL is a transaction that the assistant should still read. A booking
// takes over what the assistant said about the pending transaction.
var waitingSQL = " AND NOT EXISTS (SELECT 1 FROM assistant_answers a WHERE a.transaction_id = t.id AND (a.outcome IN ('read', 'asked') OR a.attempts >= " + strconv.Itoa(maxAttempts) + "))" +
	" AND NOT EXISTS (SELECT 1 FROM bank_transactions p JOIN assistant_answers a ON a.transaction_id = p.id WHERE p.superseded_by = t.id AND a.outcome IN ('read', 'asked'))"

// waiting lists the transactions to read, newest first.
func (s *Store) waiting(ctx context.Context, tx *sql.Tx, newSince *time.Time, from *calendar.Date) ([]string, error) {
	where, args := waitingSQL, []any{}
	if newSince != nil {
		where, args = where+" AND t.imported_at >= ?", append(args, ts(*newSince))
	}
	if from != nil {
		where, args = where+" AND "+placingDate+" >= ?", append(args, from.String())
	}
	return allIDs(ctx, tx, where, args...)
}

// Waiting counts what the assistant has not read, without the transfers when
// they are left out.
func (s *Store) Waiting(ctx context.Context, since *time.Time, from *calendar.Date, skipTransfers bool) (sorting.Waiting, error) {
	var out sorting.Waiting
	err := s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		ids, err := s.waiting(ctx, tx, nil, from)
		if err != nil {
			return err
		}
		if skipTransfers {
			if ids, err = s.withoutTransfers(ctx, tx, ids, len(ids)); err != nil {
				return err
			}
		}
		imported, err := importTimes(ctx, tx, ids)
		if err != nil {
			return err
		}
		list, err := jsonIDs(ids)
		if err != nil {
			return err
		}
		tried, err := texts(ctx, tx, "SELECT transaction_id FROM assistant_answers WHERE transaction_id IN (SELECT value FROM json_each(?))", list)
		if err != nil {
			return err
		}
		again := map[string]bool{}
		for _, id := range tried {
			again[id] = true
		}
		out = sorting.Waiting{}
		for _, id := range ids {
			if again[id] {
				out.Tried++
			} else if since != nil && !imported[id].Before(*since) {
				out.New++
			} else {
				out.Old++
			}
		}
		return nil
	})
	return out, err
}

// withoutTransfers returns the first n transactions that are no transfers.
func (s *Store) withoutTransfers(ctx context.Context, tx *sql.Tx, ids []string, n int) ([]string, error) {
	var out []string
	for part := range slices.Chunk(ids, chunk) {
		got, err := s.load(ctx, tx, part)
		if err != nil {
			return nil, err
		}
		marks, err := ownTransfers(ctx, tx, part)
		if err != nil {
			return nil, err
		}
		for _, id := range part {
			if st := got[id]; st != nil && !isTransfer(st, marks[id]) {
				if out = append(out, id); len(out) == n {
					return out, nil
				}
			}
		}
	}
	return out, nil
}

func ownTransfers(ctx context.Context, tx *sql.Tx, ids []string) (map[string]bool, error) {
	list, err := jsonIDs(ids)
	if err != nil {
		return nil, err
	}
	marked, err := texts(ctx, tx, "SELECT transaction_id FROM transaction_transfer_marks WHERE mark = 'own_transfer' AND transaction_id IN (SELECT value FROM json_each(?))", list)
	out := map[string]bool{}
	for _, id := range marked {
		out[id] = true
	}
	return out, err
}

// isTransfer reports whether a transaction counts as a transfer for the
// person's switch: it is marked or known as one, or the bank names another
// party that Ledger does not know as a merchant. That errs on the side of not
// sending: an unknown shop with a name of its own stays unread as well.
func isTransfer(st *sorting.Stored, marked bool) bool {
	k := presentation.Kind(st.Kind.Value)
	return marked || k == presentation.KindTransfer || k == presentation.KindOwnTransfer || strings.TrimSpace(st.Counterparty) != "" && st.MerchantID == ""
}

// periods returns when the day and the month began in the reporting zone.
func (s *Store) periods(ctx context.Context) (day, month time.Time, err error) {
	z := s.zone.In(ctx)
	if z.IsZero() {
		if z, err = calendar.LoadZone("UTC"); err != nil {
			return day, month, err
		}
	}
	today, err := z.Today(s.now())
	if err != nil {
		return day, month, err
	}
	month, _, err = z.MonthRange(today.YearMonth())
	return z.StartOf(today), month, err
}

// Usage returns what the assistant used today and this month.
func (s *Store) Usage(ctx context.Context) (sorting.Usage, error) {
	var u sorting.Usage
	day, month, err := s.periods(ctx)
	if err != nil {
		return u, err
	}
	err = s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "SELECT coalesce(sum(CASE WHEN started_at >= ?1 THEN asked ELSE 0 END), 0), coalesce(sum(asked), 0), coalesce(sum(cost_micro_usd), 0) FROM assistant_sessions WHERE started_at >= ?2",
			ts(day), ts(month)).Scan(&u.Today, &u.Month, &u.MonthlyMicro)
	})
	return u, err
}

// Used implements [assistant.Book].
func (b *Book) Used(ctx context.Context) (assistant.Used, error) {
	u, err := b.s.Usage(ctx)
	return assistant.Used{Today: u.Today, MonthlyMicro: u.MonthlyMicro}, err
}

// Next implements [assistant.Book].
func (b *Book) Next(ctx context.Context, n int) (assistant.Batch, error) {
	var out assistant.Batch
	err := b.s.db.ReadTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		out = assistant.Batch{Off: b.o.Off}
		ids, err := b.s.waiting(ctx, tx, b.o.NewSince, b.o.From)
		if err != nil {
			return err
		}
		ids = slices.DeleteFunc(ids, func(id string) bool { return b.given[id] })
		if b.o.SkipTransfers {
			if ids, err = b.s.withoutTransfers(ctx, tx, ids, n); err != nil {
				return err
			}
		}
		if ids = ids[:min(n, len(ids))]; len(ids) == 0 {
			return nil
		}
		return b.fill(ctx, tx, ids, &out)
	})
	if err == nil {
		for _, t := range out.Transactions {
			b.given[t.ID] = true
		}
	}
	return out, err
}

func (b *Book) fill(ctx context.Context, tx *sql.Tx, ids []string, out *assistant.Batch) error {
	got, err := b.s.load(ctx, tx, ids)
	if err != nil {
		return err
	}
	marks, err := ownTransfers(ctx, tx, ids)
	if err != nil {
		return err
	}
	rules, err := sortingrules.All(ctx, tx)
	if err != nil {
		return err
	}
	for _, k := range presentation.Kinds() {
		out.Kinds = append(out.Kinds, assistant.Kind{Name: string(k),
			In: slices.Contains(sorting.KindsFor(sorting.DirectionIn), k), Out: slices.Contains(sorting.KindsFor(sorting.DirectionOut), k)})
	}
	categoryNames, labelNames := map[string]string{}, map[string]string{}
	err = each(ctx, tx, func(scan func(...any) error) error {
		var c assistant.Category
		err := scan(&c.ID, &c.Name, &c.ParentID)
		out.Categories, categoryNames[c.ID] = append(out.Categories, c), c.Name
		return err
	}, "SELECT id, name, coalesce(parent_id, '') FROM categories WHERE archived_at IS NULL ORDER BY coalesce(parent_id, id), parent_id IS NOT NULL, name_key")
	if err != nil {
		return err
	}
	err = each(ctx, tx, func(scan func(...any) error) error {
		var l assistant.Label
		err := scan(&l.ID, &l.Name)
		out.Labels, labelNames[l.ID] = append(out.Labels, l), l.Name
		return err
	}, "SELECT id, name FROM labels WHERE archived_at IS NULL ORDER BY name_key")
	if err != nil {
		return err
	}
	if !b.o.NoNewLabels {
		made, err := count(ctx, tx, "SELECT count(*) FROM sorting_created WHERE run_id = ? AND object_type = 'label'", b.o.Run.ID)
		if err != nil {
			return err
		}
		out.NewLabels = max(0, maxRunLabels-made)
	}

	sorter := sorting.NewSorter(rules)
	batchText := ""
	for _, id := range ids {
		st := got[id]
		if st == nil {
			continue
		}
		t := assistant.Transaction{ID: id, Text: st.Text, Amount: st.Amount, Date: st.Date, Fixed: map[assistant.Field]string{}, Refused: map[assistant.Field][]string{}}
		if b.o.SendCounterparty {
			t.Counterparty = st.Counterparty
		}
		fixed := map[sorting.Field]string{}
		for _, f := range sorting.AllFields() {
			if h := st.Of(f); h.Origin == organisation.OriginUser || h.Origin == organisation.OriginRule {
				fixed[f] = h.Value
			}
		}
		for _, d := range decisions(st, sorter, nil) {
			if d.field != sorting.FieldLabels {
				fixed[d.field] = d.Value
			}
		}
		if marks[id] {
			fixed[sorting.FieldKind] = string(presentation.KindOwnTransfer)
		}
		for f, v := range fixed {
			switch f {
			case sorting.FieldCategory:
				v = categoryNames[v]
			case sorting.FieldMerchant:
				if v == st.MerchantID {
					v = st.MerchantName
				} else if v, err = merchantName(ctx, tx, v); err != nil {
					return err
				}
			case sorting.FieldFeeOf:
				v = "decided"
			}
			t.Fixed[assistant.Field(f)] = cmp.Or(v, "none")
		}
		for f, vs := range st.Turned {
			t.Refused[assistant.Field(f)] = slices.Clone(vs)
		}
		t.Refused[assistant.FieldLabels] = append(t.Refused[assistant.FieldLabels], st.RemovedLabels...)
		out.Transactions = append(out.Transactions, t)
		batchText += " | " + sorting.WordsKey(st.Text)
	}
	if out.Merchants, err = knownIn(ctx, tx, batchText); err != nil {
		return err
	}
	out.Corrections, err = b.corrections(ctx, tx)
	return err
}

func merchantName(ctx context.Context, tx *sql.Tx, id string) (string, error) {
	var name string
	err := tx.QueryRowContext(ctx, "SELECT display_name FROM merchants WHERE id = ?", id).Scan(&name)
	return name, err
}

type spelling struct{ id, name, key string }

func spellings(ctx context.Context, tx *sql.Tx) ([]spelling, error) {
	var out []spelling
	err := each(ctx, tx, func(scan func(...any) error) error {
		var a spelling
		err := scan(&a.id, &a.name, &a.key)
		out = append(out, a)
		return err
	}, "SELECT m.id, m.display_name, a.alias_key FROM merchants m JOIN merchant_aliases a ON a.merchant_id = m.id WHERE m.archived_at IS NULL AND m.merged_into_id IS NULL ORDER BY m.id, a.alias_key")
	return out, err
}

// usual returns the category that most payments of each merchant have.
func usual(ctx context.Context, tx *sql.Tx, ids []string) (map[string]string, error) {
	list, err := jsonIDs(ids)
	if err != nil {
		return nil, err
	}
	out := map[string]string{}
	err = each(ctx, tx, func(scan func(...any) error) error {
		var m, c string
		var n int
		if err := scan(&m, &c, &n); err != nil {
			return err
		}
		if out[m] == "" {
			out[m] = c
		}
		return nil
	}, "SELECT coalesce(r.merchant_id, e.merchant_id) AS m, c.category_id, count(*) AS n FROM category_assignments c JOIN categories d ON d.id = c.category_id AND d.archived_at IS NULL"+
		" LEFT JOIN merchant_enrichments e ON e.transaction_id = c.object_id LEFT JOIN merchant_reviews r ON r.transaction_id = c.object_id"+
		" WHERE c.object_type = 'transaction' AND m IN (SELECT value FROM json_each(?)) GROUP BY m, c.category_id ORDER BY n DESC, c.category_id", list)
	return out, err
}

func withUsual(ctx context.Context, tx *sql.Tx, found []assistant.Merchant) ([]assistant.Merchant, error) {
	var ids []string
	for _, m := range found {
		ids = append(ids, m.ID)
	}
	cats, err := usual(ctx, tx, ids)
	for i := range found {
		found[i].CategoryID = cats[found[i].ID]
	}
	return found, err
}

// knownIn returns the merchants whose name or a spelling of it stands in text.
func knownIn(ctx context.Context, tx *sql.Tx, text string) ([]assistant.Merchant, error) {
	all, err := spellings(ctx, tx)
	if err != nil {
		return nil, err
	}
	var out []assistant.Merchant
	for _, a := range all {
		if len(out) == maxKnown {
			break
		}
		if !slices.ContainsFunc(out, func(m assistant.Merchant) bool { return m.ID == a.id }) && sorting.ContainsWords(text, a.key) {
			out = append(out, assistant.Merchant{ID: a.id, Name: a.name})
		}
	}
	return withUsual(ctx, tx, out)
}

// corrections returns the person's latest choices of a category as examples.
func (b *Book) corrections(ctx context.Context, tx *sql.Tx) ([]assistant.Correction, error) {
	ids, err := texts(ctx, tx, "SELECT c.object_id FROM category_assignments c JOIN bank_transactions t ON t.id = c.object_id WHERE c.object_type = 'transaction' AND c.origin = 'user' AND c.category_id IS NOT NULL ORDER BY c.set_at DESC, c.object_id LIMIT ?", 3*maxCorrections)
	if err != nil {
		return nil, err
	}
	if b.o.SkipTransfers {
		if ids, err = b.s.withoutTransfers(ctx, tx, ids, maxCorrections); err != nil {
			return nil, err
		}
	}
	ids = ids[:min(len(ids), maxCorrections)]
	got, err := b.s.load(ctx, tx, ids)
	if err != nil {
		return nil, err
	}
	var out []assistant.Correction
	for _, id := range ids {
		if st := got[id]; st != nil {
			c := assistant.Correction{Text: st.Text, Amount: st.Amount, CategoryID: st.Category.Value, Merchant: st.MerchantName}
			if st.Title.Origin == organisation.OriginUser {
				c.Title = st.Title.Value
			}
			out = append(out, c)
		}
	}
	return out, nil
}

// check reports whether the run may go on: nobody stopped it, and the consent
// covers what is sent.
func (b *Book) check(ctx context.Context, tx *sql.Tx) error {
	run, err := runTx(ctx, tx, b.o.Run.ID)
	if err != nil {
		return err
	}
	if run.State != sorting.RunRunning {
		return sorting.ErrNotRunning
	}
	c, err := consentTx(ctx, tx)
	if err != nil {
		return err
	}
	if !c.Covers(b.o.Consent.Fields, b.o.Consent.TextVersion) {
		return sorting.ErrNoConsent
	}
	return nil
}

// Begin implements [assistant.Book]. The most the session may cost counts
// until the real cost is known, also when Ledger ends in between.
func (b *Book) Begin(ctx context.Context, start assistant.Start, batch assistant.Batch) (string, assistant.Desk, error) {
	id := b.s.newID()
	d := &desk{Book: b, session: id, ids: map[string]bool{}}
	for _, t := range batch.Transactions {
		d.ids[t.ID] = true
	}
	err := b.s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		if err := b.check(ctx, tx); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, "INSERT INTO assistant_sessions (id, run_id, model, program_version, asked, cost_micro_usd, started_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
			id, b.o.Run.ID, start.Model, start.Version, len(batch.Transactions), start.MaxCostMicroUSD, ts(b.s.time()))
		return err
	})
	return id, d, err
}

// ours reports whether a session failed for a reason that has nothing to do
// with its transactions: they wait on without losing an attempt.
func ours(c assistant.Code) bool {
	switch c {
	case assistant.CodeOK, assistant.CodeLimitTurns, assistant.CodeLimitTime, assistant.CodeLimitCost, assistant.CodeProgramFailed:
		return false
	}
	return true
}

// End implements [assistant.Book]. A transaction that was left out is asked
// about again in a later run, at most twice.
func (b *Book) End(ctx context.Context, id string, batch assistant.Batch, o assistant.Outcome) error {
	return b.s.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error {
		at := b.s.time()
		answered := 0
		for _, t := range batch.Transactions {
			_, saved := o.Answered[t.ID]
			if saved || o.Asked[t.ID] {
				answered++
				continue
			}
			if ours(o.Code) {
				continue
			}
			outcome := "unsure"
			if o.Code != assistant.CodeOK {
				outcome = "failed"
			}
			if err := answer(ctx, tx, t.ID, id, outcome, at); err != nil {
				return err
			}
		}
		if _, err := tx.ExecContext(ctx, "UPDATE assistant_sessions SET answered = ?, turns = ?, input_tokens = ?, cached_tokens = ?, output_tokens = ?, cost_micro_usd = ?,"+
			" program_version = CASE WHEN ? = '' THEN program_version ELSE ? END, error_code = ?, ended_at = ? WHERE id = ?",
			answered, o.Usage.Turns, o.Usage.InputTokens, o.Usage.CachedTokens, o.Usage.OutputTokens, o.Usage.CostMicroUSD, o.Version, o.Version, nullable(string(o.Code)), ts(at), id); err != nil {
			return err
		}
		return recount(ctx, tx, b.o.Run.ID)
	})
}

// answer records that a session handled a transaction. Another session makes
// it one more attempt; an open question stays.
func answer(ctx context.Context, tx *sql.Tx, transactionID, session, outcome string, at time.Time) error {
	_, err := tx.ExecContext(ctx, "INSERT INTO assistant_answers (transaction_id, outcome, session_id, answered_at) VALUES (?, ?, ?, ?)"+
		" ON CONFLICT (transaction_id) DO UPDATE SET outcome = CASE WHEN assistant_answers.question IS NULL THEN excluded.outcome ELSE assistant_answers.outcome END,"+
		" attempts = assistant_answers.attempts + (assistant_answers.session_id IS NOT excluded.session_id), session_id = excluded.session_id, answered_at = excluded.answered_at",
		transactionID, outcome, session, ts(at))
	return err
}

// recount counts again what a run of the assistant handled.
func recount(ctx context.Context, tx *sql.Tx, runID string) error {
	_, err := tx.ExecContext(ctx, "UPDATE sorting_runs SET done = (SELECT count(*) FROM assistant_answers a JOIN assistant_sessions s ON s.id = a.session_id WHERE s.run_id = sorting_runs.id),"+
		" changed = (SELECT count(DISTINCT transaction_id) FROM sorting_changes WHERE run_id = sorting_runs.id) WHERE id = ?", runID)
	return err
}
