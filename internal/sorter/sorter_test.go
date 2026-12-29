package sorter

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/assistant"
	"github.com/aurimasniekis/go-ledger/internal/config"
	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	domjobs "github.com/aurimasniekis/go-ledger/internal/domain/jobs"
	"github.com/aurimasniekis/go-ledger/internal/domain/merchants"
	"github.com/aurimasniekis/go-ledger/internal/domain/organisation"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
	"github.com/aurimasniekis/go-ledger/internal/domain/sorting"
	"github.com/aurimasniekis/go-ledger/internal/store"
	merchantstore "github.com/aurimasniekis/go-ledger/internal/store/merchants"
	orgstore "github.com/aurimasniekis/go-ledger/internal/store/organisation"
	sortingstore "github.com/aurimasniekis/go-ledger/internal/store/sorting"
	"github.com/aurimasniekis/go-ledger/internal/store/storetest"
)

func TestMain(m *testing.M) { os.Exit(storetest.RunSeeded(m)) }

var alice = audit.Actor{Kind: audit.ActorUser, UserID: "01JD3Y4C8V9M2Q7W5R6T0XZBNA"}

type noAudit struct{}

func (noAudit) WriteAudit(_ context.Context, _ *sql.Tx, e audit.Event) error {
	return audit.Validate(e)
}

type program struct {
	err      error
	version  string
	acquired int
}

func (p *program) Acquire(context.Context, string) (string, func(), error) {
	p.acquired++
	if p.err != nil {
		return "", nil, p.err
	}
	p.version = "1.2.3"
	return "/program", func() {}, nil
}
func (p *program) Installed() string { return p.version }
func (p *program) Retry()            {}

type fixture struct {
	*testing.T
	*Service
	db    *store.DB
	store *sortingstore.Store
	org   *orgstore.Store
	set   Settings
	prog  *program
	read  ReadFunc
	// asked counts the runs of the assistant.
	asked int
	n     int
}

func open(t *testing.T) *fixture {
	t.Helper()
	f := &fixture{T: t, prog: &program{}}
	var err error
	if f.db, err = store.Open(t.Context(), filepath.Join(t.TempDir(), "ledger.db"), store.Options{}); err != nil {
		t.Fatal(err)
	}
	f.store, f.org = sortingstore.New(f.db, noAudit{}, nil, nil), orgstore.New(f.db, noAudit{}, nil, nil)
	f.set = Settings{Learning: "automatic", Assistant: config.Assistant{Enabled: true, Credential: "api_key", APIKey: "not-a-real-key", Model: "m", Schedule: "after_refresh",
		Allow:  config.AssistantAllow{Titles: true, Categories: true, NewLabels: true, Merchants: true, Commitments: true},
		Limits: config.AssistantLimits{Batch: 20, Turns: 12, SessionTime: time.Minute, SessionCost: "0.50", Daily: 10, MonthlyCost: "10"}}}
	base, cancel := context.WithCancel(context.Background())
	f.Service = New(base, Options{Store: f.store, Program: f.prog, Settings: func() Settings { return f.set },
		Read: func(ctx context.Context, b assistant.Book, o assistant.Options, l assistant.Limits, most int, now func() time.Time) (assistant.Result, error) {
			f.asked++
			return f.read(ctx, b, o, l, most, now)
		}})
	f.read = titles
	t.Cleanup(func() { cancel(); f.Wait(); _ = f.db.Close() })
	f.exec("INSERT INTO bank_connections VALUES('01JZ0000000000000000000010','fake','fake-app','app','sandbox','all','Fake Bank','Fake Bank','FI','active',NULL,'fake-session-1','2026-07-01T00:00:00.000000000Z','2026-01-05T03:04:05.000000000Z','','','2026-01-05T03:04:05.000000000Z','2026-01-05T03:04:05.000000000Z',2,NULL,'')")
	f.exec("INSERT INTO bank_accounts (id, connection_id, provider, external_id, currency, first_seen_at, last_seen_at) VALUES ('01JZ0000000000000000000011', '01JZ0000000000000000000010', 'fake', 'a', 'EUR', '2026-01-05T03:04:05.000000000Z', '2026-01-05T03:04:05.000000000Z')")
	return f
}

func (f *fixture) ok(err error) {
	f.Helper()
	if err != nil {
		f.Fatal(err)
	}
}

func (f *fixture) exec(q string, args ...any) {
	f.Helper()
	f.ok(f.db.WriteTx(f.Context(), func(ctx context.Context, tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, q, args...)
		return err
	}))
}

func (f *fixture) pay(text string) string {
	f.Helper()
	f.n++
	id, ref, at := resource.NewID(), fmt.Sprintf("r%d", f.n), store.Timestamp{Time: time.Now()}
	f.exec("INSERT INTO bank_transactions (id, account_id, provider, dedupe_key, key_kind, entry_reference, booking_status, provider_status, source_amount, source_currency, booking_date, raw_description, imported_at, last_seen_at)"+
		" VALUES (?, '01JZ0000000000000000000011', 'fake', ?, 'entry_reference', ?, 'booked', 'BOOK', '-5', 'EUR', '2026-12-01', ?, ?, ?)", id, "ref:"+ref+"#1", ref, text, at, at)
	return id
}

func (f *fixture) agree() {
	f.Helper()
	var ids []string
	for _, x := range f.Sends() {
		ids = append(ids, x.ID)
	}
	_, err := f.Grant(f.Context(), alice, ids, assistant.ConsentText)
	f.ok(err)
	f.idle()
}

// idle waits until nothing runs.
func (f *fixture) idle() {
	f.Helper()
	for range 500 {
		f.mu.Lock()
		busy := f.passing || len(f.active) > 0
		f.mu.Unlock()
		if !busy {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	f.Fatal("still running")
}

func (f *fixture) lastRun() sorting.Run {
	f.Helper()
	rs, err := f.store.Runs(f.Context(), "", "", 1)
	f.ok(err)
	if len(rs) == 0 {
		return sorting.Run{}
	}
	return rs[0]
}

// titles gives every transaction the same title.
func titles(ctx context.Context, b assistant.Book, o assistant.Options, l assistant.Limits, most int, _ func() time.Time) (assistant.Result, error) {
	var res assistant.Result
	for res.Asked < most {
		batch, err := b.Next(ctx, min(l.Batch, most-res.Asked))
		if err != nil || len(batch.Transactions) == 0 {
			return res, err
		}
		id, d, err := b.Begin(ctx, assistant.Start{Model: o.Model, Version: "1.2.3", MaxCostMicroUSD: 1}, batch)
		if err != nil {
			return res, err
		}
		done := map[string]bool{}
		var answers []assistant.Answer
		for _, t := range batch.Transactions {
			done[t.ID] = true
			answers = append(answers, assistant.Answer{TransactionID: t.ID, Title: "Shop"})
		}
		if _, err := d.Save(ctx, answers); err != nil {
			return res, err
		}
		if err := b.End(ctx, id, batch, assistant.Outcome{Answered: done}); err != nil {
			return res, err
		}
		res.Asked, res.Read = res.Asked+len(done), res.Read+len(done)
	}
	return res, nil
}

func TestWhyItWaits(t *testing.T) {
	f := open(t)
	check := func(want sorting.Reason) {
		t.Helper()
		st, err := f.State(t.Context())
		if err != nil || st.Reason != want {
			t.Errorf("%q %v, want %q", st.Reason, err, want)
		}
	}
	check(sorting.ReasonNoConsent)
	f.Sort()
	f.idle()
	if f.prog.acquired != 0 {
		t.Error("the program was fetched before a consent")
	}
	// An agreement to the first words does not cover what they left out.
	var ids []string
	for _, x := range f.Sends() {
		if x.ID != "system_info" {
			ids = append(ids, x.ID)
		}
	}
	if len(ids) != len(f.Sends())-1 {
		t.Error("the operating system, the shell and the date are not named")
	}
	_, err := f.store.Grant(t.Context(), alice, ids, 1)
	f.ok(err)
	check(sorting.ReasonConsentChanged)
	f.agree()
	check(sorting.ReasonReady)
	if f.prog.acquired != 1 || !f.On(t.Context()) {
		t.Errorf("the program was fetched %d times", f.prog.acquired)
	}
	f.set.Assistant.SendCounterparty = true
	check(sorting.ReasonConsentChanged)
	f.set.Assistant.SendCounterparty = false
	f.set.Assistant.APIKey = ""
	check(sorting.ReasonNoCredential)
	f.set.Assistant.Credential, f.set.Assistant.OAuthToken = "oauth_token", "not-a-real-token"
	check(sorting.ReasonReady)
	f.set.KeyUnreadable = true
	check(sorting.ReasonReady)
	f.set.Assistant.Credential = "api_key"
	check(sorting.ReasonKeyUnreadable)
	f.set.Assistant.Enabled = false
	check(sorting.ReasonOff)
	if _, err := f.Grant(t.Context(), alice, []string{"bank_text"}, assistant.ConsentText); !errors.Is(err, sorting.ErrListChanged) {
		t.Errorf("agreed to another list: %v", err)
	}
}

func TestNewTransactionsAreRead(t *testing.T) {
	f := open(t)
	f.pay("old")
	f.agree()
	if f.asked != 0 {
		t.Error("old transactions were read without a count")
	}
	f.pay("new 1")
	f.pay("new 2")
	f.Sort()
	f.idle()
	r := f.lastRun()
	if r.Kind != sorting.RunAssistant || r.Trigger != sorting.TriggerRefresh || r.Planned != 2 || r.Done != 2 || r.State != sorting.RunFinished {
		t.Errorf("%+v", r)
	}
	f.Sort()
	f.idle()
	if f.asked != 1 {
		t.Errorf("%d runs", f.asked)
	}

	// The old one waits for a person, and the count is a ceiling.
	f.pay("new 3")
	f.set.Assistant.Schedule = "on_request"
	n, err := f.Count(t.Context(), sorting.RunAssistant, sorting.Scope{})
	if err != nil || n.Transactions != 2 {
		t.Errorf("%+v %v", n, err)
	}
	if _, err := f.Start(t.Context(), alice, sorting.RunAssistant, sorting.Scope{}, 1); err != nil {
		t.Fatal(err)
	}
	f.idle()
	if r := f.lastRun(); r.Planned != 1 || r.Done != 1 || r.StartedBy.UserID != alice.UserID {
		t.Errorf("%+v", r)
	}
	if _, err := f.Start(t.Context(), alice, sorting.RunAssistant, sorting.Scope{}, 0); !errors.Is(err, sorting.ErrNothing) {
		t.Errorf("started without a count: %v", err)
	}
}

func TestStops(t *testing.T) {
	f := open(t)
	f.agree()
	hang := make(chan struct{})
	f.read = func(ctx context.Context, b assistant.Book, _ assistant.Options, _ assistant.Limits, _ int, _ func() time.Time) (assistant.Result, error) {
		hang <- struct{}{}
		<-ctx.Done()
		return assistant.Result{Stop: assistant.CodeCanceled}, nil
	}
	start := func() sorting.Run {
		t.Helper()
		f.set.Assistant.Schedule = "on_request"
		r, err := f.Start(t.Context(), alice, sorting.RunAssistant, sorting.Scope{}, 5)
		f.ok(err)
		<-hang
		return r
	}
	f.set.Assistant.Schedule = "on_request"
	f.pay("one")

	r := start()
	if _, err := f.Start(t.Context(), alice, sorting.RunAssistant, sorting.Scope{}, 5); !errors.Is(err, sorting.ErrRunning) {
		t.Errorf("two runs: %v", err)
	}
	if r, err := f.Stop(t.Context(), alice, r.ID); err != nil || r.State != sorting.RunStopped || r.Reason != sorting.ReasonPerson {
		t.Errorf("%+v %v", r, err)
	}
	f.idle()
	if _, err := f.Stop(t.Context(), alice, r.ID); !errors.Is(err, sorting.ErrNotRunning) {
		t.Errorf("stopped twice: %v", err)
	}

	start()
	f.SettingsChanged(t.Context())
	f.idle()
	if r := f.lastRun(); r.State != sorting.RunStopped || r.Reason != stopSettings {
		t.Errorf("%+v", r)
	}

	start()
	f.ok(f.Revoke(t.Context(), alice))
	f.idle()
	if r := f.lastRun(); r.State != sorting.RunStopped || r.Reason != stopConsent {
		t.Errorf("%+v", r)
	}
	var not *sorting.NotReadyError
	if _, err := f.Start(t.Context(), alice, sorting.RunAssistant, sorting.Scope{}, 5); !errors.As(err, &not) || not.Reason != sorting.ReasonNoConsent {
		t.Errorf("started without a consent: %v", err)
	}
}

func TestWhatStopsTheAssistant(t *testing.T) {
	f := open(t)
	f.agree()
	f.set.Assistant.Schedule = "on_request"
	f.pay("one")
	ends := func(c assistant.Code, until time.Time) {
		f.read = func(context.Context, assistant.Book, assistant.Options, assistant.Limits, int, func() time.Time) (assistant.Result, error) {
			return assistant.Result{Stop: c, Until: until}, nil
		}
	}
	start := func() error {
		_, err := f.Start(t.Context(), alice, sorting.RunAssistant, sorting.Scope{}, 5)
		f.idle()
		return err
	}
	ends(assistant.CodeRateLimited, time.Now().Add(time.Hour))
	f.ok(start())
	if st, err := f.State(t.Context()); err != nil || st.Reason != sorting.Reason(assistant.CodeRateLimited) || st.Until == nil {
		t.Errorf("%+v %v", st, err)
	}
	for _, c := range []assistant.Code{assistant.CodeLimitTurns, assistant.CodeLimitTime, assistant.CodeLimitCost, assistant.CodeProgramFailed} {
		ends(c, time.Time{})
		f.ok(start())
		if r := f.lastRun(); r.State != sorting.RunStopped || r.Reason != string(c) {
			t.Errorf("after %s: %+v", c, r)
		}
	}
	// A person may try whether it is over; a refused credential must change.
	ends(assistant.CodeCredentialRefused, time.Time{})
	f.ok(start())
	if r := f.lastRun(); r.State != sorting.RunStopped || r.Reason != string(assistant.CodeCredentialRefused) {
		t.Errorf("%+v", r)
	}
	var not *sorting.NotReadyError
	if err := start(); !errors.As(err, &not) || not.Reason != sorting.Reason(assistant.CodeCredentialRefused) {
		t.Errorf("tried a refused credential again: %v", err)
	}
	f.SettingsChanged(t.Context())
	f.idle()
	f.read = titles
	f.ok(start())
	f.set.Assistant.Limits.Daily = 1
	if st, _ := f.State(t.Context()); st.Reason != sorting.Reason(assistant.CodeLimitDaily) {
		t.Errorf("%q at the daily limit", st.Reason)
	}
}

func TestAMissingProgramStopsNothingElse(t *testing.T) {
	f := open(t)
	f.prog.err = assistant.ErrProgramAltered
	f.agree()
	if st, err := f.State(t.Context()); err != nil || st.Reason != sorting.Reason(assistant.CodeProgramMissing) || st.Until == nil {
		t.Errorf("%+v %v", st, err)
	}
	c, err := f.org.CreateDefinition(t.Context(), alice, organisation.KindCategory, organisation.Fields{Name: "Fuel"})
	f.ok(err)
	_, err = f.store.SaveRules(t.Context(), alice, []sorting.Fields{{Match: sorting.Match{Words: "voltra"}, Set: sorting.Set{CategoryID: c.ID}, Enabled: true}}, sorting.MadeByPerson, nil)
	f.ok(err)
	f.pay("Voltra")
	f.Sort()
	f.idle()
	if r := f.lastRun(); r.Kind != sorting.RunRules || r.Changed != 1 || r.State != sorting.RunFinished || f.asked != 0 {
		t.Errorf("%+v", r)
	}
}

func TestRemember(t *testing.T) {
	f := open(t)
	ms := merchantstore.New(f.db, noAudit{}, nil)
	cat := func(name string) string {
		c, err := f.org.CreateDefinition(t.Context(), alice, organisation.KindCategory, organisation.Fields{Name: name})
		f.ok(err)
		return c.ID
	}
	fuel, snacks := cat("Fuel"), cat("Snacks")
	_, err := ms.CreateEntity(t.Context(), alice, "Voltra", nil)
	f.ok(err)
	choose := func(category string) string {
		id := f.pay("Voltra")
		_, err := ms.RecordAnswer(t.Context(), banking.TransactionID(id), merchants.Answer{Status: merchants.StatusIdentified, Name: "Voltra", Source: "curated", Confidence: 900})
		f.ok(err)
		_, err = f.org.SetCategory(t.Context(), alice, organisation.ObjectRef{Type: organisation.ObjectTransaction, ID: id}, &category)
		f.ok(err)
		return id
	}
	first := choose(fuel)
	f.set.Learning = "off"
	if r, err := f.Remember(t.Context(), alice, first); r != nil || err != nil {
		t.Errorf("%+v %v", r, err)
	}
	f.set.Learning = "ask"
	if r, err := f.Remember(t.Context(), alice, first); err != nil || r == nil || r.Rule != nil || len(r.Lesson.Propose) != 1 {
		t.Errorf("%+v %v", r, err)
	}
	f.set.Learning = "automatic"
	r, err := f.Remember(t.Context(), alice, first)
	if err != nil || r == nil || r.Rule == nil || r.Rule.Set.CategoryID != fuel || r.Rule.MadeBy != sorting.MadeByLearned {
		t.Fatalf("%+v %v", r, err)
	}
	// Another category at the same amount: no rule can tell them apart.
	if r, err := f.Remember(t.Context(), alice, choose(snacks)); err != nil || r != nil && r.Rule != nil {
		t.Errorf("%+v %v", r, err)
	}
	if rs, err := f.store.Rules(t.Context()); err != nil || !slices.ContainsFunc(rs, func(x sorting.Rule) bool { return x.ID == r.Rule.ID }) {
		t.Errorf("%+v %v", rs, err)
	}
}

// A run that an API token started ends, of either kind, and one that a stopped
// server left behind ends at the next start (its token is not stored).
func TestATokensRunEnds(t *testing.T) {
	f := open(t)
	f.agree()
	f.set.Assistant.Schedule = "on_request"
	token := audit.Actor{Kind: audit.ActorToken, UserID: alice.UserID, TokenID: "01JD3Y4C8V9M2Q7W5R6T0XZBNT"}
	c, err := f.org.CreateDefinition(t.Context(), alice, organisation.KindCategory, organisation.Fields{Name: "Fuel"})
	f.ok(err)
	_, err = f.store.SaveRules(t.Context(), alice, []sorting.Fields{{Match: sorting.Match{Words: "voltra"}, Set: sorting.Set{CategoryID: c.ID}, Enabled: true}}, sorting.MadeByPerson, nil)
	f.ok(err)
	for _, kind := range []sorting.RunKind{sorting.RunRules, sorting.RunAssistant} {
		f.pay("Voltra")
		_, err := f.Start(t.Context(), token, kind, sorting.Scope{}, 5)
		f.ok(err)
		f.idle()
		if r := f.lastRun(); r.Kind != kind || r.State != sorting.RunFinished || r.Changed == 0 {
			t.Errorf("%s: %+v", kind, r)
		}
	}

	left, err := f.store.StartRun(t.Context(), token, sorting.RunRules, sorting.TriggerPerson, 1)
	f.ok(err)
	f.ok(f.Recover(t.Context()))
	if r := f.lastRun(); r.ID != left.ID || r.State != sorting.RunInterrupted || r.EndedAt == nil {
		t.Errorf("left behind: %+v", r)
	}
	f.pay("Voltra")
	_, err = f.Start(t.Context(), token, sorting.RunRules, sorting.Scope{}, 5)
	f.ok(err)
	f.idle()
}

type failingJobs struct{ err error }

func (j *failingJobs) Run(ctx context.Context, _ domjobs.Name, _ string, _ domjobs.Trigger, _ audit.Actor, do func(context.Context, *domjobs.Run) error) error {
	err := do(ctx, domjobs.NewRun(slog.New(slog.DiscardHandler)))
	j.err = errors.Join(j.err, err) // the pass over what is new follows
	return err
}

// The end of a run that cannot be written down makes its job fail.
func TestAnEndThatIsNotStoredFailsTheJob(t *testing.T) {
	f := open(t)
	jobs := &failingJobs{}
	f.o.Jobs = jobs
	_, err := f.store.SaveRules(t.Context(), alice, []sorting.Fields{{Match: sorting.Match{Words: "one"}, Set: sorting.Set{Title: "One"}, Enabled: true}}, sorting.MadeByPerson, nil)
	f.ok(err)
	f.pay("one")
	f.exec("CREATE TRIGGER no_end BEFORE UPDATE OF state ON sorting_runs BEGIN SELECT RAISE(ABORT, 'no end'); END")
	_, err = f.Start(t.Context(), alice, sorting.RunRules, sorting.Scope{}, 5)
	f.ok(err)
	f.idle()
	f.Wait()
	if jobs.err == nil {
		t.Error("the job succeeded")
	}
}
