package main

import (
	"bytes"
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"sync"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/automatch"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/decisions"
	"github.com/aurimasniekis/go-ledger/internal/domain/decisions/decisionstest"
	"github.com/aurimasniekis/go-ledger/internal/domain/decisiontasks"
	"github.com/aurimasniekis/go-ledger/internal/domain/matches"
	dmoney "github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/providers/typesafe"
)

// The matcher end to end (task X3, ADR-0075): the matching engine, the
// payment_matching decision task and the real TypeSafe adapter, against an
// HTTP test double. No network, key or model is involved.

const (
	tsKey      = "ts-SENTINELKEY0123456789abcdef0123456789abcdef"
	tsIBAN     = "LT601010012345678901"
	tsCounter  = "SENTINEL-COUNTERPARTY-NAME"
	tsBalance  = "98765.43"
	tsTx       = "01JD3Y4C8V9M2Q7W5R6T0XZBNT"
	tsOccMobil = "01JD3Y4C8V9M2Q7W5R6T0XZBO1"
	tsOccBroad = "01JD3Y4C8V9M2Q7W5R6T0XZBO2"
)

type tsReply struct {
	status int
	body   string
}

type tsFake struct {
	srv  *httptest.Server
	mu   sync.Mutex
	got  [][]byte
	next []tsReply
}

func newTSFake(t *testing.T, replies ...tsReply) *tsFake {
	t.Helper()
	d := &tsFake{next: replies}
	d.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		d.mu.Lock()
		d.got = append(d.got, b)
		rp := tsReply{500, "{}"}
		if len(d.next) > 0 {
			rp, d.next = d.next[0], d.next[1:]
		}
		d.mu.Unlock()
		w.WriteHeader(rp.status)
		_, _ = io.WriteString(w, rp.body)
	}))
	t.Cleanup(d.srv.Close)
	return d
}

func (d *tsFake) bodies() [][]byte {
	d.mu.Lock()
	defer d.mu.Unlock()
	return append([][]byte(nil), d.got...)
}

func tsFixture(t *testing.T, name string) string {
	t.Helper()
	b, err := os.ReadFile("../../internal/providers/typesafe/testdata/" + name)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

// tsCloser stands in for the suggestion store: the assist only closes the
// decision record.
type tsCloser struct {
	decisiontasks.Suggestions
	mu     sync.Mutex
	closed []string
}

func (c *tsCloser) Decide(_ context.Context, _ audit.Actor, id string, to decisions.SuggestionState, _ audit.Action) (decisions.Suggestion, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.closed = append(c.closed, id+":"+string(to))
	return decisions.Suggestion{}, nil
}

type tsStore struct {
	snap    automatch.Snapshot
	created []matches.New
}

func (s *tsStore) Snapshot(context.Context, calendar.YearMonth) (automatch.Snapshot, error) {
	return s.snap, nil
}
func (s *tsStore) Create(_ context.Context, _ audit.Actor, n matches.New) (matches.Change, error) {
	s.created = append(s.created, n)
	return matches.Change{}, nil
}
func (s *tsStore) ConfirmAuto(context.Context, string, int64, *string) (matches.Change, error) {
	return matches.Change{}, nil
}
func (s *tsStore) Reject(context.Context, audit.Actor, string, int64, *string) (matches.Change, error) {
	return matches.Change{}, nil
}

func tsEUR(s string) dmoney.Money { return dmoney.MustParse(s, "EUR") }

func tsDay(s string) calendar.Date {
	d, err := calendar.ParseDate(s)
	if err != nil {
		panic(err)
	}
	return d
}

// tsRunMatching runs the engine with the real TypeSafe adapter against the
// double and returns what it stored and what the double received.
func tsRunMatching(t *testing.T, enabled, consent bool, replies ...tsReply) (*tsStore, *tsFake, *tsCloser, *decisionstest.Suggestions) {
	t.Helper()
	d := newTSFake(t, replies...)
	c, err := typesafe.New(typesafe.Options{Key: typesafe.StaticKey(tsKey), BaseURL: d.srv.URL})
	if err != nil {
		t.Fatal(err)
	}
	consents, sugg := &decisionstest.Consents{}, &decisionstest.Suggestions{}
	if consent {
		consents.Grant("typesafe", decisions.TaskPaymentMatching)
	}
	cfg := decisions.Config{Tasks: map[decisions.TaskName]decisions.TaskConfig{decisions.TaskPaymentMatching: {Enabled: enabled,
		Route: decisions.Route{Provider: "typesafe", Model: typesafe.DefaultModel}, Timeout: 5 * time.Second, MonthlyRequests: 10}}}
	svc, err := decisions.New(cfg, []decisions.Provider{c}, decisions.Deps{Consents: consents, Usage: &decisionstest.Usage{}, Suggestions: sugg,
		Now: func() time.Time { return time.Date(2026, 11, 29, 10, 0, 0, 0, time.UTC) }})
	if err != nil {
		t.Fatal(err)
	}
	cl := &tsCloser{}
	assist := &decisiontasks.MatchAssist{Runner: func() decisiontasks.Runner { return svc }, Suggestions: cl}
	tx := automatch.Transaction{ID: banking.TransactionID(tsTx), Amount: tsEUR("-50.00"), Status: banking.StatusBooked, Date: tsDay("2026-10-03"),
		Text: "ACME TELECOM " + tsCounter, Description: "ACME TELECOM MONTHLY", Counterparty: tsCounter}
	st := &tsStore{snap: automatch.Snapshot{Transactions: []automatch.Transaction{tx}, Occurrences: []automatch.Occurrence{
		{ID: tsOccMobil, CommitmentID: "c1", Name: "Mobile plan", DueDate: tsDay("2026-10-03"), Amount: tsEUR("50.00")},
		{ID: tsOccBroad, CommitmentID: "c2", Name: "Broadband", DueDate: tsDay("2026-10-04"), Amount: tsEUR("50.00")}}}}
	e := automatch.New(st, automatch.Options{Assist: assist, Today: func(context.Context) (calendar.Date, error) { return tsDay("2026-10-28"), nil }})
	if _, err := e.Run(context.Background()); err != nil {
		t.Fatal(err)
	}
	return st, d, cl, sugg
}

func tsOriginOf(st *tsStore, occ string) matches.Origin {
	for _, n := range st.created {
		if n.OccurrenceID == occ {
			return n.Origin
		}
	}
	return ""
}

func tsAssertNoModel(t *testing.T, st *tsStore) {
	t.Helper()
	if len(st.created) != 2 {
		t.Fatalf("created %d matches", len(st.created))
	}
	for _, n := range st.created {
		if n.Origin != matches.OriginAutoRule || n.State != matches.StateSuggested {
			t.Errorf("unexpected %s %s for %s", n.Origin, n.State, n.OccurrenceID)
		}
	}
}

func TestTypeSafeSuggestionReachesMatchingAsReviewableSuggestion(t *testing.T) {
	st, d, cl, _ := tsRunMatching(t, true, true, tsReply{200, tsFixture(t, "systemone_choice_yes.json")})
	// The fixture answers c1, the first candidate (Mobile plan).
	if tsOriginOf(st, tsOccMobil) != matches.OriginModel || tsOriginOf(st, tsOccBroad) != matches.OriginAutoRule {
		t.Fatalf("created %+v", st.created)
	}
	for _, n := range st.created {
		if n.State != matches.StateSuggested {
			t.Errorf("%s is %s, never confirmed", n.OccurrenceID, n.State)
		}
		if n.Origin == matches.OriginModel && (n.Reason == nil || !bytes.Contains([]byte(*n.Reason), []byte("not proof of payment"))) {
			t.Errorf("reason %v", n.Reason)
		}
	}
	if len(d.bodies()) != 1 || len(cl.closed) != 1 {
		t.Errorf("requests %d, closed %v", len(d.bodies()), cl.closed)
	}
}

// TestTypeSafeRequestBodyHoldsOnlyAllowlist: what the engine knew about the
// transaction and the accounts never reaches the request body.
func TestTypeSafeRequestBodyHoldsOnlyAllowlist(t *testing.T) {
	_, d, _, _ := tsRunMatching(t, true, true, tsReply{200, tsFixture(t, "systemone_choice_yes.json")})
	bodies := d.bodies()
	if len(bodies) != 1 {
		t.Fatalf("requests %d", len(bodies))
	}
	for _, s := range []string{tsKey, tsIBAN, tsCounter, tsBalance, tsTx, tsOccMobil, tsOccBroad, "-50", "EUR", "2026-10", "c-"} {
		if bytes.Contains(bodies[0], []byte(s)) {
			t.Errorf("request carries %q", s)
		}
	}
	for _, s := range []string{"ACME TELECOM MONTHLY", "Mobile plan", "Broadband"} {
		if !bytes.Contains(bodies[0], []byte(s)) {
			t.Errorf("request lacks %q", s)
		}
	}
}

func TestTypeSafeFailuresGiveNoSuggestion(t *testing.T) {
	cases := map[string]tsReply{
		"malformed json":      {200, "{not json"},
		"empty answers":       {200, "{}"},
		"unknown choice":      {200, `{"model":"jev-1.14.0","answers":{"pick":{"type":"choice","choice":"c9","confidence":0.9,"probabilities":{"c9":1}},"any":{"type":"noul","noul":0.9}},"usage":{"input_tokens":1,"output_tokens":1}}`},
		"none apply":          {200, tsFixture(t, "systemone_choice_none.json")},
		"server error":        {500, "{}"},
		"overloaded":          {529, "{}"},
		"unauthorised":        {401, tsFixture(t, "error_401.json")},
		"validation rejected": {422, tsFixture(t, "error_422.json")},
	}
	for name, rp := range cases {
		t.Run(name, func(t *testing.T) {
			st, _, _, _ := tsRunMatching(t, true, true, rp, rp, rp)
			tsAssertNoModel(t, st)
		})
	}
}

func TestTypeSafeTimeoutGivesNoSuggestion(t *testing.T) {
	block := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-block:
		case <-r.Context().Done():
		}
	}))
	t.Cleanup(func() { close(block); srv.Close() })
	c, err := typesafe.New(typesafe.Options{Key: typesafe.StaticKey(tsKey), BaseURL: srv.URL})
	if err != nil {
		t.Fatal(err)
	}
	consents := &decisionstest.Consents{}
	consents.Grant("typesafe", decisions.TaskPaymentMatching)
	cfg := decisions.Config{Tasks: map[decisions.TaskName]decisions.TaskConfig{decisions.TaskPaymentMatching: {Enabled: true,
		Route: decisions.Route{Provider: "typesafe", Model: typesafe.DefaultModel}, Timeout: 50 * time.Millisecond, MonthlyRequests: 10}}}
	svc, err := decisions.New(cfg, []decisions.Provider{c}, decisions.Deps{Consents: consents, Usage: &decisionstest.Usage{}, Suggestions: &decisionstest.Suggestions{},
		Now: func() time.Time { return time.Now().UTC() }})
	if err != nil {
		t.Fatal(err)
	}
	a := &decisiontasks.MatchAssist{Runner: func() decisiontasks.Runner { return svc }}
	_, ok := a.Choose(context.Background(), automatch.Question{TransactionID: tsTx, Description: "X",
		Candidates: []automatch.QuestionCandidate{{OccurrenceID: "a", Name: "A"}, {OccurrenceID: "b", Name: "B"}}})
	if ok {
		t.Error("a timeout produced a suggestion")
	}
}

func TestTypeSafeOffByDefaultSendsNothing(t *testing.T) {
	for name, tc := range map[string]struct{ enabled, consent bool }{
		"task disabled": {false, true},
		"no consent":    {true, false},
	} {
		t.Run(name, func(t *testing.T) {
			st, d, _, _ := tsRunMatching(t, tc.enabled, tc.consent, tsReply{200, tsFixture(t, "systemone_choice_yes.json")})
			tsAssertNoModel(t, st)
			if len(d.bodies()) != 0 {
				t.Errorf("%d requests were sent", len(d.bodies()))
			}
		})
	}
}

func TestNoServiceIsNoSuggestion(t *testing.T) {
	a := &decisiontasks.MatchAssist{Runner: func() decisiontasks.Runner { return nil }}
	if _, ok := a.Choose(context.Background(), automatch.Question{TransactionID: tsTx}); ok {
		t.Error("suggestion without a service")
	}
}
