package typesafe_test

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
	"github.com/aurimasniekis/go-ledger/internal/providers/typesafe"
)

const (
	testKey  = "ts-SENTINELKEY0123456789abcdef0123456789abcdef"
	echoText = "SENTINEL-ECHO"
)

type captured struct {
	Method, Path string
	Header       http.Header
	Body         []byte
}

type reply struct {
	status  int
	body    string
	headers map[string]string
}

type fake struct {
	srv  *httptest.Server
	mu   sync.Mutex
	got  []captured
	next []reply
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
		rp := reply{status: 500, body: "{}"}
		if len(f.next) > 0 {
			rp, f.next = f.next[0], f.next[1:]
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

func client(t *testing.T, f *fake, log *slog.Logger) *typesafe.Client {
	t.Helper()
	c, err := typesafe.New(typesafe.Options{Key: typesafe.StaticKey(testKey), BaseURL: f.srv.URL, Logger: log})
	if err != nil {
		t.Fatal(err)
	}
	return c
}

func choiceRequest() decisions.Request {
	task, _ := decisions.LookupTask(decisions.TaskCategorisation)
	return decisions.Request{
		Task: task.Name, Capability: task.Capability, Output: task.Output, Model: typesafe.DefaultModel,
		Fields: []decisions.FieldValue{
			{Field: decisions.FieldDescription, Value: "CARD PAYMENT MAXIMA VILNIUS"},
			{Field: decisions.FieldMerchantName, Value: "Maxima"},
		},
		Options: []decisions.Option{{Key: "c1", Name: "Groceries"}, {Key: "c2", Name: "Rent"}},
		Schema:  decisions.Schema(task),
	}
}

func labelsRequest() decisions.Request {
	task, _ := decisions.LookupTask(decisions.TaskLabelSuggestion)
	return decisions.Request{
		Task: task.Name, Capability: task.Capability, Output: task.Output, Model: typesafe.DefaultModel,
		Fields:     []decisions.FieldValue{{Field: decisions.FieldDescription, Value: "COFFEE"}},
		Options:    []decisions.Option{{Key: "c1", Name: "Food"}, {Key: "c2", Name: "Rent"}, {Key: "c3", Name: "Daily"}},
		MaxChoices: 2,
		Schema:     decisions.Schema(task),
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

func TestDescriptorDecideOnly(t *testing.T) {
	c, err := typesafe.New(typesafe.Options{Key: typesafe.StaticKey("k")})
	if err != nil {
		t.Fatal(err)
	}
	d := c.Descriptor()
	if d.Name != "typesafe" || d.Routing || !d.Supports(decisions.Decide) || d.Supports(decisions.Generate) {
		t.Errorf("descriptor = %+v", d)
	}
	task, _ := decisions.LookupTask(decisions.TaskAlerts)
	_, err = c.Call(context.Background(), decisions.Request{Task: task.Name, Capability: task.Capability, Output: task.Output, Model: "m"})
	if pe := asProviderError(t, err); pe.Kind != decisions.KindRejected {
		t.Errorf("generate: %v", err)
	}
}

func TestRequestShape(t *testing.T) {
	f := newFake(t, reply{status: 200, body: fixture(t, "systemone_choice_yes.json")})
	resp, err := client(t, f, nil).Call(context.Background(), choiceRequest())
	if err != nil {
		t.Fatal(err)
	}
	if string(resp.Output) != `{"choice":"c1","confidence":0.91}` || resp.Model != "jev-1.14.0" {
		t.Errorf("response = %s %q", resp.Output, resp.Model)
	}
	r := f.requests()[0]
	if r.Method != "POST" || r.Path != "/v1/systemone" {
		t.Errorf("%s %s", r.Method, r.Path)
	}
	if r.Header.Get("Authorization") != "Bearer "+testKey || r.Header.Get("Content-Type") != "application/json" {
		t.Errorf("headers = %v", r.Header)
	}
	for h := range r.Header {
		if strings.HasPrefix(strings.ToLower(h), "typesafe-") {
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
	if len(body) != 3 || string(body["model"]) != `"jev-1.14.0"` {
		t.Errorf("body members = %s", r.Body)
	}
	var state map[string]json.RawMessage
	_ = json.Unmarshal(body["state"], &state)
	if len(state) != 3 { // description, merchant_name, candidates
		t.Errorf("state = %s", body["state"])
	}
	var qs map[string]struct {
		Type     string
		Criteria map[string]string
	}
	_ = json.Unmarshal(body["questions"], &qs)
	if len(qs) != 2 || qs["pick"].Type != "choice" || qs["any"].Type != "noul" || qs["pick"].Criteria["c1"] != "Groceries" {
		t.Errorf("questions = %s", body["questions"])
	}
	for _, s := range []string{"iban", "balance", "counterparty", "account", "amount", "currency", "booking"} {
		if strings.Contains(strings.ToLower(string(r.Body)), s) {
			t.Errorf("request mentions %q: %s", s, r.Body)
		}
	}
}

func TestDefaultModelIsPinned(t *testing.T) {
	f := newFake(t, reply{status: 200, body: fixture(t, "systemone_choice_yes.json")})
	req := choiceRequest()
	req.Model = ""
	if _, err := client(t, f, nil).Call(context.Background(), req); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(f.requests()[0].Body), `"model":"jev-1.14.0"`) {
		t.Errorf("body = %s", f.requests()[0].Body)
	}
}

func TestOutputMapping(t *testing.T) {
	cases := []struct {
		name, fixture, want string
		req                 func() decisions.Request
	}{
		{"yes", "systemone_choice_yes.json", `{"choice":"c1","confidence":0.91}`, choiceRequest},
		{"none of the candidates", "systemone_choice_none.json", `{"choice":null,"confidence":0.88}`, choiceRequest},
		{"ambiguous is no suggestion", "systemone_choice_ambiguous.json", `{"choice":null,"confidence":0.449999}`, choiceRequest},
		{"near tie is no suggestion", "systemone_choice_neartie.json", `{"choice":null,"confidence":0.49}`, choiceRequest},
		{"members, limited and ordered", "systemone_members.json", `{"choices":["c1","c3"],"confidence":0.85}`, labelsRequest},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			f := newFake(t, reply{200, fixture(t, tc.fixture), nil})
			resp, err := client(t, f, nil).Call(context.Background(), tc.req())
			if err != nil || string(resp.Output) != tc.want {
				t.Fatalf("%s %v, want %s", resp.Output, err, tc.want)
			}
		})
	}
	// Probabilities sum to approximately one: 0.951 + 0.05 is accepted, and a
	// sum that is not exactly one is never an error.
	f := newFake(t, reply{200, fixture(t, "systemone_choice_ambiguous.json"), nil})
	if _, err := client(t, f, nil).Call(context.Background(), choiceRequest()); err != nil {
		t.Errorf("approximate sum: %v", err)
	}
}

func TestLabelsMaxChoices(t *testing.T) {
	f := newFake(t, reply{200, fixture(t, "systemone_members.json"), nil})
	req := labelsRequest()
	req.MaxChoices = 1
	resp, err := client(t, f, nil).Call(context.Background(), req)
	if err != nil || string(resp.Output) != `{"choices":["c1"],"confidence":0.85}` {
		t.Errorf("%s %v", resp.Output, err)
	}
	if n := len(f.requests()); n != 1 || strings.Count(string(f.requests()[0].Body), `"type":"noul"`) != 3 {
		t.Errorf("requests %d: %s", n, f.requests()[0].Body)
	}
}

func TestMalformedAnswers(t *testing.T) {
	for name, body := range map[string]string{
		"not json":                "<html>",
		"no answers":              `{"model":"m","answers":{},"usage":{}}`,
		"missing any":             `{"answers":{"pick":{"type":"choice","choice":"c1","confidence":1,"probabilities":{"c1":1}}}}`,
		"wrong type":              `{"answers":{"any":{"type":"choice"},"pick":{"type":"choice","choice":"c1","probabilities":{"c1":1}}}}`,
		"noul out of range":       `{"answers":{"any":{"type":"noul","noul":1.5},"pick":{"type":"choice","choice":"c1","probabilities":{"c1":1}}}}`,
		"unknown choice":          `{"answers":{"any":{"type":"noul","noul":0.9},"pick":{"type":"choice","choice":"zzz","probabilities":{"zzz":1}}}}`,
		"choice not in probs":     `{"answers":{"any":{"type":"noul","noul":0.9},"pick":{"type":"choice","choice":"c1","probabilities":{"c2":1}}}}`,
		"unknown probability key": `{"answers":{"any":{"type":"noul","noul":0.9},"pick":{"type":"choice","choice":"c1","probabilities":{"c1":0.5,"zz":0.5}}}}`,
	} {
		t.Run(name, func(t *testing.T) {
			f := newFake(t, reply{200, body, nil})
			_, err := client(t, f, nil).Call(context.Background(), choiceRequest())
			if pe := asProviderError(t, err); pe.Kind != decisions.KindUnavailable {
				t.Errorf("kind = %s", pe.Kind)
			}
		})
	}
}

func TestRefusesWithoutInputs(t *testing.T) {
	f := newFake(t)
	noOpts := choiceRequest()
	noOpts.Options = nil
	badOut := choiceRequest()
	badOut.Output = decisions.OutputText
	for name, r := range map[string]decisions.Request{"options": noOpts, "output": badOut} {
		_, err := client(t, f, nil).Call(context.Background(), r)
		if pe := asProviderError(t, err); pe.Kind != decisions.KindRejected {
			t.Errorf("%s: kind = %s", name, pe.Kind)
		}
	}
	noKey, err := typesafe.New(typesafe.Options{Key: func(context.Context) (string, error) { return "", errors.New("vault path SENTINEL-PATH") }, BaseURL: f.srv.URL})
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
	for name, o := range map[string]typesafe.Options{
		"no key":      {},
		"relative":    {Key: typesafe.StaticKey("k"), BaseURL: "/api"},
		"ftp":         {Key: typesafe.StaticKey("k"), BaseURL: "ftp://x"},
		"credentials": {Key: typesafe.StaticKey("k"), BaseURL: "https://u:p@x"},
		"query":       {Key: typesafe.StaticKey("k"), BaseURL: "https://x/?a=b"},
	} {
		if _, err := typesafe.New(o); err == nil {
			t.Errorf("%s: no error", name)
		}
	}
}

func TestErrorMapping(t *testing.T) {
	cases := []struct {
		name  string
		reply reply
		kind  decisions.ErrorKind
		after time.Duration
	}{
		{"429 with retry-after", reply{429, "{}", map[string]string{"Retry-After": "7"}}, decisions.KindRetryable, 7 * time.Second},
		{"429 with retry-after-ms", reply{429, "{}", map[string]string{"Retry-After-Ms": "1500"}}, decisions.KindRetryable, 1500 * time.Millisecond},
		{"429 without header", reply{429, "{}", nil}, decisions.KindRetryable, 0},
		{"429 huge is capped", reply{429, "{}", map[string]string{"Retry-After": "999999"}}, decisions.KindRetryable, 5 * time.Minute},
		{"529", reply{529, "{}", nil}, decisions.KindRetryable, 0},
		{"503", reply{503, "{}", nil}, decisions.KindRetryable, 0},
		{"502", reply{502, "{}", nil}, decisions.KindRetryable, 0},
		{"408", reply{408, "{}", nil}, decisions.KindRetryable, 0},
		{"400", reply{400, fixture(t, "error_400.json"), nil}, decisions.KindRejected, 0},
		{"401", reply{401, fixture(t, "error_401.json"), nil}, decisions.KindRejected, 0},
		{"413", reply{413, "{}", nil}, decisions.KindRejected, 0},
		{"415", reply{415, "{}", nil}, decisions.KindRejected, 0},
		{"422", reply{422, fixture(t, "error_422.json"), nil}, decisions.KindRejected, 0},
		{"500 after its retry", reply{500, "{}", nil}, decisions.KindUnavailable, 0},
		{"504 after its retry", reply{504, "{}", nil}, decisions.KindUnavailable, 0},
		{"undocumented 418", reply{418, "{}", nil}, decisions.KindUnavailable, 0},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			f := newFake(t, tc.reply)
			_, err := client(t, f, nil).Call(context.Background(), choiceRequest())
			pe := asProviderError(t, err)
			if pe.Kind != tc.kind || pe.RetryAfter != tc.after {
				t.Errorf("kind %s after %s, want %s after %s (%v)", pe.Kind, pe.RetryAfter, tc.kind, tc.after, err)
			}
			for _, s := range []string{echoText, testKey, "Invalid API key"} {
				if strings.Contains(err.Error(), s) {
					t.Errorf("error leaks %q: %v", s, err)
				}
			}
		})
	}
}

func TestRetryAfterDate(t *testing.T) {
	now := time.Date(2026, 11, 29, 12, 0, 0, 0, time.UTC)
	f := newFake(t, reply{429, "{}", map[string]string{"Retry-After": now.Add(90 * time.Second).Format(http.TimeFormat)}})
	c, err := typesafe.New(typesafe.Options{Key: typesafe.StaticKey("k"), BaseURL: f.srv.URL, Now: func() time.Time { return now }})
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
	c, err := typesafe.New(typesafe.Options{Key: typesafe.StaticKey(testKey), BaseURL: srv.URL})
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
	c, _ = typesafe.New(typesafe.Options{Key: typesafe.StaticKey(testKey), BaseURL: url})
	_, err = c.Call(context.Background(), choiceRequest())
	if pe := asProviderError(t, err); pe.Kind != decisions.KindUnavailable || strings.Contains(err.Error(), url) {
		t.Errorf("network: %v", err)
	}
}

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

func TestServerErrorRetriedOnce(t *testing.T) {
	for _, st := range []int{500, 504} {
		f := newFake(t, reply{st, "{}", nil}, reply{200, fixture(t, "systemone_choice_yes.json"), nil})
		resp, err := client(t, f, nil).Call(context.Background(), choiceRequest())
		if err != nil || string(resp.Output) != `{"choice":"c1","confidence":0.91}` || len(f.requests()) != 2 {
			t.Errorf("%d: %s %v after %d requests", st, resp.Output, err, len(f.requests()))
		}
		f = newFake(t, reply{st, "{}", nil}, reply{st, "{}", nil}, reply{200, fixture(t, "systemone_choice_yes.json"), nil})
		_, err = client(t, f, nil).Call(context.Background(), choiceRequest())
		if pe := asProviderError(t, err); pe.Kind != decisions.KindUnavailable || len(f.requests()) != 2 {
			t.Errorf("%d: kind %s after %d requests, want unavailable after 2", st, pe.Kind, len(f.requests()))
		}
	}
	// Other statuses are not retried by the adapter.
	f := newFake(t, reply{503, "{}", nil}, reply{200, fixture(t, "systemone_choice_yes.json"), nil})
	_, _ = client(t, f, nil).Call(context.Background(), choiceRequest())
	if n := len(f.requests()); n != 1 {
		t.Errorf("503 made %d requests", n)
	}
	// A cancelled context cuts the pause short and makes no second request.
	ctx, cancel := context.WithCancel(context.Background())
	f = newFake(t, reply{500, "{}", nil}, reply{200, fixture(t, "systemone_choice_yes.json"), nil})
	c, err := typesafe.New(typesafe.Options{Key: typesafe.StaticKey(testKey), BaseURL: f.srv.URL, RetryDelay: time.Hour})
	if err != nil {
		t.Fatal(err)
	}
	go func() { time.Sleep(50 * time.Millisecond); cancel() }()
	if _, err := c.Call(ctx, choiceRequest()); err == nil || len(f.requests()) != 1 {
		t.Errorf("cancelled: %v after %d requests", err, len(f.requests()))
	}
}

func TestStatusBeforeBody(t *testing.T) {
	for _, st := range []int{429, 529} {
		f := newFake(t, reply{st, strings.Repeat("x", 2<<20), map[string]string{"Retry-After": "3"}})
		_, err := client(t, f, nil).Call(context.Background(), choiceRequest())
		if pe := asProviderError(t, err); pe.Kind != decisions.KindRetryable {
			t.Errorf("%d oversized: kind = %s", st, pe.Kind)
		}
	}
	// A body that fails mid-read: declare more than is sent.
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Length", "100")
		w.WriteHeader(429)
		_, _ = io.WriteString(w, "short")
	}))
	defer srv.Close()
	c, err := typesafe.New(typesafe.Options{Key: typesafe.StaticKey(testKey), BaseURL: srv.URL})
	if err != nil {
		t.Fatal(err)
	}
	_, err = c.Call(context.Background(), choiceRequest())
	if pe := asProviderError(t, err); pe.Kind != decisions.KindRetryable {
		t.Errorf("failing body: kind = %s", pe.Kind)
	}
}

func TestExcludedFieldsRefused(t *testing.T) {
	for _, fld := range append(decisions.Excluded(), decisions.Field("unlisted_field")) {
		f := newFake(t)
		r := choiceRequest()
		r.Fields = append(r.Fields, decisions.FieldValue{Field: fld, Value: "SENTINEL-EXCLUDED"})
		_, err := client(t, f, nil).Call(context.Background(), r)
		if pe := asProviderError(t, err); pe.Kind != decisions.KindRejected || len(f.requests()) != 0 {
			t.Errorf("%s: kind %s, %d requests", fld, pe.Kind, len(f.requests()))
		}
	}
}

func TestRetryLogged(t *testing.T) {
	var buf bytes.Buffer
	log := slog.New(slog.NewTextHandler(&buf, &slog.HandlerOptions{Level: slog.LevelDebug}))
	f := newFake(t, reply{500, "{}", nil}, reply{200, fixture(t, "systemone_choice_yes.json"), nil})
	_, _ = client(t, f, log).Call(context.Background(), choiceRequest())
	if out := buf.String(); !strings.Contains(out, "status=200") || !strings.Contains(out, "retried=true") {
		t.Errorf("log = %s", out)
	}
}

func TestOversizedBody(t *testing.T) {
	f := newFake(t, reply{200, strings.Repeat("x", 2<<20), nil})
	_, err := client(t, f, nil).Call(context.Background(), choiceRequest())
	if pe := asProviderError(t, err); pe.Kind != decisions.KindUnavailable {
		t.Errorf("kind = %s", pe.Kind)
	}
}

func TestNothingSensitiveLogged(t *testing.T) {
	var buf bytes.Buffer
	log := slog.New(slog.NewTextHandler(&buf, &slog.HandlerOptions{Level: slog.LevelDebug}))
	f := newFake(t, reply{200, fixture(t, "systemone_choice_yes.json"), nil}, reply{401, fixture(t, "error_401.json"), nil})
	c := client(t, f, log)
	_, _ = c.Call(context.Background(), choiceRequest())
	_, _ = c.Call(context.Background(), choiceRequest())
	out := buf.String()
	if !strings.Contains(out, "status=200") || !strings.Contains(out, "status=401") {
		t.Errorf("log = %s", out)
	}
	for _, s := range []string{testKey, "MAXIMA", "Groceries", echoText, "Bearer", "jev-1.14.0"} {
		if strings.Contains(out, s) {
			t.Errorf("log holds %q: %s", s, out)
		}
	}
}

func TestKeyLookedUpPerCall(t *testing.T) {
	f := newFake(t, reply{200, fixture(t, "systemone_choice_yes.json"), nil}, reply{200, fixture(t, "systemone_choice_yes.json"), nil})
	keys := []string{"first", "second"}
	n := 0
	c, err := typesafe.New(typesafe.Options{Key: func(context.Context) (string, error) { n++; return keys[n-1], nil }, BaseURL: f.srv.URL})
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
// decision layer's service, against the fake. Excluded and unlisted fields
// never reach TypeSafe, rate limits are retried and counted, and every failure
// yields no suggestion and stores nothing.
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
		consents.Grant("typesafe", decisions.TaskCategorisation)
		cfg := decisions.Config{Tasks: map[decisions.TaskName]decisions.TaskConfig{decisions.TaskCategorisation: {Enabled: true,
			Route: decisions.Route{Provider: "typesafe", Model: typesafe.DefaultModel}, Timeout: 5 * time.Second, MonthlyRequests: 10, Retries: 2}}}
		svc, err := decisions.New(cfg, []decisions.Provider{client(t, f, nil)}, decisions.Deps{Consents: consents, Usage: usage, Suggestions: store,
			Now:   func() time.Time { return time.Date(2026, 11, 29, 10, 0, 0, 0, time.UTC) },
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
	t.Run("suggestion, only the default fields sent", func(t *testing.T) {
		res, f, _, store := run(t, reply{200, fixture(t, "systemone_choice_yes.json"), nil})
		if res.Suggestion == nil || store.Len() != 1 {
			t.Fatalf("result = %+v", res)
		}
		for _, r := range f.requests() {
			for _, s := range []string{iban, "98765.43", "Sentinel Personname", cat1, cat2, testKey, "-23.40", "EUR"} {
				if bytes.Contains(r.Body, []byte(s)) {
					t.Errorf("request carries %q", s)
				}
			}
			if !bytes.Contains(r.Body, []byte("CARD PAYMENT MAXIMA")) {
				t.Error("description not sent")
			}
		}
	})
	t.Run("none of the candidates", func(t *testing.T) {
		res, _, _, _ := run(t, reply{200, fixture(t, "systemone_choice_none.json"), nil})
		if res.Suggestion == nil || res.Suggestion.Decision.Choice != nil {
			t.Errorf("result = %+v", res)
		}
	})
	t.Run("rate limit then answer", func(t *testing.T) {
		res, f, usage, _ := run(t, reply{429, "{}", nil}, reply{200, fixture(t, "systemone_choice_yes.json"), nil})
		if res.Suggestion == nil || res.Attempts != 2 || len(f.requests()) != 2 || usage.Count(decisions.TaskCategorisation, "2026-11") != 2 {
			t.Errorf("result = %+v, requests %d", res, len(f.requests()))
		}
	})
	t.Run("rate limit until retries run out", func(t *testing.T) {
		res, f, _, store := run(t, reply{529, "{}", nil}, reply{429, "{}", nil}, reply{429, "{}", nil})
		if res.Suggestion != nil || res.Reason != decisions.ReasonRateLimited || len(f.requests()) != 3 || store.Len() != 0 {
			t.Errorf("result = %+v", res)
		}
	})
	t.Run("500 is retried once by the adapter, then unavailable", func(t *testing.T) {
		res, f, _, store := run(t, reply{500, "{}", nil}, reply{500, "{}", nil})
		if res.Suggestion != nil || res.Reason != decisions.ReasonUnavailable || len(f.requests()) != 2 || store.Len() != 0 {
			t.Errorf("result = %+v", res)
		}
	})
	t.Run("auth failure is rejected", func(t *testing.T) {
		res, _, _, store := run(t, reply{401, fixture(t, "error_401.json"), nil})
		if res.Suggestion != nil || res.Reason != decisions.ReasonRejected || store.Len() != 0 {
			t.Errorf("result = %+v", res)
		}
	})
	t.Run("malformed answer is not a suggestion", func(t *testing.T) {
		res, _, _, store := run(t, reply{200, "{}", nil})
		if res.Suggestion != nil || res.Reason != decisions.ReasonUnavailable || store.Len() != 0 {
			t.Errorf("result = %+v", res)
		}
	})
}
