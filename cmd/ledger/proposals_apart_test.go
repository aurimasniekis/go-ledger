package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
)

// TestProposalsStayApart: two costs of one amount a day apart stay two, and a
// commitment of another name closes a proposal only through a confirmed
// payment of it, in the API, MCP, the CLI and what the alerts read.
func TestProposalsStayApart(t *testing.T) {
	f := newMCPFixture(t, mcpOpts{})
	bank := importFakeBankInto(t, f.db)
	model := string(bank.tx(t, "STREAMING SERVICE").ID)
	// Monthly from August, and a quarterly one in February, May, August and
	// November.
	n := 0
	ids := map[string][]string{}
	err := f.db.WriteTx(context.Background(), func(ctx context.Context, tx *sql.Tx) error {
		add := func(name, amount string, dates ...string) error {
			for _, date := range dates {
				n++
				id := fmt.Sprintf("01JD3Y4C8V9M2Q7W5R6T0XZ%03d", n)
				ids[name] = append(ids[name], id)
				if _, err := tx.ExecContext(ctx, "INSERT INTO bank_transactions (id, account_id, provider, dedupe_key, key_kind, booking_status, provider_status,"+
					" source_amount, source_currency, booking_date, raw_description, counterparty_name, imported_at, last_seen_at)"+
					" SELECT ?, account_id, provider, 'fb:apart'||?||'#1', 'fallback', booking_status, provider_status, ?, source_currency, ?,"+
					" ?, ?, imported_at, last_seen_at FROM bank_transactions WHERE id = ?", id, n, amount, date, name, name, model); err != nil {
					return err
				}
			}
			return nil
		}
		for _, s := range []struct{ name, amount, day string }{{"Cinelo", "-9.99", "01"}, {"Tunely", "-9.99", "02"}, {"Northwind Finance", "-289.00", "03"}} {
			if err := add(s.name, s.amount, "2026-08-"+s.day, "2026-09-"+s.day, "2026-10-"+s.day, "2026-11-"+s.day); err != nil {
				return err
			}
		}
		return add("Aquaflow", "-60.00", "2026-02-15", "2026-05-15", "2026-08-15", "2026-11-15")
	})
	if err != nil {
		t.Fatal(err)
	}

	secret, _ := f.token(t, f.admin, "banking:read", "commitments:write")
	do := func(want int, method, path, body string, hdr ...string) map[string]any {
		t.Helper()
		req, err := http.NewRequest(method, f.ts.URL+"/api/v1"+path, strings.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Authorization", "Bearer "+secret)
		if body != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		for i := 0; i+1 < len(hdr); i += 2 {
			req.Header.Set(hdr[i], hdr[i+1])
		}
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = res.Body.Close() }()
		raw, err := io.ReadAll(res.Body)
		if err != nil {
			t.Fatal(err)
		}
		if res.StatusCode != want {
			t.Fatalf("%s %s: %d %s", method, path, res.StatusCode, raw)
		}
		out := map[string]any{}
		if len(raw) > 0 {
			if err := json.Unmarshal(raw, &out); err != nil {
				t.Fatal(err)
			}
		}
		return out
	}
	token := filepath.Join(t.TempDir(), "token")
	if err := os.WriteFile(token, []byte(secret+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("HOME", t.TempDir())
	t.Setenv("XDG_CONFIG_HOME", "")
	t.Setenv("LEDGER_TOKEN", "")
	t.Setenv("LEDGER_URL", "")
	t.Setenv("LEDGER_CLIENT_CONFIG", "")
	clock := func() time.Time { return mcpNow }
	alerted := alertProposals{found: proposalService(f.db, f.al, f.parts.commitments, clock), zone: calendar.FixedZone(calendar.MustLoadZone("UTC")), now: clock}
	cs := f.connect(t, secret)

	// open asserts what every surface offers.
	open := func(step string, want ...string) map[string]map[string]any {
		t.Helper()
		byName := map[string]map[string]any{}
		for _, v := range asList(t, do(200, "GET", "/commitment-proposals", "")["items"]) {
			p := asMap(t, v)
			byName[p["name"].(string)] = p
		}
		got := make([]string, 0, len(byName))
		for name := range byName {
			got = append(got, name)
		}
		slices.Sort(got)
		slices.Sort(want)
		if !slices.Equal(got, want) {
			t.Fatalf("%s: API offers %v, want %v", step, got, want)
		}
		res := call(t, cs, "list_commitment_proposals", nil)
		var out, errb strings.Builder
		if rc := run([]string{"proposals", "list", "--url", f.ts.URL, "--token-file", token, "--timeout", "10s"}, &out, &errb); rc != 0 || res.IsError {
			t.Fatalf("%s: CLI %d %s, MCP %s", step, rc, errb.String(), resultText(res))
		}
		for _, name := range []string{"Cinelo", "Tunely", "Northwind Finance", "Aquaflow"} {
			offered := slices.Contains(want, name)
			if strings.Contains(resultText(res), name) != offered || strings.Contains(out.String(), name) != offered {
				t.Errorf("%s: %s offered %v; MCP %s; CLI %s", step, name, offered, resultText(res), out.String())
			}
		}
		told, err := alerted.Open(context.Background())
		if err != nil || len(told) != len(want) {
			t.Errorf("%s: the alerts read %d of %d (%v)", step, len(told), len(want), err)
		}
		return byName
	}
	commitment := func(name, amount, every, day, start string) string {
		t.Helper()
		return do(201, "POST", "/commitments", `{"name":"`+name+`","kind":"service","amount":{"amount":"`+amount+`","currency":"EUR"},`+
			`"schedule":{"version":1,"frequency":"monthly","interval":`+every+`,"day":`+day+`},"start_date":"`+start+`"}`)["id"].(string)
	}

	found := open("at first", "Cinelo", "Tunely", "Northwind Finance", "Aquaflow")

	// Accepting one closes that one, not the other of the same amount.
	cinelo := commitment("Cinelo", "9.99", "1", "1", "2026-12-01")
	do(200, "POST", "/commitment-proposals/"+found["Cinelo"]["id"].(string)+"/accept", `{"commitment_id":"`+cinelo+`"}`, "If-Match", `"1"`)
	open("Cinelo accepted", "Tunely", "Northwind Finance", "Aquaflow")

	// The same amount, rhythm and day under another name hide nothing, and
	// neither does a quarter in other months.
	lease := commitment("Car lease", "289.00", "1", "3", "2026-08-03")
	commitment("Water rates", "60.00", "3", "15", "2026-01-15")
	open("commitments of other names", "Tunely", "Northwind Finance", "Aquaflow")

	// A confirmed payment of the series does, and taking it back undoes that.
	for i, paid := range []int{0, 3} {
		var occurrence string
		for _, v := range asList(t, do(200, "GET", fmt.Sprintf("/occurrences?month=2026-%02d&commitment_id=", 8+paid)+lease, "")["items"]) {
			if o := asMap(t, v); o["due_date"] == fmt.Sprintf("2026-%02d-03", 8+paid) {
				occurrence = o["id"].(string)
			}
		}
		m := do(201, "POST", "/payment-matches", fmt.Sprintf(`{"transaction_id":%q,"occurrence_id":%q,"amount":{"amount":"289.00","currency":"EUR"}}`, ids["Northwind Finance"][paid], occurrence))
		open("payment "+strconv.Itoa(i)+" confirmed", "Tunely", "Aquaflow")
		do(200, "POST", "/payment-matches/"+m["id"].(string)+"/unmatch", `{"reason":"not it"}`, "If-Match", `"1"`)
		open("payment "+strconv.Itoa(i)+" taken back", "Tunely", "Northwind Finance", "Aquaflow")
	}
}
