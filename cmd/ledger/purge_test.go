package main

import (
	"bytes"
	"context"
	"database/sql"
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

// TestPurgeCommand walks the explicit purge (decision D8, ADR-0081): a dry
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
		`paid evidence \(confirmed or reversed\)\s+0\n`, `dry run: nothing was changed`} {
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
	if code, _, errOut := purgeRun(t, f, "connection", "--confirm", id, id); code != 1 || !strings.Contains(errOut, "stop it first") {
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

// TestPurgeCommandKeepsPaidHistory: a person's confirmed match makes the
// connection's facts paid evidence; the dry run says so and the purge refuses
// before any backup, leaving the occurrence paid.
func TestPurgeCommandKeepsPaidHistory(t *testing.T) {
	f := newAPIFixture(t)
	admin := map[string]string{"X-Test-User": f.ids["alice"]}
	f.now = time.Date(2026, 11, 21, 12, 0, 0, 0, time.UTC)
	b := importFakeBank(t, f)
	rentID := f.createCommitmentAt(t, earlier, `{"name":"Rent","kind":"service","amount":{"amount":"800.00","currency":"EUR"},"schedule":{"version":1,"frequency":"monthly","interval":1,"day":2},"start_date":"2026-01-01"}`)
	oct := f.occurrences(t, "month=2026-10&commitment_id="+rentID, "alice").Items[0].ID
	body := fmt.Sprintf(`{"transaction_id":%q,"occurrence_id":%q,"amount":{"amount":"800.00","currency":"EUR"}}`, b.tx(t, "RENT 2026-10").ID, oct)
	if rec := f.do("POST", "/api/v1/payment-matches", body, admin); rec.Code != 201 {
		t.Fatalf("match: %d %s", rec.Code, rec.Body.String())
	}
	if got := f.getOccurrence(t, oct).Payment.Status; got != "paid" {
		t.Fatalf("before: %s", got)
	}
	disconnectFake(t, b)
	id := string(b.conn.ID)
	code, out, errOut := purgeRun(t, f, "connection", id)
	if code != 1 || !strings.Contains(errOut, "paid history stays paid") || !regexp.MustCompile(`paid evidence \(confirmed or reversed\)\s+1\n`).MatchString(out) {
		t.Fatalf("dry run: %d\n%s\n%s", code, out, errOut)
	}
	code, _, errOut = purgeRun(t, f, "connection", "--confirm", id, id)
	if code != 1 || !strings.Contains(errOut, "refused, nothing was changed") {
		t.Fatalf("purge: %d %s", code, errOut)
	}
	if backups, _ := filepath.Glob(f.db.Path() + ".pre-purge-*.db"); len(backups) != 0 {
		t.Errorf("a refused purge wrote a backup: %v", backups)
	}
	if n := f.countRows(t, "SELECT count(*) FROM bank_connections WHERE id = ?", id); n != 1 {
		t.Error("the connection is gone")
	}
	if got := f.getOccurrence(t, oct).Payment.Status; got != "paid" {
		t.Errorf("after a refused purge: %s", got)
	}
	if n := f.countRows(t, "SELECT count(*) FROM audit_log WHERE action = 'bank_connection.purged'"); n != 0 {
		t.Errorf("a refused purge was audited")
	}
}

// TestPurgeHasNoAPIOrMCP: the purge is a host command only (ADR-0081): no
// route of the served API and no MCP tool can purge bank facts.
func TestPurgeHasNoAPIOrMCP(t *testing.T) {
	f := newAPIFixture(t)
	rec := f.do("GET", "/api/v1/openapi.yaml", "", nil)
	if rec.Code != 200 {
		t.Fatalf("openapi: %d", rec.Code)
	}
	if strings.Contains(strings.ToLower(rec.Body.String()), "purge") {
		t.Error("the served API mentions a purge")
	}
	for _, tl := range mcpserver.Tools() {
		if strings.Contains(strings.ToLower(tl.Name+" "+tl.Path+" "+tl.Description), "purge") {
			t.Errorf("MCP tool %s mentions a purge", tl.Name)
		}
	}
}
