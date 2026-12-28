package decisions_test

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/decisions"
	"github.com/aurimasniekis/go-ledger/internal/domain/decisions/decisionstest"
	"github.com/aurimasniekis/go-ledger/internal/domain/decisiontasks"
	org "github.com/aurimasniekis/go-ledger/internal/domain/organisation"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
	orgstore "github.com/aurimasniekis/go-ledger/internal/store/organisation"
)

// Runs over stored transactions (ADR-0120), against real stores and the
// scripted provider: no network, no model.

const (
	cat = decisions.TaskCategorisation
	lab = decisions.TaskLabelSuggestion

	pickNone   = `{"choice":null,"confidence":0.3}`
	pickLabels = `{"choices":["c1"],"confidence":0.9}`
)

type hooked struct {
	*decisionstest.Provider
	before func(call int)
}

func (h *hooked) Call(ctx context.Context, req decisions.Request) (decisions.Response, error) {
	if h.before != nil {
		h.before(h.Calls() + 1)
	}
	return h.Provider.Call(ctx, req)
}

type auditRecorder struct{ f *fixture }

func (a auditRecorder) Record(ctx context.Context, e audit.Event) error {
	return a.f.db.WriteTx(ctx, func(ctx context.Context, tx *sql.Tx) error { return a.f.rec.WriteAudit(ctx, tx, e) })
}

type runEnv struct {
	*taskEnv
	b *decisiontasks.Backfill
	// newBackfill builds another over the same stores, logging to log.
	newBackfill func(log *slog.Logger) *decisiontasks.Backfill
	hook        *hooked
	setup       decisiontasks.Setup
	setupMu     sync.Mutex
	cfg         decisions.Config
	wait        sync.WaitGroup
	lock        sync.Mutex
	ctx         context.Context
	shutdown    context.CancelFunc
	// now is the clock of the run and the decision service.
	now atomic.Pointer[time.Time]
	// all is every stored transaction, newest first.
	all []banking.StoredTransaction
}

func newRun(t *testing.T, edit func(*decisions.Config), replies ...decisionstest.Reply) *runEnv {
	t.Helper()
	f := newFixture(t, true)
	te, _ := f.newTasks(t, false, replies...)
	e := &runEnv{taskEnv: te, hook: &hooked{Provider: te.provider}}
	e.cfg = decisions.Config{Tasks: map[decisions.TaskName]decisions.TaskConfig{
		cat: {Enabled: true, Route: decisions.Route{Provider: "openai", Model: "m1"}, Timeout: time.Second, MonthlyRequests: 500},
		lab: {Enabled: true, Route: decisions.Route{Provider: "openai", Model: "m1"}, Timeout: time.Second, MonthlyRequests: 500},
	}}
	if edit != nil {
		edit(&e.cfg)
	}
	e.setNow(t0)
	clock := func() time.Time { return *e.now.Load() }
	svc, err := decisions.New(e.cfg, []decisions.Provider{e.hook}, decisions.Deps{Consents: f.ds, Usage: f.ds, Suggestions: f.ds,
		Now: clock, Sleep: func(context.Context, time.Duration) error { return nil }})
	if err != nil {
		t.Fatal(err)
	}
	e.setup = decisiontasks.Setup{Config: e.cfg, Runner: svc}
	e.ctx, e.shutdown = context.WithCancel(context.Background())
	t.Cleanup(e.shutdown)
	e.newBackfill = func(log *slog.Logger) *decisiontasks.Backfill {
		return decisiontasks.NewBackfill(decisiontasks.BackfillDeps{
			Log: log,
			Setup: func() decisiontasks.Setup {
				e.setupMu.Lock()
				defer e.setupMu.Unlock()
				return e.setup
			},
			Suggestions: f.ds, Organisation: te.os, Transactions: f.facts, Consents: f.ds, Usage: f.ds, Audit: auditRecorder{f},
			Lock: &e.lock, Wait: &e.wait, Context: e.ctx, Now: clock,
		})
	}
	e.b = e.newBackfill(nil)
	if e.all, err = f.facts.TransactionsFrom(f.ctx, calendar.Date{}); err != nil {
		t.Fatal(err)
	}
	if len(e.all) < 5 {
		t.Fatalf("the fake bank has only %d transactions", len(e.all))
	}
	return e
}

func (e *runEnv) setNow(t time.Time) { e.now.Store(&t) }

func replies(n int, output string) []decisionstest.Reply {
	out := make([]decisionstest.Reply, n)
	for i := range out {
		out[i] = decisionstest.Reply{Output: output}
	}
	return out
}

func only(tasks ...decisions.TaskName) decisiontasks.Request {
	return decisiontasks.Request{Tasks: tasks}
}

func (e *runEnv) preview(req decisiontasks.Request) decisiontasks.Preview {
	e.t.Helper()
	p, err := e.b.Preview(e.taskEnv.ctx, req)
	if err != nil {
		e.t.Fatal(err)
	}
	return p
}

func (e *runEnv) start(req decisiontasks.Request) decisiontasks.Run {
	e.t.Helper()
	r, err := e.b.Start(e.taskEnv.ctx, alice, req)
	if err != nil {
		e.t.Fatal(err)
	}
	return r
}

// finish runs req to the end.
func (e *runEnv) finish(req decisiontasks.Request) decisiontasks.Run {
	e.t.Helper()
	e.start(req)
	e.wait.Wait()
	r, ok := e.b.Latest()
	if !ok || r.State != decisiontasks.RunFinished {
		e.t.Fatalf("latest %+v %v", r, ok)
	}
	return r
}

func (e *runEnv) exec(q string, args ...any) {
	e.t.Helper()
	if err := e.db.WriteTx(e.taskEnv.ctx, func(ctx context.Context, tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, q, args...)
		return err
	}); err != nil {
		e.t.Fatal(err)
	}
}

func ref(tx banking.StoredTransaction) org.ObjectRef {
	return org.ObjectRef{Type: org.ObjectTransaction, ID: string(tx.ID)}
}

// later creates a definition after every answer so far.
func (e *runEnv) later(k org.Kind, name string) org.Definition {
	e.t.Helper()
	os := orgstore.New(e.db, e.rec, func() time.Time { return t0.Add(time.Hour) }, resource.NewID)
	d, err := os.CreateDefinition(e.taskEnv.ctx, alice, k, org.Fields{Name: name})
	if err != nil {
		e.t.Fatal(err)
	}
	return d
}

func TestRunPreviewSendsNothingAndRunAsksWhatItCounted(t *testing.T) {
	e := newRun(t, nil, replies(100, pickFirst)...)
	p := e.preview(only(cat))
	tp := p.Tasks[0]
	if e.provider.Calls() != 0 || tp.State != decisiontasks.TaskReady || tp.Eligible != len(e.all) || tp.WillAsk != len(e.all) || p.Transactions != len(e.all) {
		t.Fatalf("preview %+v calls=%d", p, e.provider.Calls())
	}
	if used, _ := e.ds.Attempts(e.taskEnv.ctx, cat, "2026-11"); used != 0 {
		t.Fatalf("a preview counted %d requests", used)
	}
	// A run never sends a merchant name, so it is not listed.
	sent := slices.DeleteFunc(slices.Clone(decisions.DefaultFields("openai", cat)), func(f decisions.Field) bool { return f == decisions.FieldMerchantName })
	if r := tp.Routes[0]; r.Provider != "openai" || !slices.Equal(r.Fields, sent) {
		t.Fatalf("routes %+v", tp.Routes)
	}
	r := e.finish(only(cat))
	got := r.Tasks[0]
	if e.provider.Calls() != tp.WillAsk || got.Asked != tp.WillAsk || got.Suggested != tp.WillAsk || got.Done != got.Total || got.Failed != 0 || got.Stopped != decisiontasks.TaskCompleted {
		t.Fatalf("run %+v calls=%d", got, e.provider.Calls())
	}
	// Newest first, and only allowlisted facts left the process.
	for i, sent := range e.provider.Sent() {
		if d := e.all[i].Description; d != "" && !bytes.Contains(sent, []byte(d[:min(len(d), 8)])) {
			t.Fatalf("request %d is not about the %d. newest transaction: %s", i, i, sent)
		}
		for _, tx := range e.all {
			if strings.Contains(string(sent), string(tx.ID)) || (tx.Counterparty != "" && !strings.Contains(e.all[i].Description, tx.Counterparty) && strings.Contains(string(sent), tx.Counterparty)) {
				t.Fatalf("request %d carries an identifier or a counterparty: %s", i, sent)
			}
		}
		if strings.Contains(string(sent), "LT") && strings.Contains(string(sent), "IBAN") {
			t.Fatalf("request %d carries an account identifier: %s", i, sent)
		}
	}
	if !slices.Contains(e.actions(), string(audit.DecisionSuggestionRunStarted)) {
		t.Fatalf("audit %v", e.actions())
	}
	// Every one now waits for review: a second press asks nothing.
	if p := e.preview(only(cat)); p.Transactions != 0 || p.Tasks[0].Skipped[decisiontasks.SkipPending] != len(e.all) {
		t.Fatalf("second preview %+v", p)
	}
}

func TestRunFromDateIsInclusive(t *testing.T) {
	e := newRun(t, nil, replies(100, pickFirst)...)
	day := e.all[2].Date()
	want := 0
	for _, tx := range e.all {
		if !tx.Date().Before(day) {
			want++
		}
	}
	after, err := e.all[0].Date().AddDays(1)
	if err != nil {
		t.Fatal(err)
	}
	for from, n := range map[calendar.Date]int{day: want, after: 0} {
		if p := e.preview(decisiontasks.Request{From: from, Tasks: []decisions.TaskName{cat}}); p.Transactions != n {
			t.Errorf("from %s: %d, want %d", from, p.Transactions, n)
		}
	}
	r := e.finish(decisiontasks.Request{From: day, Tasks: []decisions.TaskName{cat}})
	if r.Tasks[0].Asked != want || e.provider.Calls() != want {
		t.Fatalf("asked %d, want %d", r.Tasks[0].Asked, want)
	}
}

func TestRunSkips(t *testing.T) {
	e := newRun(t, nil, replies(100, pickFirst)...)
	ctx := e.taskEnv.ctx
	a, b, c, d := e.all[0], e.all[1], e.all[2], e.all[3]
	if _, err := e.os.SetCategory(ctx, alice, ref(a), &e.rent.ID); err != nil {
		t.Fatal(err)
	}
	e.exec("UPDATE bank_transactions SET no_longer_reported_at = last_seen_at WHERE id = ?", b.ID)
	// c is replaced by d, which is asked.
	e.exec("UPDATE bank_transactions SET superseded_by = ? WHERE id = ?", d.ID, c.ID)
	if c.AccountID != d.AccountID {
		t.Skip("the fake bank's order changed")
	}
	p := e.preview(only(cat))
	want := map[decisiontasks.Skip]int{decisiontasks.SkipAssigned: 1, decisiontasks.SkipWithdrawn: 1, decisiontasks.SkipSuperseded: 1}
	if s := p.Tasks[0].Skipped; fmt.Sprint(s) != fmt.Sprint(want) || p.Transactions != len(e.all)-3 {
		t.Fatalf("skipped %v, asked %d", s, p.Transactions)
	}
	if r := e.finish(only(cat)); r.Tasks[0].Asked != len(e.all)-3 {
		t.Fatalf("%+v", r.Tasks[0])
	}
}

func TestRunAsksAgainAfterNoneOnlyWhenACategoryWasAdded(t *testing.T) {
	e := newRun(t, nil, replies(100, pickNone)...)
	n := len(e.all)
	if r := e.finish(only(cat)); r.Tasks[0].Asked != n || r.Tasks[0].Suggested != 0 {
		t.Fatalf("%+v", r.Tasks[0])
	}
	if p := e.preview(only(cat)); p.Transactions != 0 || p.Tasks[0].Skipped[decisiontasks.SkipAnswered] != n {
		t.Fatalf("%+v", p.Tasks[0])
	}
	e.later(org.KindCategory, "Transport")
	if p := e.preview(only(cat)); p.Transactions != n {
		t.Fatalf("after a new category: %+v", p.Tasks[0])
	}
}

func TestRunDoesNotAskAgainAboutAcceptedLabelsOrDeclined(t *testing.T) {
	e := newRun(t, nil, replies(100, pickLabels)...)
	for _, name := range []string{"Trip", "Work trip"} {
		if _, err := e.os.CreateDefinition(e.taskEnv.ctx, alice, org.KindLabel, org.Fields{Name: name}); err != nil {
			t.Fatal(err)
		}
	}
	svc := decisiontasks.New(e.setup.Runner, e.ds, e.os)
	e.finish(only(lab))
	sg, err := e.ds.Suggestions(e.taskEnv.ctx, decstoreFilterTask(lab))
	if err != nil || len(sg) != len(e.all) {
		t.Fatalf("%d suggestions, %v", len(sg), err)
	}
	if _, err := svc.Accept(e.taskEnv.ctx, alice, sg[0].ID); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.Reject(e.taskEnv.ctx, alice, sg[1].ID); err != nil {
		t.Fatal(err)
	}
	p := e.preview(only(lab))
	s := p.Tasks[0].Skipped
	if p.Transactions != 0 || s[decisiontasks.SkipAnswered] != 1 || s[decisiontasks.SkipDeclined] != 1 || s[decisiontasks.SkipPending] != len(e.all)-2 {
		t.Fatalf("%+v", p.Tasks[0])
	}
	// A label made since: the accepted one is asked again, the declined and
	// the waiting ones are not.
	e.later(org.KindLabel, "Holiday")
	if p := e.preview(only(lab)); p.Transactions != 1 {
		t.Fatalf("after a new label: %+v", p.Tasks[0])
	}
}

// A booked row inherits an answer of the pending row it replaced only when the
// answer is on the booked row too: it is never left with neither a category
// nor a question.
func TestPendingRowAnsweredThenBooked(t *testing.T) {
	for name, tc := range map[string]struct {
		output string
		asked  int
	}{"auto-categorised": {pickFirst, 0}, "answered none": {pickNone, 1}} {
		t.Run(name, func(t *testing.T) {
			e := newRun(t, func(c *decisions.Config) {
				tc := c.Tasks[cat]
				tc.AutoApply = true
				c.Tasks[cat] = tc
			}, replies(5, tc.output)...)
			ctx := e.taskEnv.ctx
			pending, booked := e.all[2], e.all[3]
			svc := decisiontasks.New(e.setup.Runner, e.ds, e.os)
			facts := func(x banking.StoredTransaction) decisiontasks.Facts {
				return decisiontasks.Facts{Object: ref(x), Description: x.Description, Amount: x.Amount, BookingDate: x.BookingDate}
			}
			if _, err := svc.SuggestCategory(ctx, facts(pending)); err != nil {
				t.Fatal(err)
			}
			e.exec("UPDATE bank_transactions SET superseded_by = ? WHERE id = ?", booked.ID, pending.ID)
			out, err := svc.SuggestCategory(ctx, facts(booked))
			if err != nil {
				t.Fatal(err)
			}
			if got := e.provider.Calls() - 1; got != tc.asked {
				t.Fatalf("asked %d times about the booked row (%+v)", got, out)
			}
			if tc.asked == 0 {
				a, err := e.os.Get(ctx, ref(booked))
				if err != nil || a.Category == nil || out.Skipped != decisiontasks.SkipAnswered {
					t.Fatalf("%+v %+v %v", a.Category, out, err)
				}
			}
		})
	}
}

func TestRunStopsAtTheMonthlyLimit(t *testing.T) {
	e := newRun(t, func(c *decisions.Config) {
		tc := c.Tasks[cat]
		tc.MonthlyRequests = 2
		c.Tasks[cat] = tc
	}, replies(100, pickFirst)...)
	p := e.preview(only(cat, lab))
	if tp := p.Tasks[0]; tp.WillAsk != 2 || tp.Eligible != len(e.all) || tp.RequestsLeft != 2 {
		t.Fatalf("%+v", tp)
	}
	// Labels have none to offer: only categorisation asks.
	if p.Transactions != 2 || p.Tasks[1].State != decisiontasks.TaskNoCandidates {
		t.Fatalf("%+v", p)
	}
	r := e.finish(only(cat, lab))
	if got := r.Tasks[0]; got.Asked != 2 || got.Stopped != decisiontasks.TaskMonthlyLimit || e.provider.Calls() != 2 || got.Planned != 2 {
		t.Fatalf("%+v calls=%d", got, e.provider.Calls())
	}
	if r.Tasks[1].Stopped != decisiontasks.TaskNoCandidates {
		t.Fatalf("%+v", r.Tasks[1])
	}
	if p := e.preview(only(cat)); p.Tasks[0].State != decisiontasks.TaskMonthlyLimit || p.Transactions != 0 {
		t.Fatalf("%+v", p)
	}
}

// What the preview showed is the most a run sends, whatever happens to the
// monthly limit or the month while it goes.
func TestRunNeverAsksMoreThanWasShown(t *testing.T) {
	limit2 := func(c *decisions.Config) {
		tc := c.Tasks[cat]
		tc.MonthlyRequests = 2
		c.Tasks[cat] = tc
	}
	for name, change := range map[string]func(e *runEnv){
		"limit raised": func(e *runEnv) {
			e.setupMu.Lock()
			defer e.setupMu.Unlock()
			c := e.cfg.Tasks[cat]
			c.MonthlyRequests = 500
			cfg := decisions.Config{Tasks: map[decisions.TaskName]decisions.TaskConfig{cat: c}}
			svc, err := decisions.New(cfg, []decisions.Provider{e.hook}, decisions.Deps{Consents: e.ds, Usage: e.ds, Suggestions: e.ds,
				Now: func() time.Time { return t0 }})
			if err != nil {
				e.t.Error(err)
			}
			e.setup = decisiontasks.Setup{Config: cfg, Runner: svc}
		},
		"month turns": func(e *runEnv) { e.setNow(t0.AddDate(0, 1, 0)) },
	} {
		t.Run(name, func(t *testing.T) {
			e := newRun(t, limit2, replies(100, pickFirst)...)
			e.hook.before = func(call int) {
				if call == 1 {
					change(e)
				}
			}
			shown := e.preview(only(cat)).Tasks[0].WillAsk
			r := e.finish(only(cat))
			if got := r.Tasks[0]; shown != 2 || got.Asked != 2 || e.provider.Calls() != 2 || got.Stopped == "" {
				t.Fatalf("shown %d: %+v calls=%d", shown, got, e.provider.Calls())
			}
		})
	}
}

// The number the person confirmed holds the run, also when more could be asked
// by the time it starts; with fewer left the run says both numbers.
func TestRunHoldsToTheConfirmedNumber(t *testing.T) {
	e := newRun(t, nil, replies(100, pickFirst)...)
	req := only(cat)
	req.Confirmed = map[decisions.TaskName]int{cat: 2}
	r := e.finish(req)
	if got := r.Tasks[0]; got.Asked != 2 || e.provider.Calls() != 2 || got.Planned != 2 || *got.Confirmed != 2 || got.Stopped != decisiontasks.TaskCompleted {
		t.Fatalf("%+v calls=%d", got, e.provider.Calls())
	}
	req.Confirmed[cat] = 1000
	r = e.finish(req)
	if got := r.Tasks[0]; got.Planned != len(e.all)-2 || *got.Confirmed != 1000 || got.Asked != len(e.all)-2 {
		t.Fatalf("%+v", got)
	}
}

// A fallback nobody consented to is no route: the primary's outage is one
// failed question, and the run goes on.
func TestRunIgnoresAFallbackWithoutConsent(t *testing.T) {
	withFallback := func(c *decisions.Config) {
		tc := c.Tasks[cat]
		tc.Fallback = []decisions.Route{{Provider: "anthropic", Model: "m"}}
		c.Tasks[cat] = tc
	}
	rs := append([]decisionstest.Reply{{Err: &decisions.ProviderError{Kind: decisions.KindUnavailable}}}, replies(100, pickFirst)...)
	e := newRun(t, nil, rs...)
	withFallback(&e.cfg)
	fb := decisionstest.NewProvider("anthropic")
	svc, err := decisions.New(e.cfg, []decisions.Provider{e.hook, fb}, decisions.Deps{Consents: e.ds, Usage: e.ds, Suggestions: e.ds,
		Now: func() time.Time { return t0 }})
	if err != nil {
		t.Fatal(err)
	}
	e.setup = decisiontasks.Setup{Config: e.cfg, Runner: svc}
	if p := e.preview(only(cat)).Tasks[0]; p.State != decisiontasks.TaskReady || len(p.Routes) != 1 {
		t.Fatalf("%+v", p)
	}
	r := e.finish(only(cat))
	if got := r.Tasks[0]; got.Stopped != decisiontasks.TaskCompleted || got.Asked != len(e.all) || got.Failed != 1 || fb.Calls() != 0 {
		t.Fatalf("%+v fallback calls=%d", got, fb.Calls())
	}
}

func TestRunStopsWhenConsentOrTaskGoes(t *testing.T) {
	for name, tc := range map[string]struct {
		change func(e *runEnv)
		want   decisiontasks.TaskState
	}{
		"consent revoked": {func(e *runEnv) {
			if _, err := e.ds.Revoke(context.Background(), alice, "openai", cat); err != nil {
				e.t.Error(err)
			}
		}, decisiontasks.TaskNoConsent},
		"task switched off": {func(e *runEnv) {
			e.setupMu.Lock()
			defer e.setupMu.Unlock()
			e.setup = decisiontasks.Setup{}
		}, decisiontasks.TaskOff},
		"settings changed": {func(e *runEnv) {
			e.setupMu.Lock()
			defer e.setupMu.Unlock()
			c := e.cfg.Tasks[cat]
			c.AutoApply = true
			e.setup.Config = decisions.Config{Tasks: map[decisions.TaskName]decisions.TaskConfig{cat: c}}
		}, decisiontasks.TaskSettingsChanged},
		"routing upstreams changed": {func(e *runEnv) {
			e.setupMu.Lock()
			defer e.setupMu.Unlock()
			e.setup.Config.Upstreams = map[string][]string{"openrouter": {"other"}}
		}, decisiontasks.TaskSettingsChanged},
	} {
		t.Run(name, func(t *testing.T) {
			e := newRun(t, nil, replies(100, pickFirst)...)
			e.hook.before = func(call int) {
				if call == 2 {
					tc.change(e)
				}
			}
			r := e.finish(only(cat))
			if got := r.Tasks[0]; got.Stopped != tc.want || e.provider.Calls() != 2 || got.Asked != 2 {
				t.Fatalf("%+v calls=%d", got, e.provider.Calls())
			}
		})
	}
}

func TestRunWithoutConsentSendsNothing(t *testing.T) {
	e := newRun(t, nil, replies(100, pickFirst)...)
	if _, err := e.ds.Revoke(e.taskEnv.ctx, alice, "openai", cat); err != nil {
		t.Fatal(err)
	}
	if p := e.preview(only(cat)); p.Tasks[0].State != decisiontasks.TaskNoConsent || p.Transactions != 0 {
		t.Fatalf("%+v", p)
	}
	r := e.finish(only(cat))
	if r.Tasks[0].Stopped != decisiontasks.TaskNoConsent || e.provider.Calls() != 0 {
		t.Fatalf("%+v calls=%d", r.Tasks[0], e.provider.Calls())
	}
}

func TestRunStopsWhenTheProviderKeepsFailing(t *testing.T) {
	e := newRun(t, nil) // no scripted reply: every call is an outage
	r := e.finish(only(cat))
	got := r.Tasks[0]
	if got.Stopped != decisiontasks.TaskProviderFailing || got.Failed != decisiontasks.MaxConsecutiveFailures || e.provider.Calls() != decisiontasks.MaxConsecutiveFailures {
		t.Fatalf("%+v calls=%d", got, e.provider.Calls())
	}
}

func TestRunSaysWhyTheProviderRefused(t *testing.T) {
	refusal := decisionstest.Reply{Err: &decisions.ProviderError{Kind: decisions.KindRejected, Refusal: decisions.RefusalModelNotFound, Status: 404, Message: "HTTP 404"}}
	e := newRun(t, nil, refusal, refusal, refusal)
	var log bytes.Buffer
	e.b = e.newBackfill(slog.New(slog.NewTextHandler(&log, nil)))
	got := e.finish(only(cat)).Tasks[0]
	want := decisiontasks.Refusal{Provider: "openai", Refused: decisions.Refused{Reason: decisions.RefusalModelNotFound, Status: 404, Model: e.cfg.Tasks[cat].Model}}
	if got.Stopped != decisiontasks.TaskProviderFailing || got.Refused == nil || *got.Refused != want {
		t.Fatalf("%+v %+v", got, got.Refused)
	}
	for _, part := range []string{"reason=provider_rejected", "refusal=model_not_found", "http_status=404"} {
		if !strings.Contains(log.String(), part) {
			t.Errorf("log misses %s: %s", part, log.String())
		}
	}
}

func TestRunOneAtATimeAndStop(t *testing.T) {
	e := newRun(t, nil, replies(100, pickFirst)...)
	asking, release := make(chan struct{}), make(chan struct{})
	e.hook.before = func(call int) {
		if call == 1 {
			close(asking)
			<-release
		}
	}
	first := e.start(only(cat))
	<-asking
	if _, err := e.b.Start(e.taskEnv.ctx, alice, only(cat)); !errors.Is(err, decisiontasks.ErrRunActive) {
		t.Fatalf("second start: %v", err)
	}
	if _, err := e.b.Stop("01JD3Y4C8V9M2Q7W5R6T0XZBNA"); !errors.Is(err, decisiontasks.ErrNoRun) {
		t.Fatalf("stop of another run: %v", err)
	}
	stopping, err := e.b.Stop(first.ID)
	if err != nil || stopping.State != decisiontasks.RunStopping {
		t.Fatalf("%+v %v", stopping, err)
	}
	close(release)
	e.wait.Wait()
	r, _ := e.b.Latest()
	// The question in hand is finished and kept; no further one is asked.
	if got := r.Tasks[0]; r.State != decisiontasks.RunFinished || got.Stopped != decisiontasks.TaskStopped || got.Suggested != 1 || e.provider.Calls() != 1 {
		t.Fatalf("%+v calls=%d", r, e.provider.Calls())
	}
	if _, err := e.b.Start(e.taskEnv.ctx, alice, only(cat)); err != nil {
		t.Fatalf("start after a stop: %v", err)
	}
	e.wait.Wait()
}

// A run waits for the pass after a refresh, and does not ask again what that
// pass asked meanwhile.
func TestRunSharesTheLockWithTheRefreshPass(t *testing.T) {
	e := newRun(t, nil, replies(100, pickFirst)...)
	e.lock.Lock()
	e.start(only(cat))
	svc := decisiontasks.New(e.setup.Runner, e.ds, e.os)
	newest := e.all[0]
	if _, err := svc.SuggestCategory(e.taskEnv.ctx, decisiontasks.Facts{Object: ref(newest), Description: newest.Description}); err != nil {
		t.Fatal(err)
	}
	e.lock.Unlock()
	e.wait.Wait()
	r, _ := e.b.Latest()
	if got := r.Tasks[0]; got.Skipped[decisiontasks.SkipPending] != 1 || e.provider.Calls() != len(e.all) {
		t.Fatalf("%+v calls=%d", got, e.provider.Calls())
	}
}

func TestRunEndsWithTheServer(t *testing.T) {
	e := newRun(t, nil, replies(100, pickFirst)...)
	e.hook.before = func(int) { e.shutdown() }
	e.start(only(cat))
	e.wait.Wait()
	r, _ := e.b.Latest()
	if got := r.Tasks[0]; got.Stopped != decisiontasks.TaskInterrupted {
		t.Fatalf("%+v", got)
	}
	if _, err := e.b.Start(e.taskEnv.ctx, alice, only(cat)); !errors.Is(err, decisiontasks.ErrShuttingDown) {
		t.Fatalf("start while stopping: %v", err)
	}
}

func TestRunPausesForTheAssistant(t *testing.T) {
	e := newRun(t, nil, replies(100, pickFirst)...)
	e.setup.Paused = true
	if p := e.preview(only(cat)); p.Tasks[0].State != decisiontasks.TaskPaused || p.Tasks[0].WillAsk != 0 {
		t.Fatalf("preview %+v", p)
	}
	e.setup.Paused = false
	e.hook.before = func(n int) {
		if n == 2 {
			e.setupMu.Lock()
			e.setup.Paused = true
			e.setupMu.Unlock()
		}
	}
	r := e.finish(only(cat))
	if got := r.Tasks[0]; got.Stopped != decisiontasks.TaskPaused || got.Asked >= len(e.all) {
		t.Fatalf("run %+v", got)
	}
}
