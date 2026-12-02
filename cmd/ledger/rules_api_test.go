package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"
)

type ruleResp struct {
	ID         string  `json:"id"`
	Name       string  `json:"name"`
	Expression string  `json:"expression"`
	Purpose    string  `json:"purpose"`
	Confirming bool    `json:"confirming"`
	Priority   int     `json:"priority"`
	Enabled    bool    `json:"enabled"`
	Archived   bool    `json:"archived"`
	ArchivedAt *string `json:"archived_at"`
	Version    int64   `json:"version"`
	LastRun    *struct {
		At          string   `json:"at"`
		RuleVersion int64    `json:"rule_version"`
		Outcome     string   `json:"outcome"`
		Evaluated   *int     `json:"evaluated"`
		Matched     *int     `json:"matched"`
		Errors      *int     `json:"errors"`
		Reasons     []string `json:"reasons"`
	} `json:"last_run"`
}

const fragment = "SECRET-PAYEE-FRAGMENT"

func (f *apiFixture) ruleCall(t *testing.T, method, path, body string, version int64, hdr map[string]string) (int, []byte) {
	t.Helper()
	h := map[string]string{}
	for k, v := range hdr {
		h[k] = v
	}
	if version > 0 {
		h["If-Match"] = fmt.Sprintf(`"%d"`, version)
	}
	rec := f.do(method, path, body, h)
	return rec.Code, rec.Body.Bytes()
}

func (f *apiFixture) ordinaryRulesToken() map[string]string {
	return map[string]string{"X-Test-User": f.ids["alice"], "X-Test-Token-Grants": "rules:write,rules:read"}
}

func decodeRule(t *testing.T, code int, body []byte, want int) ruleResp {
	t.Helper()
	if code != want {
		t.Fatalf("status %d, want %d: %s", code, want, body)
	}
	var r ruleResp
	if err := json.Unmarshal(body, &r); err != nil {
		t.Fatal(err)
	}
	return r
}

func TestRulesAPICrudValidationAndAudit(t *testing.T) {
	f := newAPIFixture(t)
	admin, reader := f.admin(), map[string]string{"X-Test-User": f.ids["bob"]}

	// Rules are administrators' only: expressions may hold bank-text fragments.
	if code, _ := f.ruleCall(t, "GET", "/api/v1/rules", "", 0, reader); code != 403 {
		t.Errorf("read-only list: %d", code)
	}
	if code, _ := f.ruleCall(t, "POST", "/api/v1/rules", `{"name":"x","expression":"true"}`, 0, reader); code != 403 {
		t.Errorf("read-only create: %d", code)
	}

	code, body := f.ruleCall(t, "POST", "/api/v1/rules", `{"name":"  Streaming  rule ","expression":"lowercase(tx.description) contains '`+strings.ToLower(fragment)+`'"}`, 0, admin)
	r := decodeRule(t, code, body, 201)
	if r.Name != "Streaming rule" || r.Purpose != "matching" || r.Confirming || r.Priority != 100 || !r.Enabled || r.Archived || r.Version != 1 {
		t.Fatalf("created %+v", r)
	}

	// Validation: structured errors on the expression, positions included.
	for _, c := range []struct{ name, body, field, contains string }{
		{"syntax", `{"name":"a","expression":"tx.status =="}`, "expression", "line 1"},
		{"float", `{"name":"a","expression":"tx.status == 'booked' and 1.5 > 1"}`, "expression", "floating-point"},
		{"builtin", `{"name":"a","expression":"len(tx.description) > 3"}`, "expression", "function len is not allowed"},
		{"unknown member", `{"name":"a","expression":"tx.iban == 'x'"}`, "expression", "iban"},
		{"not boolean", `{"name":"a","expression":"tx.amount"}`, "expression", ""},
		{"too long", `{"name":"a","expression":"` + strings.Repeat("true and ", 120) + `true"}`, "expression", ""},
		{"missing expression", `{"name":"a"}`, "expression", "required"},
		{"missing name", `{"expression":"true"}`, "name", "required"},
		{"purpose", `{"name":"a","expression":"true","purpose":"categorisation"}`, "purpose", "matching"},
		{"priority", `{"name":"a","expression":"true","priority":-1}`, "priority", ""},
		{"unknown field", `{"name":"a","expression":"true","grant":"x"}`, "grant", "unknown"},
		{"wrong type", `{"name":"a","expression":"true","confirming":"yes"}`, "confirming", ""},
	} {
		code, body := f.ruleCall(t, "POST", "/api/v1/rules", c.body, 0, admin)
		if code != 400 || errCodeOf(body) != "validation_failed" || !strings.Contains(errFields(t, body), c.field) || !strings.Contains(string(body), c.contains) {
			t.Errorf("%s: %d %s", c.name, code, body)
		}
	}
	if code, body := f.ruleCall(t, "POST", "/api/v1/rules", `{"name":"streaming RULE","expression":"true"}`, 0, admin); code != 409 || errCodeOf(body) != "duplicate_name" {
		t.Errorf("duplicate: %d %s", code, body)
	}

	// Get, list, filters and paging.
	code, body = f.ruleCall(t, "GET", "/api/v1/rules/"+r.ID, "", 0, admin)
	if got := decodeRule(t, code, body, 200); got.ID != r.ID || got.Expression != r.Expression {
		t.Errorf("get: %+v", got)
	}
	if code, body := f.ruleCall(t, "GET", "/api/v1/rules/01JD3Y4C8V9M2Q7W5R6T0XZBNZ", "", 0, admin); code != 404 {
		t.Errorf("missing: %d %s", code, body)
	}
	code, body = f.ruleCall(t, "POST", "/api/v1/rules", `{"name":"Rent rule","expression":"true","priority":5,"enabled":false}`, 0, admin)
	second := decodeRule(t, code, body, 201)
	var page struct {
		Items      []ruleResp `json:"items"`
		NextCursor *string    `json:"next_cursor"`
	}
	list := func(q string) []string {
		t.Helper()
		code, body := f.ruleCall(t, "GET", "/api/v1/rules"+q, "", 0, admin)
		if code != 200 {
			t.Fatalf("list %s: %d %s", q, code, body)
		}
		page.NextCursor = nil
		if err := json.Unmarshal(body, &page); err != nil {
			t.Fatal(err)
		}
		var names []string
		for _, it := range page.Items {
			names = append(names, it.Name)
		}
		return names
	}
	if got := strings.Join(list(""), ","); got != "Streaming rule,Rent rule" {
		t.Errorf("list: %s", got)
	}
	if got := strings.Join(list("?limit=1"), ","); got != "Streaming rule" || page.NextCursor == nil {
		t.Errorf("page 1: %s %v", got, page.NextCursor)
	}
	if got := strings.Join(list("?limit=1&cursor="+*page.NextCursor), ","); got != "Rent rule" || page.NextCursor != nil {
		t.Errorf("page 2: %s %v", got, page.NextCursor)
	}
	if got := strings.Join(list("?enabled=false"), ","); got != "Rent rule" {
		t.Errorf("enabled=false: %s", got)
	}
	if got := strings.Join(list("?name[prefix]=str&confirming=false&purpose=matching&archived=false"), ","); got != "Streaming rule" {
		t.Errorf("combined: %s", got)
	}
	for _, q := range []string{"?enabled=maybe", "?purpose=categorisation", "?archived=true&archived=false", "?color=red"} {
		if code, body := f.ruleCall(t, "GET", "/api/v1/rules"+q, "", 0, admin); code != 400 {
			t.Errorf("list %s: %d %s", q, code, body)
		}
	}

	// Merge patch, optimistic concurrency, archive and delete.
	code, body = f.ruleCall(t, "PATCH", "/api/v1/rules/"+second.ID, `{"priority":7,"enabled":true}`, 1, admin)
	if u := decodeRule(t, code, body, 200); u.Version != 2 || u.Priority != 7 || !u.Enabled || u.Name != "Rent rule" {
		t.Errorf("patch: %+v", u)
	}
	if code, body := f.ruleCall(t, "PATCH", "/api/v1/rules/"+second.ID, `{"priority":8}`, 1, admin); code != 409 || errCodeOf(body) != "version_conflict" {
		t.Errorf("stale: %d %s", code, body)
	}
	if code, _ := f.ruleCall(t, "PATCH", "/api/v1/rules/"+second.ID, `{"priority":8}`, 0, admin); code != 428 && code != 400 {
		t.Errorf("no If-Match: %d", code)
	}
	if code, body := f.ruleCall(t, "PATCH", "/api/v1/rules/"+second.ID, `{"expression":"1.5 > 1"}`, 2, admin); code != 400 || !strings.Contains(errFields(t, body), "expression") {
		t.Errorf("patch to a refused expression: %d %s", code, body)
	}
	if code, body := f.ruleCall(t, "PATCH", "/api/v1/rules/"+second.ID, `{"name":"STREAMING rule"}`, 2, admin); code != 409 || errCodeOf(body) != "duplicate_name" {
		t.Errorf("rename onto another: %d %s", code, body)
	}
	code, body = f.ruleCall(t, "POST", "/api/v1/rules/"+second.ID+"/archive", "", 2, admin)
	if a := decodeRule(t, code, body, 200); !a.Archived || a.ArchivedAt == nil || a.Version != 3 {
		t.Errorf("archive: %+v", a)
	}
	if got := strings.Join(list("?archived=true"), ","); got != "Rent rule" {
		t.Errorf("archived list: %s", got)
	}
	code, body = f.ruleCall(t, "POST", "/api/v1/rules/"+second.ID+"/unarchive", "", 3, admin)
	if a := decodeRule(t, code, body, 200); a.Archived || a.Version != 4 {
		t.Errorf("unarchive: %+v", a)
	}
	if code, body := f.ruleCall(t, "DELETE", "/api/v1/rules/"+second.ID, "", 3, admin); code != 409 || errCodeOf(body) != "version_conflict" {
		t.Errorf("stale delete: %d %s", code, body)
	}
	if code, body := f.ruleCall(t, "DELETE", "/api/v1/rules/"+second.ID, "", 4, admin); code != 204 || len(body) != 0 {
		t.Errorf("delete: %d %s", code, body)
	}
	if code, _ := f.ruleCall(t, "GET", "/api/v1/rules/"+second.ID, "", 0, admin); code != 404 {
		t.Errorf("deleted: %d", code)
	}

	// The audit log names the rule and whether it is confirming; it never
	// holds an expression or a payee fragment.
	entries := f.auditList(t, "?limit=200", "alice", 200).Items
	var actions []string
	for _, e := range entries {
		if strings.HasPrefix(e.Action, "rule.") {
			actions = append(actions, e.Action)
			raw, _ := json.Marshal(e)
			if strings.Contains(strings.ToLower(string(raw)), strings.ToLower(fragment)) || strings.Contains(string(raw), "contains") {
				t.Errorf("audit entry holds rule content: %s", raw)
			}
		}
	}
	slices.Sort(actions)
	if got := strings.Join(actions, " "); got != "rule.archived rule.created rule.created rule.deleted rule.unarchived rule.updated" {
		t.Errorf("audit actions: %s", got)
	}
}

func TestRulesAPISensitiveWrites(t *testing.T) {
	f := newAPIFixture(t)
	ordinary, root := f.ordinaryRulesToken(), f.rootHdr()
	const sure = `{"name":"Sure","expression":"tx.currency == occ.currency","confirming":true}`

	// Creating a confirming rule is a sensitive write.
	if code, body := f.ruleCall(t, "POST", "/api/v1/rules", sure, 0, ordinary); code != 403 || errCodeOf(body) != "root_token_required" {
		t.Errorf("ordinary token: %d %s", code, body)
	}
	code, body := f.ruleCall(t, "POST", "/api/v1/rules", sure, 0, root)
	conf := decodeRule(t, code, body, 201)
	if !conf.Confirming {
		t.Fatalf("created %+v", conf)
	}
	// A non-confirming rule is an ordinary write for everyone with the grant.
	code, body = f.ruleCall(t, "POST", "/api/v1/rules", `{"name":"Plain","expression":"true"}`, 0, ordinary)
	plain := decodeRule(t, code, body, 201)

	// Making a rule confirming is sensitive; turning it off is not.
	if code, body := f.ruleCall(t, "PATCH", "/api/v1/rules/"+plain.ID, `{"confirming":true}`, 1, ordinary); code != 403 || errCodeOf(body) != "root_token_required" {
		t.Errorf("confirming on: %d %s", code, body)
	}
	if code, body := f.ruleCall(t, "PATCH", "/api/v1/rules/"+plain.ID, `{"confirming":true}`, 1, root); code != 200 {
		t.Errorf("confirming on by root: %d %s", code, body)
	}
	// Name changes of a confirming rule are ordinary; expression, priority,
	// purpose and enabling are sensitive.
	v := int64(2)
	if code, body := f.ruleCall(t, "PATCH", "/api/v1/rules/"+plain.ID, `{"name":"Renamed"}`, v, ordinary); code != 200 {
		t.Errorf("rename: %d %s", code, body)
	}
	v++
	for _, patch := range []string{`{"expression":"false"}`, `{"priority":3}`} {
		if code, body := f.ruleCall(t, "PATCH", "/api/v1/rules/"+plain.ID, patch, v, ordinary); code != 403 || errCodeOf(body) != "root_token_required" {
			t.Errorf("%s: %d %s", patch, code, body)
		}
	}
	// Disabling is ordinary, enabling again is sensitive.
	if code, body := f.ruleCall(t, "PATCH", "/api/v1/rules/"+plain.ID, `{"enabled":false}`, v, ordinary); code != 200 {
		t.Errorf("disable: %d %s", code, body)
	}
	v++
	if code, body := f.ruleCall(t, "PATCH", "/api/v1/rules/"+plain.ID, `{"enabled":true}`, v, ordinary); code != 403 {
		t.Errorf("enable: %d %s", code, body)
	}
	if code, body := f.ruleCall(t, "PATCH", "/api/v1/rules/"+plain.ID, `{"enabled":true}`, v, root); code != 200 {
		t.Errorf("enable by root: %d %s", code, body)
	}
	v++
	// Archive is ordinary; unarchiving a confirming rule is sensitive.
	if code, body := f.ruleCall(t, "POST", "/api/v1/rules/"+plain.ID+"/archive", "", v, ordinary); code != 200 {
		t.Errorf("archive: %d %s", code, body)
	}
	v++
	if code, body := f.ruleCall(t, "POST", "/api/v1/rules/"+plain.ID+"/unarchive", "", v, ordinary); code != 403 || errCodeOf(body) != "root_token_required" {
		t.Errorf("unarchive: %d %s", code, body)
	}
	if code, body := f.ruleCall(t, "POST", "/api/v1/rules/"+plain.ID+"/unarchive", "", v, root); code != 200 {
		t.Errorf("unarchive by root: %d %s", code, body)
	}
	v++
	if code, body := f.ruleCall(t, "PATCH", "/api/v1/rules/"+plain.ID, `{"confirming":false}`, v, ordinary); code != 200 {
		t.Errorf("confirming off: %d %s", code, body)
	}
	// A rule that is not confirming can be edited and unarchived by anyone
	// with the grant.
	v++
	if code, body := f.ruleCall(t, "PATCH", "/api/v1/rules/"+plain.ID, `{"expression":"false","priority":9,"enabled":true}`, v, ordinary); code != 200 {
		t.Errorf("edit a plain rule: %d %s", code, body)
	}
	// The grant is rules:write; rules:read alone cannot write.
	if code, _ := f.ruleCall(t, "POST", "/api/v1/rules", `{"name":"n","expression":"true"}`, 0, map[string]string{"X-Test-User": f.ids["alice"], "X-Test-Token-Grants": "rules:read"}); code != 403 {
		t.Errorf("rules:read token: %d", code)
	}
}

// The dry run trims the expression like create and PATCH do, so a dry run and a
// save agree at the 1000-byte cap.
func TestRulesAPIDryRunTrimsLikeSave(t *testing.T) {
	f := newAPIFixture(t)
	admin := f.admin()
	eval := func(body string) (int, map[string]any, []byte) {
		t.Helper()
		code, raw := f.ruleCall(t, "POST", "/api/v1/rules/evaluate", body, 0, admin)
		var out map[string]any
		_ = json.Unmarshal(raw, &out)
		return code, out, raw
	}
	// The dry run trims the expression like create does: padding past the
	// 1000-byte cap is fine on both, a longer expression fails on both.
	padded := strings.Repeat(" ", 600) + "true" + strings.Repeat(" ", 600)
	if code, out, raw := eval(`{"expression":"` + padded + `"}`); code != 200 || out["matched"] != true {
		t.Errorf("padded expression: %d %s", code, raw)
	}
	if code, raw := f.ruleCall(t, "POST", "/api/v1/rules", `{"name":"padded","expression":"`+padded+`","enabled":false}`, 0, admin); code != 201 {
		t.Errorf("save the padded expression: %d %s", code, raw)
	}
	long := "true" + strings.Repeat(" or true", 125) // 1004 bytes
	if code, _, raw := eval(`{"expression":"` + long + `"}`); code != 400 || !strings.Contains(errFields(t, raw), "expression") {
		t.Errorf("over the cap: %d %s", code, raw)
	}
	if code, _ := f.ruleCall(t, "POST", "/api/v1/rules", `{"name":"long","expression":"`+long+`"}`, 0, admin); code != 400 {
		t.Errorf("save over the cap: %d", code)
	}
}

func TestRulesAPIDryRun(t *testing.T) {
	f := newAPIFixture(t)
	admin := f.admin()
	eval := func(body string) (int, map[string]any, []byte) {
		t.Helper()
		code, raw := f.ruleCall(t, "POST", "/api/v1/rules/evaluate", body, 0, admin)
		var out map[string]any
		_ = json.Unmarshal(raw, &out)
		return code, out, raw
	}
	sample := `"transaction":{"amount":"12.30","currency":"EUR","date":"2026-11-03","status":"booked","description":"NETFLIX.COM","counterparty":"Netflix"},"occurrence":{"commitment":"Streaming","amount":"12.3","currency":"EUR","due_date":"2026-11-01"}`
	code, out, raw := eval(`{"expression":"decimal_cmp(tx.amount, occ.amount) == 0 and lowercase(tx.description) contains 'netflix' and days_between(occ.due_date, tx.date) <= 3",` + sample + `}`)
	if code != 200 || out["matched"] != true || out["error"] != nil {
		t.Fatalf("match: %d %s", code, raw)
	}
	if code, out, raw := eval(`{"expression":"tx.status == 'pending'",` + sample + `}`); code != 200 || out["matched"] != false || out["error"] != nil {
		t.Errorf("no match: %d %s", code, raw)
	}
	code, out, raw = eval(`{"expression":"decimal_cmp(tx.description, '1') == 0",` + sample + `}`)
	if code != 200 || out["matched"] != false || out["error"] == nil || strings.Contains(string(raw), "NETFLIX") {
		t.Errorf("evaluation error: %d %s", code, raw)
	}
	if code, _, raw := eval(`{"expression":"1.5 > 1"}`); code != 400 || !strings.Contains(errFields(t, raw), "expression") {
		t.Errorf("compile error: %d %s", code, raw)
	}
	if code, _, raw := eval(`{"expression":"true","transaction":{"iban":"x"}}`); code != 400 {
		t.Errorf("unknown sample member: %d %s", code, raw)
	}
	if code, _, raw := eval(`{}`); code != 400 || !strings.Contains(errFields(t, raw), "expression") {
		t.Errorf("no expression: %d %s", code, raw)
	}
	if code, _ := f.ruleCall(t, "POST", "/api/v1/rules/evaluate", `{"expression":"true"}`, 0, map[string]string{"X-Test-User": f.ids["bob"]}); code != 403 {
		t.Errorf("read-only: %d", code)
	}
	// A dry run stores and audits nothing.
	for _, e := range f.auditList(t, "?limit=200", "alice", 200).Items {
		if strings.HasPrefix(e.Action, "rule.") {
			t.Errorf("a dry run was audited: %s", e.Action)
		}
	}
}

// TestRulesSuggestThroughTheEngineAPI runs the engine with a rule over imported
// bank data: a rule that matches a payment far from the commitment's amount
// makes a visible suggestion naming the rule (never the expression or bank
// text), never a confirmation; disabling the rule drops the suggestion.
func TestRulesSuggestThroughTheEngineAPI(t *testing.T) {
	f := newAPIFixture(t)
	f.now = time.Date(2026, 11, 21, 12, 0, 0, 0, time.UTC)
	admin := f.admin()
	importFakeBank(t, f)
	f.createCommitment(t, `{"name":"Utilities","kind":"service","amount":{"amount":"30.00","currency":"EUR"},"schedule":{"version":1,"frequency":"monthly","interval":1,"day":5},"start_date":"2026-01-01"}`)

	run := func() matchingRunJSON {
		t.Helper()
		rec := f.do("POST", "/api/v1/payment-matching/runs", "", admin)
		if rec.Code != 200 {
			t.Fatalf("run: %d %s", rec.Code, rec.Body.String())
		}
		var r matchingRunJSON
		if err := json.Unmarshal(rec.Body.Bytes(), &r); err != nil {
			t.Fatal(err)
		}
		return r
	}
	suggested := func() []matchJSON {
		t.Helper()
		rec := f.do("GET", "/api/v1/payment-matches?state=suggested&origin=auto_rule", "", admin)
		var page struct {
			Items []matchJSON `json:"items"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &page); err != nil || rec.Code != 200 {
			t.Fatalf("suggestions: %d %v %s", rec.Code, err, rec.Body.String())
		}
		return page.Items
	}
	if r := run(); r.Suggested != 0 || r.Confirmed != 0 || len(suggested()) != 0 {
		t.Fatalf("without a rule: %+v", r)
	}
	code, body := f.ruleCall(t, "POST", "/api/v1/rules", `{"name":"Streaming is utilities","expression":"lowercase(tx.description) contains 'streaming'"}`, 0, admin)
	rule := decodeRule(t, code, body, 201)
	if r := run(); r.Suggested != 1 || r.Confirmed != 0 {
		t.Fatalf("with a rule: %+v", r)
	}
	got := suggested()
	if len(got) != 1 || got[0].State != "suggested" || got[0].Origin != "auto_rule" || got[0].Reason == nil ||
		!strings.HasPrefix(*got[0].Reason, `rule "Streaming is utilities" matched; automatic match not confirmed: `) || strings.Contains(*got[0].Reason, "lowercase") || strings.Contains(*got[0].Reason, "STREAMING") {
		t.Fatalf("suggestion %+v", got)
	}
	if r := run(); r.Confirmed+r.Suggested+r.Dropped != 0 {
		t.Errorf("a second run changed something: %+v", r)
	}
	// Disabling the rule: the engine drops its own stale suggestion.
	if code, body := f.ruleCall(t, "PATCH", "/api/v1/rules/"+rule.ID, `{"enabled":false}`, 1, admin); code != 200 {
		t.Fatalf("disable: %d %s", code, body)
	}
	if r := run(); r.Dropped != 1 || r.Suggested != 0 {
		t.Fatalf("after disabling: %+v", r)
	}
	if len(suggested()) != 0 {
		t.Errorf("the dropped suggestion is still open")
	}
}

// Unarchiving needs the current version like every other write: a stale
// If-Match is a version conflict, not a silent unarchive.
func TestRulesAPIUnarchiveVersionConflict(t *testing.T) {
	f := newAPIFixture(t)
	admin := f.admin()
	code, body := f.ruleCall(t, "POST", "/api/v1/rules", `{"name":"Plain","expression":"true"}`, 0, admin)
	r := decodeRule(t, code, body, 201)
	code, body = f.ruleCall(t, "POST", "/api/v1/rules/"+r.ID+"/archive", "", r.Version, admin)
	archived := decodeRule(t, code, body, 200)
	if code, body := f.ruleCall(t, "POST", "/api/v1/rules/"+r.ID+"/unarchive", "", archived.Version-1, admin); code != 409 || errCodeOf(body) != "version_conflict" {
		t.Fatalf("stale unarchive: %d %s", code, body)
	}
	if code, body := f.ruleCall(t, "POST", "/api/v1/rules/"+r.ID+"/unarchive", "", archived.Version, admin); code != 200 {
		t.Fatalf("unarchive: %d %s", code, body)
	}
}

// A session whose re-authentication window has passed gets
// reauthentication_required on a sensitive rule write; an ordinary write of
// the same routes still works, and re-authenticating opens the gate again.
func TestRulesAPIReauthenticationRequired(t *testing.T) {
	e := newSignInEnv(t, nil)
	alice, _ := e.signIn("alice")
	call := func(method, path, body string, version string) (int, string) {
		hdr := map[string]string{}
		if version != "" {
			hdr = ifMatch(version)
		}
		w := e.req(method, path, body, alice, hdr)
		return w.Code, w.Body.String()
	}
	const sure = `{"name":"Sure","expression":"tx.currency == occ.currency","confirming":true}`
	if code, body := call("POST", "/api/v1/rules", sure, ""); code != 201 {
		t.Fatalf("recent session: %d %s", code, body)
	}
	code, body := call("POST", "/api/v1/rules", `{"name":"Plain","expression":"true"}`, "")
	if code != 201 {
		t.Fatalf("plain: %d %s", code, body)
	}
	var plain ruleResp
	if err := json.Unmarshal([]byte(body), &plain); err != nil {
		t.Fatal(err)
	}

	e.clock.advance(11 * time.Minute)
	if code, body := call("POST", "/api/v1/rules", strings.Replace(sure, "Sure", "Sure two", 1), ""); code != 403 || errCodeOf([]byte(body)) != "reauthentication_required" {
		t.Errorf("stale session, confirming create: %d %s", code, body)
	}
	if code, body := call("PATCH", "/api/v1/rules/"+plain.ID, `{"confirming":true}`, "1"); code != 403 || errCodeOf([]byte(body)) != "reauthentication_required" {
		t.Errorf("stale session, confirming patch: %d %s", code, body)
	}
	if code, body := call("PATCH", "/api/v1/rules/"+plain.ID, `{"name":"Renamed"}`, "1"); code != 200 {
		t.Errorf("stale session, ordinary write: %d %s", code, body)
	}
	if w := e.req("POST", "/api/v1/auth/reauthenticate", `{"password":"`+testPassword+`"}`, alice, nil); w.Code != 200 {
		t.Fatalf("reauthenticate: %d %s", w.Code, w.Body.String())
	}
	if code, body := call("POST", "/api/v1/rules", strings.Replace(sure, "Sure", "Sure three", 1), ""); code != 201 {
		t.Errorf("re-authenticated: %d %s", code, body)
	}
}

// TestRulesAPILastRun: each rule carries its outcome in the latest matching
// run (ADR-0105) on the list and the record: null before any run, then
// complete with its counts, incomplete with evaluation_errors, or failed
// (not_compiled) without counts. A disabled rule keeps its earlier outcome,
// and a change to the rule leaves the run's rule_version behind.
func TestRulesAPILastRun(t *testing.T) {
	f := newAPIFixture(t)
	f.now = time.Date(2026, 11, 21, 12, 0, 0, 0, time.UTC)
	admin := f.admin()
	importFakeBank(t, f)
	f.createCommitment(t, `{"name":"Utilities","kind":"service","amount":{"amount":"30.00","currency":"EUR"},"schedule":{"version":1,"frequency":"monthly","interval":1,"day":5},"start_date":"2026-01-01"}`)

	create := func(name, expr string) ruleResp {
		t.Helper()
		code, body := f.ruleCall(t, "POST", "/api/v1/rules", `{"name":"`+name+`","expression":"`+expr+`"}`, 0, admin)
		return decodeRule(t, code, body, 201)
	}
	get := func(id string) (ruleResp, string) {
		t.Helper()
		code, body := f.ruleCall(t, "GET", "/api/v1/rules/"+id, "", 0, admin)
		return decodeRule(t, code, body, 200), string(body)
	}
	list := func() map[string]ruleResp {
		t.Helper()
		code, body := f.ruleCall(t, "GET", "/api/v1/rules", "", 0, admin)
		var page struct {
			Items []ruleResp `json:"items"`
		}
		if code != 200 || json.Unmarshal(body, &page) != nil {
			t.Fatalf("list: %d %s", code, body)
		}
		out := map[string]ruleResp{}
		for _, r := range page.Items {
			out[r.ID] = r
		}
		return out
	}
	run := func() {
		t.Helper()
		if rec := f.do("POST", "/api/v1/payment-matching/runs", "", admin); rec.Code != 200 {
			t.Fatalf("run: %d %s", rec.Code, rec.Body.String())
		}
	}

	streaming := create("Streaming is utilities", "lowercase(tx.description) contains 'streaming'")
	failing := create("Fails on text", "decimal_cmp(tx.description, '1') == 0")
	// A stored expression that no longer compiles (written under an older policy).
	const oldID = "01JZ00000000000000000009ZZ"
	if err := f.db.WriteTx(context.Background(), func(ctx context.Context, tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "INSERT INTO matching_rules (id, name, name_key, expression, created_at, updated_at) VALUES (?, 'old', 'old', '1.5 > 1', ?, ?)",
			oldID, "2026-11-01T09:00:00.000000000Z", "2026-11-01T09:00:00.000000000Z")
		return err
	}); err != nil {
		t.Fatal(err)
	}

	// Never run: null on the record and the list.
	if r, body := get(streaming.ID); r.LastRun != nil || !strings.Contains(body, `"last_run":null`) {
		t.Fatalf("never run: %s", body)
	}
	for id, r := range list() {
		if r.LastRun != nil {
			t.Errorf("never run, listed %s: %+v", id, r.LastRun)
		}
	}

	run()
	at := f.now.Format(time.RFC3339Nano)
	rs := list()
	ok := rs[streaming.ID].LastRun
	if ok == nil || ok.Outcome != "complete" || ok.At != at || ok.RuleVersion != 1 || ok.Evaluated == nil || *ok.Evaluated == 0 || *ok.Matched != 1 || *ok.Errors != 0 || ok.Reasons == nil || len(ok.Reasons) != 0 {
		t.Fatalf("complete: %+v", ok)
	}
	bad := rs[failing.ID].LastRun
	if bad == nil || bad.Outcome != "incomplete" || *bad.Errors == 0 || *bad.Errors != *bad.Evaluated || *bad.Matched != 0 || !slices.Equal(bad.Reasons, []string{"evaluation_errors"}) {
		t.Fatalf("incomplete: %+v", bad)
	}
	old, body := get(oldID)
	if lr := old.LastRun; lr == nil || lr.Outcome != "failed" || lr.Evaluated != nil || lr.Matched != nil || lr.Errors != nil || !slices.Equal(lr.Reasons, []string{"not_compiled"}) ||
		!strings.Contains(body, `"evaluated":null`) {
		t.Fatalf("failed: %s", body)
	}
	if got, _ := get(streaming.ID); got.Version != 1 {
		t.Errorf("a run changed the rule's version: %d", got.Version)
	}
	// Recording a run is not audited; only the requested run is.
	for _, e := range f.auditList(t, "?limit=200", "alice", 200).Items {
		if strings.HasPrefix(e.Action, "rule.") && e.Action != "rule.created" {
			t.Errorf("a run audited %s", e.Action)
		}
	}

	// Disabled: not evaluated, the earlier outcome stays; the change moves the
	// rule's version past the run's rule_version.
	if code, body := f.ruleCall(t, "PATCH", "/api/v1/rules/"+streaming.ID, `{"enabled":false}`, 1, admin); code != 200 {
		t.Fatalf("disable: %d %s", code, body)
	}
	f.now = f.now.Add(time.Hour)
	run()
	got, _ := get(streaming.ID)
	if got.Version != 2 || got.LastRun == nil || got.LastRun.At != at || got.LastRun.RuleVersion != 1 {
		t.Errorf("disabled rule: version %d, last run %+v", got.Version, got.LastRun)
	}
	if lr := list()[failing.ID].LastRun; lr == nil || lr.At != f.now.Format(time.RFC3339Nano) {
		t.Errorf("an active rule's outcome was not replaced: %+v", lr)
	}
}
