package main

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/matches"
	moneypkg "github.com/aurimasniekis/go-ledger/internal/domain/money"
	"github.com/aurimasniekis/go-ledger/internal/mcpserver"
	"github.com/aurimasniekis/go-ledger/internal/store"
	matchstore "github.com/aurimasniekis/go-ledger/internal/store/matches"
)

// purgeRun runs "ledger purge <args>" against the fixture's database file.
func purgeRun(t *testing.T, f *apiFixture, args ...string) (int, string, string) {
	t.Helper()
	var out, errb bytes.Buffer
	env := opsFor(f.db.Path())
	env.Now = func() time.Time { return time.Date(2026, 11, 2, 9, 0, 0, 0, time.UTC) }
	code := runPurge(args, &out, &errb, env)
	return code, out.String(), errb.String()
}

func (f *apiFixture) countRows(t *testing.T, query string, args ...any) int {
	t.Helper()
	var n int
	if err := f.db.ReadTx(context.Background(), func(ctx context.Context, tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, query, args...).Scan(&n)
	}); err != nil {
		t.Fatal(err)
	}
	return n
}

// outlookDue is the outlook's commitment side per currency, without balances.
// A currency with nothing due is left out: it is listed only because an
// account holds it, and a purge removes the account.
func outlookDue(o outlookResponse) string {
	var b strings.Builder
	for _, l := range o.Currencies {
		if l.StillDue.Amount == "0.00" && l.Overdue.Amount == "0.00" && l.Upcoming.Amount == "0.00" {
			continue
		}
		fmt.Fprintf(&b, "%s: due %s overdue %s upcoming %s\n", l.Currency, l.StillDue.String(), l.Overdue.String(), l.Upcoming.String())
	}
	return b.String()
}

func disconnectFake(t *testing.T, b *bankFixture) {
	t.Helper()
	c, err := b.facts.Connection(context.Background(), b.conn.ID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := b.facts.DisconnectConnection(context.Background(), b.conn.ID, c.Version, b.now); err != nil {
		t.Fatal(err)
	}
}

// TestPurgeCommand walks the explicit purge (decision D8, ADR-0082): a dry
// run of an active connection is refused, a disconnected one with only
// derived rows is reported and then purged after a backup, with an audit
// entry; the month view's payment statuses and the outlook's commitment side
// are unchanged, the purged balances leave the outlook, and nothing dangles.
func TestPurgeCommand(t *testing.T) {
	f := newAPIFixture(t)
	admin := map[string]string{"X-Test-User": f.ids["alice"]}
	f.now = time.Date(2026, 10, 1, 8, 0, 0, 0, time.UTC)
	rentID := f.createCommitment(t, `{"name":"Rent","kind":"subscription","amount":{"amount":"800.00","currency":"EUR"},"schedule":{"version":1,"frequency":"monthly","interval":1,"day":2},"start_date":"2026-10-01"}`)
	streamID := f.createCommitment(t, `{"name":"Streaming","kind":"subscription","amount":{"amount":"12.99","currency":"EUR"},"schedule":{"version":1,"frequency":"monthly","interval":1,"day":5},"start_date":"2026-10-01"}`)
	b := importFakeBank(t, f)
	f.now = time.Date(2026, 11, 1, 12, 0, 0, 0, time.UTC)
	rent := f.occurrences(t, "month=2026-10&commitment_id="+rentID, "alice").Items[0].ID
	stream := f.occurrences(t, "month=2026-10&commitment_id="+streamID, "alice").Items[0].ID
	if rec := f.do("POST", "/api/v1/occurrences/"+rent+"/manual-payments", `{"amount":{"amount":"800.00","currency":"EUR"},"paid_on":"2026-10-02"}`, admin); rec.Code != 201 {
		t.Fatalf("manual payment: %d %s", rec.Code, rec.Body.String())
	}
	// An automatic suggestion: derived, deleted with the facts.
	ms := matchstore.New(f.db, store.NewAuditLog(f.db), func() time.Time { return f.now }, nil)
	if _, err := ms.Create(context.Background(), audit.System, matches.New{TransactionID: b.tx(t, "STREAMING SERVICE").ID, OccurrenceID: stream,
		Amount: moneypkg.MustParse("12.99", "EUR"), Origin: matches.OriginAutoRule, State: matches.StateSuggested}); err != nil {
		t.Fatal(err)
	}
	rentBefore, streamBefore := f.getOccurrence(t, rent).Payment.Status, f.getOccurrence(t, stream).Payment.Status
	if rentBefore != "paid" || streamBefore == "paid" {
		t.Fatalf("before: rent %s streaming %s", rentBefore, streamBefore)
	}
	outlookBefore, _ := f.outlook(t, "?currency=EUR", admin)
	if len(outlookBefore.Accounts) != 3 {
		t.Fatalf("outlook accounts before: %d", len(outlookBefore.Accounts))
	}
	id := string(b.conn.ID)
	txs := f.countRows(t, "SELECT count(*) FROM bank_transactions")

	// Usage.
	for name, args := range map[string][]string{
		"no subcommand":       {},
		"account":             {"account", id},
		"bad id":              {"connection", "nope"},
		"two ids":             {"connection", id, id},
		"confirm another id":  {"connection", "--confirm", "01JZ0000000000000000000009", id},
		"dry run and confirm": {"connection", "--dry-run", "--confirm", id, id},
		"backup flag alone":   {"connection", "--no-backup", id},
	} {
		if code, _, _ := purgeRun(t, f, args...); code != 2 {
			t.Errorf("%s: exit %d, want 2", name, code)
		}
	}
	if code, out, _ := purgeRun(t, f, "help"); code != 0 || !strings.Contains(out, "ledger purge connection") {
		t.Errorf("help: %d %s", code, out)
	}

	// An active connection: reported, refused.
	code, out, errOut := purgeRun(t, f, "connection", id)
	if code != 1 || !strings.Contains(errOut, "disconnect it first") || !strings.Contains(out, "would be deleted") {
		t.Fatalf("dry run of an active connection: %d\n%s\n%s", code, out, errOut)
	}
	disconnectFake(t, b)

	// The dry run reports and changes nothing.
	code, out, errOut = purgeRun(t, f, "connection", "--dry-run", id)
	if code != 0 || errOut != "" {
		t.Fatalf("dry run: %d\n%s\n%s", code, out, errOut)
	}
	for _, re := range []string{`transactions\s+` + fmt.Sprint(txs) + `\n`, `accounts\s+3\n`, `balance snapshots\s+3\n`, `payment-match suggestions only automation touched\s+1\n`,
		`paid evidence \(confirmed, counting now\)\s+0\n`, `dry run: nothing was changed`} {
		if !regexp.MustCompile(re).MatchString(out) {
			t.Errorf("dry run output lacks %s:\n%s", re, out)
		}
	}
	if f.countRows(t, "SELECT count(*) FROM bank_transactions") != txs || f.countRows(t, "SELECT count(*) FROM payment_matches") != 1 {
		t.Fatal("the dry run changed something")
	}

	// A server holding the instance lock refuses the purge.
	lock, err := store.LockInstance(f.db.Path())
	if err != nil {
		t.Fatal(err)
	}
	if code, _, errOut := purgeRun(t, f, "connection", "--confirm", id, id); code != 1 || (!strings.Contains(errOut, "stop it first") || !strings.Contains(errOut, instanceLockDocs)) {
		t.Errorf("purge while locked: %d %s", code, errOut)
	}
	_ = lock.Close()

	code, out, errOut = purgeRun(t, f, "connection", "--confirm", id, id)
	if code != 0 || !strings.Contains(out, "backup written: ") || !strings.Contains(out, "purged bank connection "+id) {
		t.Fatalf("purge: %d\n%s\n%s", code, out, errOut)
	}
	backups, _ := filepath.Glob(f.db.Path() + ".pre-purge-*.db")
	if len(backups) != 1 {
		t.Fatalf("backups %v", backups)
	}
	if fi, err := os.Stat(backups[0]); err != nil || fi.Mode().Perm() != 0o600 {
		t.Errorf("backup: %v %v", fi, err)
	}
	for table, want := range map[string]int{"bank_connections": 0, "bank_accounts": 0, "bank_transactions": 0, "bank_balance_snapshots": 0, "payment_matches": 0, "manual_payments": 1} {
		if n := f.countRows(t, "SELECT count(*) FROM "+table); n != want {
			t.Errorf("%s: %d rows, want %d", table, n, want)
		}
	}
	if n := f.countRows(t, "SELECT count(*) FROM audit_log WHERE action = 'bank_connection.purged' AND target_id = ? AND actor_kind = 'system' AND json_extract(details, '$.by') = 'host'", id); n != 1 {
		t.Errorf("%d purge audit entries", n)
	}
	if n := f.countRows(t, "SELECT count(*) FROM pragma_foreign_key_check"); n != 0 {
		t.Errorf("%d foreign-key violations after the purge", n)
	}

	// The month view and the outlook: paid history and statuses as before,
	// the purged accounts' balances gone.
	if got := f.getOccurrence(t, rent).Payment.Status; got != rentBefore {
		t.Errorf("rent after the purge: %s, before %s", got, rentBefore)
	}
	if got := f.getOccurrence(t, stream).Payment.Status; got != streamBefore {
		t.Errorf("streaming after the purge: %s, before %s", got, streamBefore)
	}
	if rec := f.do("GET", "/api/v1/occurrences/summary?month=2026-10", "", admin); rec.Code != 200 {
		t.Errorf("month summary after the purge: %d %s", rec.Code, rec.Body.String())
	}
	outlookAfter, _ := f.outlook(t, "?currency=EUR", admin)
	if outlookDue(outlookAfter) != outlookDue(outlookBefore) {
		t.Errorf("outlook commitments changed:\n%s\nbefore:\n%s", outlookDue(outlookAfter), outlookDue(outlookBefore))
	}
	if len(outlookAfter.Accounts) != 0 {
		t.Errorf("outlook accounts after the purge: %+v", outlookAfter.Accounts)
	}
	for _, l := range outlookAfter.Currencies {
		if l.Balance != nil {
			t.Errorf("%s balance %s after the purge", l.Currency, l.Balance)
		}
	}

	// Gone means gone.
	if code, _, errOut := purgeRun(t, f, "connection", id); code != 1 || !strings.Contains(errOut, "no bank connection") {
		t.Errorf("second purge: %d %s", code, errOut)
	}
}

// monthFigures is what the month view says about payments: the totals and
// each row's status, paid and outstanding amounts.
func monthFigures(t *testing.T, f *apiFixture, month string, h map[string]string) string {
	t.Helper()
	rec := f.do("GET", "/api/v1/occurrences/summary?month="+month, "", h)
	if rec.Code != 200 {
		t.Fatalf("month summary: %d %s", rec.Code, rec.Body.String())
	}
	var s struct {
		Items []struct {
			ID      string         `json:"id"`
			Payment map[string]any `json:"payment"`
		} `json:"items"`
		Totals json.RawMessage `json:"totals"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &s); err != nil {
		t.Fatal(err)
	}
	var b strings.Builder
	b.Write(s.Totals)
	for _, i := range s.Items {
		fmt.Fprintf(&b, "\n%s %v %v %v", i.ID, i.Payment["status"], i.Payment["paid_amount"], i.Payment["outstanding_amount"])
	}
	return b.String()
}

// TestPurgeCommandKeepsPaidHistory is the operator's policy end to end
// (ADR-0082, "evidence snapshot, then purge"): a person's confirmed match
// pays rent; the dry run reports the snapshot and writes nothing; the purge
// keeps the match with its evidence snapshot, rent stays paid with the
// purged-evidence note, the month view's figures and the outlook's
// commitment side are unchanged, the match can no longer change and the
// audit entry counts it.
func TestPurgeCommandKeepsPaidHistory(t *testing.T) {
	f := newAPIFixture(t)
	admin := map[string]string{"X-Test-User": f.ids["alice"]}
	f.now = time.Date(2026, 11, 21, 12, 0, 0, 0, time.UTC)
	b := importFakeBank(t, f)
	rentID := f.createCommitmentAt(t, earlier, `{"name":"Rent","kind":"service","amount":{"amount":"800.00","currency":"EUR"},"schedule":{"version":1,"frequency":"monthly","interval":1,"day":2},"start_date":"2026-01-01"}`)
	oct := f.occurrences(t, "month=2026-10&commitment_id="+rentID, "alice").Items[0].ID
	rentTx := b.tx(t, "RENT 2026-10")
	body := fmt.Sprintf(`{"transaction_id":%q,"occurrence_id":%q,"amount":{"amount":"800.00","currency":"EUR"}}`, rentTx.ID, oct)
	rec := f.do("POST", "/api/v1/payment-matches", body, admin)
	if rec.Code != 201 {
		t.Fatalf("match: %d %s", rec.Code, rec.Body.String())
	}
	var created struct {
		ID      string `json:"id"`
		Version int64  `json:"version"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil {
		t.Fatal(err)
	}
	if got := f.getOccurrence(t, oct).Payment.Status; got != "paid" {
		t.Fatalf("before: %s", got)
	}
	monthBefore := monthFigures(t, f, "2026-10", admin)
	outlookBefore, _ := f.outlook(t, "?currency=EUR", admin)
	disconnectFake(t, b)
	id := string(b.conn.ID)

	code, out, errOut := purgeRun(t, f, "connection", id)
	if code != 0 || errOut != "" || !regexp.MustCompile(`paid evidence \(confirmed, counting now\)\s+1\n`).MatchString(out) ||
		!regexp.MustCompile(`occurrences of these matches \(payment state unchanged\)\s+1\n`).MatchString(out) {
		t.Fatalf("dry run: %d\n%s\n%s", code, out, errOut)
	}
	if f.countRows(t, "SELECT count(*) FROM payment_matches WHERE transaction_id IS NOT NULL") != 1 || f.countRows(t, "SELECT count(*) FROM bank_connections") != 1 {
		t.Fatal("the dry run changed something")
	}
	code, out, errOut = purgeRun(t, f, "connection", "--confirm", id, id)
	if code != 0 || !strings.Contains(out, "backup written: ") || !strings.Contains(out, "purged bank connection "+id) {
		t.Fatalf("purge: %d\n%s\n%s", code, out, errOut)
	}
	if n := f.countRows(t, "SELECT count(*) FROM pragma_foreign_key_check"); n != 0 {
		t.Errorf("%d foreign-key violations after the purge", n)
	}
	var integrity string
	if err := f.db.ReadTx(context.Background(), func(ctx context.Context, tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "PRAGMA integrity_check").Scan(&integrity)
	}); err != nil || integrity != "ok" {
		t.Errorf("integrity_check: %q %v", integrity, err)
	}

	// Paid history: rent stays paid, with the note; the figures are as before.
	occ := f.getOccurrence(t, oct)
	if occ.Payment.Status != "paid" {
		t.Errorf("after the purge: %s", occ.Payment.Status)
	}
	rec = f.do("GET", "/api/v1/occurrences/"+oct, "", admin)
	if !strings.Contains(rec.Body.String(), `"purged_evidence_count":1`) || !strings.Contains(rec.Body.String(), `"evidence_purged_at":"2026-11-02T09:00:00Z"`) {
		t.Errorf("occurrence after the purge: %s", rec.Body.String())
	}
	if got := monthFigures(t, f, "2026-10", admin); got != monthBefore {
		t.Errorf("month view changed:\n%s\nbefore:\n%s", got, monthBefore)
	}
	// The month view's evidence (ADR-0096): still paid on the snapshot's
	// booking date, with no transaction and no bank text left to show.
	items, _ := monthSummaryItems(t, f, "2026-10", admin)
	if it := items[oct]; it.Paid == nil || it.Paid.Date != "2026-10-02" || it.Paid.Kind != "bank_transaction" || len(it.Evidence) != 1 || it.Evidence[0].Bank == nil ||
		it.Evidence[0].Bank.TransactionID != nil || it.Evidence[0].Bank.Description != nil || it.Evidence[0].Bank.PurgedAt == nil ||
		it.Evidence[0].Bank.BookingDate == nil || *it.Evidence[0].Bank.BookingDate != "2026-10-02" {
		t.Errorf("month view evidence after the purge: %+v", it)
	}
	outlookAfter, _ := f.outlook(t, "?currency=EUR", admin)
	if outlookDue(outlookAfter) != outlookDue(outlookBefore) {
		t.Errorf("outlook commitments changed:\n%s\nbefore:\n%s", outlookDue(outlookAfter), outlookDue(outlookBefore))
	}

	// The match: no transaction, the snapshot, no bank text, frozen.
	rec = f.do("GET", "/api/v1/payment-matches/"+created.ID, "", admin)
	var m struct {
		TransactionID    *string         `json:"transaction_id"`
		Transaction      json.RawMessage `json:"transaction"`
		CountsAsEvidence bool            `json:"counts_as_evidence"`
		Version          int64           `json:"version"`
		PurgedEvidence   *struct {
			Amount      struct{ Amount, Currency string } `json:"amount"`
			BookingDate string                            `json:"booking_date"`
			Provider    string                            `json:"provider"`
			Counted     bool                              `json:"counted"`
			PurgedAt    string                            `json:"purged_at"`
		} `json:"purged_evidence"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &m); err != nil || rec.Code != 200 {
		t.Fatalf("match after the purge: %d %s %v", rec.Code, rec.Body.String(), err)
	}
	if m.TransactionID != nil || string(m.Transaction) != "null" || !m.CountsAsEvidence || m.PurgedEvidence == nil ||
		m.PurgedEvidence.Amount.Amount != "-800.00" || m.PurgedEvidence.Amount.Currency != "EUR" || m.PurgedEvidence.BookingDate != "2026-10-02" ||
		m.PurgedEvidence.Provider != rentTx.Provider || !m.PurgedEvidence.Counted || m.PurgedEvidence.PurgedAt != "2026-11-02T09:00:00Z" {
		t.Errorf("match after the purge: %s", rec.Body.String())
	}
	if strings.Contains(rec.Body.String(), "RENT 2026-10") || strings.Contains(rec.Body.String(), "Example Landlord") {
		t.Errorf("bank text kept after the purge: %s", rec.Body.String())
	}
	f.now = time.Date(2026, 11, 21, 13, 0, 0, 0, time.UTC)
	rec = f.do("POST", "/api/v1/payment-matches/"+created.ID+"/unmatch", `{}`, map[string]string{"X-Test-User": f.ids["alice"], "If-Match": fmt.Sprintf(`"%d"`, m.Version)})
	if rec.Code != 409 || !strings.Contains(rec.Body.String(), "match_state") || !strings.Contains(rec.Body.String(), "purged") {
		t.Errorf("unmatch of a purged match: %d %s", rec.Code, rec.Body.String())
	}
	if n := f.countRows(t, "SELECT count(*) FROM audit_log WHERE action = 'bank_connection.purged' AND json_extract(details, '$.snapshots_paid') = '1' AND json_extract(details, '$.occurrences') = '1'"); n != 1 {
		t.Errorf("%d purge audit entries with the snapshot counts", n)
	}
}

// TestPurgeHasNoAPIOrMCP: the purge is a host command only (ADR-0082): no
// route or operation of the served API and no MCP tool can purge bank facts.
// (The API does describe the evidence snapshot a purge leaves on a match.)
func TestPurgeHasNoAPIOrMCP(t *testing.T) {
	f := newAPIFixture(t)
	rec := f.do("GET", "/api/v1/openapi.yaml", "", nil)
	if rec.Code != 200 {
		t.Fatalf("openapi: %d", rec.Code)
	}
	route := regexp.MustCompile(`(?m)^  (/\S*):|operationId:\s*(\S+)`)
	for _, m := range route.FindAllStringSubmatch(rec.Body.String(), -1) {
		if strings.Contains(strings.ToLower(m[1]+m[2]), "purge") {
			t.Errorf("the served API has a purge route or operation: %s%s", m[1], m[2])
		}
	}
	for _, tl := range mcpserver.Tools() {
		if strings.Contains(strings.ToLower(tl.Name+" "+tl.Path+" "+tl.Description), "purge") {
			t.Errorf("MCP tool %s mentions a purge", tl.Name)
		}
	}
}
