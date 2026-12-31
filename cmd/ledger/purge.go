package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"text/tabwriter"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/config"
	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/bankconnect"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
	"github.com/aurimasniekis/go-ledger/internal/store"
	"github.com/aurimasniekis/go-ledger/internal/store/bankfacts"
)

// purgeUsage is the help text of "ledger purge".
const purgeUsage = `usage: ledger purge connection [flags] <connection-id>
  Deletes one bank connection's bank facts for good: its accounts, balance
  snapshots, transactions and refresh history, and the derived rows on them
  (decision D8: bank facts are kept until you purge them; ADR-0082).
  Paid history stays paid: every payment match on a purged transaction is
  kept with a minimal evidence snapshot (amount and currency, booking date,
  provider, "bank evidence purged on <UTC date>"; no description,
  counterparty or provider identifier), and its occurrence keeps its payment
  state. Suggestions you had acted on are closed as rejected. Your merchant
  decisions, categories, labels and bucket memberships on the purged
  transactions and accounts are removed with them (the audit entry counts
  them). Merchant entities and aliases, and the reasons you typed on kept
  matches, are your data and stay; you can delete or rename a merchant
  yourself before or after purging.
  Without --confirm it is a dry run: it reports what would be removed,
  snapshotted and changed, and changes nothing. With --confirm <connection-id>
  (the same id again) it first writes a verified backup next to the database
  (unless --no-backup), then purges in one transaction with an audit entry.
  The purge refuses while the connection is not disconnected (ledger bank
  disconnect, with serve running) and while a refresh of it runs.
  Stop ledger serve first; flags go before the connection id. While serve runs,
  an administrator can do the same through the Management API with a preview
  and its confirmation (ADR-0111). There is no MCP tool for this.
  Exit status: 0 purged (or, in a dry run, purgeable), 1 refused or failed,
  2 usage.`

// runPurge implements "ledger purge connection": the explicit purge of a
// disconnected connection's bank facts, on the host with serve stopped.
func runPurge(args []string, stdout, stderr io.Writer, env opsEnv) int {
	if len(args) > 0 && (args[0] == "help" || args[0] == "-h" || args[0] == "--help") {
		say(stdout, purgeUsage)
		return 0
	}
	if len(args) > 0 && args[0] == "account" {
		say(stderr, "ledger purge: one account cannot be purged on its own: an account belongs to its connection (and can move between connections of a provider); purge the connection")
		return 2
	}
	if len(args) == 0 || args[0] != "connection" {
		say(stderr, purgeUsage)
		return 2
	}
	fs := flag.NewFlagSet("ledger purge connection", flag.ContinueOnError)
	fs.SetOutput(stderr)
	fs.Usage = func() {
		say(stderr, purgeUsage)
		fs.PrintDefaults()
	}
	fl := config.RegisterFlags(fs)
	confirm := fs.String("confirm", "", "purge for real: repeat the connection id (without it the command is a dry run)")
	dryRun := fs.Bool("dry-run", false, "report what would be removed and what blocks the purge, and change nothing (the default without --confirm)")
	noBackup := fs.Bool("no-backup", false, "do not write a backup before purging (not recommended: a purge cannot be undone)")
	backupOut := fs.String("backup-output", "", "backup file to write before purging (must not exist); default <database>.pre-purge-<UTC time>.db")
	cfg, code := loadDBConfig(fs, fl, args[1:], stderr, env)
	if cfg == nil {
		return code
	}
	if fs.NArg() != 1 {
		say(stderr, purgeUsage)
		return 2
	}
	id := fs.Arg(0)
	if !resource.ValidID(id) {
		say(stderr, fmt.Sprintf("ledger purge: %q is not a connection id", id))
		return 2
	}
	switch {
	case *dryRun && *confirm != "":
		say(stderr, "ledger purge: give --dry-run or --confirm, not both")
		return 2
	case *confirm != "" && *confirm != id:
		say(stderr, "ledger purge: --confirm must repeat the connection id being purged")
		return 2
	case *confirm == "" && (*noBackup || *backupOut != ""):
		say(stderr, "ledger purge: --no-backup and --backup-output only apply with --confirm")
		return 2
	case *noBackup && *backupOut != "":
		say(stderr, "ledger purge: give --no-backup or --backup-output, not both")
		return 2
	}
	// A purge never creates a database.
	if _, err := os.Stat(cfg.Database.Path); err != nil {
		say(stderr, "ledger purge: no database at "+cfg.Database.Path)
		return 1
	}
	lock, err := store.LockInstance(cfg.Database.Path)
	if err != nil {
		say(stderr, "ledger purge: "+err.Error()+stopItFirst)
		return 1
	}
	defer func() { _ = lock.Close() }()
	ctx := context.Background()
	db, err := store.Open(ctx, cfg.Database.Path, store.Options{BusyTimeout: cfg.Database.BusyTimeout})
	if err != nil {
		say(stderr, "ledger purge: "+err.Error())
		return 1
	}
	defer func() { _ = db.Close() }()
	facts := bankfacts.New(db, nil).WithAudit(store.NewAuditLog(db))
	now := env.now().UTC()
	plan, err := facts.PlanPurge(ctx, banking.ConnectionID(id), now, 0)
	if errors.Is(err, banking.ErrNotFound) {
		say(stderr, fmt.Sprintf("ledger purge: no bank connection %s", id))
		return 1
	}
	if err != nil {
		say(stderr, "ledger purge: "+err.Error())
		return 1
	}
	if *confirm == "" {
		printPurgePlan(stdout, plan, "would be")
		if reasons := purgeRefusals(plan); len(reasons) > 0 {
			printRefusals(stderr, reasons)
			return 1
		}
		say(stdout, "dry run: nothing was changed. To purge, run: ledger purge connection --confirm "+id+" "+id)
		return 0
	}
	if reasons := purgeRefusals(plan); len(reasons) > 0 {
		printPurgePlan(stdout, plan, "would be")
		printRefusals(stderr, reasons)
		return 1
	}
	if !*noBackup {
		dest := *backupOut
		if dest == "" {
			dest = fmt.Sprintf("%s.pre-purge-%s.db", cfg.Database.Path, now.Format("20060102T150405Z"))
		}
		info, err := store.Backup(ctx, cfg.Database.Path, dest, cfg.Database.BusyTimeout)
		if err != nil {
			say(stderr, "ledger purge: backup before the purge failed, nothing was purged: "+err.Error())
			return 1
		}
		say(stdout, fmt.Sprintf("backup written: %s (schema version %04d, %d bytes, mode 0600, verified)", info.Path, info.SchemaVersion, info.Bytes))
	}
	done, err := facts.PurgeConnection(ctx, banking.PurgeRequest{
		Connection: banking.ConnectionID(id), Expected: plan.Connection.Version, At: now,
		Audit: func(p banking.PurgePlan) audit.Event { return banking.PurgeAudit(p, audit.System, "host", now) },
	})
	if err != nil {
		if reasons := purgeRefusals(done); len(reasons) > 0 && done.Connection.ID != "" {
			printRefusals(stderr, reasons)
		}
		say(stderr, "ledger purge: nothing was purged: "+err.Error())
		return 1
	}
	printPurgePlan(stdout, done, "")
	say(stdout, fmt.Sprintf("purged bank connection %s; the audit log keeps the record (bank_connection.purged)", id))
	return 0
}

// purgeBackup writes the verified backup before a purge through the API
// (ADR-0111), next to the database like the host command's. The name carries
// nanoseconds, so two purges never want the same file.
func purgeBackup(dbPath string, busy time.Duration) func(context.Context, time.Time) (bankconnect.PurgeBackup, error) {
	return func(ctx context.Context, at time.Time) (bankconnect.PurgeBackup, error) {
		dest := fmt.Sprintf("%s.pre-purge-%s.db", dbPath, at.UTC().Format("20060102T150405.000000000Z"))
		info, err := store.Backup(ctx, dbPath, dest, busy)
		if err != nil {
			return bankconnect.PurgeBackup{}, err
		}
		return bankconnect.PurgeBackup{Name: filepath.Base(info.Path), Discard: func() error { return os.Remove(info.Path) }}, nil
	}
}

// purgeRefusals is every reason plan cannot be carried out, in words.
func purgeRefusals(plan banking.PurgePlan) []string {
	var out []string
	if plan.Connection.Status != banking.ConnectionDisconnected {
		out = append(out, fmt.Sprintf("the connection is %s: disconnect it first (ledger bank disconnect %s, with ledger serve running), then stop serve and purge. Disconnecting ends access at the bank only while the bank application works; otherwise end it at your bank", plan.Connection.Status, plan.Connection.ID))
	}
	if plan.RefreshRunning {
		out = append(out, fmt.Sprintf("a refresh of the connection started less than %s ago and is still running: wait for it to finish", banking.DefaultRunLease))
	}
	return out
}

func printRefusals(w io.Writer, reasons []string) {
	say(w, "ledger purge: refused, nothing was changed:")
	for _, r := range reasons {
		say(w, "  - "+r)
	}
}

// printPurgePlan writes the plan as a table; verb is "would be" for a dry
// run and "" for a purge carried out.
func printPurgePlan(w io.Writer, p banking.PurgePlan, verb string) {
	c := p.Connection
	say(w, fmt.Sprintf("bank connection %s: provider %s, application %s, %s, version %d", c.ID, c.Provider, c.Application, c.Status, c.Version))
	tw := tabwriter.NewWriter(w, 0, 0, 2, ' ', 0)
	row := func(label string, n int) { _, _ = fmt.Fprintf(tw, "  %s\t%d\n", label, n) }
	head := func(s string) {
		_ = tw.Flush()
		say(w, strings.TrimSpace(s))
	}
	head(verb + " deleted (bank facts and refresh history):")
	row("accounts", p.Accounts)
	row("balance snapshots", p.Balances)
	row("transactions", p.Transactions)
	row("refresh runs", p.RefreshRuns)
	head(verb + " deleted (derived, can be made again):")
	row("merchant enrichments", p.Enrichments)
	row("categories and labels a rule or model set", p.DerivedAssignments)
	row("payment-match suggestions only automation touched", p.DerivedMatches)
	row("titles, kinds and other details read from the transactions", p.DerivedDetails)
	head(verb + " kept with an evidence snapshot (payment matches; paid history stays paid):")
	row("paid evidence (confirmed, counting now)", p.Snapshots.PaidEvidence)
	row("  of which confirmed within a tolerance", p.Snapshots.Tolerance)
	row("  of which replacing a manual payment", p.Snapshots.Replacing)
	row("other match history (reversed, rejected, confirmed not counting)", p.Snapshots.History)
	row("suggestions you acted on, closed as rejected", p.Snapshots.ClosedSuggestions)
	row("occurrences of these matches (payment state unchanged)", p.Occurrences)
	head(verb + " removed (your decisions on the purged facts; counted in the audit entry):")
	row("merchant decisions", p.Removed.MerchantDecisions)
	row("categories and labels you set", p.Removed.Assignments)
	row("accounts in your buckets", p.Removed.BucketMembers)
	row("transfer marks", p.Removed.TransferMarks)
	row("account purposes you chose", p.Removed.AccountPurposes)
	row("titles, kinds and fee links you set", p.Removed.TransactionDetails)
	row("answers about expected income", p.Removed.IncomeLinks)
	head(verb + " changed (kept as history):")
	row("pending decision suggestions, now superseded", p.SupersededSuggestions)
	row("open alerts about the connection, now resolved", p.ResolvedAlerts)
	row("arrivals of expected income, kept as amount and date", p.IncomeArrivals)
	row("expected incomes, now without an account", p.IncomesWithoutAccount)
	_ = tw.Flush()
}
