package anthropic_test

import (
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
	"github.com/aurimasniekis/go-ledger/internal/providers/anthropic"
)

// Offline only: every test talks to a local test server with a fake key.
const fakeKey = "sk-ant-FAKE-test-key-0000"

type captured struct {
	mu     sync.Mutex
	header http.Header
	body   []byte
	n      int
}

func (c *captured) get() (http.Header, []byte, int) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.header, c.body, c.n
}

func server(t *testing.T, h http.HandlerFunc) (*httptest.Server, *captured) {
	t.Helper()
	c := &captured{}
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		c.mu.Lock()
		c.header, c.body, c.n = r.Header.Clone(), b, c.n+1
		c.mu.Unlock()
		if r.URL.Path != "/v1/messages" || r.Method != http.MethodPost {
			http.Error(w, "unexpected", http.StatusTeapot)
			return
		}
		h(w, r)
	}))
	t.Cleanup(s.Close)
	return s, c
}

func client(t *testing.T, s *httptest.Server) *anthropic.Client {
	t.Helper()
	c, err := anthropic.New(anthropic.Options{Key: func() string { return fakeKey }, BaseURL: s.URL})
	if err != nil {
		t.Fatal(err)
	}
	return c
}

func reply(status int, body string, hdr ...string) http.HandlerFunc {
	return func(w http.ResponseWriter, _ *http.Request) {
		for i := 0; i+1 < len(hdr); i += 2 {
			w.Header().Set(hdr[i], hdr[i+1])
		}
		w.WriteHeader(status)
		_, _ = w.Write([]byte(body))
	}
}

func toolUse(input string) string {
	return `{"id":"msg_1","type":"message","role":"assistant","model":"claude-haiku-5-5","stop_reason":"tool_use",
"content":[{"type":"text","text":"ok"},{"type":"tool_use","id":"tu_1","name":"record_decision","input":` + input + `}]}`
}

func categorisation() decisions.Request {
	t, _ := decisions.LookupTask(decisions.TaskCategorisation)
	return decisions.Request{Task: t.Name, Capability: t.Capability, Output: t.Output, Model: "claude-haiku-5-5", Schema: decisions.Schema(t),
		Fields:  []decisions.FieldValue{{Field: decisions.FieldDescription, Value: "CARD PAYMENT MAXIMA"}, {Field: decisions.FieldAmount, Value: "-23.40"}},
		Options: []decisions.Option{{Key: "c1", Name: "Groceries"}, {Key: "c2", Name: "Rent"}}}
}

func TestSuccessAndWireShape(t *testing.T) {
	s, cap := server(t, reply(200, toolUse(`{"choice":"c1","confidence":0.8}`)))
	resp, err := client(t, s).Call(context.Background(), categorisation())
	if err != nil {
		t.Fatal(err)
	}
	if string(resp.Output) != `{"choice":"c1","confidence":0.8}` || resp.Model != "claude-haiku-5-5" || resp.ResponseID != "msg_1" {
		t.Fatalf("response: %+v", resp)
	}
	h, body, _ := cap.get()
	if h.Get("x-api-key") != fakeKey || h.Get("anthropic-version") != anthropic.APIVersion || h.Get("content-type") != "application/json" {
		t.Fatalf("headers: %v", h)
	}
	if strings.Contains(string(body), fakeKey) {
		t.Fatal("the key is in the body")
	}
	var w struct {
		Model     string `json:"model"`
		MaxTokens int    `json:"max_tokens"`
		Stream    *bool  `json:"stream"`
		Metadata  any    `json:"metadata"`
		Messages  []struct{ Role, Content string }
		Tools     []struct {
			Name        string
			InputSchema json.RawMessage `json:"input_schema"`
		}
		ToolChoice  struct{ Type, Name string } `json:"tool_choice"`
		Temperature *float64                    `json:"temperature"`
		TopP        *float64                    `json:"top_p"`
		TopK        *int                        `json:"top_k"`
	}
	if err := json.Unmarshal(body, &w); err != nil {
		t.Fatal(err)
	}
	if w.Model != "claude-haiku-5-5" || w.MaxTokens <= 0 || w.Stream != nil || w.Metadata != nil {
		t.Fatalf("body: %s", body)
	}
	if len(w.Tools) != 1 || w.Tools[0].Name != anthropic.ToolName || w.ToolChoice.Type != "auto" || w.ToolChoice.Name != "" {
		t.Fatalf("tool choice must be auto (forced tool use is rejected by some models): %s", body)
	}
	if w.Temperature != nil || w.TopP != nil || w.TopK != nil {
		t.Fatalf("temperature, top_p and top_k are removed in API version 2026-10-21: %s", body)
	}
	if string(w.Tools[0].InputSchema) != string(categorisation().Schema) {
		t.Fatal("the tool schema is not the task's schema")
	}
	if len(w.Messages) != 1 || w.Messages[0].Role != "user" {
		t.Fatalf("messages: %s", body)
	}
	for _, want := range []string{"CARD PAYMENT MAXIMA", "-23.40", "Groceries", "c2"} {
		if !strings.Contains(w.Messages[0].Content, want) {
			t.Errorf("message lacks %q", want)
		}
	}
}

func TestErrorKinds(t *testing.T) {
	for name, tc := range map[string]struct {
		status int
		body   string
		hdr    []string
		kind   decisions.ErrorKind
		after  time.Duration
	}{
		"rate limit":      {429, `{"type":"error","error":{"type":"rate_limit_error","message":"SECRET-ECHO"}}`, []string{"Retry-After", "7"}, decisions.KindRetryable, 7 * time.Second},
		"overloaded":      {529, `{"type":"error"}`, nil, decisions.KindRetryable, 0},
		"unavailable":     {503, "", nil, decisions.KindUnavailable, 0},
		"503 should":      {503, "", []string{"x-should-retry", "true"}, decisions.KindRetryable, 0},
		"bad gateway":     {502, "", nil, decisions.KindUnavailable, 0},
		"request timeout": {408, "", nil, decisions.KindRetryable, 0},
		"huge retry":      {429, "", []string{"Retry-After", "99999999"}, decisions.KindRetryable, 24 * time.Hour},
		"junk retry":      {429, "", []string{"Retry-After", "soon"}, decisions.KindRetryable, 0},
		"500":             {500, `{"type":"error","error":{"type":"api_error"}}`, nil, decisions.KindUnavailable, 0},
		"500 should":      {500, `{"type":"error","error":{"type":"api_error"}}`, []string{"x-should-retry", "true", "Retry-After", "3"}, decisions.KindRetryable, 3 * time.Second},
		"500 not":         {500, "", []string{"x-should-retry", "false"}, decisions.KindUnavailable, 0},
		"504":             {504, "", nil, decisions.KindUnavailable, 0},
		"504 should":      {504, "", []string{"x-should-retry", "true"}, decisions.KindRetryable, 0},
		"529 not":         {529, "", []string{"x-should-retry", "false"}, decisions.KindUnavailable, 0},
		"429 spend cap":   {429, `{"type":"error","error":{"type":"rate_limit_error","message":"SECRET-ECHO","details":{"error_code":"enforced_spend_limit_reached"}}}`, nil, decisions.KindUnavailable, 0},
		"billing":         {402, `{"type":"error","error":{"type":"billing_error"}}`, nil, decisions.KindRejected, 0},
		"context full":    {200, `{"stop_reason":"model_context_window_exceeded","content":[{"type":"tool_use","name":"record_decision","input":{}}]}`, nil, decisions.KindUnavailable, 0},
		"auth":            {401, `{"type":"error"}`, nil, decisions.KindRejected, 0},
		"permission":      {403, "", nil, decisions.KindRejected, 0},
		"invalid":         {400, "", nil, decisions.KindRejected, 0},
		"model unknown":   {404, "", nil, decisions.KindRejected, 0},
		"too large":       {413, "", nil, decisions.KindRejected, 0},
		"redirect":        {302, "", []string{"Location", "http://elsewhere.invalid/"}, decisions.KindUnavailable, 0},
		"200 not JSON":    {200, "<html>", nil, decisions.KindUnavailable, 0},
		"200 error":       {200, `{"type":"error","error":{"type":"overloaded_error","message":"SECRET-ECHO"}}`, nil, decisions.KindUnavailable, 0},
		"truncated":       {200, `{"stop_reason":"max_tokens","content":[{"type":"tool_use","name":"record_decision","input":{}}]}`, nil, decisions.KindUnavailable, 0},
		"refusal":         {200, `{"stop_reason":"refusal","content":[{"type":"text","text":"no"}]}`, nil, decisions.KindUnavailable, 0},
		"no tool call":    {200, `{"stop_reason":"end_turn","content":[{"type":"text","text":"hi"}]}`, nil, decisions.KindUnavailable, 0},
		"other tool":      {200, `{"stop_reason":"tool_use","content":[{"type":"tool_use","name":"other","input":{}}]}`, nil, decisions.KindUnavailable, 0},
	} {
		t.Run(name, func(t *testing.T) {
			s, _ := server(t, reply(tc.status, tc.body, tc.hdr...))
			_, err := client(t, s).Call(context.Background(), categorisation())
			var pe *decisions.ProviderError
			if !errors.As(err, &pe) {
				t.Fatalf("error %v is not a ProviderError", err)
			}
			if pe.Kind != tc.kind || pe.RetryAfter != tc.after {
				t.Fatalf("got %s after %s, want %s after %s", pe.Kind, pe.RetryAfter, tc.kind, tc.after)
			}
			for _, leak := range []string{"SECRET-ECHO", fakeKey, "CARD PAYMENT", s.URL} {
				if strings.Contains(err.Error(), leak) {
					t.Fatalf("error leaks %q: %v", leak, err)
				}
			}
		})
	}
}

func TestRetryAfterDate(t *testing.T) {
	now := time.Date(2026, 11, 22, 10, 0, 0, 0, time.UTC)
	s, _ := server(t, reply(429, "", "Retry-After", now.Add(30*time.Second).Format(http.TimeFormat)))
	c, _ := anthropic.New(anthropic.Options{Key: func() string { return fakeKey }, BaseURL: s.URL, Now: func() time.Time { return now }})
	_, err := c.Call(context.Background(), categorisation())
	var pe *decisions.ProviderError
	if !errors.As(err, &pe) || pe.RetryAfter != 30*time.Second {
		t.Fatalf("%v", err)
	}
}

func TestNetworkFailureIsAnOutageWithoutTheURL(t *testing.T) {
	s, _ := server(t, reply(200, ""))
	c := client(t, s)
	s.Close()
	_, err := c.Call(context.Background(), categorisation())
	var pe *decisions.ProviderError
	if !errors.As(err, &pe) || pe.Kind != decisions.KindUnavailable || strings.Contains(err.Error(), s.URL) {
		t.Fatalf("%v", err)
	}
}

func TestTimeoutAndCancellationReturnTheContextError(t *testing.T) {
	release := make(chan struct{})
	s, _ := server(t, func(http.ResponseWriter, *http.Request) { <-release })
	defer close(release)
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	_, err := client(t, s).Call(ctx, categorisation())
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("got %v", err)
	}
}

func TestMissingKeyIsRejectedAndNothingIsSent(t *testing.T) {
	s, cap := server(t, reply(200, toolUse("{}")))
	for _, k := range []string{"", "  ", "bad\nkey"} {
		c, _ := anthropic.New(anthropic.Options{Key: func() string { return k }, BaseURL: s.URL})
		_, err := c.Call(context.Background(), categorisation())
		var pe *decisions.ProviderError
		if !errors.As(err, &pe) || pe.Kind != decisions.KindRejected {
			t.Fatalf("key %q: %v", k, err)
		}
	}
	if _, _, n := cap.get(); n != 0 {
		t.Fatalf("%d requests sent without a key", n)
	}
}

func TestKeyIsLookedUpPerRequest(t *testing.T) {
	s, cap := server(t, reply(200, toolUse(`{"choice":null,"confidence":0}`)))
	key := "first-key"
	c, _ := anthropic.New(anthropic.Options{Key: func() string { return key }, BaseURL: s.URL})
	_, _ = c.Call(context.Background(), categorisation())
	key = "second-key"
	_, _ = c.Call(context.Background(), categorisation())
	if h, _, _ := cap.get(); h.Get("x-api-key") != "second-key" {
		t.Fatalf("key not refreshed: %v", h.Get("x-api-key"))
	}
}

func TestRedirectIsNotFollowedAndKeyNotForwarded(t *testing.T) {
	var got string
	other := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) { got = r.Header.Get("x-api-key") }))
	defer other.Close()
	s, _ := server(t, reply(307, "", "Location", other.URL))
	if _, err := client(t, s).Call(context.Background(), categorisation()); err == nil || got != "" {
		t.Fatalf("err=%v forwarded=%q", err, got)
	}
}

func TestNewValidatesOptions(t *testing.T) {
	if _, err := anthropic.New(anthropic.Options{}); err == nil {
		t.Fatal("no key lookup accepted")
	}
	for _, u := range []string{"ftp://x", "https://u:p@x", "https://x?q=1", "/rel"} {
		if _, err := anthropic.New(anthropic.Options{Key: func() string { return "k" }, BaseURL: u}); err == nil {
			t.Errorf("base URL %q accepted", u)
		}
	}
	c, err := anthropic.New(anthropic.Options{Key: func() string { return "k" }})
	if err != nil {
		t.Fatal(err)
	}
	if d := c.Descriptor(); d.Name != "anthropic" || !d.Supports(decisions.Decide) || !d.Supports(decisions.Generate) || d.Routing {
		t.Fatalf("%+v", d)
	}
}

// Conformance: the adapter behind the decision service, offline. Sentinels
// the policy withholds never reach the wire; the answer is a pending
// suggestion only; failures give no suggestion.
func TestThroughTheDecisionService(t *testing.T) {
	const (
		sentIBAN = "LT601010012345678901"
		sentName = "Sentinel Personname"
		catID    = "01JD3Y4C8V9M2Q7W5R6T0XZBN1"
	)
	run := func(t *testing.T, h http.HandlerFunc, task decisions.TaskName, cands []decisions.Candidate) (decisions.Result, *captured, *decisionstest.Suggestions) {
		s, cap := server(t, h)
		consents, store := &decisionstest.Consents{}, &decisionstest.Suggestions{}
		consents.Grant("anthropic", task)
		svc, err := decisions.New(decisions.Config{Tasks: map[decisions.TaskName]decisions.TaskConfig{task: {
			Enabled: true, Route: decisions.Route{Provider: "anthropic", Model: "claude-haiku-5-5"}, Timeout: 5 * time.Second, MonthlyRequests: 10}}},
			[]decisions.Provider{client(t, s)},
			decisions.Deps{Consents: consents, Usage: &decisionstest.Usage{}, Suggestions: store, Now: time.Now})
		if err != nil {
			t.Fatal(err)
		}
		res, err := svc.Run(context.Background(), task, decisions.Input{
			Object:     decisions.ObjectRef{Type: "transaction", ID: "01JD3Y4C8V9M2Q7W5R6T0XZBNT"},
			Values:     map[decisions.Field]string{decisions.FieldDescription: "MAXIMA", decisions.FieldIBAN: sentIBAN, decisions.FieldCounterpartyName: sentName, decisions.FieldBalance: "98765.43"},
			Candidates: cands,
		})
		if err != nil {
			t.Fatal(err)
		}
		return res, cap, store
	}
	cands := []decisions.Candidate{{ID: catID, Name: "Groceries"}}
	t.Run("suggestion", func(t *testing.T) {
		res, cap, store := run(t, reply(200, toolUse(`{"choice":"c1","confidence":0.9}`)), decisions.TaskCategorisation, cands)
		if res.Suggestion == nil || store.Len() != 1 {
			t.Fatalf("%+v", res)
		}
		_, body, _ := cap.get()
		for _, s := range []string{sentIBAN, sentName, "98765.43", catID, "01JD3Y4C8V9M2Q7W5R6T0XZBNT"} {
			if strings.Contains(string(body), s) {
				t.Errorf("wire body holds %q", s)
			}
		}
		if !strings.Contains(string(body), "MAXIMA") {
			t.Error("permitted description missing")
		}
	})
	t.Run("alert text", func(t *testing.T) {
		res, _, _ := run(t, reply(200, toolUse(`{"text":"Your rent changed."}`)), decisions.TaskAlerts, nil)
		if res.Suggestion == nil {
			t.Fatalf("%+v", res)
		}
	})
	t.Run("invalid answer", func(t *testing.T) {
		res, _, store := run(t, reply(200, toolUse(`{"choice":"c9","confidence":0.9}`)), decisions.TaskCategorisation, cands)
		if res.Suggestion != nil || store.Len() != 0 {
			t.Fatalf("%+v", res)
		}
	})
	t.Run("rate limited retries then gives up", func(t *testing.T) {
		res, cap, store := run(t, reply(429, "", "Retry-After", "0"), decisions.TaskCategorisation, cands)
		if res.Suggestion != nil || res.Reason != decisions.ReasonRateLimited || store.Len() != 0 {
			t.Fatalf("%+v", res)
		}
		if _, _, n := cap.get(); n != 1 {
			t.Fatalf("%d calls with 0 retries configured", n)
		}
	})
	t.Run("auth failure", func(t *testing.T) {
		res, _, _ := run(t, reply(401, ""), decisions.TaskCategorisation, cands)
		if res.Suggestion != nil || res.Reason != decisions.ReasonRejected {
			t.Fatalf("%+v", res)
		}
	})
}

func TestNoSourceLogsOrPrints(t *testing.T) {
	for _, f := range []string{"anthropic.go", "doc.go"} {
		b, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		for _, bad := range []string{"log/slog", "\"log\"", "fmt.Print", "os.Stderr"} {
			if strings.Contains(string(b), bad) {
				t.Errorf("%s uses %s", f, bad)
			}
		}
	}
}
