package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/bankconnect"
	"github.com/aurimasniekis/go-ledger/internal/domain/bankimport"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/httpapi"
	"github.com/aurimasniekis/go-ledger/internal/mcpserver"
	"github.com/aurimasniekis/go-ledger/internal/store"
)

// purgeRig is an API fixture with an imported bank whose October rent is paid
// by a confirmed match and whose gym payment was recorded by hand.
type purgeRig struct {
	*apiFixture
	t        *testing.T
	b        *bankFixture
	id       string
	rent     string // the rent's October occurrence
	gym      string // the gym's October occurrence
	match    string
	matchVer int64
}

type purgePreview struct {
	CanPurge     bool     `json:"can_purge"`
	Refusals     []string `json:"refusals"`
	Confirmation *string  `json:"confirmation"`
	Version      int64    `json:"version"`
	Deleted      struct {
		Accounts, Balances, Transactions int
	} `json:"deleted"`
	KeptMatches struct {
		PaidEvidence int `json:"paid_evidence"`
		Occurrences  int `json:"occurrences"`
	} `json:"kept_matches"`
}

func newPurgeRig(t *testing.T) *purgeRig {
	t.Helper()
	f := newAPIFixture(t)
	f.now = time.Date(2026, 11, 21, 12, 0, 0, 0, time.UTC)
	g := &purgeRig{apiFixture: f, t: t, b: importFakeBank(t, f)}
	g.id = string(g.b.conn.ID)
	commit := func(name, amount string) string {
		id := f.createCommitmentAt(t, earlier, fmt.Sprintf(`{"name":%q,"kind":"service","amount":{"amount":%q,"currency":"EUR"},"schedule":{"version":1,"frequency":"monthly","interval":1,"day":2},"start_date":"2026-01-01"}`, name, amount))
		return f.occurrences(t, "month=2026-10&commitment_id="+id, "alice").Items[0].ID
	}
	g.rent, g.gym = commit("Rent", "800.00"), commit("Gym", "30.00")
	rec := f.do("POST", "/api/v1/payment-matches", fmt.Sprintf(`{"transaction_id":%q,"occurrence_id":%q,"amount":{"amount":"800.00","currency":"EUR"}}`, g.b.tx(t, "RENT 2026-10").ID, g.rent), g.admin())
	var m struct {
		ID      string
		Version int64
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &m); err != nil || rec.Code != 201 {
		t.Fatalf("match: %d %s", rec.Code, rec.Body.String())
	}
	g.match, g.matchVer = m.ID, m.Version
	if rec := f.do("POST", "/api/v1/occurrences/"+g.gym+"/manual-payments", `{"amount":{"amount":"30.00","currency":"EUR"},"paid_on":"2026-10-03"}`, g.admin()); rec.Code != 201 {
		t.Fatalf("manual payment: %d %s", rec.Code, rec.Body.String())
	}
	return g
}

func (g *purgeRig) admin() map[string]string { return map[string]string{"X-Test-User": g.ids["alice"]} }

func (g *purgeRig) preview() purgePreview {
	g.t.Helper()
	rec := g.do("GET", "/api/v1/bank-connections/"+g.id+"/purge-preview", "", g.admin())
	var p purgePreview
	if err := json.Unmarshal(rec.Body.Bytes(), &p); err != nil || rec.Code != 200 {
		g.t.Fatalf("preview: %d %s", rec.Code, rec.Body.String())
	}
	if rec.Header().Get("ETag") != fmt.Sprintf(`"%d"`, p.Version) || p.CanPurge != (p.Confirmation != nil) || p.CanPurge != (len(p.Refusals) == 0) {
		g.t.Fatalf("preview contradicts itself: %s %s", rec.Header().Get("ETag"), rec.Body.String())
	}
	return p
}

// purge posts a purge as hdr and returns the status, error code and body.
func (g *purgeRig) purge(confirmation string, version int64, hdr map[string]string) (int, string, string) {
	g.t.Helper()
	rec := g.do("POST", "/api/v1/bank-connections/"+g.id+"/purge", fmt.Sprintf(`{"confirmation":%q,"version":%d}`, confirmation, version), hdr)
	var e struct{ Code string }
	_ = json.Unmarshal(rec.Body.Bytes(), &e)
	return rec.Code, e.Code, rec.Body.String()
}

func (g *purgeRig) backups() []string {
	g.t.Helper()
	files, err := filepath.Glob(g.db.Path() + ".pre-purge-*")
	if err != nil {
		g.t.Fatal(err)
	}
	return files
}

// untouched fails unless the bank's data, the match and the audit log are as
// before any purge, with no backup left behind.
func (g *purgeRig) untouched(what string) {
	g.t.Helper()
	if n := g.countRows(g.t, "SELECT count(*) FROM bank_connections WHERE id = ?", g.id); n != 1 {
		g.t.Fatalf("%s: the connection is gone", what)
	}
	if g.countRows(g.t, "SELECT count(*) FROM bank_transactions") == 0 || g.countRows(g.t, "SELECT count(*) FROM payment_matches WHERE transaction_id IS NULL") != 0 {
		g.t.Errorf("%s: bank facts or matches changed", what)
	}
	if n := g.countRows(g.t, "SELECT count(*) FROM audit_log WHERE action = 'bank_connection.purged'"); n != 0 {
		g.t.Errorf("%s: %d purge audit entries", what, n)
	}
	if b := g.backups(); len(b) != 0 {
		g.t.Errorf("%s: backups left behind: %v", what, b)
	}
}

// TestPurgeThroughTheAPI: preview, confirm, delete (ADR-0111). Paid history
// and manual payments stay, the backup is valid and holds the deleted data,
// and the audit entry names the person.
func TestPurgeThroughTheAPI(t *testing.T) {
	g := newPurgeRig(t)
	monthBefore := monthFigures(t, g.apiFixture, "2026-10", g.admin())

	p := g.preview()
	if p.CanPurge || strings.Join(p.Refusals, ",") != "connection_not_disconnected" || p.Deleted.Accounts != 3 {
		t.Fatalf("preview of an active connection: %+v", p)
	}
	if code, ec, _ := g.purge("0", p.Version, g.admin()); code != 409 || ec != "connection_not_disconnected" {
		t.Errorf("purge of an active connection: %d %s", code, ec)
	}
	g.untouched("purge of an active connection")

	disconnectFake(t, g.b)
	p = g.preview()
	if !p.CanPurge || p.KeptMatches.PaidEvidence != 1 || p.KeptMatches.Occurrences != 1 || p.Deleted.Transactions != g.countRows(t, "SELECT count(*) FROM bank_transactions") {
		t.Fatalf("preview: %+v", p)
	}
	var logged bytes.Buffer
	g.connections.Log = slog.New(slog.NewJSONHandler(&logged, nil))
	code, _, body := g.purge(*p.Confirmation, p.Version, g.admin())
	if code != 200 {
		t.Fatalf("purge: %d %s\n%s", code, body, g.log.String())
	}
	var done struct {
		BackupFile string `json:"backup_file"`
		purgePreview
	}
	if err := json.Unmarshal([]byte(body), &done); err != nil || done.Deleted != p.Deleted || done.KeptMatches != p.KeptMatches {
		t.Errorf("the purge did something else than its preview: %s", body)
	}
	files := g.backups()
	if len(files) != 1 || filepath.Base(files[0]) != done.BackupFile {
		t.Fatalf("backups %v, answered %q", files, done.BackupFile)
	}
	if line := logged.String(); !strings.Contains(line, `"connection_id":"`+g.id+`"`) || !strings.Contains(line, `"backup":"`+done.BackupFile+`"`) {
		t.Errorf("the log does not name the backup: %s", line)
	}
	if _, err := store.VerifyBackup(context.Background(), files[0]); err != nil {
		t.Error(err)
	}
	old, err := store.Open(context.Background(), files[0], store.Options{})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = old.Close() }()
	if n := (&apiFixture{db: old}).countRows(t, "SELECT count(*) FROM bank_transactions"); n != p.Deleted.Transactions {
		t.Errorf("the backup holds %d transactions, want %d", n, p.Deleted.Transactions)
	}

	for _, tb := range []string{"bank_connections", "bank_accounts", "bank_transactions", "bank_balance_snapshots", "bank_refresh_runs", "bank_account_sync", "pragma_foreign_key_check"} {
		if n := g.countRows(t, "SELECT count(*) FROM "+tb); n != 0 {
			t.Errorf("%s has %d rows after the purge", tb, n)
		}
	}
	for name, occ := range map[string]string{"rent (matched)": g.rent, "gym (by hand)": g.gym} {
		if st := g.getOccurrence(t, occ).Payment.Status; st != "paid" {
			t.Errorf("%s is %s after the purge", name, st)
		}
	}
	if got := monthFigures(t, g.apiFixture, "2026-10", g.admin()); got != monthBefore {
		t.Errorf("month view changed:\n%s\nbefore:\n%s", got, monthBefore)
	}
	if n := g.countRows(t, "SELECT count(*) FROM audit_log WHERE action = 'bank_connection.purged' AND target_id = ? AND actor_kind = 'user' AND actor_user_id = ? AND json_extract(details, '$.by') = 'api' AND json_extract(details, '$.snapshots_paid') = '1'", g.id, g.ids["alice"]); n != 1 {
		t.Errorf("%d matching audit entries", n)
	}
	if code, _, _ := g.purge(*p.Confirmation, p.Version, g.admin()); code != 404 {
		t.Errorf("second purge: %d", code)
	}
	if rec := g.do("GET", "/api/v1/bank-connections/"+g.id+"/purge-preview", "", g.admin()); rec.Code != 404 {
		t.Errorf("preview after the purge: %d", rec.Code)
	}
}

// TestPurgeNeedsTheExactPreview: a confirmation is good for one state of the
// data only, also when every count is the same.
func TestPurgeNeedsTheExactPreview(t *testing.T) {
	g := newPurgeRig(t)
	disconnectFake(t, g.b)
	p := g.preview()
	if again := g.preview(); *again.Confirmation != *p.Confirmation {
		t.Error("two previews of the same data have different confirmations")
	}
	for name, c := range map[string]struct {
		body string
		want int
		code string
	}{
		"no confirmation":    {fmt.Sprintf(`{"version":%d}`, p.Version), 400, "validation_failed"},
		"empty confirmation": {fmt.Sprintf(`{"confirmation":"","version":%d}`, p.Version), 400, "validation_failed"},
		"unknown member":     {fmt.Sprintf(`{"confirmation":%q,"version":%d,"force":true}`, *p.Confirmation, p.Version), 400, "validation_failed"},
		"no version":         {fmt.Sprintf(`{"confirmation":%q}`, *p.Confirmation), 428, "precondition_required"},
		"stale version":      {fmt.Sprintf(`{"confirmation":%q,"version":%d}`, *p.Confirmation, p.Version-1), 409, "version_conflict"},
		"made up":            {fmt.Sprintf(`{"confirmation":"yes","version":%d}`, p.Version), 409, "purge_preview_changed"},
	} {
		rec := g.do("POST", "/api/v1/bank-connections/"+g.id+"/purge", c.body, g.admin())
		if rec.Code != c.want || !strings.Contains(rec.Body.String(), `"code":"`+c.code+`"`) {
			t.Errorf("%s: %d %s", name, rec.Code, rec.Body.String())
		}
	}
	g.untouched("refused confirmations")

	// The person corrects the match: the counts stay, the preview does not.
	h := g.admin()
	h["If-Match"] = fmt.Sprintf(`"%d"`, g.matchVer)
	if rec := g.do("POST", "/api/v1/payment-matches/"+g.match+"/correct", `{"amount":{"amount":"790.00","currency":"EUR"}}`, h); rec.Code != 200 {
		t.Fatalf("correct: %d %s", rec.Code, rec.Body.String())
	}
	now := g.preview()
	if now.Deleted != p.Deleted || now.KeptMatches != p.KeptMatches || now.Version != p.Version {
		t.Fatalf("the correction changed the counts, so this test proves nothing: %+v %+v", now, p)
	}
	if code, ec, _ := g.purge(*p.Confirmation, p.Version, g.admin()); code != 409 || ec != "purge_preview_changed" {
		t.Errorf("outdated confirmation: %d %s", code, ec)
	}
	g.untouched("outdated confirmation")
}

// TestPurgeAccess: the sensitive-write gate (ADR-0066 point 19) applies.
func TestPurgeAccess(t *testing.T) {
	g := newPurgeRig(t)
	disconnectFake(t, g.b)
	p := g.preview()
	alice := g.ids["alice"]
	stale := g.signIn(t, "alice")
	with := func(kv ...string) map[string]string {
		h := map[string]string{"X-Test-User": alice}
		for i := 0; i < len(kv); i += 2 {
			h[kv[i]] = kv[i+1]
		}
		return h
	}
	for name, c := range map[string]struct {
		hdr  map[string]string
		want int
		code string
	}{
		"nobody":                 {nil, 401, "unauthenticated"},
		"read-only user":         {map[string]string{"X-Test-User": g.ids["bob"]}, 403, "forbidden"},
		"token that may write":   {with("X-Test-Token-Grants", "connections:write"), 403, "root_token_required"},
		"root token through MCP": {with("X-Test-Root-Token", "1", httpapi.MCPToolHeader, "purge_bank_connection"), 403, "forbidden"},
	} {
		if code, ec, body := g.purge(*p.Confirmation, p.Version, c.hdr); code != c.want || ec != c.code {
			t.Errorf("%s: %d %s", name, code, body)
		}
	}
	noCSRF := map[string]string{"Cookie": stale["Cookie"]}
	if code, ec, _ := g.purge(*p.Confirmation, p.Version, noCSRF); code != 403 || ec != "csrf_failed" {
		t.Errorf("session without CSRF: %d %s", code, ec)
	}
	g.untouched("refused callers")
	if rec := g.do("GET", "/api/v1/bank-connections/"+g.id+"/purge-preview", "", map[string]string{"X-Test-User": g.ids["bob"]}); rec.Code != 403 {
		t.Errorf("read-only preview: %d", rec.Code)
	}
	if code, _, body := g.purge(*p.Confirmation, p.Version, with("X-Test-Root-Token", "1")); code != 200 {
		t.Errorf("root token: %d %s", code, body)
	}
}

// TestPurgeAgainstARunningImport: a refresh that runs refuses the purge,
// whether the database says so or, past the run's lease, only this process
// knows; and no refresh can start while the purge works.
func TestPurgeAgainstARunningImport(t *testing.T) {
	g := newPurgeRig(t)
	disconnectFake(t, g.b)
	p := g.preview()
	eng := g.connections.Engine.(*bankimport.Engine)
	refused := func(what string) {
		t.Helper()
		if code, ec, body := g.purge(*p.Confirmation, p.Version, g.admin()); code != 409 || ec != "refresh_in_progress" {
			t.Errorf("%s: %d %s", what, code, body)
		}
		g.untouched(what)
	}
	if err := eng.Exclusive(g.b.conn.ID, func() error { refused("engine lock held"); return nil }); err != nil {
		t.Fatal(err)
	}

	run, err := g.b.facts.StartRefresh(context.Background(), g.b.conn.ID, g.now, 0)
	if err != nil {
		t.Fatal(err)
	}
	if q := g.preview(); q.CanPurge || strings.Join(q.Refusals, ",") != "refresh_in_progress" {
		t.Errorf("preview during a refresh: %+v", q)
	}
	refused("run in the database")
	run.Outcome, run.FinishedAt = banking.RefreshInterrupted, g.now
	if _, err := g.b.facts.FinishRefresh(context.Background(), run); err != nil {
		t.Fatal(err)
	}

	// The finished run is one more row to delete, so the old preview is out.
	if code, ec, _ := g.purge(*p.Confirmation, p.Version, g.admin()); code != 409 || ec != "purge_preview_changed" {
		t.Errorf("preview from before the run: %d %s", code, ec)
	}
	p = g.preview()
	write := g.connections.PurgeBackup
	g.connections.PurgeBackup = func(ctx context.Context, at time.Time) (bankconnect.PurgeBackup, error) {
		if err := eng.Exclusive(g.b.conn.ID, func() error { return nil }); !errors.Is(err, banking.ErrRefreshInProgress) {
			t.Errorf("a refresh could start during the purge: %v", err)
		}
		return write(ctx, at)
	}
	if code, _, body := g.purge(*p.Confirmation, p.Version, g.admin()); code != 200 {
		t.Errorf("purge after the run: %d %s", code, body)
	}
	if err := eng.Exclusive(g.b.conn.ID, func() error { return nil }); err != nil {
		t.Errorf("the lock was kept: %v", err)
	}
}

// TestPurgeBackupComesFirst: no backup, no purge; a change during the backup
// refuses the purge; and a purge that did not happen leaves no file.
func TestPurgeBackupComesFirst(t *testing.T) {
	g := newPurgeRig(t)
	disconnectFake(t, g.b)
	p := g.preview()
	write := g.connections.PurgeBackup

	g.connections.PurgeBackup = func(context.Context, time.Time) (bankconnect.PurgeBackup, error) {
		return bankconnect.PurgeBackup{}, errors.New("disk full at /private/path")
	}
	code, ec, body := g.purge(*p.Confirmation, p.Version, g.admin())
	if code != http.StatusServiceUnavailable || ec != "purge_backup_failed" || strings.Contains(body, "/private/path") {
		t.Errorf("failed backup: %d %s", code, body)
	}
	g.untouched("failed backup")

	g.connections.PurgeTimeout = 20 * time.Millisecond
	g.connections.PurgeBackup = func(ctx context.Context, _ time.Time) (bankconnect.PurgeBackup, error) {
		<-ctx.Done()
		return bankconnect.PurgeBackup{}, ctx.Err()
	}
	if code, ec, body := g.purge(*p.Confirmation, p.Version, g.admin()); code != http.StatusServiceUnavailable || ec != "dependency_unavailable" {
		t.Errorf("out of time: %d %s", code, body)
	}
	g.untouched("out of time")
	g.connections.PurgeTimeout = 0

	g.connections.PurgeBackup = func(ctx context.Context, at time.Time) (bankconnect.PurgeBackup, error) {
		b, err := write(ctx, at)
		h := g.admin()
		h["If-Match"] = fmt.Sprintf(`"%d"`, g.matchVer)
		if rec := g.do("POST", "/api/v1/payment-matches/"+g.match+"/unmatch", "{}", h); rec.Code != 200 {
			t.Errorf("unmatch during the backup: %d %s", rec.Code, rec.Body.String())
		}
		return b, err
	}
	if code, ec, body := g.purge(*p.Confirmation, p.Version, g.admin()); code != 409 || ec != "purge_preview_changed" {
		t.Errorf("change during the backup: %d %s", code, body)
	}
	g.untouched("change during the backup")
}

// TestPurgeRoutesAreDeliberate: the purge is reachable through its two routes
// only (ADR-0111). A connection has no DELETE, which is what a Terraform
// resource or a generic client would call, and no MCP tool leads to a purge.
func TestPurgeRoutesAreDeliberate(t *testing.T) {
	f := newAPIFixture(t)
	want := map[string]bool{"GET /api/v1/bank-connections/{id}/purge-preview": true, "POST /api/v1/bank-connections/{id}/purge": true}
	for _, r := range f.srv.APIRoutes(httpapi.APIPrefix) {
		key := r.Method + " " + r.Path
		if strings.Contains(strings.ToLower(r.Path), "purge") {
			if !want[key] {
				t.Errorf("unexpected purge route %s", key)
			}
			delete(want, key)
		}
		if r.Method == http.MethodDelete && (strings.HasPrefix(r.Path, "/api/v1/bank-connections") || r.Path == "/api/v1/bank-accounts/{id}" || r.Path == "/api/v1/transactions/{id}") {
			t.Errorf("%s deletes bank facts", key)
		}
	}
	for key := range want {
		t.Errorf("%s is missing", key)
	}
	for _, tl := range mcpserver.Tools() {
		if strings.Contains(strings.ToLower(tl.Name+" "+tl.Path+" "+tl.Description), "purge") {
			t.Errorf("MCP tool %s mentions a purge", tl.Name)
		}
	}
}
