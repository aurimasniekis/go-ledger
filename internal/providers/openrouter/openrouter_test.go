package openrouter_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/decisions"
	"github.com/aurimasniekis/go-ledger/internal/domain/decisions/decisionstest"
	"github.com/aurimasniekis/go-ledger/internal/providers/openrouter"
)

// Sentinels: a key that must appear only in the Authorization header, and
// text a provider echoes in an error that must never be surfaced.
const (
	testKey  = "sk-or-v1-SENTINELKEY0123456789abcdef0123456789abcdef0123456789abcdef"
	echoText = "SENTINEL-ECHO"
)

type captured struct {
	Method string
	Path   string
	Header http.Header
	Body   []byte
}

// fake is an OpenRouter test double: it answers from the script and records
// every request.
type fake struct {
	srv  *httptest.Server
	mu   sync.Mutex
	got  []captured
	next []reply
}

type reply struct {
	status  int
	body    string
	headers map[string]string
}

func fixture(t *testing.T, name string) string {
	t.Helper()
	b, err := os.ReadFile("testdata/" + name)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func newFake(t *testing.T, replies ...reply) *fake {
	t.Helper()
	f := &fake{next: replies}
	f.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		f.mu.Lock()
		f.got = append(f.got, captured{r.Method, r.URL.Path, r.Header.Clone(), b})
		var rp reply
		if len(f.next) > 0 {
			rp, f.next = f.next[0], f.next[1:]
		} else {
			rp = reply{status: 500, body: "{}"}
		}
		f.mu.Unlock()
		for k, v := range rp.headers {
			w.Header().Set(k, v)
		}
		w.WriteHeader(rp.status)
		_, _ = io.WriteString(w, rp.body)
	}))
	t.Cleanup(f.srv.Close)
	return f
}

func (f *fake) requests() []captured {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]captured(nil), f.got...)
}

func client(t *testing.T, f *fake, log *slog.Logger) *openrouter.Client {
	t.Helper()
	c, err := openrouter.New(openrouter.Options{Key: openrouter.StaticKey(testKey), BaseURL: f.srv.URL + "/api/v1", Logger: log})
	if err != nil {
		t.Fatal(err)
	}
	return c
}

func choiceRequest() decisions.Request {
	task, _ := decisions.LookupTask(decisions.TaskCategorisation)
	return decisions.Request{
		Task: task.Name, Capability: task.Capability, Output: task.Output, Model: "openai/gpt-4o-mini",
		Fields: []decisions.FieldValue{
			{Field: decisions.FieldDescription, Value: "CARD PAYMENT MAXIMA VILNIUS"},
			{Field: decisions.FieldAmount, Value: "-23.40"},
			{Field: decisions.FieldCurrency, Value: "EUR"},
		},
		Options:   []decisions.Option{{Key: "c1", Name: "Groceries"}, {Key: "c2", Name: "Rent"}},
		Schema:    decisions.Schema(task),
		Upstreams: []string{"google-vertex", "azure"},
	}
}

func textRequest() decisions.Request {
	task, _ := decisions.LookupTask(decisions.TaskAlerts)
	return decisions.Request{
		Task: task.Name, Capability: task.Capability, Output: task.Output, Model: "openai/gpt-4o-mini",
		Fields:    []decisions.FieldValue{{Field: decisions.FieldDescription, Value: "RENT"}},
		MaxText:   task.MaxText,
		Schema:    decisions.Schema(task),
		Upstreams: []string{"azure"},
	}
}

func asProviderError(t *testing.T, err error) *decisions.ProviderError {
	t.Helper()
	var pe *decisions.ProviderError
	if !errors.As(err, &pe) {
		t.Fatalf("not a ProviderError: %v", err)
	}
	return pe
}

// TestRequestShape pins what goes on the wire: endpoint, headers, the routing
// policy of decision D13 and nothing beyond the request's allowed content.
func TestRequestShape(t *testing.T) {
	f := newFake(t, reply{status: 200, body: fixture(t, "completion_choice.json")})
	resp, err := client(t, f, nil).Call(context.Background(), choiceRequest())
	if err != nil {
		t.Fatal(err)
	}
	if string(resp.Output) != `{"choice":"c1","confidence":0.9}` || resp.Model != "openai/gpt-4o-mini-2026" || resp.ResponseID != "gen-1732800000-abcdef" {
		t.Errorf("response = %s %q %q", resp.Output, resp.Model, resp.ResponseID)
	}
	reqs := f.requests()
	if len(reqs) != 1 {
		t.Fatalf("%d requests", len(reqs))
	}
	r := reqs[0]
	if r.Method != "POST" || r.Path != "/api/v1/chat/completions" {
		t.Errorf("%s %s", r.Method, r.Path)
	}
	if r.Header.Get("Authorization") != "Bearer "+testKey || r.Header.Get("Content-Type") != "application/json" {
		t.Errorf("headers = %v", r.Header)
	}
	for _, h := range []string{"Http-Referer", "X-Title", "X-Openrouter-Title", "X-Openrouter-Metadata", "X-Openrouter-Experimental-Metadata"} {
		if r.Header.Get(h) != "" {
			t.Errorf("header %s is sent", h)
		}
	}
	if bytes.Contains(r.Body, []byte(testKey)) {
		t.Error("the key is in the body")
	}
	var body map[string]json.RawMessage
	if err := json.Unmarshal(r.Body, &body); err != nil {
		t.Fatal(err)
	}
	allowed := map[string]bool{"model": true, "messages": true, "response_format": true, "provider": true, "temperature": true, "max_completion_tokens": true, "stream": true}
	for k := range body {
		if !allowed[k] {
			t.Errorf("unexpected request member %q", k)
		}
	}
	var prov map[string]any
	_ = json.Unmarshal(body["provider"], &prov)
	want := map[string]any{"only": []any{"google-vertex", "azure"}, "allow_fallbacks": false, "data_collection": "deny", "zdr": true, "require_parameters": true}
	if len(prov) != len(want) {
		t.Errorf("provider = %v", prov)
	}
	wb, _ := json.Marshal(want)
	pb, _ := json.Marshal(prov)
	if string(wb) != string(pb) {
		t.Errorf("provider = %s, want %s", pb, wb)
	}
	var rf struct {
		Type       string `json:"type"`
		JSONSchema struct {
			Name   string          `json:"name"`
			Strict bool            `json:"strict"`
			Schema json.RawMessage `json:"schema"`
		} `json:"json_schema"`
	}
	_ = json.Unmarshal(body["response_format"], &rf)
	if rf.Type != "json_schema" || !rf.JSONSchema.Strict || rf.JSONSchema.Name != "categorisation" || string(rf.JSONSchema.Schema) != string(choiceRequest().Schema) {
		t.Errorf("response_format = %s", body["response_format"])
	}
	if string(body["stream"]) != "false" || string(body["temperature"]) != "0" {
		t.Errorf("stream/temperature = %s %s", body["stream"], body["temperature"])
	}
	var msgs []struct{ Role, Content string }
	_ = json.Unmarshal(body["messages"], &msgs)
	if len(msgs) != 2 || msgs[0].Role != "system" || msgs[1].Role != "user" {
		t.Fatalf("messages = %s", body["messages"])
	}
	for _, s := range []string{"CARD PAYMENT MAXIMA VILNIUS", "-23.40", "EUR", "Groceries", "c2"} {
		if !strings.Contains(msgs[1].Content, s) {
			t.Errorf("user message lacks %q", s)
		}
	}
	for _, s := range []string{"iban", "balance", "counterparty", "account"} {
		if strings.Contains(strings.ToLower(string(r.Body)), s) {
			t.Errorf("request mentions %q: %s", s, r.Body)
		}
	}
}

func TestGenerateRequest(t *testing.T) {
	f := newFake(t, reply{status: 200, body: fixture(t, "completion_text.json")})
	resp, err := client(t, f, nil).Call(context.Background(), textRequest())
	if err != nil || string(resp.Output) != `{"text":"Rent changed"}` {
		t.Fatalf("%s %v", resp.Output, err)
	}
	if !strings.Contains(string(f.requests()[0].Body), `limit\":280`) {
		t.Errorf("body = %s", f.requests()[0].Body)
	}
}

// TestRefusesWithoutPolicyInputs: no upstream named, no model, an unsupported
// capability or no key means no request leaves the process.
func TestRefusesWithoutPolicyInputs(t *testing.T) {
	f := newFake(t)
	c := client(t, f, nil)
	noUp := choiceRequest()
	noUp.Upstreams = nil
	noModel := choiceRequest()
	noModel.Model = ""
	badCap := choiceRequest()
	badCap.Capability = "other"
	for name, r := range map[string]decisions.Request{"upstreams": noUp, "model": noModel, "capability": badCap} {
		_, err := c.Call(context.Background(), r)
		if pe := asProviderError(t, err); pe.Kind != decisions.KindRejected {
			t.Errorf("%s: kind = %s", name, pe.Kind)
		}
	}
	noKey, err := openrouter.New(openrouter.Options{Key: func(context.Context) (string, error) { return "", errors.New("vault path SENTINEL-PATH") }, BaseURL: f.srv.URL})
	if err != nil {
		t.Fatal(err)
	}
	_, err = noKey.Call(context.Background(), choiceRequest())
	if pe := asProviderError(t, err); pe.Kind != decisions.KindRejected || strings.Contains(err.Error(), "SENTINEL") {
		t.Errorf("no key: %v", err)
	}
	if n := len(f.requests()); n != 0 {
		t.Errorf("%d requests were sent", n)
	}
}

func TestNewValidates(t *testing.T) {
	for name, o := range map[string]openrouter.Options{
		"no key":      {},
		"relative":    {Key: openrouter.StaticKey("k"), BaseURL: "/api"},
		"ftp":         {Key: openrouter.StaticKey("k"), BaseURL: "ftp://x"},
		"credentials": {Key: openrouter.StaticKey("k"), BaseURL: "https://u:p@x"},
		"query":       {Key: openrouter.StaticKey("k"), BaseURL: "https://x/?a=b"},
	} {
		if _, err := openrouter.New(o); err == nil {
			t.Errorf("%s: no error", name)
		}
	}
	c, err := openrouter.New(openrouter.Options{Key: openrouter.StaticKey("k")})
	if err != nil {
		t.Fatal(err)
	}
	d := c.Descriptor()
	if d.Name != "openrouter" || !d.Routing || !d.Supports(decisions.Decide) || !d.Supports(decisions.Generate) {
		t.Errorf("descriptor = %+v", d)
	}
}

// TestErrorMapping maps documented statuses and bodies onto the layer's error
// kinds, and checks that nothing a provider echoes is surfaced.
func TestErrorMapping(t *testing.T) {
	cases := []struct {
		name  string
		reply reply
		kind  decisions.ErrorKind
		after time.Duration
	}{
		{"429 with retry-after", reply{429, fixture(t, "error_429.json"), map[string]string{"Retry-After": "7"}}, decisions.KindRetryable, 7 * time.Second},
		{"429 without header", reply{429, fixture(t, "error_429.json"), nil}, decisions.KindRetryable, 0},
		{"429 huge retry-after is capped", reply{429, "{}", map[string]string{"Retry-After": "999999"}}, decisions.KindRetryable, 5 * time.Minute},
		{"503 routing", reply{503, fixture(t, "error_503_routing.json"), map[string]string{"Retry-After": "60"}}, decisions.KindRetryable, time.Minute},
		{"502", reply{502, "{}", nil}, decisions.KindRetryable, 0},
		{"408", reply{408, "{}", nil}, decisions.KindRetryable, 0},
		{"529", reply{529, "{}", nil}, decisions.KindRetryable, 0},
		{"402 in-flight budget", reply{402, fixture(t, "error_402_in_flight.json"), map[string]string{"Retry-After": "3"}}, decisions.KindRetryable, 3 * time.Second},
		{"402 in-flight without header", reply{402, fixture(t, "error_402_in_flight.json"), nil}, decisions.KindRejected, 0},
		{"402 credits", reply{402, fixture(t, "error_402_credits.json"), map[string]string{"Retry-After": "3"}}, decisions.KindRejected, 0},
		{"401", reply{401, fixture(t, "error_401.json"), nil}, decisions.KindRejected, 0},
		{"403 guardrail", reply{403, fixture(t, "error_403_guardrail.json"), nil}, decisions.KindRejected, 0},
		{"400", reply{400, "{}", nil}, decisions.KindRejected, 0},
		{"404 bad upstream slug", reply{404, "{}", nil}, decisions.KindRejected, 0},
		{"422", reply{422, "{}", nil}, decisions.KindRejected, 0},
		{"500 is not retried", reply{500, fixture(t, "error_500.json"), nil}, decisions.KindUnavailable, 0},
		{"504", reply{504, "{}", nil}, decisions.KindUnavailable, 0},
		{"524", reply{524, "{}", nil}, decisions.KindUnavailable, 0},
		{"undocumented 418", reply{418, "{}", nil}, decisions.KindUnavailable, 0},
		{"non-JSON 200", reply{200, "<html>", nil}, decisions.KindUnavailable, 0},
		{"200 with error and no choices", reply{200, fixture(t, "error_200_no_choices.json"), nil}, decisions.KindUnavailable, 0},
		{"200 with choice error", reply{200, fixture(t, "error_200_choice_error.json"), nil}, decisions.KindUnavailable, 0},
		{"200 length", reply{200, fixture(t, "completion_length_empty.json"), nil}, decisions.KindUnavailable, 0},
		{"200 refusal", reply{200, fixture(t, "completion_refusal.json"), nil}, decisions.KindRejected, 0},
		{"200 empty choices", reply{200, `{"choices":[]}`, nil}, decisions.KindUnavailable, 0},
		{"200 null content", reply{200, `{"choices":[{"finish_reason":"stop","message":{"content":null}}]}`, nil}, decisions.KindUnavailable, 0},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			f := newFake(t, tc.reply)
			_, err := client(t, f, nil).Call(context.Background(), choiceRequest())
			pe := asProviderError(t, err)
			if pe.Kind != tc.kind || pe.RetryAfter != tc.after {
				t.Errorf("kind %s after %s, want %s after %s (%v)", pe.Kind, pe.RetryAfter, tc.kind, tc.after, err)
			}
			for _, s := range []string{echoText, testKey, "Invalid API key", "Insufficient"} {
				if strings.Contains(err.Error(), s) {
					t.Errorf("error leaks %q: %v", s, err)
				}
			}
		})
	}
}

func TestRetryAfterDate(t *testing.T) {
	now := time.Date(2026, 11, 28, 12, 0, 0, 0, time.UTC)
	f := newFake(t, reply{429, "{}", map[string]string{"Retry-After": now.Add(90 * time.Second).Format(http.TimeFormat)}})
	c, err := openrouter.New(openrouter.Options{Key: openrouter.StaticKey("k"), BaseURL: f.srv.URL, Now: func() time.Time { return now }})
	if err != nil {
		t.Fatal(err)
	}
	_, err = c.Call(context.Background(), choiceRequest())
	if pe := asProviderError(t, err); pe.RetryAfter != 90*time.Second {
		t.Errorf("retry after = %s", pe.RetryAfter)
	}
}

func TestTimeoutAndNetwork(t *testing.T) {
	block := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { <-block }))
	t.Cleanup(func() { close(block); srv.Close() })
	c, err := openrouter.New(openrouter.Options{Key: openrouter.StaticKey(testKey), BaseURL: srv.URL})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	_, err = c.Call(ctx, choiceRequest())
	if pe := asProviderError(t, err); pe.Kind != decisions.KindUnavailable || strings.Contains(err.Error(), srv.URL) {
		t.Errorf("timeout: %v", err)
	}
	dead := httptest.NewServer(http.NotFoundHandler())
	url := dead.URL
	dead.Close()
	c, _ = openrouter.New(openrouter.Options{Key: openrouter.StaticKey(testKey), BaseURL: url})
	_, err = c.Call(context.Background(), choiceRequest())
	if pe := asProviderError(t, err); pe.Kind != decisions.KindUnavailable || strings.Contains(err.Error(), url) {
		t.Errorf("network: %v", err)
	}
}

// TestRedirectNotFollowed: the key must not be forwarded to another host.
func TestRedirectNotFollowed(t *testing.T) {
	var hit bool
	other := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { hit = true }))
	t.Cleanup(other.Close)
	f := newFake(t, reply{307, "", map[string]string{"Location": other.URL}})
	_, err := client(t, f, nil).Call(context.Background(), choiceRequest())
	if hit {
		t.Error("the redirect was followed")
	}
	if pe := asProviderError(t, err); pe.Kind != decisions.KindUnavailable {
		t.Errorf("kind = %s", pe.Kind)
	}
}

func TestOversizedBody(t *testing.T) {
	f := newFake(t, reply{200, strings.Repeat("x", 2<<20), nil})
	_, err := client(t, f, nil).Call(context.Background(), choiceRequest())
	if pe := asProviderError(t, err); pe.Kind != decisions.KindUnavailable {
		t.Errorf("kind = %s", pe.Kind)
	}
}

// TestNothingSensitiveLogged: the log holds a status and a kind, never the
// key, the request content or the provider's body.
func TestNothingSensitiveLogged(t *testing.T) {
	var buf bytes.Buffer
	log := slog.New(slog.NewTextHandler(&buf, &slog.HandlerOptions{Level: slog.LevelDebug}))
	f := newFake(t, reply{200, fixture(t, "completion_choice.json"), nil}, reply{401, fixture(t, "error_401.json"), nil})
	c := client(t, f, log)
	_, _ = c.Call(context.Background(), choiceRequest())
	_, _ = c.Call(context.Background(), choiceRequest())
	out := buf.String()
	if !strings.Contains(out, "status=200") || !strings.Contains(out, "status=401") {
		t.Errorf("log = %s", out)
	}
	for _, s := range []string{testKey, "sk-or-", "MAXIMA", "Groceries", "-23.40", echoText, "gen-1732800000", "Bearer"} {
		if strings.Contains(out, s) {
			t.Errorf("log holds %q: %s", s, out)
		}
	}
}

// TestKeyLookedUpPerCall: the key function is the only source, so a rotated
// secret takes effect without a restart and nothing is cached.
func TestKeyLookedUpPerCall(t *testing.T) {
	f := newFake(t, reply{200, fixture(t, "completion_choice.json"), nil}, reply{200, fixture(t, "completion_choice.json"), nil})
	keys := []string{"first", "second"}
	n := 0
	c, err := openrouter.New(openrouter.Options{Key: func(context.Context) (string, error) { n++; return keys[n-1], nil }, BaseURL: f.srv.URL})
	if err != nil {
		t.Fatal(err)
	}
	for range keys {
		if _, err := c.Call(context.Background(), choiceRequest()); err != nil {
			t.Fatal(err)
		}
	}
	got := f.requests()
	if got[0].Header.Get("Authorization") != "Bearer first" || got[1].Header.Get("Authorization") != "Bearer second" {
		t.Error("keys were not looked up per call")
	}
}

// TestThroughDecisionService is the conformance run: the adapter behind the
// decision layer's service, against the fake. It checks that the excluded
// fields never reach OpenRouter, that rate limits are retried and counted,
// that a failure yields no suggestion and that nothing is stored for it.
func TestThroughDecisionService(t *testing.T) {
	const (
		iban = "LT601010012345678901"
		cat1 = "01JD3Y4C8V9M2Q7W5R6T0XZBN1"
		cat2 = "01JD3Y4C8V9M2Q7W5R6T0XZBN2"
	)
	run := func(t *testing.T, replies ...reply) (decisions.Result, *fake, *decisionstest.Usage, *decisionstest.Suggestions) {
		t.Helper()
		f := newFake(t, replies...)
		consents, usage, store := &decisionstest.Consents{}, &decisionstest.Usage{}, &decisionstest.Suggestions{}
		consents.Grant("openrouter", decisions.TaskCategorisation)
		cfg := decisions.Config{
			Tasks: map[decisions.TaskName]decisions.TaskConfig{decisions.TaskCategorisation: {Enabled: true,
				Route: decisions.Route{Provider: "openrouter", Model: "openai/gpt-4o-mini"}, Timeout: 5 * time.Second, MonthlyRequests: 10, Retries: 2}},
			Upstreams: map[string][]string{"openrouter": {"azure"}},
		}
		svc, err := decisions.New(cfg, []decisions.Provider{client(t, f, nil)}, decisions.Deps{Consents: consents, Usage: usage, Suggestions: store,
			Now:   func() time.Time { return time.Date(2026, 11, 28, 10, 0, 0, 0, time.UTC) },
			Sleep: func(ctx context.Context, _ time.Duration) error { return ctx.Err() }})
		if err != nil {
			t.Fatal(err)
		}
		res, err := svc.Run(context.Background(), decisions.TaskCategorisation, decisions.Input{
			Object: decisions.ObjectRef{Type: "transaction", ID: "01JD3Y4C8V9M2Q7W5R6T0XZBNT"},
			Values: map[decisions.Field]string{
				decisions.FieldDescription: "CARD PAYMENT MAXIMA", decisions.FieldAmount: "-23.40", decisions.FieldCurrency: "EUR",
				decisions.FieldIBAN: iban, decisions.FieldBalance: "98765.43", decisions.FieldCounterpartyName: "Sentinel Personname"},
			Candidates: []decisions.Candidate{{ID: cat1, Name: "Groceries"}, {ID: cat2, Name: "Rent"}},
		})
		if err != nil {
			t.Fatal(err)
		}
		return res, f, usage, store
	}
	t.Run("suggestion", func(t *testing.T) {
		res, f, _, store := run(t, reply{200, fixture(t, "completion_choice.json"), nil})
		if res.Suggestion == nil || store.Len() != 1 {
			t.Fatalf("result = %+v", res)
		}
		for _, r := range f.requests() {
			for _, s := range []string{iban, "98765.43", "Sentinel Personname", cat1, cat2, testKey} {
				if bytes.Contains(r.Body, []byte(s)) {
					t.Errorf("request carries %q", s)
				}
			}
		}
	})
	t.Run("rate limit then answer", func(t *testing.T) {
		res, f, usage, _ := run(t, reply{429, fixture(t, "error_429.json"), nil}, reply{200, fixture(t, "completion_choice.json"), nil})
		if res.Suggestion == nil || res.Attempts != 2 || len(f.requests()) != 2 || usage.Count(decisions.TaskCategorisation, "2026-11") != 2 {
			t.Errorf("result = %+v, requests %d", res, len(f.requests()))
		}
	})
	t.Run("rate limit until retries run out", func(t *testing.T) {
		res, f, _, store := run(t, reply{429, "{}", nil}, reply{429, "{}", nil}, reply{429, "{}", nil})
		if res.Suggestion != nil || res.Reason != decisions.ReasonRateLimited || len(f.requests()) != 3 || store.Len() != 0 {
			t.Errorf("result = %+v", res)
		}
	})
	t.Run("500 is not retried", func(t *testing.T) {
		res, f, _, store := run(t, reply{500, fixture(t, "error_500.json"), nil})
		if res.Suggestion != nil || res.Reason != decisions.ReasonUnavailable || len(f.requests()) != 1 || store.Len() != 0 {
			t.Errorf("result = %+v", res)
		}
	})
	t.Run("auth failure is rejected", func(t *testing.T) {
		res, _, _, store := run(t, reply{401, fixture(t, "error_401.json"), nil})
		if res.Suggestion != nil || res.Reason != decisions.ReasonRejected || store.Len() != 0 {
			t.Errorf("result = %+v", res)
		}
	})
	t.Run("invalid answer is not a suggestion", func(t *testing.T) {
		body := `{"choices":[{"finish_reason":"stop","message":{"content":"` + "```json {}```" + `"}}]}`
		res, _, _, store := run(t, reply{200, body, nil})
		if res.Suggestion != nil || res.Reason != decisions.ReasonInvalidOutput || store.Len() != 0 {
			t.Errorf("result = %+v", res)
		}
	})
}
