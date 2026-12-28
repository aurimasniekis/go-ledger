package assistant

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/aurimasniekis/go-x/claude/headless/headlesstest"

	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/money"
)

const (
	secret   = "sk-test-SENTINEL-credential-0123"
	bankText = "SENTINEL-BANK-TEXT Card transaction issued by Fresh Market Riverside"
)

// memDesk is a desk that remembers what was stored.
type memDesk struct {
	mu        sync.Mutex
	saved     []Answer
	proposed  []Proposal
	questions []Question
	merchants []Merchant
	similar   []Similar
	open      []Commitment
	refuse    []Refusal
	err       error
}

func (d *memDesk) FindMerchants(context.Context, string) ([]Merchant, error) {
	return d.merchants, d.err
}
func (d *memDesk) Similar(context.Context, string) ([]Similar, error) { return d.similar, d.err }
func (d *memDesk) OpenCommitments(context.Context, string) ([]Commitment, error) {
	return d.open, d.err
}

func (d *memDesk) Save(_ context.Context, a []Answer) ([]Refusal, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.err != nil {
		return nil, d.err
	}
	d.saved = append(d.saved, a...)
	return d.refuse, nil
}

func (d *memDesk) Ask(_ context.Context, q Question) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.questions = append(d.questions, q)
	return d.err
}

func (d *memDesk) Propose(_ context.Context, p Proposal) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.proposed = append(d.proposed, p)
	return d.err
}

func testBatch() Batch {
	day := calendar.MustDate(2026, time.December, 3)
	return Batch{
		Transactions: []Transaction{
			{ID: "REAL-TX-1", Text: bankText + " LT12 1000 0111 0100 1000", Amount: money.MustParse("-12.34", "EUR"), Date: day},
			{ID: "REAL-TX-2", Text: "Fee 0.10", Amount: money.MustParse("-0.10", "EUR"), Date: day,
				Fixed: map[Field]string{FieldTitle: "Card fee"}, Refused: map[Field][]string{FieldCategory: {"REAL-CAT-1"}}},
		},
		Kinds:      []Kind{{Name: "purchase", Out: true}, {Name: "fee", Out: true}, {Name: "income", In: true}},
		Categories: []Category{{ID: "REAL-CAT-1", Name: "Groceries", ParentID: "REAL-CAT-2"}, {ID: "REAL-CAT-2", Name: "Food"}},
		Labels:     []Label{{ID: "REAL-LABEL-1", Name: "Subscription"}},
		Merchants:  []Merchant{{ID: "REAL-MERCHANT-1", Name: "Fresh Market", CategoryID: "REAL-CAT-1"}},
		NewLabels:  2,
	}
}

// startLine is the message a session starts with, listing tools.
func startLine(tools ...string) string {
	raw, _ := json.Marshal(map[string]any{
		"type": "system", "subtype": "init", "session_id": headlesstest.SessionID, "cwd": "/work", "tools": tools,
		"mcp_servers": []any{map[string]string{"name": serverName, "status": "connected"}},
		"model":       "claude-test", "permissionMode": "default", "claude_code_version": "2.1.346",
	})
	return string(raw)
}

func ownTools() []string {
	var out []string
	for _, t := range ToolNames() {
		out = append(out, toolPrefix+t)
	}
	return out
}

// rpc is a message of the fake program to a tool server, and the wait for its
// answer.
func rpc(server string, id int, method string, params any) headlesstest.Script {
	raw, _ := json.Marshal(params)
	return headlesstest.Script{
		headlesstest.Request(fmt.Sprintf(`{"subtype":"mcp_message","server_name":%q,"message":{"jsonrpc":"2.0","id":%d,"method":%q,"params":%s}}`, server, id, method, raw)),
		headlesstest.Expect("control_response"),
	}
}

func connect() headlesstest.Script {
	return rpc(serverName, 1, "initialize", map[string]any{
		"protocolVersion": "2025-06-18", "capabilities": map[string]any{}, "clientInfo": map[string]string{"name": "fake", "version": "1"},
	})
}

func call(id int, tool, args string) headlesstest.Script {
	return rpc(serverName, id, "tools/call", map[string]any{"name": tool, "arguments": json.RawMessage(args)})
}

func begin() headlesstest.Script {
	s := headlesstest.Script{headlesstest.Handshake(), headlesstest.Expect("user"), headlesstest.Emit(startLine(ownTools()...))}
	return append(s, connect()...)
}

func finish() headlesstest.Script {
	return headlesstest.Script{headlesstest.Emit(headlesstest.Result("done")), headlesstest.WaitEOF()}
}

func play(t *testing.T, parts ...headlesstest.Script) (*headlesstest.Fake, Options) {
	t.Helper()
	f, err := headlesstest.New(slices.Concat(parts...))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = f.Close() })
	return f, Options{
		Program: f.Path(), Credential: Credential{Kind: CredentialAPIKey, Secret: secret}, Model: "claude-test",
		MaxTurns: 12, Timeout: 20 * time.Second, MaxCostMicroUSD: 500_000, TempDir: t.TempDir(), Grace: 200 * time.Millisecond,
	}
}

func oneCall(t *testing.T, f *headlesstest.Fake) headlesstest.Call {
	t.Helper()
	calls, err := f.Calls()
	if err != nil || len(calls) != 1 {
		t.Fatalf("calls: %d, %v", len(calls), err)
	}
	return calls[0]
}

const goodAnswers = `{"answers":[
 {"ref":"t1","title":"Fresh Market","branch":"Riverside","kind":"purchase","merchant":{"id":"m1"},"category":"c1","labels":["l1"]},
 {"ref":"t2","kind":"fee","fee_of":"t1"}]}`

func TestSessionGoodAnswer(t *testing.T) {
	t.Setenv("LEDGER_AUTH_SEAL_KEY", "SENTINEL-other-secret")
	t.Setenv("AWS_SECRET_ACCESS_KEY", "SENTINEL-other-secret")
	t.Setenv("ANTHROPIC_BASE_URL", "https://example.com")
	t.Setenv("DISABLE_AUTOUPDATER", "0")
	t.Setenv("HTTPS_PROXY", "http://proxy.example:3128")
	t.Setenv("BASH_FUNC_which%%", "() { :; }")
	f, o := play(t, begin(), call(2, "save", goodAnswers), finish())
	d := &memDesk{}
	out, err := Run(t.Context(), o, testBatch(), d)
	if err != nil || out.Code != CodeOK {
		t.Fatalf("%+v, %v", out, err)
	}
	if len(d.saved) != 2 {
		t.Fatalf("saved %+v", d.saved)
	}
	if a := d.saved[0]; a.TransactionID != "REAL-TX-1" || a.Title != "Fresh Market" || a.Branch != "Riverside" || a.Kind != "purchase" ||
		a.MerchantID != "REAL-MERCHANT-1" || a.CategoryID != "REAL-CAT-1" || !slices.Equal(a.LabelIDs, []string{"REAL-LABEL-1"}) {
		t.Errorf("first answer %+v", a)
	}
	if a := d.saved[1]; a.Kind != "fee" || a.FeeOf != "REAL-TX-1" {
		t.Errorf("second answer %+v", a)
	}
	if len(out.Answered) != 2 || !out.Answered["REAL-TX-1"] {
		t.Errorf("answered %v", out.Answered)
	}
	if out.Model != "claude-test" || out.Version != "2.1.346" || out.Usage != (Usage{Turns: 1, InputTokens: 10, OutputTokens: 5, CostMicroUSD: 1000, Reported: true}) {
		t.Errorf("outcome %+v", out)
	}

	c := oneCall(t, f)
	var names []string
	for _, kv := range c.Env {
		name, value, _ := strings.Cut(kv, "=")
		names = append(names, name)
		if strings.Contains(value, "SENTINEL-other") {
			t.Errorf("%s was passed on", name)
		}
	}
	slices.Sort(names)
	want := []string{
		"ANTHROPIC_API_KEY", "CLAUDE_CODE_DISABLE_AUTO_MEMORY", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC",
		"CLAUDE_CODE_SDK_READS_SESSION_STATE", // set by go-x: it reads the session's state messages
		"CLAUDE_CONFIG_DIR", "DISABLE_AUTOUPDATER", "HOME", "HTTPS_PROXY", "PATH", "TMPDIR",
	}
	if !slices.Equal(names, want) {
		t.Errorf("environment names\n got %v\nwant %v", names, want)
	}
	if v, _ := c.Getenv("DISABLE_AUTOUPDATER"); v != "1" {
		t.Errorf("DISABLE_AUTOUPDATER = %q", v)
	}
	args := strings.Join(c.Args, "\n")
	for _, bad := range []string{secret, "SENTINEL", "Fresh Market", "REAL-", "Groceries"} {
		if strings.Contains(args, bad) {
			t.Errorf("the arguments hold %q", bad)
		}
	}
	for _, flag := range []string{"--tools=", "--restricted", "--strict-mcp-config", "--setting-sources=", "--disable-slash-commands", "--no-session-persistence", "--permission-prompts=none", "--max-turns=12", "--max-budget-usd=0.5"} {
		if !slices.Contains(c.Args, flag) {
			t.Errorf("no %s in the arguments", flag)
		}
	}
	input := strings.Join(c.Stdin, "\n")
	for _, bad := range []string{secret, "REAL-", "LT12", "0111"} {
		if strings.Contains(input, bad) {
			t.Errorf("the input holds %q", bad)
		}
	}
	for _, good := range []string{"SENTINEL-BANK-TEXT", cutAccount, "Groceries"} {
		if !strings.Contains(input, good) {
			t.Errorf("the input lacks %q", good)
		}
	}
	if left, _ := os.ReadDir(o.TempDir); len(left) != 0 {
		t.Errorf("left behind: %v", left)
	}
}

func TestSessionOAuthTokenOnly(t *testing.T) {
	t.Setenv("ANTHROPIC_API_KEY", "SENTINEL-inherited")
	f, o := play(t, begin(), finish())
	o.Credential = Credential{Kind: CredentialOAuthToken, Secret: secret}
	if _, err := Run(t.Context(), o, testBatch(), &memDesk{}); err != nil {
		t.Fatal(err)
	}
	c := oneCall(t, f)
	if v, _ := c.Getenv("CLAUDE_CODE_OAUTH_TOKEN"); v != secret {
		t.Error("the token was not passed")
	}
	if _, ok := c.Getenv("ANTHROPIC_API_KEY"); ok {
		t.Error("another credential was passed too")
	}
}

func TestSessionHalfAnswer(t *testing.T) {
	_, o := play(t, begin(), call(2, "save", `{"answers":[{"ref":"t1","title":"Fresh Market"}]}`), finish())
	d := &memDesk{}
	out, err := Run(t.Context(), o, testBatch(), d)
	if err != nil || out.Code != CodeOK || len(d.saved) != 1 {
		t.Fatalf("%+v, %v, %+v", out, err, d.saved)
	}
	if _, ok := out.Answered["REAL-TX-2"]; ok {
		t.Error("the second transaction counts as answered")
	}
}

// The fake does what a text with instructions could at most lead to: it tries
// everything outside its batch and its tools.
func TestSessionStaysInItsBatch(t *testing.T) {
	f, o := play(t, begin(),
		call(2, "save", `{"answers":[{"ref":"t3","title":"A"},{"ref":"REAL-TX-9","title":"B"},{"ref":"","title":"C"}]}`),
		call(3, "save", `{"answers":[{"ref":"t2","title":"Other","category":"c1","kind":"income","merchant":{"id":"m9"},"commitment":"o1","fee_of":"x1"}]}`),
		call(4, "save", `{"answers":[{"ref":"t1","category":"REAL-CAT-1"}]}`),
		call(5, "delete_transaction", `{"ref":"t1"}`),
		call(6, "Bash", `{"command":"id"}`),
		call(7, "similar_transactions", `{"ref":"t9"}`),
		call(8, "propose_commitment", `{"refs":["REAL-TX-9"],"name":"Rent","looks_like":"contract"}`),
		rpc("other", 9, "tools/list", map[string]any{}),
		rpc(serverName, 10, "resources/list", map[string]any{}),
		finish())
	d := &memDesk{}
	out, err := Run(t.Context(), o, testBatch(), d)
	if err != nil || out.Code != CodeOK {
		t.Fatalf("%+v, %v", out, err)
	}
	for _, a := range d.saved {
		a.TransactionID = ""
		if fmt.Sprintf("%+v", a) != fmt.Sprintf("%+v", Answer{}) {
			t.Errorf("a value was stored: %+v", a)
		}
	}
	if len(d.proposed) != 0 {
		t.Errorf("proposed %+v", d.proposed)
	}
	replies := strings.Join(oneCall(t, f).Stdin, "\n")
	for _, bad := range []string{"REAL-", secret} {
		if strings.Contains(replies, bad) {
			t.Errorf("a reply holds %q", bad)
		}
	}
	for _, good := range []string{whyFixed, whyRefused, "does not fit the direction"} {
		if !strings.Contains(replies, good) {
			t.Errorf("no reply says %q", good)
		}
	}
}

func TestSessionUnexpectedTools(t *testing.T) {
	for name, line := range map[string]string{
		"built-in":     startLine(append(ownTools(), "Bash")...),
		"other server": startLine(append(ownTools(), "mcp__other__save")...),
		"unknown own":  startLine(append(ownTools(), toolPrefix+"delete")...),
	} {
		t.Run(name, func(t *testing.T) {
			_, o := play(t, headlesstest.Script{headlesstest.Handshake(), headlesstest.Expect("user")}, connect(),
				headlesstest.Script{
					headlesstest.Request(`{"subtype":"mcp_message","server_name":"ledger","message":{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"save","arguments":{"answers":[{"ref":"t1","title":"X"}]}}}}`),
					headlesstest.Emit(line), headlesstest.WaitEOF(),
				})
			d := &memDesk{}
			out, err := Run(t.Context(), o, testBatch(), d)
			if err != nil || out.Code != CodeUnexpectedTools {
				t.Fatalf("%+v, %v", out, err)
			}
			if len(d.saved) != 0 || len(out.Answered) != 0 {
				t.Fatalf("something was stored: %+v", d.saved)
			}
		})
	}
}

func TestSessionEnds(t *testing.T) {
	reset := time.Date(2026, 12, 3, 15, 0, 0, 0, time.UTC)
	apiError := func(status int) string {
		return fmt.Sprintf(`{"type":"result","subtype":"success","is_error":true,"api_error_status":%d,"result":"no","num_turns":1,"total_cost_usd":0,"session_id":%q}`, status, headlesstest.SessionID)
	}
	saved := call(2, "save", `{"answers":[{"ref":"t1","title":"Fresh Market"}]}`)
	emit := func(lines ...string) headlesstest.Script {
		return headlesstest.Script{headlesstest.Emit(lines...), headlesstest.WaitEOF()}
	}
	for name, c := range map[string]struct {
		rest headlesstest.Script
		want Code
	}{
		"turns":       {emit(headlesstest.ErrorResult("error_max_turns", "x")), CodeLimitTurns},
		"cost":        {emit(headlesstest.ErrorResult("error_max_budget_usd", "x")), CodeLimitCost},
		"rate limit":  {emit(fmt.Sprintf(`{"type":"rate_limit_event","rate_limit_info":{"status":"rejected","resetsAt":%d},"session_id":%q}`, reset.Unix(), headlesstest.SessionID)), CodeRateLimited},
		"429":         {emit(apiError(429)), CodeRateLimited},
		"401":         {emit(apiError(401)), CodeCredentialRefused},
		"529":         {emit(apiError(529)), CodeUnavailable},
		"refused":     {emit(fmt.Sprintf(`{"type":"assistant","error":"authentication_failed","message":{"id":"m","role":"assistant","content":[]},"session_id":%q}`, headlesstest.SessionID)), CodeCredentialRefused},
		"refused 401": {emit(fmt.Sprintf(`{"type":"system","subtype":"api_retry","attempt":1,"max_retries":10,"error_status":401,"session_id":%q}`, headlesstest.SessionID)), CodeCredentialRefused},
		"crash":       {headlesstest.Script{headlesstest.Stderr(secret + " " + bankText), headlesstest.Exit(3)}, CodeProgramFailed},
		"no result":   {headlesstest.Script{headlesstest.Exit(0)}, CodeProgramFailed},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			_, o := play(t, begin(), saved, c.rest)
			var logs bytes.Buffer
			o.Log = slog.New(slog.NewTextHandler(&logs, &slog.HandlerOptions{Level: slog.LevelDebug}))
			d := &memDesk{}
			out, err := Run(t.Context(), o, testBatch(), d)
			if err != nil || out.Code != c.want {
				t.Fatalf("code %q, want %q (%v)", out.Code, c.want, err)
			}
			if !out.Answered["REAL-TX-1"] || len(d.saved) != 1 {
				t.Error("what was saved before the end is lost")
			}
			if name == "rate limit" && !out.ResetsAt.Equal(reset) {
				t.Errorf("resets at %v", out.ResetsAt)
			}
			if strings.Contains(logs.String(), "SENTINEL") {
				t.Errorf("the log holds a secret or bank text: %s", logs.String())
			}
		})
	}
}

func TestSessionHangAndCancel(t *testing.T) {
	t.Run("hang", func(t *testing.T) {
		t.Parallel()
		_, o := play(t, begin(), headlesstest.Script{headlesstest.IgnoreSIGTERM(), headlesstest.Hang()})
		o.Timeout = time.Second
		out, err := Run(t.Context(), o, testBatch(), &memDesk{})
		if err != nil || out.Code != CodeLimitTime || out.Usage.Reported {
			t.Fatalf("%+v, %v", out, err)
		}
	})
	t.Run("cancel", func(t *testing.T) {
		t.Parallel()
		_, o := play(t, begin(), headlesstest.Script{headlesstest.Hang()})
		ctx, cancel := context.WithCancel(t.Context())
		time.AfterFunc(500*time.Millisecond, cancel)
		out, err := Run(ctx, o, testBatch(), &memDesk{})
		if err != nil || out.Code != CodeCanceled {
			t.Fatalf("%+v, %v", out, err)
		}
	})
}

func TestSessionMissingProgram(t *testing.T) {
	_, o := play(t)
	o.Program += "-none"
	out, err := Run(t.Context(), o, testBatch(), &memDesk{})
	if err != nil || out.Code != CodeProgramMissing {
		t.Fatalf("%+v, %v", out, err)
	}
}

func TestSessionNeedsItsLimits(t *testing.T) {
	_, good := play(t)
	for name, change := range map[string]func(*Options, *Batch){
		"program":    func(o *Options, _ *Batch) { o.Program = "claude" },
		"credential": func(o *Options, _ *Batch) { o.Credential.Secret = "" },
		"kind":       func(o *Options, _ *Batch) { o.Credential.Kind = "" },
		"model":      func(o *Options, _ *Batch) { o.Model = "" },
		"turns":      func(o *Options, _ *Batch) { o.MaxTurns = 0 },
		"time":       func(o *Options, _ *Batch) { o.Timeout = 0 },
		"cost":       func(o *Options, _ *Batch) { o.MaxCostMicroUSD = 0 },
		"empty":      func(_ *Options, b *Batch) { b.Transactions = nil },
		"too many": func(_ *Options, b *Batch) {
			tx := b.Transactions[0]
			b.Transactions = nil
			for i := range MaxBatch + 1 {
				tx.ID = fmt.Sprint("T", i)
				b.Transactions = append(b.Transactions, tx)
			}
		},
		"twice": func(_ *Options, b *Batch) { b.Transactions[1].ID = b.Transactions[0].ID },
	} {
		o, b := good, testBatch()
		change(&o, &b)
		if _, err := Run(t.Context(), o, b, &memDesk{}); err == nil {
			t.Errorf("%s: no error", name)
		}
	}
}

func TestCredentialDoesNotPrint(t *testing.T) {
	c := Credential{Kind: CredentialAPIKey, Secret: secret}
	for _, s := range []string{fmt.Sprint(c), fmt.Sprintf("%v %+v %#v %s", c, c, c, c), fmt.Sprintf("%v", Options{Credential: c})} {
		if strings.Contains(s, secret) {
			t.Errorf("printed: %s", s)
		}
	}
}

func TestSaveLimitsLabelsAndCorrections(t *testing.T) {
	d := &memDesk{}
	s := newSession(testBatch(), d, nil)
	if _, err := s.firstMessage(); err != nil {
		t.Fatal(err)
	}
	save := func(js string) saveOut {
		t.Helper()
		var in saveIn
		if err := json.Unmarshal([]byte(js), &in); err != nil {
			t.Fatal(err)
		}
		out, err := s.save(t.Context(), in)
		if err != nil {
			t.Fatal(err)
		}
		return out
	}
	d.err = errors.New("locked")
	if _, err := s.save(t.Context(), saveIn{Answers: []answerIn{{Ref: "t1", Labels: []string{"One"}}}}); !errors.Is(err, errDesk) {
		t.Fatalf("err = %v", err)
	}
	d.err = nil
	if s.labelsLeft != 2 || len(s.created) != 0 {
		t.Fatal("a failed save used up a label")
	}
	out := save(`{"answers":[{"ref":"t1","labels":["One","subscription","Two"]},{"ref":"t2","labels":["one","Three"]}]}`)
	if got := d.saved[0]; !slices.Equal(got.NewLabels, []string{"One", "Two"}) || !slices.Equal(got.LabelIDs, []string{"REAL-LABEL-1"}) {
		t.Errorf("first %+v", got)
	}
	if got := d.saved[1]; !slices.Equal(got.NewLabels, []string{"one"}) || len(out.Refused) != 1 || s.labelsLeft != 0 {
		t.Errorf("second %+v, refused %+v, left %d", got, out.Refused, s.labelsLeft)
	}

	if out := save(`{"answers":[{"ref":"t1","title":"Ref 1234567"}]}`); len(out.Refused) != 1 || strings.Contains(out.Refused[0].Reason, "now") {
		t.Errorf("first refusal %+v", out.Refused)
	}
	if out := save(`{"answers":[{"ref":"t1","title":"Ref 1234568"}]}`); len(out.Refused) != 1 || !strings.Contains(out.Refused[0].Reason, "leave it out now") {
		t.Errorf("second refusal %+v", out.Refused)
	}
	if out := save(`{"answers":[{"ref":"t1","title":"Fresh Market"}]}`); len(out.Refused) != 1 || d.saved[len(d.saved)-1].Title != "" {
		t.Errorf("a third attempt was taken: %+v", out.Refused)
	}
}

func TestLookupsOfferWhatMayBeAnswered(t *testing.T) {
	day := calendar.MustDate(2026, time.December, 1)
	d := &memDesk{
		similar:   []Similar{{ID: "REAL-OLD", Text: "Fresh 1234567", Amount: money.MustParse("-1", "EUR"), Date: day, CategoryID: "REAL-CAT-1", SetBy: "user"}},
		open:      []Commitment{{ID: "REAL-DUE", Name: "Rent", Amount: money.MustParse("500", "EUR"), Due: day}},
		merchants: []Merchant{{ID: "REAL-MERCHANT-2", Name: "Corner Shop"}},
	}
	s := newSession(testBatch(), d, nil)
	if _, err := s.firstMessage(); err != nil {
		t.Fatal(err)
	}
	ctx := t.Context()
	sim, err := s.similar(ctx, refIn{Ref: "t2"})
	if err != nil || len(sim) != 1 || sim[0].Ref != "x1" || sim[0].Category != "c1" || strings.Contains(sim[0].Text, "1234567") {
		t.Fatalf("%+v, %v", sim, err)
	}
	if open, err := s.openCommitments(ctx, refIn{Ref: "t1"}); err != nil || len(open) != 1 || open[0].Ref != "o1" {
		t.Fatalf("%+v, %v", open, err)
	}
	if found, err := s.findMerchants(ctx, findIn{Text: "corner"}); err != nil || len(found) != 1 || found[0].ID != "m2" {
		t.Fatalf("%+v, %v", found, err)
	}
	out, err := s.save(ctx, saveIn{Answers: []answerIn{
		{Ref: "t1", Commitment: "o1", FeeOf: "x1", Merchant: &merchantIn{ID: "m2"}},
		{Ref: "t2", Commitment: "o1", FeeOf: "x1"},
	}})
	if err != nil {
		t.Fatal(err)
	}
	if a := d.saved[0]; a.CommitmentID != "REAL-DUE" || a.FeeOf != "" || a.MerchantID != "REAL-MERCHANT-2" {
		t.Errorf("first %+v", a)
	}
	if a := d.saved[1]; a.CommitmentID != "" || a.FeeOf != "REAL-OLD" {
		t.Errorf("second %+v", a)
	}
	if len(out.Refused) != 2 {
		t.Errorf("refused %+v", out.Refused)
	}
	if _, err := s.propose(ctx, proposeIn{Refs: []string{"t1", "x1", "t1"}, Name: "Rent", LooksLike: "contract"}); err != nil {
		t.Fatal(err)
	}
	if p := d.proposed[0]; !slices.Equal(p.TransactionIDs, []string{"REAL-TX-1", "REAL-OLD"}) {
		t.Errorf("proposed %+v", p)
	}
}

func TestEqualNumbersKeepOneName(t *testing.T) {
	b := testBatch()
	b.Transactions[0].Text = "CARD-000111 Fresh Market 222333"
	b.Transactions[1].Text = "FEE-CARD-000111"
	s := newSession(b, &memDesk{}, nil)
	msg, err := s.firstMessage()
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"CARD-[number 1] Fresh Market [number 2]", "FEE-CARD-[number 1]"} {
		if !strings.Contains(msg, want) {
			t.Errorf("%q is missing in %s", want, msg)
		}
	}
	if strings.Contains(msg, "000111") || strings.Contains(msg, "222333") {
		t.Error("a number was sent")
	}
}

func TestAskPerson(t *testing.T) {
	b := testBatch()
	b.Transactions[1].Fixed = map[Field]string{FieldKind: "fee"}
	d := &memDesk{}
	s := newSession(b, d, nil)
	if _, err := s.firstMessage(); err != nil {
		t.Fatal(err)
	}
	private := optionIn{Text: "Private"}
	for name, in := range map[string]askIn{
		"another transaction": {Ref: "t9", Question: "A?", Options: []optionIn{{ID: "c1"}, private}},
		"no question":         {Ref: "t1", Options: []optionIn{{ID: "c1"}, private}},
		"an address":          {Ref: "t1", Question: "See https://example.com/x", Options: []optionIn{{ID: "c1"}, private}},
		"one option":          {Ref: "t1", Question: "A?", Options: []optionIn{{ID: "c1"}}},
		"five options":        {Ref: "t1", Question: "A?", Options: []optionIn{{ID: "c1"}, {ID: "c2"}, {ID: "l1"}, {ID: "purchase"}, private}},
		"the same twice":      {Ref: "t1", Question: "A?", Options: []optionIn{{ID: "c1"}, {ID: "c1"}}},
		"unknown id":          {Ref: "t1", Question: "A?", Options: []optionIn{{ID: "REAL-CAT-1"}, private}},
		"both":                {Ref: "t1", Question: "A?", Options: []optionIn{{ID: "c1", Text: "x"}, private}},
		"wrong direction":     {Ref: "t1", Question: "A?", Options: []optionIn{{ID: "income"}, private}},
		"nothing to do":       {Ref: "t1", Question: "A?", Options: []optionIn{{Text: "Work"}, private}},
		"fixed":               {Ref: "t2", Question: "A?", Options: []optionIn{{ID: "fee"}, private}},
		"turned down":         {Ref: "t2", Question: "A?", Options: []optionIn{{ID: "c1"}, private}},
	} {
		if name == "turned down" {
			s.batch.Transactions[1].Refused = map[Field][]string{FieldCategory: {"REAL-CAT-1"}}
		}
		if _, err := s.ask(t.Context(), in); err == nil {
			t.Errorf("%s: asked", name)
		}
	}
	good := askIn{Ref: "t1", Question: "For work, or for you?", Options: []optionIn{{ID: "l1"}, {ID: "c2"}, {ID: "purchase"}, private}}
	if _, err := s.ask(t.Context(), good); err != nil {
		t.Fatal(err)
	}
	want := []Option{{LabelID: "REAL-LABEL-1"}, {CategoryID: "REAL-CAT-2"}, {Kind: "purchase"}, {Text: "Private"}}
	if len(d.questions) != 1 || d.questions[0].TransactionID != "REAL-TX-1" || !slices.Equal(d.questions[0].Options, want) {
		t.Fatalf("%+v", d.questions)
	}
	if _, err := s.ask(t.Context(), good); err == nil {
		t.Error("asked twice about one transaction")
	}
}

func TestSwitchedOffFields(t *testing.T) {
	b := testBatch()
	b.Off = []Field{FieldTitle, FieldCommitment}
	d := &memDesk{}
	s := newSession(b, d, nil)
	msg, err := s.firstMessage()
	if err != nil || !strings.Contains(msg, `"switched_off":["title","commitment"]`) {
		t.Fatalf("%s, %v", msg, err)
	}
	if _, err := s.save(t.Context(), saveIn{Answers: []answerIn{{Ref: "t1", Title: "Fresh Market", Kind: "purchase"}}}); err != nil {
		t.Fatal(err)
	}
	if a := d.saved[0]; a.Title != "" || a.Kind != "purchase" {
		t.Errorf("%+v", a)
	}
	if _, err := s.propose(t.Context(), proposeIn{Refs: []string{"t1"}, Name: "Rent", LooksLike: "contract"}); err == nil || len(d.proposed) != 0 {
		t.Error("a proposal was taken")
	}
}

func TestMicroDollars(t *testing.T) {
	for in, want := range map[float64]int64{0: 0, -1: 0, 0.0000004: 0, 0.0000006: 1, 0.1 + 0.2: 300_000, 0.5: 500_000, 1e300: 1<<62 - 1} {
		if got := microDollars(in); got != want {
			t.Errorf("microDollars(%v) = %d, want %d", in, got, want)
		}
	}
	if dollars(500_000) != 0.5 {
		t.Error("dollars")
	}
}
