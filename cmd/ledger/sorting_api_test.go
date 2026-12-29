package main

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/assistant"
)

// standInAssistant takes the place of the program and of a session with it.
type standInAssistant struct {
	// answer says what is saved for each transaction, or ask what is asked.
	answer func(assistant.Transaction) assistant.Answer
	ask    func(assistant.Transaction) assistant.Question
	// sent holds the text of every transaction that a session was given.
	sent []string
	// stop ends every run at once, as a refusal of the provider does.
	stop assistant.Code
}

func (*standInAssistant) Acquire(context.Context, string) (string, func(), error) {
	return "/program", func() {}, nil
}
func (*standInAssistant) Installed() string { return "" }
func (*standInAssistant) Retry()            {}

func (s *standInAssistant) Read(ctx context.Context, book assistant.Book, o assistant.Options, _ assistant.Limits, most int, _ func() time.Time) (assistant.Result, error) {
	var res assistant.Result
	if s.stop != assistant.CodeOK {
		res.Stop = s.stop
		return res, nil
	}
	for res.Asked < most {
		b, err := book.Next(ctx, min(20, most-res.Asked))
		if err != nil || len(b.Transactions) == 0 {
			return res, err
		}
		id, desk, err := book.Begin(ctx, assistant.Start{Model: o.Model, Version: "test", MaxCostMicroUSD: 1000}, b)
		if err != nil {
			return res, err
		}
		var answers []assistant.Answer
		out := assistant.Outcome{Answered: map[string]bool{}, Asked: map[string]bool{}}
		for _, t := range b.Transactions {
			s.sent = append(s.sent, t.Text)
			if s.ask != nil {
				if err := desk.Ask(ctx, s.ask(t)); err != nil {
					return res, err
				}
				out.Asked[t.ID] = true
				continue
			}
			answers = append(answers, s.answer(t))
			out.Answered[t.ID] = true
		}
		if _, err := desk.Save(ctx, answers); err != nil {
			return res, err
		}
		if err := book.End(ctx, id, b, out); err != nil {
			return res, err
		}
		res.Asked += len(b.Transactions)
		res.Read += len(out.Answered)
	}
	return res, nil
}

func body(t *testing.T, v any) string {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

// sortingRig drives the sorting routes as an administrator.
type sortingRig struct {
	bankCall
	f   *apiFixture
	ids map[string]string // the bank's text -> transaction, the last one of several
}

func newSortingRig(t *testing.T) sortingRig {
	t.Helper()
	f := newAPIFixture(t)
	r := sortingRig{f: f, bankCall: bankCall{t: t, f: f, hdr: f.signIn(t, "alice")}, ids: map[string]string{}}
	importFakeBank(t, f)
	for _, x := range r.items("/api/v1/transactions?limit=200") {
		name := x["description"].(string)
		if r.ids[name] != "" {
			name += " 2"
		}
		r.ids[name] = x["id"].(string)
	}
	return r
}

// want sends a request and fails on another status.
func (r sortingRig) want(status int, method, path string, in any, extra ...string) map[string]any {
	r.t.Helper()
	b := ""
	if in != nil {
		b = body(r.t, in)
	}
	code, m, _ := r.do(method, "/api/v1"+path, b, extra...)
	if code != status {
		r.t.Fatalf("%s %s %s: %d %v, want %d", method, path, b, code, m, status)
	}
	return m
}

// refused checks the code of a refusal and returns its body.
func (r sortingRig) refused(status int, code, method, path string, in any, extra ...string) map[string]any {
	r.t.Helper()
	m := r.want(status, method, path, in, extra...)
	if m["code"] != code {
		r.t.Fatalf("%s %s: %v, want %s", method, path, m, code)
	}
	return m
}

func (r sortingRig) items(path string) []map[string]any {
	r.t.Helper()
	code, m, _ := r.do("GET", path, "")
	if code != 200 {
		r.t.Fatalf("GET %s: %d %v", path, code, m)
	}
	var out []map[string]any
	for _, x := range asList(r.t, m["items"]) {
		out = append(out, asMap(r.t, x))
	}
	return out
}

// run starts a run over what its preview counts and waits for its end.
func (r sortingRig) run(in map[string]any) map[string]any {
	r.t.Helper()
	in["confirmed"] = r.want(200, "POST", "/sorting-runs/preview", in)["transactions"]
	run := r.want(202, "POST", "/sorting-runs", in)
	for range 500 {
		if run = r.want(200, "GET", "/sorting-runs/"+run["id"].(string), nil); run["state"] != "running" {
			return run
		}
		time.Sleep(10 * time.Millisecond)
	}
	r.t.Fatalf("the run does not end: %v", run)
	return nil
}

func (r sortingRig) category(text string) any {
	r.t.Helper()
	c, _ := r.want(200, "GET", "/organisation/transaction/"+r.ids[text], nil)["category"].(map[string]any)
	d, _ := c["category"].(map[string]any)
	return d["id"]
}

func (r sortingRig) create(path, name string) string {
	r.t.Helper()
	return r.want(201, "POST", path, map[string]any{"name": name})["id"].(string)
}

func euros(amount string) map[string]any { return map[string]any{"amount": amount, "currency": "EUR"} }

type obj = map[string]any

// TestSortingRulesAPI follows a correction from the rule it makes over the
// amount that tells two categories apart to a run that is undone (ADR-0123).
func TestSortingRulesAPI(t *testing.T) {
	r := newSortingRig(t)
	snacks, fuel := r.create("/categories", "Snacks"), r.create("/categories", "Fuel")
	for _, text := range []string{"COFFEE KIOSK", "COFFEE KIOSK 2", "CARD PURCHASE LONDON"} {
		r.want(200, "PUT", "/transactions/"+r.ids[text]+"/merchant/review", obj{"decision": "corrected", "name": "Corner Station"})
	}
	set := func(text, category string) obj {
		t.Helper()
		m := r.want(200, "PUT", "/organisation/transaction/"+r.ids[text]+"/category", obj{"category_id": category})
		return asMap(t, m["remembered"])
	}

	got := set("COFFEE KIOSK", snacks)
	learned := asMap(t, got["rule"])
	if learned["made_by"] != "learned" || learned["merchant_name"] != "Corner Station" || asMap(t, learned["set"])["category_id"] != snacks || len(asList(t, got["proposed"])) != 0 {
		t.Fatalf("the first choice: %v", got)
	}
	got = set("CARD PURCHASE LONDON", fuel)
	two := asList(t, got["proposed"])
	if got["rule"] != nil || len(two) != 2 || got["limit"] == nil || fmt.Sprint(got["replaces"]) != "["+learned["id"].(string)+"]" {
		t.Fatalf("the second, different choice: %v", got)
	}
	// A category that a person sets elsewhere teaches nothing.
	if m := r.want(200, "PUT", "/organisation/transaction/"+r.ids["RENT 2026-10"]+"/category", obj{"category_id": fuel}); m["remembered"] != nil {
		t.Errorf("a payment without a merchant: %v", m["remembered"])
	}

	preview := r.want(200, "POST", "/sorting-rules/preview", obj{"rules": two, "replaces": got["replaces"]})
	if preview["changes"] != 1.0 || len(asList(t, preview["items"])) != 3 || preview["limit"] == nil || preview["truncated"] != false {
		t.Errorf("preview: %v", preview)
	}
	made := asList(t, r.want(201, "POST", "/sorting-rules", obj{"rules": two, "replaces": got["replaces"]})["items"])
	if rules := r.items("/api/v1/sorting-rules"); len(made) != 2 || len(rules) != 2 {
		t.Fatalf("rules: %v", rules)
	}
	small := asMap(t, made[0])
	merchant := asMap(t, small["match"])["merchant_id"].(string)
	in := func(match, set obj) obj { return obj{"match": match, "set": set} }
	m := r.refused(409, "sorting_rule_conflict", "POST", "/sorting-rules", in(obj{"merchant_id": merchant, "amount_from": euros("1")}, obj{"category_id": fuel}))
	if ref := asMap(t, asList(t, m["sorting_rules"])[0]); ref["id"] != small["id"] || ref["match"] == nil {
		t.Errorf("the other rule: %v", m)
	}
	for _, bad := range []obj{
		in(obj{"merchant_id": merchant, "words": "kiosk"}, obj{"category_id": fuel}),
		in(obj{"words": "kiosk", "amount_from": obj{"amount": 5, "currency": "EUR"}}, obj{"category_id": fuel}),
		in(obj{"words": "kiosk", "amount_from": euros("5"), "amount_below": euros("5")}, obj{"category_id": fuel}),
		in(obj{"words": "kiosk", "other": 1}, obj{"category_id": fuel}),
		in(obj{"words": "kiosk"}, obj{}),
		{"match": nil, "set": obj{"category_id": fuel}},
		{"rules": []obj{}},
	} {
		r.refused(400, "validation_failed", "POST", "/sorting-rules", bad)
	}

	// A category that a rule uses is deleted with a replacement, which takes
	// the rule over; merging moves the rule of a merchant.
	m = r.refused(409, "definition_in_use", "DELETE", "/categories/"+fuel, nil, "If-Match", "\"1\"")
	if len(asList(t, m["sorting_rules"])) != 1 || !strings.Contains(m["message"].(string), "used by 1 sorting rule: ") && !strings.Contains(m["message"].(string), "and used by 1 sorting rule: ") {
		t.Errorf("the rules in use: %v", m)
	}
	diesel := r.create("/categories", "Diesel")
	if m = r.want(200, "DELETE", "/categories/"+fuel+"?reassign_to="+diesel, nil, "If-Match", "\"1\""); m["reassigned"] != 2.0 || m["sorting_rules"] != 1.0 {
		t.Errorf("delete with a replacement: %v", m)
	}
	fuel = diesel
	if rules := r.items("/api/v1/sorting-rules?category_id=" + fuel); len(rules) != 1 || rules[0]["version"] != 2.0 {
		t.Errorf("the moved rule: %v", rules)
	}
	lone := r.want(201, "POST", "/merchants", obj{"display_name": "Lone Shop"})["id"].(string)
	kept := r.want(201, "POST", "/sorting-rules", in(obj{"merchant_id": lone}, obj{"category_id": fuel}))
	if m = r.refused(409, "sorting_rule_in_use", "DELETE", "/merchants/"+lone, nil, "If-Match", "\"1\""); !strings.Contains(m["message"].(string), "merge it into another merchant") || len(asList(t, m["sorting_rules"])) != 1 {
		t.Errorf("a merchant in use: %v", m)
	}
	r.want(204, "DELETE", "/sorting-rules/"+kept["id"].(string), nil, "If-Match", "\"1\"")
	into := r.want(201, "POST", "/merchants", obj{"display_name": "Corner Station Group"})
	r.want(200, "POST", "/merchants/"+into["id"].(string)+"/merge", obj{"merchant_id": merchant}, "If-Match", "\"1\"")
	if n := len(r.items("/api/v1/sorting-rules?merchant_id=" + into["id"].(string))); n != 2 {
		t.Errorf("%d rules moved with the merchant, want 2", n)
	}

	// The stored payments change only in a run, up to the confirmed number.
	if r.category("COFFEE KIOSK 2") != nil {
		t.Fatal("a rule changed a stored payment by itself")
	}
	r.refused(400, "validation_failed", "POST", "/sorting-runs", obj{"kind": "rules"})
	run := r.run(obj{"kind": "rules"})
	if run["state"] != "finished" || run["changed"] != 1.0 || r.category("COFFEE KIOSK 2") != snacks || r.category("CARD PURCHASE LONDON") != fuel {
		t.Fatalf("the run: %v", run)
	}
	path := "/sorting-runs/" + run["id"].(string)
	changes := r.items("/api/v1" + path + "/changes")
	if len(changes) != 1 || changes[0]["transaction_id"] != r.ids["COFFEE KIOSK 2"] || changes[0]["field"] != "category" || changes[0]["stands"] != true {
		t.Errorf("changes: %v", changes)
	}
	res := r.want(200, "GET", "/sorting-results?month=2026-10&by=rule", nil)
	if c := asMap(t, res["counts"]); c["rules"] != 1.0 || c["person"] != 3.0 || len(asList(t, res["items"])) != 1 {
		t.Errorf("results: %v", res)
	}
	r.refused(409, "sorting_run_ended", "POST", path+"/stop", obj{})
	r.refused(400, "validation_failed", "POST", path+"/undo", obj{"field": "category"})
	if u := r.want(200, "POST", path+"/undo", obj{"transaction_id": r.ids["COFFEE KIOSK 2"], "field": "category"}); u["restored"] != 1.0 || r.category("COFFEE KIOSK 2") != nil {
		t.Errorf("undo: %v", u)
	}
	r.refused(409, "already_undone", "POST", path+"/undo", obj{"transaction_id": r.ids["COFFEE KIOSK 2"], "field": "category"})
	r.refused(409, "nothing_to_sort", "POST", "/sorting-runs", obj{"kind": "rules", "confirmed": 1})

	rule := r.items("/api/v1/sorting-rules")[0]
	item := "/sorting-rules/" + rule["id"].(string)
	r.refused(409, "version_conflict", "PATCH", item, obj{"enabled": false, "version": 9})
	if m = r.want(200, "PATCH", item, obj{"enabled": false, "version": rule["version"]}); m["enabled"] != false || m["made_by"] != "person" || fmt.Sprint(m["match"]) != fmt.Sprint(rule["match"]) {
		t.Errorf("patch: %v", m)
	}
	r.want(204, "DELETE", item, nil, "If-Match", fmt.Sprintf("%q", fmt.Sprint(m["version"])))
	r.want(404, "GET", item, nil)
	if strings.Contains(r.f.log.String(), "Corner Station") {
		t.Error("the log names a merchant")
	}
}

// TestSortingGrants checks the grants a route needs beside its own.
func TestSortingGrants(t *testing.T) {
	r := newSortingRig(t)
	as := func(grants string) sortingRig {
		c := r
		c.hdr = map[string]string{"X-Test-User": r.f.ids["alice"], "X-Test-Token-Grants": grants}
		return c
	}
	try := obj{"rules": []obj{{"match": obj{"words": "kiosk"}, "set": obj{"title": "Kiosk"}}}}
	as("sorting:write").refused(403, "forbidden", "POST", "/sorting-rules/preview", try)
	as("sorting:write,banking:read").want(200, "POST", "/sorting-rules/preview", try)
	as("sorting:read").refused(403, "forbidden", "GET", "/sorting-results", nil)
	as("sorting:read").refused(403, "forbidden", "GET", "/assistant/questions", nil)
	as("sorting:read").refused(403, "forbidden", "GET", "/sorting-runs/"+fakeID+"/changes", nil)
	as("sorting:read,banking:read").want(404, "GET", "/sorting-runs/"+fakeID+"/changes", nil)
	as("organisation:write").refused(403, "forbidden", "POST", "/transactions/"+r.ids["COFFEE KIOSK"]+"/question/answer", obj{"option": 0})
	as("sorting:write").refused(403, "forbidden", "POST", "/sorting-runs", obj{"kind": "assistant", "confirmed": 1})
	as("sorting:write").refused(403, "forbidden", "POST", "/sorting-runs/preview", obj{"kind": "assistant"})
	as("integrations:write").refused(403, "root_token_required", "POST", "/assistant/consent", obj{"fields": []string{"amount"}, "text_version": 1})
}

// TestAssistantAPI switches the assistant on, agrees to its list, lets it read
// old transactions and answers a question (ADR-0122).
func TestAssistantAPI(t *testing.T) {
	r := newSortingRig(t)
	const key = "not-a-real-api-key"
	state := func(reason string) obj {
		t.Helper()
		m := r.want(200, "GET", "/assistant", nil)
		if m["reason"] != reason {
			t.Fatalf("the assistant is %v, want %s", m, reason)
		}
		return m
	}
	state("off")
	group := r.want(200, "GET", "/settings/assistant", nil)
	r.want(200, "PATCH", "/settings/assistant", obj{"enabled": true, "api_key": key}, "If-Match", fmt.Sprintf("%q", fmt.Sprint(group["version"])))
	if m := state("no_consent"); m["key_set"] != true || m["token_set"] != false {
		t.Errorf("state: %v", m)
	}
	r.refused(409, "assistant_not_ready", "POST", "/sorting-runs", obj{"kind": "assistant", "confirmed": 1})

	terms := r.want(200, "GET", "/assistant/consent", nil)
	var fields []any
	for _, x := range asList(t, terms["sends"]) {
		fields = append(fields, asMap(t, x)["id"])
	}
	r.refused(409, "assistant_consent_changed", "POST", "/assistant/consent", obj{"fields": fields[1:], "text_version": terms["text_version"]})
	if m := r.want(200, "POST", "/assistant/consent", obj{"fields": fields, "text_version": terms["text_version"]}); m["covers"] != true || m["consent"] == nil {
		t.Errorf("consent: %v", m)
	}
	if m := asMap(t, state("ready")["waiting"]); m["new"] != 0.0 || m["old"] != 9.0 {
		t.Errorf("waiting: %v", m)
	}

	food := r.create("/categories", "Food")
	r.f.assistant.answer = func(x assistant.Transaction) assistant.Answer {
		return assistant.Answer{TransactionID: x.ID, Title: "Read by the assistant", CategoryID: food}
	}
	run := r.run(obj{"kind": "assistant", "from": "2026-10-29"})
	if run["state"] != "finished" || run["done"] != 3.0 || len(r.f.assistant.sent) != 3 || r.category("INTEREST") != food {
		t.Fatalf("the run: %v, sent %v", run, r.f.assistant.sent)
	}
	if u := r.want(200, "POST", "/sorting-runs/"+run["id"].(string)+"/undo", obj{}); u["restored"] != 6.0 || r.category("INTEREST") != nil {
		t.Errorf("undo: %v", u)
	}

	r.f.assistant.ask = func(x assistant.Transaction) assistant.Question {
		return assistant.Question{TransactionID: x.ID, Text: "What was this?", Options: []assistant.Option{{CategoryID: food}, {Text: "Something else"}}}
	}
	run = r.run(obj{"kind": "assistant", "from": "2026-10-07"})
	open := r.items("/api/v1/assistant/questions")
	if run["state"] != "finished" || len(open) != 3 {
		t.Fatalf("the questions: %v %v", run, open)
	}
	// The list carries the same question with its answers in the same order, and says who waits.
	shown := func(name string) obj {
		return asMap(t, r.want(200, "GET", "/transactions/"+r.ids[name], nil)["presentation"])
	}
	asked := shown("COFFEE KIOSK")
	q := asMap(t, asked["question"])
	opts := asList(t, q["options"])
	if asked["reading"] != "asked" || q["text"] != "What was this?" || len(opts) != 2 || asMap(t, opts[0])["category_id"] != food || asMap(t, opts[0])["name"] != "Food" || asMap(t, opts[1])["text"] != "Something else" {
		t.Errorf("the question at the transaction: %v", asked)
	}
	answer := "/transactions/" + r.ids["COFFEE KIOSK"] + "/question/answer"
	r.refused(400, "validation_failed", "POST", answer, obj{"option": 2})
	if m := r.want(200, "POST", answer, obj{"option": 0}); asMap(t, m["option"])["id"] != food || asMap(t, m["option"])["name"] != "Food" || r.category("COFFEE KIOSK") != food {
		t.Errorf("answer: %v", m)
	}
	r.refused(409, "question_answered", "POST", answer, obj{"option": 0})
	if p := shown("COFFEE KIOSK"); p["question"] != nil || p["reading"] != "read" {
		t.Errorf("the answered question is still shown: %v", p)
	}
	// The category that a person picks elsewhere closes a question too.
	r.want(200, "PUT", "/organisation/transaction/"+r.ids["COFFEE KIOSK 2"]+"/category", obj{"category_id": food})
	if open = r.items("/api/v1/assistant/questions"); len(open) != 1 {
		t.Errorf("open questions: %v", open)
	}
	r.want(200, "POST", "/assistant/consent/revoke", nil)
	state("no_consent")
	if l := r.f.log.String(); strings.Contains(l, key) || strings.Contains(l, "KIOSK") || strings.Contains(l, "Food") {
		t.Error("the log holds the key, a text of the bank or a name")
	}
}
