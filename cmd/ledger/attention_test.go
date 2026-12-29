package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"io"
	"net/http"
	"slices"
	"strings"
	"testing"
)

type attentionDoc struct {
	AsOf    string `json:"as_of"`
	Matches *struct {
		Suggested   int `json:"suggested"`
		NeedsReview int `json:"needs_review"`
		ToReview    int `json:"to_review"`
	} `json:"matches"`
	SuggestionsPending *int `json:"suggestions_pending"`
	AssistantQuestions *int `json:"assistant_questions"`
	AlertsOpen         *[]struct {
		Kind  string `json:"kind"`
		Count int    `json:"count"`
	} `json:"alerts_open"`
	Connections *struct {
		NeedsAction     int `json:"needs_action"`
		ConsentExpiring int `json:"consent_expiring"`
	} `json:"connections"`
	UnmatchedOutgoing *struct {
		Count int    `json:"count"`
		Since string `json:"since"`
	} `json:"unmatched_outgoing"`
	Overdue *[]struct {
		Currency string            `json:"currency"`
		Count    int               `json:"count"`
		Amount   map[string]string `json:"amount"`
	} `json:"overdue"`
}

func (f *mcpFixture) get(t *testing.T, secret, path string) (int, []byte) {
	t.Helper()
	req, _ := http.NewRequest("GET", f.ts.URL+"/api/v1"+path, nil)
	req.Header.Set("Authorization", "Bearer "+secret)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()
	b, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, b
}

// TestAttentionGrants checks that each member of GET /attention (and of the
// get_attention tool) is present only for the grants that allow it, null and
// not zero otherwise, and that overdue equals the outlook's figures.
func TestAttentionGrants(t *testing.T) {
	f := newMCPFixture(t, mcpOpts{})
	adminSecret, _ := f.token(t, f.admin, "commitments:write")
	args := newCommitmentArgs("Overdue rent")
	args["start_date"] = "2026-08-01"
	body, _ := json.Marshal(args)
	req, _ := http.NewRequest("POST", f.ts.URL+"/api/v1/commitments", strings.NewReader(string(body)))
	req.Header.Set("Authorization", "Bearer "+adminSecret)
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil || resp.StatusCode != http.StatusCreated {
		t.Fatalf("create commitment: %v %v", resp, err)
	}
	_ = resp.Body.Close()
	// Occurrences due before a commitment was recorded are not owed, so
	// record it earlier than its first due dates.
	if err := f.db.WriteTx(context.Background(), func(ctx context.Context, tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "UPDATE commitments SET created_at = '2026-07-01T00:00:00.000000000Z'")
		return err
	}); err != nil {
		t.Fatal(err)
	}

	// The outlook is the source of truth for overdue.
	oSecret, _ := f.token(t, f.admin, "commitments:read")
	status, raw := f.get(t, oSecret, "/outlook")
	if status != http.StatusOK {
		t.Fatalf("outlook: %d %s", status, raw)
	}
	var outlook struct {
		Currencies []struct {
			Currency     string            `json:"currency"`
			Overdue      map[string]string `json:"overdue"`
			OverdueCount int               `json:"overdue_count"`
		} `json:"currencies"`
	}
	if err := json.Unmarshal(raw, &outlook); err != nil || len(outlook.Currencies) == 0 || outlook.Currencies[0].OverdueCount == 0 {
		t.Fatalf("outlook has no overdue to compare: %s", raw)
	}

	read := func(grants ...string) attentionDoc {
		t.Helper()
		secret, _ := f.token(t, f.admin, grants...)
		status, raw := f.get(t, secret, "/attention")
		if status != http.StatusOK {
			t.Fatalf("%v: HTTP %d %s", grants, status, raw)
		}
		var doc attentionDoc
		if err := json.Unmarshal(raw, &doc); err != nil {
			t.Fatal(err)
		}
		// Every member key is present (null, not absent).
		var keys map[string]json.RawMessage
		_ = json.Unmarshal(raw, &keys)
		for _, k := range []string{"as_of", "matches", "suggestions_pending", "assistant_questions", "alerts_open", "connections", "unmatched_outgoing", "overdue"} {
			if _, ok := keys[k]; !ok {
				t.Errorf("%v: member %s is missing", grants, k)
			}
		}
		if doc.AsOf != "2026-11-15" {
			t.Errorf("as_of %q", doc.AsOf)
		}
		return doc
	}
	shown := func(d attentionDoc) []string {
		var s []string
		for name, ok := range map[string]bool{"matches": d.Matches != nil, "suggestions_pending": d.SuggestionsPending != nil, "assistant_questions": d.AssistantQuestions != nil, "alerts_open": d.AlertsOpen != nil,
			"connections": d.Connections != nil, "unmatched_outgoing": d.UnmatchedOutgoing != nil, "overdue": d.Overdue != nil} {
			if ok {
				s = append(s, name)
			}
		}
		slices.Sort(s)
		return s
	}
	for _, tc := range []struct {
		grants []string
		want   []string
	}{
		{[]string{"commitments:read"}, []string{"matches", "overdue"}},
		{[]string{"decisions:read"}, []string{"alerts_open", "suggestions_pending"}},
		{[]string{"connections:read"}, []string{"connections"}},
		{[]string{"connections:read", "sorting:read"}, []string{"assistant_questions", "connections"}},
		{[]string{"connections:read", "commitments:read"}, []string{"connections", "matches", "overdue", "unmatched_outgoing"}},
		{[]string{"commitments:write", "decisions:write", "connections:write"}, []string{"alerts_open", "connections", "matches", "overdue", "suggestions_pending", "unmatched_outgoing"}},
	} {
		d := read(tc.grants...)
		if got := shown(d); !slices.Equal(got, tc.want) {
			t.Errorf("grants %v: members %v, want %v", tc.grants, got, tc.want)
		}
	}

	d := read("commitments:read")
	if len(*d.Overdue) != len(outlook.Currencies) {
		t.Fatalf("overdue lines: %+v vs outlook %+v", *d.Overdue, outlook.Currencies)
	}
	for i, o := range outlook.Currencies {
		a := (*d.Overdue)[i]
		if a.Currency != o.Currency || a.Count != o.OverdueCount || a.Amount["amount"] != o.Overdue["amount"] || a.Amount["currency"] != o.Overdue["currency"] {
			t.Errorf("overdue %+v differs from the outlook's %+v", a, o)
		}
	}
	if full := read("commitments:read", "decisions:read", "connections:read"); full.UnmatchedOutgoing == nil || full.UnmatchedOutgoing.Since != "2026-10-16" ||
		full.AlertsOpen == nil || full.SuggestionsPending == nil || *full.SuggestionsPending != 0 || len(*full.AlertsOpen) != 0 || full.Connections.NeedsAction != 0 {
		t.Errorf("empty instance: %+v", full)
	}

	// A principal with none of the three grants is refused, and a query is invalid.
	if status, _ := f.get(t, mustToken(t, f, "rates:read"), "/attention"); status != http.StatusForbidden {
		t.Errorf("no attention grant: HTTP %d", status)
	}
	if status, _ := f.get(t, oSecret, "/attention?limit=1"); status != http.StatusBadRequest {
		t.Errorf("a query parameter: HTTP %d", status)
	}

	// The MCP tool answers with the same per-grant redaction for a narrow token.
	secret, _ := f.token(t, f.admin, "connections:read")
	cs := f.connect(t, secret)
	var viaMCP attentionDoc
	if err := json.Unmarshal([]byte(resultText(call(t, cs, "get_attention", nil))), &viaMCP); err != nil {
		t.Fatal(err)
	}
	if got := shown(viaMCP); !slices.Equal(got, []string{"connections"}) {
		t.Errorf("get_attention with connections:read: members %v", got)
	}
}

func mustToken(t *testing.T, f *mcpFixture, grants ...string) string {
	t.Helper()
	secret, _ := f.token(t, f.admin, grants...)
	return secret
}

// TestReviewAndDirectionFilters checks the new list filters over HTTP: bad
// values are 400 and good ones are accepted.
func TestReviewAndDirectionFilters(t *testing.T) {
	f := newMCPFixture(t, mcpOpts{})
	secret, _ := f.token(t, f.admin, "commitments:read", "connections:read")
	for path, want := range map[string]int{
		"/payment-matches?needs_review=true":                    http.StatusOK,
		"/payment-matches?needs_review=false&state=confirmed":   http.StatusOK,
		"/payment-matches?needs_review=maybe":                   http.StatusBadRequest,
		"/payment-matches?needs_review=true&needs_review=false": http.StatusBadRequest,
		"/transactions?direction=out":                           http.StatusOK,
		"/transactions?direction=in":                            http.StatusOK,
		"/transactions?direction=sideways":                      http.StatusBadRequest,
		"/transactions?direction=in&direction=out":              http.StatusBadRequest,
	} {
		if status, body := f.get(t, secret, path); status != want {
			t.Errorf("GET %s: HTTP %d, want %d: %s", path, status, want, body)
		}
	}
}

// TestAttentionDoesNotWrite: GET /attention builds overdue without storing the
// occurrences it reads (ADR-0087), and its figure equals the outlook's, which
// does store them.
func TestAttentionDoesNotWrite(t *testing.T) {
	f := newMCPFixture(t, mcpOpts{})
	adminSecret, _ := f.token(t, f.admin, "commitments:write")
	args := newCommitmentArgs("Overdue rent")
	args["start_date"] = "2026-08-01"
	body, _ := json.Marshal(args)
	req, _ := http.NewRequest("POST", f.ts.URL+"/api/v1/commitments", strings.NewReader(string(body)))
	req.Header.Set("Authorization", "Bearer "+adminSecret)
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil || resp.StatusCode != http.StatusCreated {
		t.Fatalf("create commitment: %v %v", resp, err)
	}
	_ = resp.Body.Close()
	if err := f.db.WriteTx(context.Background(), func(ctx context.Context, tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "UPDATE commitments SET created_at = '2026-07-01T00:00:00.000000000Z'")
		return err
	}); err != nil {
		t.Fatal(err)
	}
	count := func(table string) (n int) {
		t.Helper()
		if err := f.db.ReadTx(context.Background(), func(ctx context.Context, tx *sql.Tx) error {
			return tx.QueryRowContext(ctx, "SELECT count(*) FROM "+table).Scan(&n)
		}); err != nil {
			t.Fatal(err)
		}
		return n
	}
	if count("commitment_occurrences") != 0 || count("commitment_occurrence_horizons") != 0 {
		t.Fatal("expected nothing materialised before the read")
	}
	secret, _ := f.token(t, f.admin, "commitments:read")
	status, raw := f.get(t, secret, "/attention")
	if status != http.StatusOK {
		t.Fatalf("attention: %d %s", status, raw)
	}
	var doc attentionDoc
	if err := json.Unmarshal(raw, &doc); err != nil || doc.Overdue == nil || len(*doc.Overdue) == 0 || (*doc.Overdue)[0].Count == 0 {
		t.Fatalf("attention has no overdue: %s", raw)
	}
	if n := count("commitment_occurrences"); n != 0 {
		t.Fatalf("GET /attention stored %d occurrences", n)
	}
	if n := count("commitment_occurrence_horizons"); n != 0 {
		t.Fatalf("GET /attention moved %d horizons", n)
	}
	// The outlook (which stores them) reports the same overdue line.
	status, raw = f.get(t, secret, "/outlook")
	if status != http.StatusOK {
		t.Fatalf("outlook: %d %s", status, raw)
	}
	var o struct {
		Currencies []struct {
			Currency     string            `json:"currency"`
			Overdue      map[string]string `json:"overdue"`
			OverdueCount int               `json:"overdue_count"`
		} `json:"currencies"`
	}
	if err := json.Unmarshal(raw, &o); err != nil || len(o.Currencies) == 0 {
		t.Fatalf("outlook: %s", raw)
	}
	a := (*doc.Overdue)[0]
	if o.Currencies[0].OverdueCount != a.Count || o.Currencies[0].Overdue["amount"] != a.Amount["amount"] || o.Currencies[0].Currency != a.Currency {
		t.Fatalf("attention %+v differs from outlook %+v", a, o.Currencies[0])
	}
	if count("commitment_occurrences") == 0 {
		t.Fatal("the outlook is expected to store occurrences; the comparison is moot otherwise")
	}
}
