package sorting

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/assistant"
	"github.com/aurimasniekis/go-ledger/internal/domain/organisation"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
	"github.com/aurimasniekis/go-ledger/internal/domain/sorting"
	"github.com/aurimasniekis/go-ledger/internal/store"
)

var sent = Terms{Fields: []string{"text", "amount"}, TextVersion: 1}

func (f *fixture) consent() {
	f.Helper()
	_, err := f.s.Grant(f.ctx, alice, sent.Fields, sent.TextVersion)
	f.ok(err)
}

func (f *fixture) book(o BookOptions) *Book {
	f.Helper()
	r, err := f.s.StartRun(f.ctx, alice, sorting.RunAssistant, sorting.TriggerPerson, 0)
	f.ok(err)
	o.Run, o.Consent = r, sent
	return f.s.Book(o)
}

func (f *fixture) begin(b *Book) (assistant.Batch, string, assistant.Desk) {
	f.Helper()
	batch, err := b.Next(f.ctx, 50)
	f.ok(err)
	id, d, err := b.Begin(f.ctx, assistant.Start{Model: "test-model", Version: "1.2.3", MaxCostMicroUSD: 500_000}, batch)
	f.ok(err)
	return batch, id, d
}

func (f *fixture) save(d assistant.Desk, a ...assistant.Answer) []assistant.Refusal {
	f.Helper()
	refused, err := d.Save(f.ctx, a)
	f.ok(err)
	return refused
}

func ids(b assistant.Batch) []string {
	var out []string
	for _, t := range b.Transactions {
		out = append(out, t.ID)
	}
	return out
}

func TestConsent(t *testing.T) {
	f := open(t)
	if c, err := f.s.Consent(f.ctx); c != nil || err != nil {
		t.Fatalf("%+v %v", c, err)
	}
	if err := f.s.Revoke(f.ctx, alice); !errors.Is(err, resource.ErrNotFound) {
		t.Errorf("revoked nothing: %v", err)
	}
	f.consent()
	c, err := f.s.Consent(f.ctx)
	if err != nil || !c.Covers([]string{"text"}, 1) || c.Covers([]string{"text", "account"}, 1) || c.Covers([]string{"text"}, 2) || c.GrantedBy.UserID != alice.UserID {
		t.Errorf("%+v %v", c, err)
	}
	f.consent()
	if n := f.count("SELECT count(*) FROM assistant_consents WHERE revoked_at IS NULL"); n != 1 {
		t.Errorf("%d consents in force", n)
	}

	// Without the consent a session that runs saves nothing more.
	id := f.pay("Voltra", "-5", "2026-12-01")
	b := f.book(BookOptions{})
	_, _, d := f.begin(b)
	f.ok(f.s.Revoke(f.ctx, alice))
	if _, err := d.Save(f.ctx, []assistant.Answer{{TransactionID: id, Title: "Voltra"}}); !errors.Is(err, sorting.ErrNoConsent) || f.held(id).Title.Value != "" {
		t.Errorf("saved without a consent: %v", err)
	}
	if _, _, err := b.Begin(f.ctx, assistant.Start{Model: "m", Version: "1"}, assistant.Batch{Transactions: []assistant.Transaction{{ID: id}}}); !errors.Is(err, sorting.ErrNoConsent) {
		t.Errorf("began without a consent: %v", err)
	}
}

func TestBatch(t *testing.T) {
	f := open(t)
	f.consent()
	fuel, snacks := f.category("Fuel"), f.category("Snacks")
	voltra := f.merchant("Voltra")
	f.now = f.now.Add(time.Minute)
	ruled := f.pay("CARD Voltra Riverside", "-60", "2026-12-01")
	f.looked(ruled, "Voltra")
	mine := f.pay("Corner Kiosk", "-2", "2026-11-30")
	f.choose(mine, snacks)
	plain := f.pay("Greenbasket 12", "-9", "2026-11-29")
	person := f.payTo(accountID, "Transfer", "Alex Example", "-40", "2026-11-28")
	f.rule(sorting.Match{MerchantID: voltra}, sorting.Set{CategoryID: fuel})

	b := f.book(BookOptions{SkipTransfers: true, Off: []assistant.Field{assistant.FieldLabels}})
	got, err := b.Next(f.ctx, 50)
	f.ok(err)
	// Every transaction is read, also one a rule or the person sorted.
	if want := []string{ruled, mine, plain}; !slices.Equal(ids(got), want) {
		t.Fatalf("batch %v, want %v", ids(got), want)
	}
	if x := got.Transactions[0]; x.Fixed[assistant.FieldCategory] != "Fuel" || x.Counterparty != "" {
		t.Errorf("a rule's value is open: %+v", x)
	}
	if x := got.Transactions[1]; x.Fixed[assistant.FieldCategory] != "Snacks" {
		t.Errorf("the person's value is open: %+v", x)
	}
	if len(got.Transactions[2].Fixed) != 0 || len(got.Categories) != 2 || got.NewLabels != maxRunLabels || !slices.Equal(got.Off, []assistant.Field{assistant.FieldLabels}) {
		t.Errorf("%+v", got)
	}
	if len(got.Merchants) != 1 || got.Merchants[0].ID != voltra || len(got.Corrections) != 1 || got.Corrections[0].CategoryID != snacks {
		t.Errorf("merchants %+v corrections %+v", got.Merchants, got.Corrections)
	}
	if again, err := b.Next(f.ctx, 50); err != nil || len(again.Transactions) != 0 {
		t.Errorf("given twice: %v %v", ids(again), err)
	}

	all, err := f.s.Book(BookOptions{SendCounterparty: true}).Next(f.ctx, 50)
	f.ok(err)
	if i := slices.Index(ids(all), person); i < 0 || all.Transactions[i].Counterparty != "Alex Example" {
		t.Errorf("transfer not given: %+v", all.Transactions)
	}
	since := f.now.Add(time.Minute)
	if w, err := f.s.Waiting(f.ctx, &since, nil, true); err != nil || w.New != 0 || w.Old != 3 {
		t.Errorf("%+v %v", w, err)
	}
	if n, err := f.s.Book(BookOptions{NewSince: &since}).Next(f.ctx, 50); err != nil || len(n.Transactions) != 0 {
		t.Errorf("a refresh reads old transactions: %v %v", ids(n), err)
	}
}

func TestSaveAnswers(t *testing.T) {
	f := open(t)
	f.consent()
	fuel, snacks, misc := f.category("Fuel"), f.category("Snacks"), f.category("Misc")
	voltra := f.merchant("Voltra")
	f.rule(sorting.Match{MerchantID: voltra}, sorting.Set{CategoryID: fuel})
	pump := f.pay("CARD VLTR RIVERSIDE", "-60", "2026-12-01")
	shop := f.pay("Greenbasket 12", "-9", "2026-11-30")
	mine := f.pay("Corner Kiosk", "-2", "2026-11-29")
	fee := f.pay("Card fee", "-1", "2026-12-01")
	far := f.payTo(otherID, "Card fee", "", "-1", "2026-12-01")
	f.choose(mine, misc)

	b := f.book(BookOptions{})
	batch, session, d := f.begin(b)
	refused := f.save(d,
		assistant.Answer{TransactionID: pump, Title: "Voltra", Branch: "Riverside", MerchantID: voltra, Spelling: "VLTR", CategoryID: snacks},
		assistant.Answer{TransactionID: shop, Title: "Greenbasket", MerchantName: "Greenbasket", Website: "greenbasket.example", CategoryID: snacks, NewLabels: []string{"weekly"}},
		assistant.Answer{TransactionID: mine, CategoryID: snacks},
		assistant.Answer{TransactionID: fee, FeeOf: pump},
		assistant.Answer{TransactionID: far, FeeOf: pump},
	)
	if len(refused) != 2 || refused[0].TransactionID != mine || refused[0].Field != assistant.FieldCategory || refused[1].TransactionID != far || refused[1].Field != assistant.FieldFeeOf {
		t.Errorf("refused %+v", refused)
	}
	st := f.held(pump)
	if st.MerchantID != voltra || st.MerchantOrigin != organisation.OriginModel || st.Branch.Value != "Riverside" {
		t.Errorf("%+v", st)
	}
	if st.Category.Value != fuel || st.Category.Origin != organisation.OriginRule {
		t.Errorf("the assistant went before a rule: %+v", st.Category)
	}
	if n := f.count("SELECT count(*) FROM merchant_aliases WHERE merchant_id = ? AND alias_key = 'vltr'", voltra); n != 1 {
		t.Errorf("%d spellings", n)
	}
	st = f.held(shop)
	if st.MerchantName != "Greenbasket" || st.Category.Origin != organisation.OriginModel || st.Category.Source != sorting.SessionSource(session) || len(st.Labels) != 1 {
		t.Errorf("%+v", st)
	}
	if st := f.held(mine); st.Category.Value != misc || st.Category.Origin != organisation.OriginUser {
		t.Errorf("the person's choice changed: %+v", st.Category)
	}
	if f.held(fee).FeeOf.Value != pump || f.held(far).FeeOf.Value != "" {
		t.Error("fees")
	}
	if _, err := d.Save(f.ctx, []assistant.Answer{{TransactionID: resource.NewID(), Title: "X"}}); err == nil {
		t.Error("saved outside the batch")
	}

	done := map[string]bool{}
	for _, x := range batch.Transactions {
		done[x.ID] = true
	}
	f.ok(b.End(f.ctx, session, batch, assistant.Outcome{Answered: done, Usage: assistant.Usage{CostMicroUSD: 1200}}))
	if u, err := f.s.Usage(f.ctx); err != nil || u.Today != 5 || u.MonthlyMicro != 1200 {
		t.Errorf("%+v %v", u, err)
	}
	if next, err := f.s.Book(BookOptions{}).Next(f.ctx, 50); err != nil || len(next.Transactions) != 0 {
		t.Errorf("read again: %v %v", ids(next), err)
	}

	// The undo takes back the values and what the run created for them.
	run, err := f.s.EndRun(f.ctx, alice, b.o.Run.ID, sorting.RunFinished, "")
	if err != nil || run.Done != 5 {
		t.Errorf("%+v %v", run, err)
	}
	u, err := f.s.Undo(f.ctx, alice, run.ID, "", "")
	if err != nil || u.Restored == 0 || u.Removed == 0 {
		t.Errorf("%+v %v", u, err)
	}
	if st := f.held(shop); st.Category.Value != "" || st.Title.Value != "" || st.MerchantID != "" || len(st.Labels) != 0 {
		t.Errorf("after the undo: %+v", st)
	}
	if n := f.count("SELECT count(*) FROM labels WHERE name_key = 'weekly'"); n != 0 {
		t.Error("the new label stays")
	}
	if n := f.count("SELECT count(*) FROM merchants WHERE display_name = 'Greenbasket'"); n != 0 {
		t.Error("the new merchant stays")
	}
	if f.held(mine).Category.Value != misc {
		t.Error("the undo changed the person's choice")
	}
}

func TestCommonSpellingsAreRefused(t *testing.T) {
	f := open(t)
	f.consent()
	voltra := f.merchant("Voltra")
	f.merchant("Greenbasket")
	other := f.pay("PAYMENT Greenbasket", "-9", "2026-11-30")
	f.looked(other, "Greenbasket")
	id := f.pay("PAYMENT VLTR", "-60", "2026-12-01")
	_, _, d := f.begin(f.book(BookOptions{}))
	refused := f.save(d, assistant.Answer{TransactionID: id, MerchantID: voltra, Spelling: "payment"})
	if len(refused) != 1 || !strings.Contains(refused[0].Reason, "other payments") || f.held(id).MerchantID != voltra {
		t.Errorf("%+v", refused)
	}
}

func TestAttempts(t *testing.T) {
	f := open(t)
	f.consent()
	id := f.pay("???", "-5", "2026-12-01")
	round := func(code assistant.Code) {
		t.Helper()
		b := f.book(BookOptions{})
		batch, session, _ := f.begin(b)
		if !slices.Equal(ids(batch), []string{id}) {
			t.Fatalf("batch %v", ids(batch))
		}
		f.ok(b.End(f.ctx, session, batch, assistant.Outcome{Code: code}))
		_, err := f.s.EndRun(f.ctx, alice, b.o.Run.ID, sorting.RunFinished, "")
		f.ok(err)
	}
	// An outage is not the transaction's fault.
	for range 4 {
		round(assistant.CodeRateLimited)
	}
	if n := f.count("SELECT count(*) FROM assistant_answers"); n != 0 {
		t.Errorf("%d answers after outages", n)
	}
	round(assistant.CodeOK)
	round(assistant.CodeLimitTurns)
	round(assistant.CodeOK)
	if got, err := f.s.Book(BookOptions{}).Next(f.ctx, 50); err != nil || len(got.Transactions) != 0 {
		t.Errorf("a fourth attempt: %v %v", ids(got), err)
	}
}

func TestInterruptedSessionCountsItsMost(t *testing.T) {
	f := open(t)
	f.consent()
	f.pay("Voltra", "-5", "2026-12-01")
	f.begin(f.book(BookOptions{}))
	f.ok(f.s.Recover(f.ctx))
	if u, err := f.s.Usage(f.ctx); err != nil || u.MonthlyMicro != 500_000 || u.Today != 1 {
		t.Errorf("%+v %v", u, err)
	}
	if w, err := f.s.Waiting(f.ctx, nil, nil, false); err != nil || w.Old != 1 {
		t.Errorf("%+v %v", w, err)
	}
}

func TestQuestions(t *testing.T) {
	f := open(t)
	f.consent()
	fuel, snacks := f.category("Fuel"), f.category("Snacks")
	id := f.pay("VLTR", "-5", "2026-12-01")
	second := f.pay("VLTR 2", "-6", "2026-11-30")
	_, _, d := f.begin(f.book(BookOptions{}))
	for _, x := range []string{id, second} {
		f.ok(d.Ask(f.ctx, assistant.Question{TransactionID: x, Text: "Fuel or a snack?", Options: []assistant.Option{{CategoryID: fuel}, {CategoryID: snacks}}}))
	}
	qs, err := f.s.Questions(f.ctx)
	if err != nil || len(qs) != 2 {
		t.Fatalf("%+v %v", qs, err)
	}
	if qs, err = f.s.Questions(f.ctx, id); err != nil || len(qs) != 1 || qs[0].Question != "Fuel or a snack?" || qs[0].Options[1].Name != "Snacks" || qs[0].Text != "VLTR" {
		t.Fatalf("%+v %v", qs, err)
	}

	// A booking takes the open question over.
	booked := f.pay("VLTR booked", "-5", "2026-12-02")
	f.exec("UPDATE bank_transactions SET superseded_by = ? WHERE id = ?", booked, id)
	if qs, err = f.s.Questions(f.ctx, booked); err != nil || len(qs) != 1 {
		t.Fatalf("%+v %v", qs, err)
	}
	if _, err := f.s.Answer(f.ctx, alice, booked, 2); err == nil {
		t.Error("answered with an option that is not there")
	}
	if o, err := f.s.Answer(f.ctx, alice, booked, 1); err != nil || o.CategoryID != snacks || o.Name != "Snacks" {
		t.Errorf("%+v %v", o, err)
	}
	if c := f.held(booked).Category; c.Value != snacks || c.Origin != organisation.OriginUser {
		t.Errorf("%+v", c)
	}
	if _, err := f.s.Answer(f.ctx, alice, booked, 0); !errors.Is(err, sorting.ErrAnswered) {
		t.Errorf("answered twice: %v", err)
	}

	// Setting the value elsewhere closes the question; another field does not.
	f.ok(f.s.Settled(f.ctx, second, sorting.FieldLabels))
	if qs, _ = f.s.Questions(f.ctx, second); len(qs) != 1 {
		t.Error("closed by another field")
	}
	f.ok(f.s.Settled(f.ctx, second, sorting.FieldCategory))
	if qs, _ = f.s.Questions(f.ctx); len(qs) != 0 {
		t.Errorf("open: %+v", qs)
	}
	if _, err := f.s.Answer(f.ctx, alice, f.pay("Other", "-1", "2026-12-01"), 0); !errors.Is(err, resource.ErrNotFound) {
		t.Errorf("no question: %v", err)
	}
}

func TestLookups(t *testing.T) {
	f := open(t)
	f.consent()
	fuel := f.category("Fuel")
	voltra := f.merchant("Voltra")
	old := f.pay("CARD Voltra Harbour", "-50", "2026-10-01")
	f.looked(old, "Voltra")
	f.choose(old, fuel)
	f.pay("CARD Greenbasket", "-9", "2026-10-02")
	id := f.pay("CARD Voltra Riverside", "-60", "2026-12-01")
	b := f.book(BookOptions{})
	batch := assistant.Batch{Transactions: []assistant.Transaction{{ID: id}}}
	_, d, err := b.Begin(f.ctx, assistant.Start{Model: "m", Version: "1"}, batch)
	f.ok(err)
	ms, err := d.FindMerchants(f.ctx, "voltra riverside")
	if err != nil || len(ms) != 1 || ms[0].ID != voltra || ms[0].CategoryID != fuel {
		t.Errorf("%+v %v", ms, err)
	}
	sim, err := d.Similar(f.ctx, id)
	if err != nil || len(sim) == 0 || sim[0].ID != old {
		t.Errorf("%+v %v", sim, err)
	}
	if c, err := d.OpenCommitments(f.ctx, id); err != nil || len(c) != 0 {
		t.Errorf("%+v %v", c, err)
	}
	if err := d.Propose(f.ctx, assistant.Proposal{}); err == nil {
		t.Error("proposed without a place for it")
	}
}

// A payment is offered the open occurrences near it in its currency, and a
// link to one is only ever a suggestion, made outside the answers.
func TestCommitments(t *testing.T) {
	f := open(t)
	f.consent()
	at := store.Timestamp{Time: t0}
	occurrence := func(name, amount, currency, due, cancelled string) string {
		c, o := resource.NewID(), resource.NewID()
		f.exec("INSERT INTO commitments (id, name, kind, amount, currency, schedule, start_date, created_at, updated_at) VALUES (?, ?, 'service', ?, ?, '{\"version\":1,\"frequency\":\"monthly\",\"interval\":1,\"day\":1}', '2026-01-01', ?, ?)", c, name, amount, currency, at, at)
		f.exec("INSERT INTO commitment_occurrences (id, commitment_id, month, due_date, amount, currency, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", o, c, due[:7], due, amount, currency, at, at)
		if cancelled != "" {
			f.exec("UPDATE commitment_occurrences SET cancelled_at = ?, cancelled_reason = 'out_of_range' WHERE id = ?", at, o)
		}
		return o
	}
	near := occurrence("Electricity", "60", "EUR", "2026-12-03", "")
	far := occurrence("Water", "20", "EUR", "2026-11-20", "")
	occurrence("Too late", "60", "EUR", "2026-12-25", "")
	occurrence("Other currency", "60", "GBP", "2026-12-01", "")
	occurrence("Cancelled", "60", "EUR", "2026-12-01", "yes")
	id := f.pay("GRIDPOWER", "-60.10", "2026-12-01")
	in := f.pay("SALARY", "60", "2026-12-01")

	var suggested []string
	fail := false
	b := f.book(BookOptions{Suggest: func(_ context.Context, tx, occ string) error {
		if fail {
			return errors.New("already decided")
		}
		suggested = append(suggested, tx+" "+occ)
		return nil
	}})
	_, _, d := f.begin(b)
	got, err := d.OpenCommitments(f.ctx, id)
	if err != nil || len(got) != 2 || got[0].ID != near || got[1].ID != far || got[0].Name != "Electricity" || got[0].Amount.String() == "" || got[0].Due.String() != "2026-12-03" {
		t.Fatalf("%+v %v", got, err)
	}
	if got, err := d.OpenCommitments(f.ctx, in); err != nil || len(got) != 0 {
		t.Errorf("money in: %+v %v", got, err)
	}
	if r := f.save(d, assistant.Answer{TransactionID: id, Title: "Electricity", CommitmentID: near}); len(r) != 0 {
		t.Errorf("refused %+v", r)
	}
	if len(suggested) != 1 || suggested[0] != id+" "+near {
		t.Errorf("suggested %v", suggested)
	}
	fail = true
	if r := f.save(d, assistant.Answer{TransactionID: in, Title: "Salary", CommitmentID: near}); len(r) != 1 || r[0].Field != assistant.FieldCommitment {
		t.Errorf("refused %+v", r)
	}
	if f.held(in).Title.Value != "Salary" {
		t.Error("a refused link took the title with it")
	}
}
