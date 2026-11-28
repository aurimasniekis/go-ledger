package openai_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/decisions"
	"github.com/aurimasniekis/go-ledger/internal/domain/decisions/decisionstest"
	"github.com/aurimasniekis/go-ledger/internal/providers/openai"
)

const testKey = "sk-test-0123456789abcdef"

func fixture(t *testing.T, name string) []byte {
	t.Helper()
	b, err := os.ReadFile("testdata/" + name)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

// stub is a fake OpenAI: it replays scripted answers and keeps what it got.
type stub struct {
	*httptest.Server
	mu      sync.Mutex
	replies []reply
	got     []got
}

type reply struct {
	status int
	body   []byte
	header map[string]string
	block  bool
}

type got struct {
	path, auth, contentType string
	body                    []byte
}

func newStub(t *testing.T, replies ...reply) *stub {
	t.Helper()
	s := &stub{replies: replies}
	s.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		s.mu.Lock()
		s.got = append(s.got, got{r.URL.Path, r.Header.Get("Authorization"), r.Header.Get("Content-Type"), b})
		var rp reply
		if len(s.replies) > 0 {
			rp, s.replies = s.replies[0], s.replies[1:]
		} else {
			rp = reply{status: 500}
		}
		s.mu.Unlock()
		if rp.block {
			<-r.Context().Done()
			return
		}
		for k, v := range rp.header {
			w.Header().Set(k, v)
		}
		if rp.status == 0 {
			rp.status = 200
		}
		w.WriteHeader(rp.status)
		_, _ = w.Write(rp.body)
	}))
	t.Cleanup(s.Close)
	return s
}

func (s *stub) requests() []got {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]got(nil), s.got...)
}

func client(t *testing.T, s *stub) *openai.Client {
	t.Helper()
	c, err := openai.New(openai.Options{Key: func() string { return testKey }, BaseURL: s.URL + "/v1"})
	if err != nil {
		t.Fatal(err)
	}
	return c
}

func catRequest() decisions.Request {
	task, _ := decisions.LookupTask(decisions.TaskCategorisation)
	return decisions.Request{
		Task: task.Name, Capability: task.Capability, Output: task.Output, Model: "gpt-test", Schema: decisions.Schema(task),
		Fields:  []decisions.FieldValue{{Field: decisions.FieldDescription, Value: "MAXIMA LT 123"}, {Field: decisions.FieldAmount, Value: "-12.30"}},
		Options: []decisions.Option{{Key: "c1", Name: "Rent"}, {Key: "c2", Name: "Groceries"}},
	}
}

func providerErr(t *testing.T, err error) *decisions.ProviderError {
	t.Helper()
	var pe *decisions.ProviderError
	if !errors.As(err, &pe) {
		t.Fatalf("not a ProviderError: %v", err)
	}
	return pe
}

func TestDescriptorMatchesKnownProvider(t *testing.T) {
	c := client(t, newStub(t))
	d := c.Descriptor()
	if d.Name != "openai" || !d.Supports(decisions.Decide) || !d.Supports(decisions.Generate) || d.Routing {
		t.Fatalf("%+v", d)
	}
}

// TestRequestShape: the Responses API request keeps nothing server-side,
// asks for a strict JSON schema, authenticates with the key only in the header
// and carries only the filtered request.
func TestRequestShape(t *testing.T) {
	s := newStub(t, reply{body: fixture(t, "completed_choice.json")})
	resp, err := client(t, s).Call(context.Background(), catRequest())
	if err != nil {
		t.Fatal(err)
	}
	if string(resp.Output) != `{"choice":"c2","confidence":0.8}` || resp.Model != "gpt-test-2026-01-01" || resp.ResponseID != "resp_test_001" {
		t.Fatalf("%+v", resp)
	}
	g := s.requests()
	if len(g) != 1 || g[0].path != "/v1/responses" || g[0].auth != "Bearer "+testKey || g[0].contentType != "application/json" {
		t.Fatalf("%+v", g)
	}
	if bytes.Contains(g[0].body, []byte(testKey)) {
		t.Fatal("the key is in the body")
	}
	var body struct {
		Model     string `json:"model"`
		Store     *bool  `json:"store"`
		Input     string `json:"input"`
		MaxTokens int    `json:"max_output_tokens"`
		Text      struct {
			Format struct {
				Type   string         `json:"type"`
				Strict bool           `json:"strict"`
				Name   string         `json:"name"`
				Schema map[string]any `json:"schema"`
			} `json:"format"`
		} `json:"text"`
		Extra map[string]any `json:"-"`
	}
	if err := json.Unmarshal(g[0].body, &body); err != nil {
		t.Fatal(err)
	}
	if body.Model != "gpt-test" || body.Store == nil || *body.Store || body.Text.Format.Type != "json_schema" || !body.Text.Format.Strict ||
		body.Text.Format.Name != "ledger_categorisation" || body.MaxTokens <= 0 {
		t.Fatalf("%s", g[0].body)
	}
	if !strings.Contains(body.Input, "MAXIMA LT 123") || !strings.Contains(body.Input, "Groceries") || strings.Contains(body.Input, "iban") {
		t.Fatalf("input %s", body.Input)
	}
	var all map[string]any
	_ = json.Unmarshal(g[0].body, &all)
	for k := range all {
		switch k {
		case "model", "instructions", "input", "store", "max_output_tokens", "text":
		default:
			t.Errorf("unexpected request member %q", k)
		}
	}
	if body.Text.Format.Schema["additionalProperties"] != false {
		t.Errorf("schema is not closed: %v", body.Text.Format.Schema)
	}
}

func TestStrictSchemaDropsUnverifiedKeywords(t *testing.T) {
	task, _ := decisions.LookupTask(decisions.TaskLabelSuggestion)
	req := catRequest()
	req.Task, req.Output, req.MaxChoices, req.Schema = task.Name, task.Output, task.MaxChoices, decisions.Schema(task)
	if !bytes.Contains(req.Schema, []byte("uniqueItems")) {
		t.Fatal("test premise: the task schema has uniqueItems")
	}
	s := newStub(t, reply{body: fixture(t, "completed_choice.json")})
	if _, err := client(t, s).Call(context.Background(), req); err != nil {
		t.Fatal(err)
	}
	b := s.requests()[0].body
	for _, k := range []string{"uniqueItems", "minLength", "maxLength", "minimum", "maximum", "minItems", "maxItems", "pattern"} {
		if bytes.Contains(b, []byte(k)) {
			t.Errorf("%s sent to OpenAI", k)
		}
	}
	if !bytes.Contains(b, []byte(`"enum":["c1","c2"]`)) || !bytes.Contains(b, []byte(`"additionalProperties":false`)) {
		t.Errorf("candidate keys not an enum or schema not closed: %s", b)
	}
}

func TestGenerateAnswer(t *testing.T) {
	task, _ := decisions.LookupTask(decisions.TaskAlerts)
	req := decisions.Request{Task: task.Name, Capability: task.Capability, Output: task.Output, Model: "gpt-test", Schema: decisions.Schema(task), MaxText: task.MaxText,
		Fields: []decisions.FieldValue{{Field: decisions.FieldDescription, Value: "rent changed"}}}
	s := newStub(t, reply{body: fixture(t, "completed_text.json")})
	resp, err := client(t, s).Call(context.Background(), req)
	if err != nil || string(resp.Output) != `{"text":"Rent looks higher than usual."}` {
		t.Fatalf("%+v %v", resp, err)
	}
}

// TestErrorKinds maps every failure to the layer's kinds.
func TestErrorKinds(t *testing.T) {
	cases := []struct {
		name string
		r    reply
		kind decisions.ErrorKind
	}{
		{"429 rate limit", reply{status: 429, body: fixture(t, "error_rate_limit.json")}, decisions.KindRetryable},
		{"429 quota is not retried", reply{status: 429, body: fixture(t, "error_quota.json")}, decisions.KindRejected},
		{"429 credits exhausted", reply{status: 429, body: []byte(`{"error":{"type":"insufficient_quota","code":"credit_balance_exhausted"}}`)}, decisions.KindRejected},
		{"429 spend limit", reply{status: 429, body: []byte(`{"error":{"type":"rate_limit_error","code":"project_spend_limit_exceeded"}}`)}, decisions.KindRejected},
		{"429 slow down", reply{status: 429, body: []byte(`{"error":{"type":"rate_limit_error","code":"slow_down"}}`)}, decisions.KindRetryable},
		{"429 without a body", reply{status: 429}, decisions.KindRetryable},
		{"503 overloaded", reply{status: 503, body: []byte(`{"error":{"type":"service_unavailable_error","code":"server_is_overloaded"}}`)}, decisions.KindRetryable},
		{"408 is not documented, not retried", reply{status: 408}, decisions.KindUnavailable},
		{"502 is not documented, not retried", reply{status: 502}, decisions.KindUnavailable},
		{"529 is not documented, not retried", reply{status: 529}, decisions.KindUnavailable},
		{"500", reply{status: 500}, decisions.KindUnavailable},
		{"504", reply{status: 504}, decisions.KindUnavailable},
		{"401", reply{status: 401, body: fixture(t, "error_auth.json")}, decisions.KindRejected},
		{"403", reply{status: 403}, decisions.KindRejected},
		{"404 unknown model", reply{status: 404}, decisions.KindRejected},
		{"400", reply{status: 400}, decisions.KindRejected},
		{"refusal", reply{body: fixture(t, "refusal.json")}, decisions.KindRejected},
		{"content filter", reply{body: fixture(t, "incomplete_content_filter.json")}, decisions.KindRejected},
		{"incomplete", reply{body: fixture(t, "incomplete_max_tokens.json")}, decisions.KindUnavailable},
		{"failed inside a 200", reply{body: fixture(t, "failed.json")}, decisions.KindUnavailable},
		{"not JSON", reply{body: []byte("<html>")}, decisions.KindUnavailable},
		{"no output", reply{body: []byte(`{"status":"completed","output":[]}`)}, decisions.KindUnavailable},
		{"two outputs", reply{body: []byte(`{"status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"{}"},{"type":"output_text","text":"{}"}]}]}`)}, decisions.KindUnavailable},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := client(t, newStub(t, tc.r)).Call(context.Background(), catRequest())
			pe := providerErr(t, err)
			if pe.Kind != tc.kind {
				t.Fatalf("kind %s (%v), want %s", pe.Kind, err, tc.kind)
			}
			for _, leak := range []string{testKey, "sk-test-redacted", "MAXIMA", "exceeded your", "Rate limit", "Incorrect API key"} {
				if strings.Contains(strings.ToLower(err.Error()), strings.ToLower(leak)) {
					t.Errorf("error leaks %q: %v", leak, err)
				}
			}
		})
	}
}

func TestRetryAfter(t *testing.T) {
	now := time.Date(2026, 11, 28, 12, 0, 0, 0, time.UTC)
	for _, tc := range []struct {
		h    string
		want time.Duration
	}{{"7", 7 * time.Second}, {"", 0}, {"junk", 0}, {"-3", 0}, {now.Add(90 * time.Second).Format(http.TimeFormat), 90 * time.Second}, {"999999999", 24 * time.Hour}} {
		s := newStub(t, reply{status: 429, header: map[string]string{"Retry-After": tc.h}})
		c, _ := openai.New(openai.Options{Key: func() string { return testKey }, BaseURL: s.URL, Now: func() time.Time { return now }})
		_, err := c.Call(context.Background(), catRequest())
		if pe := providerErr(t, err); pe.RetryAfter != tc.want {
			t.Errorf("%q: %s, want %s", tc.h, pe.RetryAfter, tc.want)
		}
	}
}

func TestNetworkAndTimeoutDoNotLeakURLOrKey(t *testing.T) {
	s := newStub(t, reply{block: true})
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	_, err := client(t, s).Call(ctx, catRequest())
	pe := providerErr(t, err)
	if pe.Kind != decisions.KindUnavailable || ctx.Err() == nil {
		t.Fatalf("%v %v", pe, ctx.Err())
	}
	if strings.Contains(err.Error(), s.URL) || strings.Contains(err.Error(), testKey) {
		t.Fatalf("leak: %v", err)
	}
	s.Close()
	_, err = client(t, s).Call(context.Background(), catRequest())
	if pe := providerErr(t, err); pe.Kind != decisions.KindUnavailable || strings.Contains(err.Error(), "127.0.0.1") {
		t.Fatalf("%v", err)
	}
}

func TestMissingKeyIsRejectedWithoutSending(t *testing.T) {
	s := newStub(t)
	c, _ := openai.New(openai.Options{Key: func() string { return "" }, BaseURL: s.URL})
	_, err := c.Call(context.Background(), catRequest())
	if pe := providerErr(t, err); pe.Kind != decisions.KindRejected || len(s.requests()) != 0 {
		t.Fatalf("%v %d", err, len(s.requests()))
	}
}

func TestKeyIsLookedUpPerCall(t *testing.T) {
	s := newStub(t, reply{body: fixture(t, "completed_choice.json")}, reply{body: fixture(t, "completed_choice.json")})
	key := "sk-test-one"
	c, _ := openai.New(openai.Options{Key: func() string { return key }, BaseURL: s.URL})
	_, _ = c.Call(context.Background(), catRequest())
	key = "sk-test-two"
	_, _ = c.Call(context.Background(), catRequest())
	g := s.requests()
	if g[0].auth != "Bearer sk-test-one" || g[1].auth != "Bearer sk-test-two" {
		t.Fatalf("%v", g)
	}
}

func TestNewRefusesUnsafeBaseURL(t *testing.T) {
	key := func() string { return testKey }
	for _, u := range []string{"http://api.example.com/v1", "ftp://x", "https://user:pw@x.example/v1", "https://x.example/v1?k=v", "nope", "https://x.example/#f"} {
		if _, err := openai.New(openai.Options{Key: key, BaseURL: u}); err == nil {
			t.Errorf("%q accepted", u)
		}
	}
	for _, u := range []string{"", "https://proxy.example.com/v1", "http://127.0.0.1:9/v1", "http://localhost:9"} {
		if _, err := openai.New(openai.Options{Key: key, BaseURL: u}); err != nil {
			t.Errorf("%q: %v", u, err)
		}
	}
	if _, err := openai.New(openai.Options{}); err == nil {
		t.Error("no key source accepted")
	}
}

// --- through the decision layer (L1) ---

type layer struct {
	svc      *decisions.Service
	usage    *decisionstest.Usage
	store    *decisionstest.Suggestions
	sleepFor []time.Duration
}

func newLayer(t *testing.T, c *openai.Client, retries int, timeout time.Duration) *layer {
	t.Helper()
	l := &layer{usage: &decisionstest.Usage{}, store: &decisionstest.Suggestions{}}
	consents := &decisionstest.Consents{}
	consents.Grant("openai", decisions.TaskCategorisation)
	consents.Grant("openai", decisions.TaskAlerts)
	cfg := decisions.Config{Tasks: map[decisions.TaskName]decisions.TaskConfig{
		decisions.TaskCategorisation: {Enabled: true, Route: decisions.Route{Provider: "openai", Model: "gpt-test"}, Timeout: timeout, MonthlyRequests: 100, Retries: retries},
		decisions.TaskAlerts:         {Enabled: true, Route: decisions.Route{Provider: "openai", Model: "gpt-test"}, Timeout: timeout, MonthlyRequests: 100, Retries: retries},
	}}
	svc, err := decisions.New(cfg, []decisions.Provider{c}, decisions.Deps{Consents: consents, Usage: l.usage, Suggestions: l.store,
		Now: func() time.Time { return time.Date(2026, 11, 28, 0, 0, 0, 0, time.UTC) },
		Sleep: func(ctx context.Context, d time.Duration) error {
			l.sleepFor = append(l.sleepFor, d)
			return ctx.Err()
		}})
	if err != nil {
		t.Fatal(err)
	}
	l.svc = svc
	return l
}

func input() decisions.Input {
	return decisions.Input{
		Object: decisions.ObjectRef{Type: "transaction", ID: "txn_1"},
		Values: map[decisions.Field]string{
			decisions.FieldDescription: "MAXIMA LT 123", decisions.FieldAmount: "-12.30",
			decisions.FieldIBAN: "LT601010012345678901", decisions.FieldCounterpartyName: "Jonas Jonaitis", decisions.FieldBalance: "1234.56",
		},
		Candidates: []decisions.Candidate{{ID: "cat_rent", Name: "Rent"}, {ID: "cat_food", Name: "Groceries"}},
	}
}

func TestLayerSuggestionRecordsReturnedModelAndKeepsExcludedFieldsOut(t *testing.T) {
	s := newStub(t, reply{body: fixture(t, "completed_choice.json")})
	l := newLayer(t, client(t, s), 0, 5*time.Second)
	res, err := l.svc.Run(context.Background(), decisions.TaskCategorisation, input())
	if err != nil || res.Suggestion == nil {
		t.Fatalf("%+v %v", res, err)
	}
	sg := res.Suggestion
	if sg.Model != "gpt-test-2026-01-01" || sg.ResponseID != "resp_test_001" || sg.Provider != "openai" || sg.Decision.Choice == nil || *sg.Decision.Choice != "cat_food" {
		t.Fatalf("%+v", sg)
	}
	b := s.requests()[0].body
	for _, leak := range []string{"LT601010012345678901", "Jonas", "1234.56", "cat_food", "cat_rent", "txn_1", testKey} {
		if bytes.Contains(b, []byte(leak)) {
			t.Errorf("request carried %q", leak)
		}
	}
	if !bytes.Contains(b, []byte("MAXIMA")) || !bytes.Contains(b, []byte("Groceries")) {
		t.Errorf("permitted fields missing: %s", b)
	}
}

func TestLayerRetriesRateLimitThenSucceeds(t *testing.T) {
	s := newStub(t, reply{status: 429, header: map[string]string{"Retry-After": "2"}, body: fixture(t, "error_rate_limit.json")}, reply{body: fixture(t, "completed_choice.json")})
	l := newLayer(t, client(t, s), 2, 30*time.Second)
	res, err := l.svc.Run(context.Background(), decisions.TaskCategorisation, input())
	if err != nil || res.Suggestion == nil || res.Attempts != 2 {
		t.Fatalf("%+v %v", res, err)
	}
	if len(l.sleepFor) != 1 || l.sleepFor[0] != 2*time.Second {
		t.Fatalf("slept %v", l.sleepFor)
	}
}

func TestLayerFailuresYieldNoSuggestion(t *testing.T) {
	for _, tc := range []struct {
		name   string
		r      reply
		reason decisions.Reason
	}{
		{"rate limited out of retries", reply{status: 429}, decisions.ReasonRateLimited},
		{"outage", reply{status: 500}, decisions.ReasonUnavailable},
		{"rejected", reply{status: 401}, decisions.ReasonRejected},
		{"refusal", reply{body: fixture(t, "refusal.json")}, decisions.ReasonRejected},
		{"answer outside the candidates", reply{body: []byte(`{"status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"{\"choice\":\"c9\",\"confidence\":0.5}"}]}]}`)}, decisions.ReasonInvalidOutput},
	} {
		t.Run(tc.name, func(t *testing.T) {
			l := newLayer(t, client(t, newStub(t, tc.r)), 0, 5*time.Second)
			res, err := l.svc.Run(context.Background(), decisions.TaskCategorisation, input())
			if err != nil || res.Suggestion != nil || res.Reason != tc.reason || l.store.Len() != 0 {
				t.Fatalf("%+v %v", res, err)
			}
		})
	}
}

func TestLayerTimeoutYieldsNoSuggestion(t *testing.T) {
	l := newLayer(t, client(t, newStub(t, reply{block: true})), 2, 100*time.Millisecond)
	res, err := l.svc.Run(context.Background(), decisions.TaskCategorisation, input())
	if err != nil || res.Suggestion != nil || res.Reason != decisions.ReasonTimeout {
		t.Fatalf("%+v %v", res, err)
	}
}

func TestNoCandidatesSendsNothing(t *testing.T) {
	s := newStub(t, reply{status: 200})
	req := catRequest()
	req.Options = nil
	_, err := client(t, s).Call(context.Background(), req)
	pe := providerErr(t, err)
	if pe.Kind != decisions.KindRejected || pe.Message != "no_candidates" {
		t.Fatalf("got %s %q, want rejected no_candidates", pe.Kind, pe.Message)
	}
	if n := len(s.requests()); n != 0 {
		t.Fatalf("%d requests sent, want 0", n)
	}
}

func TestDefaultClientDoesNotFollowRedirects(t *testing.T) {
	target := newStub(t, reply{status: 200})
	s := newStub(t, reply{status: 307, header: map[string]string{"Location": target.URL + "/v1/responses"}})
	_, err := client(t, s).Call(context.Background(), catRequest())
	pe := providerErr(t, err)
	if pe.Kind == "" {
		t.Fatal("no error kind")
	}
	if n := len(target.requests()); n != 0 {
		t.Fatalf("redirect target got %d requests, want 0", n)
	}
	if n := len(s.requests()); n != 1 {
		t.Fatalf("origin got %d requests, want 1", n)
	}
}
