package main

import (
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
	"testing"
	"time"
)

// idShaped matches a resource identifier (26 Crockford base32 characters).
// Random identifiers in a log line (actor_user_id, a request path) can
// contain user-content probes such as "VPS" by chance, so they are blanked
// before a check for user content.
var idShaped = regexp.MustCompile(`[0-9A-HJKMNP-TV-Z]{26}`)

type errBody struct {
	Code   string `json:"code"`
	Field  string `json:"field"`
	Errors []struct {
		Field   string `json:"field"`
		Message string `json:"message"`
	} `json:"errors"`
}

func errFields(t *testing.T, body []byte) string {
	t.Helper()
	var b errBody
	if err := json.Unmarshal(body, &b); err != nil {
		t.Fatalf("%v: %s", err, body)
	}
	if len(b.Errors) == 0 {
		return b.Field
	}
	var out []string
	for _, e := range b.Errors {
		out = append(out, e.Field)
	}
	if b.Field != out[0] {
		t.Errorf("field %q is not the first of errors %v", b.Field, out)
	}
	return strings.Join(out, ",")
}

const vpsBody = `{"name":"VPS","kind":"server","amount":{"amount":"12.50","currency":"EUR"},"schedule":{"version":1,"frequency":"monthly","interval":1,"day":31},"start_date":"2026-01-31","priority":"essential","notes":"Hetzner-like host"}`

// TestCommitmentLifecycle runs commitment CRUD as ledger serve wires it and
// checks representations, merge patches, concurrency and the audit trail.
func TestCommitmentLifecycle(t *testing.T) {
	f := newAPIFixture(t)
	admin := map[string]string{"X-Test-User": f.ids["alice"]}
	rec := f.do("POST", "/api/v1/commitments", vpsBody, admin)
	if rec.Code != 201 || rec.Header().Get("ETag") != `"1"` || !strings.HasPrefix(rec.Header().Get("Location"), "/api/v1/commitments/") {
		t.Fatalf("create: %d %s", rec.Code, rec.Body.String())
	}
	var c map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &c); err != nil {
		t.Fatal(err)
	}
	id, _ := c["id"].(string)
	for _, want := range []string{`"amount":{"amount":"12.50","currency":"EUR"}`, `"schedule":{"version":1,"frequency":"monthly","interval":1,"day":31}`,
		`"start_date":"2026-01-31"`, `"end_date":null`, `"priority":"essential"`, `"kind":"server"`, `"version":1`} {
		if !strings.Contains(rec.Body.String(), want) {
			t.Errorf("create body lacks %s: %s", want, rec.Body.String())
		}
	}
	path := "/api/v1/commitments/" + id

	// Read-only users read commitments (non-administrative data) but never write them.
	ro := map[string]string{"X-Test-User": f.ids["bob"]}
	if rec := f.do("GET", path, "", ro); rec.Code != 200 || rec.Header().Get("ETag") != `"1"` {
		t.Fatalf("read-only get: %d", rec.Code)
	}
	if rec := f.do("GET", "/api/v1/commitments", "", ro); rec.Code != 200 || !strings.Contains(rec.Body.String(), id) {
		t.Fatalf("read-only list: %d %s", rec.Code, rec.Body.String())
	}
	if rec := f.do("PATCH", path, `{"name":"x"}`, map[string]string{"X-Test-User": f.ids["bob"], "If-Match": `"1"`}); rec.Code != 403 {
		t.Fatalf("read-only patch: %d", rec.Code)
	}

	steps := []struct {
		body, ifMatch, want string
	}{
		// Nested members merge: only the day changes, interval and version stay.
		{`{"schedule":{"day":15}}`, `"1"`, `"schedule":{"version":1,"frequency":"monthly","interval":1,"day":15}`},
		// Switching to annual: drop interval, add month.
		{`{"schedule":{"frequency":"annual","interval":null,"month":2,"day":29},"version":2}`, "", `"schedule":{"version":1,"frequency":"annual","month":2,"day":29}`},
		// Amount merges member by member too; the scale is kept as written.
		{`{"amount":{"amount":"13.5"},"end_date":"2027-12-31","notes":null,"priority":null}`, `"3"`, `"amount":{"amount":"13.5","currency":"EUR"}`},
	}
	for i, s := range steps {
		hdr := map[string]string{"X-Test-User": f.ids["alice"]}
		if s.ifMatch != "" {
			hdr["If-Match"] = s.ifMatch
		}
		rec := f.do("PATCH", path, s.body, hdr)
		if rec.Code != 200 || !strings.Contains(rec.Body.String(), s.want) || rec.Header().Get("ETag") != fmt.Sprintf(`"%d"`, i+2) {
			t.Fatalf("step %d: %d %s %s", i, rec.Code, rec.Header().Get("ETag"), rec.Body.String())
		}
	}
	rec = f.do("GET", path, "", admin)
	for _, want := range []string{`"end_date":"2027-12-31"`, `"notes":null`, `"priority":null`, `"version":4`} {
		if !strings.Contains(rec.Body.String(), want) {
			t.Errorf("after patches lacks %s: %s", want, rec.Body.String())
		}
	}
	// A stale version is a conflict that carries the current commitment.
	rec = f.do("PATCH", path, `{"name":"Late"}`, map[string]string{"X-Test-User": f.ids["alice"], "If-Match": `"1"`})
	if rec.Code != 409 || !strings.Contains(rec.Body.String(), `"current_version":4`) || !strings.Contains(rec.Body.String(), `"name":"VPS"`) {
		t.Fatalf("stale patch: %d %s", rec.Code, rec.Body.String())
	}
	// A patch that changes nothing keeps the version and is not audited.
	f.log.Reset()
	rec = f.do("PATCH", path, `{"name":"VPS"}`, map[string]string{"X-Test-User": f.ids["alice"], "If-Match": `"4"`})
	if rec.Code != 200 || rec.Header().Get("ETag") != `"4"` || len(auditLines(t, f.log.String())) != 0 {
		t.Fatalf("no-op patch: %d %s", rec.Code, rec.Header().Get("ETag"))
	}
	// DELETE needs If-Match and a current version.
	if rec := f.do("DELETE", path, "", admin); rec.Code != 428 {
		t.Fatalf("delete without If-Match: %d", rec.Code)
	}
	if rec := f.do("DELETE", path, "", map[string]string{"X-Test-User": f.ids["alice"], "If-Match": `"3"`}); rec.Code != 409 || !strings.Contains(rec.Body.String(), `"current_version":4`) {
		t.Fatalf("stale delete: %d %s", rec.Code, rec.Body.String())
	}
	if rec := f.do("DELETE", path, "", map[string]string{"X-Test-User": f.ids["alice"], "If-Match": `"4"`}); rec.Code != 204 {
		t.Fatalf("delete: %d %s", rec.Code, rec.Body.String())
	}
	if rec := f.do("GET", path, "", admin); rec.Code != 404 {
		t.Fatalf("get after delete: %d", rec.Code)
	}

	// The audit trail: who, what, which fields; never names, notes or amounts.
	f.log.Reset()
	rec = f.do("POST", "/api/v1/commitments", vpsBody, admin)
	var c2 struct {
		ID string `json:"id"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &c2)
	f.do("PATCH", "/api/v1/commitments/"+c2.ID, `{"notes":"Renewal moved","amount":{"amount":"20.00"}}`, map[string]string{"X-Test-User": f.ids["alice"], "If-Match": `"1"`})
	f.do("DELETE", "/api/v1/commitments/"+c2.ID, "", map[string]string{"X-Test-User": f.ids["alice"], "If-Match": `"2"`})
	var got []string
	for _, l := range auditLines(t, f.log.String()) {
		if l["target_id"] != c2.ID || l["target_type"] != "commitment" || l["actor_user_id"] != f.ids["alice"] {
			t.Errorf("audit line %v", l)
			continue
		}
		s := fmt.Sprint(l["action"])
		if l["detail_fields"] != nil {
			s += " " + fmt.Sprint(l["detail_fields"])
		}
		got = append(got, s)
	}
	if want := "commitment.created|commitment.updated amount,notes|occurrences.regenerated|commitment.deleted"; strings.Join(got, "|") != want {
		t.Fatalf("audit trail\n got %s\nwant %s", strings.Join(got, "|"), want)
	}
	// Check the logged fields, not the raw text (see logLineUserContent).
	secrets := []string{"Hetzner-like", "Renewal moved", "20.00", "VPS"}
	for _, line := range strings.Split(strings.TrimSpace(f.log.String()), "\n") {
		if strings.TrimSpace(line) == "" {
			continue
		}
		found, err := logLineUserContent(line, secrets)
		if err != nil {
			t.Errorf("%v", err)
			continue
		}
		for k, secret := range found {
			t.Errorf("log field %q carries user content %q", k, secret)
		}
	}
}

// logLineUserContent returns, for each field of one JSON log line whose value
// contains one of secrets, the secret it carries. Three fields are not user
// content and are not scanned as text: duration_ms, a float whose digits can
// contain a secret by chance, and time and at, clock readings whose digits can
// contain a secret (such as 12:00:20.001 contains "20.00"). time is the
// logger's own stamp; at is the audit event time. Instead of skipping them,
// each must parse as an RFC 3339 timestamp when present (time is required), so
// a value that is not a clock reading is still an error.
func logLineUserContent(line string, secrets []string) (map[string]string, error) {
	var fields map[string]any
	if err := json.Unmarshal([]byte(line), &fields); err != nil {
		return nil, fmt.Errorf("log line is not JSON: %w", err)
	}
	if _, ok := fields["time"]; !ok {
		return nil, fmt.Errorf("log line has no time field: %s", line)
	}
	for _, k := range []string{"time", "at"} {
		v, present := fields[k]
		if !present {
			continue
		}
		ts, ok := v.(string)
		if !ok {
			return nil, fmt.Errorf("log field %q is not a timestamp: %v", k, v)
		}
		if _, err := time.Parse(time.RFC3339Nano, ts); err != nil {
			return nil, fmt.Errorf("log field %q is not a timestamp: %q", k, ts)
		}
		delete(fields, k)
	}
	delete(fields, "duration_ms")
	found := map[string]string{}
	for k, v := range fields {
		text := idShaped.ReplaceAllString(fmt.Sprint(v), "<id>")
		for _, secret := range secrets {
			if strings.Contains(text, secret) {
				found[k] = secret
				break
			}
		}
	}
	return found, nil
}

// TestLogLineUserContent pins the helper: a clock reading in time or at that
// happens to contain a secret is not user content, but user text in any other
// field, or a non-timestamp in time or at, is still caught.
func TestLogLineUserContent(t *testing.T) {
	secrets := []string{"Hetzner-like", "Renewal moved", "20.00", "VPS"}
	for _, c := range []struct {
		name, line string
		want       map[string]string
		wantErr    bool
	}{
		{"clock reading with 20.00 is not content", `{"time":"2026-12-02T10:00:20.001Z","level":"INFO","msg":"commitment.updated"}`, map[string]string{}, false},
		{"clock reading with nanoseconds is not content", `{"time":"2026-12-02T10:00:20.00012345Z","level":"INFO","msg":"ok"}`, map[string]string{}, false},
		{"duration is not scanned", `{"time":"2026-12-02T10:00:20.001Z","msg":"ok","duration_ms":20.00}`, map[string]string{}, false},
		{"user amount in msg is caught", `{"time":"2026-12-02T10:00:20.001Z","msg":"saved 20.00"}`, map[string]string{"msg": "20.00"}, false},
		{"user notes in an attribute are caught", `{"time":"2026-12-02T10:00:20.001Z","msg":"ok","notes":"Renewal moved"}`, map[string]string{"notes": "Renewal moved"}, false},
		{"a non-timestamp time is an error", `{"time":"20.00","msg":"ok"}`, nil, true},
		{"a clock reading in at is not content", `{"time":"2026-12-02T10:00:21.001Z","msg":"audit","at":"2026-12-02T10:00:20.000000001Z"}`, map[string]string{}, false},
		{"user text in at is an error", `{"time":"2026-12-02T10:00:21.001Z","msg":"audit","at":"20.00"}`, nil, true},
		{"a non-timestamp at is an error", `{"time":"2026-12-02T10:00:21.001Z","msg":"audit","at":"Renewal"}`, nil, true},
		{"a non-string at is an error", `{"time":"2026-12-02T10:00:21.001Z","msg":"ok","at":20.00}`, nil, true},
		{"a line without time is an error", `{"msg":"ok"}`, nil, true},
		{"a line that is not JSON is an error", `time=20.00 msg=ok`, nil, true},
	} {
		t.Run(c.name, func(t *testing.T) {
			got, err := logLineUserContent(c.line, secrets)
			if (err != nil) != c.wantErr {
				t.Fatalf("err = %v, want error %v", err, c.wantErr)
			}
			if fmt.Sprint(got) != fmt.Sprint(c.want) {
				t.Errorf("found %v, want %v", got, c.want)
			}
		})
	}
}

// TestCommitmentValidationPerField checks that every invalid field is
// reported, each under its own name, and that nothing invalid is stored.
func TestCommitmentValidationPerField(t *testing.T) {
	f := newAPIFixture(t)
	admin := map[string]string{"X-Test-User": f.ids["alice"]}
	for _, c := range []struct {
		body, fields string
	}{
		{`{}`, "name,kind,amount,schedule,start_date"},
		{`{"name":"","kind":"car","amount":{"amount":"0","currency":"EUR"},"schedule":{"version":1,"frequency":"monthly","interval":0,"day":40},"start_date":"2026-02-30","priority":"urgent","notes":""}`,
			"name,kind,amount.amount,schedule.interval,schedule.day,start_date,priority,notes"},
		{`{"name":1,"kind":"service","amount":{"amount":12.5,"currency":"eur"},"schedule":{"version":2},"start_date":"2026-01-01","end_date":"2025-01-01"}`,
			"name,amount.amount,amount.currency,schedule.version,end_date"},
		{`{"name":"x","kind":"service","amount":{"amount":"1","currency":"EUR","fx":"1"},"schedule":{"version":1,"frequency":"weekly"},"start_date":"2026-01-01","extra":true}`,
			"extra,amount.fx,schedule.frequency"},
		{`{"name":"x","kind":"service","amount":"12.50 EUR","schedule":{"version":1,"frequency":"annual","month":4,"day":31},"start_date":"2026-01-01"}`,
			"amount,schedule.day"},
		{`{"name":"x","kind":"service","amount":{"currency":"EUR"},"schedule":[],"start_date":"2026-01-01"}`,
			"amount.amount,schedule"},
	} {
		rec := f.do("POST", "/api/v1/commitments", c.body, admin)
		if rec.Code != 400 {
			t.Errorf("%s: %d %s", c.body, rec.Code, rec.Body.String())
			continue
		}
		if got := errFields(t, rec.Body.Bytes()); got != c.fields {
			t.Errorf("%s:\n got %s\nwant %s\n%s", c.body, got, c.fields, rec.Body.String())
		}
	}
	if rec := f.do("POST", "/api/v1/commitments", `[1]`, admin); rec.Code != 400 {
		t.Errorf("array body: %d", rec.Code)
	}
	if rec := f.do("GET", "/api/v1/commitments", "", admin); !strings.Contains(rec.Body.String(), `"items":[]`) {
		t.Fatalf("something invalid was stored: %s", rec.Body.String())
	}

	rec := f.do("POST", "/api/v1/commitments", vpsBody, admin)
	var c struct {
		ID string `json:"id"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &c)
	path := "/api/v1/commitments/" + c.ID
	for _, p := range []struct {
		body   string
		hdr    map[string]string
		status int
		fields string
	}{
		{`{"name":null,"amount":null}`, map[string]string{"If-Match": `"1"`}, 400, "name,amount"},
		{`{"schedule":{"version":null}}`, map[string]string{"If-Match": `"1"`}, 400, "schedule.version"},
		{`{"schedule":{"frequency":"annual"}}`, map[string]string{"If-Match": `"1"`}, 400, "schedule.interval,schedule.month"},
		{`{"amount":{"currency":"XX"},"end_date":"2025-01-01"}`, map[string]string{"If-Match": `"1"`}, 400, "amount.currency,end_date"},
		{`{"secret":1}`, map[string]string{"If-Match": `"1"`}, 400, "secret"},
		{`{"name":"y"}`, nil, 428, ""},
		{`{"name":"y","version":0}`, nil, 400, "version"},
	} {
		hdr := map[string]string{"X-Test-User": f.ids["alice"]}
		for k, v := range p.hdr {
			hdr[k] = v
		}
		rec := f.do("PATCH", path, p.body, hdr)
		if rec.Code != p.status {
			t.Errorf("patch %s: %d %s", p.body, rec.Code, rec.Body.String())
			continue
		}
		if p.fields != "" {
			if got := errFields(t, rec.Body.Bytes()); got != p.fields {
				t.Errorf("patch %s:\n got %s\nwant %s", p.body, got, p.fields)
			}
		}
	}
	if rec := f.do("GET", path, "", admin); rec.Header().Get("ETag") != `"1"` {
		t.Fatalf("a refused patch changed the commitment: %s", rec.Body.String())
	}
	for _, q := range []string{"kind=car", "priority=urgent", "currency=eur", "name=x"} {
		if rec := f.do("GET", "/api/v1/commitments?"+q, "", admin); rec.Code != 400 {
			t.Errorf("list ?%s: %d", q, rec.Code)
		}
	}
	if rec := f.do("GET", "/api/v1/commitments?kind=server&priority=essential&currency=EUR", "", admin); !strings.Contains(rec.Body.String(), c.ID) {
		t.Errorf("filtered list: %s", rec.Body.String())
	}
	if rec := f.do("GET", "/api/v1/commitments?kind=domain", "", admin); strings.Contains(rec.Body.String(), c.ID) {
		t.Errorf("kind filter: %s", rec.Body.String())
	}
}
