package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/bankapps"
	"github.com/aurimasniekis/go-ledger/internal/config"
	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/auth"
	"github.com/aurimasniekis/go-ledger/internal/domain/bankconnect"
	"github.com/aurimasniekis/go-ledger/internal/domain/bankimport"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/cashflow"
	"github.com/aurimasniekis/go-ledger/internal/domain/decisions"
	"github.com/aurimasniekis/go-ledger/internal/domain/decisiontasks"
	"github.com/aurimasniekis/go-ledger/internal/domain/deferrals"
	"github.com/aurimasniekis/go-ledger/internal/domain/fx"
	domjobs "github.com/aurimasniekis/go-ledger/internal/domain/jobs"
	domsettings "github.com/aurimasniekis/go-ledger/internal/domain/settings"
	"github.com/aurimasniekis/go-ledger/internal/health"
	"github.com/aurimasniekis/go-ledger/internal/httpapi"
	"github.com/aurimasniekis/go-ledger/internal/jobs"
	"github.com/aurimasniekis/go-ledger/internal/logging"
	"github.com/aurimasniekis/go-ledger/internal/mcpserver"
	"github.com/aurimasniekis/go-ledger/internal/metrics"
	"github.com/aurimasniekis/go-ledger/internal/outbox"
	"github.com/aurimasniekis/go-ledger/internal/pulsebus"
	"github.com/aurimasniekis/go-ledger/internal/redact"
	"github.com/aurimasniekis/go-ledger/internal/reporting"
	"github.com/aurimasniekis/go-ledger/internal/settings"
	"github.com/aurimasniekis/go-ledger/internal/store"
	attentionstore "github.com/aurimasniekis/go-ledger/internal/store/attention"
	bankappsstore "github.com/aurimasniekis/go-ledger/internal/store/bankapps"
	"github.com/aurimasniekis/go-ledger/internal/store/bankfacts"
	cashflowstore "github.com/aurimasniekis/go-ledger/internal/store/cashflow"
	decstore "github.com/aurimasniekis/go-ledger/internal/store/decisions"
	deferralstore "github.com/aurimasniekis/go-ledger/internal/store/deferrals"
	"github.com/aurimasniekis/go-ledger/internal/store/fxrates"
	jobstore "github.com/aurimasniekis/go-ledger/internal/store/jobs"
	settingsstore "github.com/aurimasniekis/go-ledger/internal/store/settings"
	"github.com/aurimasniekis/go-ledger/internal/web"
)

// serveEnv carries what tests replace: the environment and file system, and a
// callback that learns the address the server bound.
type serveEnv struct {
	Options   config.Options
	Listening func(net.Addr)
	// Reporting replaces the reporting-zone host lookup in tests.
	Reporting reporting.Options
	// AfterOpen, in tests, receives the open store (for example to break it).
	AfterOpen func(*store.DB)
	// UI replaces the embedded frontend; nil means web.Assets().
	UI fs.FS
	// ManagementListening learns the address of the management listener, when
	// there is one.
	ManagementListening func(net.Addr)
	// PulseDial replaces the Pulse connection in tests.
	PulseDial outbox.Dialer
}

// runServe implements "ledger serve": load the configuration, set up logging,
// listen and serve until ctx is cancelled (SIGINT or SIGTERM in production).
// Logs go to stderr.
func runServe(ctx context.Context, args []string, stderr io.Writer, env serveEnv) int {
	fs := flag.NewFlagSet("ledger serve", flag.ContinueOnError)
	fs.SetOutput(stderr)
	fl := config.RegisterFlags(fs)
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return 0
		}
		return 2
	}
	if fs.NArg() > 0 {
		say(stderr, fmt.Sprintf("ledger serve: unexpected argument %q", fs.Arg(0)))
		return 2
	}
	opts := fl.Options()
	opts.LookupEnv, opts.ReadFile, opts.Environ = env.Options.LookupEnv, env.Options.ReadFile, env.Options.Environ
	// A runtime setting's validation waits for the stored settings layer
	// (ADR-0066): the configuration may rely on a value stored through the
	// API, such as OIDC enabled here with its client secret stored there.
	// settings.Open validates the whole once the layer is read.
	opts.Defer = runtimeKey
	res, err := config.Load(opts)
	if err != nil {
		// The logger needs a valid configuration, so this is plain text.
		var ce *config.Error
		if errors.As(err, &ce) {
			warnUnknown(stderr, ce.UnknownEnv)
		}
		say(stderr, "ledger: "+err.Error())
		return 1
	}
	cfg := res.Config

	// Everything that is logged or returned in an error from here on passes
	// through the redactor, which knows the configured secrets.
	eb := cfg.Banking.EnableBanking
	redact.Default().Add(cfg.KEK.Value, eb.App.PrivateKey, eb.Developer.PrivateKey, eb.App.AppID, eb.Developer.AppID, cfg.Auth.OIDC.ClientSecret, cfg.Events.Pulse.Creds, cfg.Assistant.APIKey, cfg.Assistant.OAuthToken)
	for _, p := range decisionProviderNames {
		redact.Default().Add(cfg.Decisions.APIKey(p))
	}
	log, logLevel, err := logging.NewLeveled(stderr, cfg.Log.Level, cfg.Log.Format, redact.Default())
	if err != nil {
		say(stderr, "ledger: "+err.Error())
		return 1
	}

	log.Info("starting", "version", version)
	if res.ConfigFound {
		log.Info("config file loaded", "path", res.ConfigFile)
	}
	if res.EnvFileFound {
		// Names only, never values.
		log.Info("env file loaded", "path", res.EnvFile, "variables", res.EnvLoaded)
	}
	for _, n := range res.UnknownEnv {
		log.Warn("unknown LEDGER_ variable is ignored; check the spelling", "variable", n)
	}

	// Open the database first: a store or zone problem must stop startup
	// before the port is bound.
	if err := os.MkdirAll(filepath.Dir(cfg.Database.Path), 0o700); err != nil {
		log.Error("cannot create the database directory", "path", cfg.Database.Path, "error", err.Error())
		return 1
	}
	// One Ledger process per database: held until exit, released by the kernel
	// if the process dies (ADR-0019).
	lock, err := store.LockInstance(cfg.Database.Path)
	if err != nil {
		attrs := []any{"path", cfg.Database.Path, "error", err.Error()}
		if errors.Is(err, store.ErrInstanceLocked) {
			attrs = append(attrs, "see", instanceLockDocs)
		}
		log.Error("cannot use the database", attrs...)
		return 1
	}
	defer func() { _ = lock.Close() }()
	for _, w := range store.ModeWarnings(cfg.Database.Path) {
		log.Warn("database file permissions", "detail", w)
	}
	db, err := store.Open(ctx, cfg.Database.Path, store.Options{BusyTimeout: cfg.Database.BusyTimeout})
	if err != nil {
		log.Error("cannot open the database", "path", cfg.Database.Path, "error", err.Error())
		return 1
	}
	defer func() {
		if err := db.Close(); err != nil {
			log.Warn("closing the database failed", "error", err.Error())
		}
	}()
	log.Info("database ready", "path", db.Path(), "schema_version", db.SchemaVersion())

	if env.AfterOpen != nil {
		env.AfterOpen(db)
	}

	auditLog := store.NewAuditLog(db)
	// The reporting zone (ADR-0066 point 6a) is resolved before the settings
	// service opens: a zone a configuration layer sets removes an API zone
	// from the stored layer, so the service must read the layer afterwards.
	// The zone is pinned when a configuration layer sets it.
	zoneOpts := env.Reporting
	zoneOpts.Audit = auditLog
	configuredZone := ""
	if config.Pinned(res.Sources["reporting.timezone"]) {
		configuredZone = res.Config.Reporting.Timezone
	}
	zone, err := reporting.Resolve(ctx, db, configuredZone, log, zoneOpts)
	if err != nil {
		log.Error("cannot determine the reporting time zone", "error", err.Error())
		return 1
	}
	// Runtime settings (ADR-0066): the stored layer joins the configuration
	// between the defaults and the YAML file, and the whole is validated again.
	// The service keeps every key's source, so the API can report pins, and
	// the captured zone, the layer under the zone's default. From here on cfg
	// is the effective configuration.
	// Integration secrets written through the API are sealed with keys
	// derived from the key-encryption key (ADR-0066 point 12) and registered
	// with the redactor as they are opened or written.
	settingsSvc, err := settings.Open(ctx, res, settingsstore.New(db, auditLog, nil, nil),
		settings.Options{KEK: cfg.KEK.Value, Redact: redact.Default().Add, Captured: capturedLayer(zone), CheckWrite: checkDecisionWrite})
	if err != nil {
		// An invalid stored layer (for example after an upgrade tightened a
		// rule) is fixed on the host: name the command (ADR-0066 point 11).
		var ce *config.Error
		switch {
		case errors.As(err, &ce) && !storedProblem(ce):
			// The configuration alone was wrong (a deferred runtime key),
			// and the stored layer does not make up for it.
			log.Error("invalid configuration", "error", err.Error())
		case errors.As(err, &ce):
			log.Error("invalid stored settings", "error", err.Error(), "fix", recoveryHint(err))
		default:
			log.Error("cannot read the stored settings", "error", err.Error())
		}
		return 1
	}
	cfg = settingsSvc.Snapshot().Config()
	// log.level is the one runtime member read before the stored layer is
	// known: apply the effective value now (the handler reads the variable).
	if lv, err := logging.ParseLevel(cfg.Log.Level); err == nil {
		logLevel.Set(lv)
	}
	// The logging group is live: a change through the settings API applies to
	// the running logger (ADR-0066 point 16).
	defer bindLogging(settingsSvc, logLevel)()

	// Banking-data providers (ADR-0023). The keys are parsed now so a bad key
	// stops startup; nothing connects to Enable Banking until a connection is
	// made or refreshed. The connection API (B4) and the scheduler (B6) use
	// these providers.
	bankProviders, err := bankingProviders(cfg.Banking.EnableBanking)
	if err != nil {
		log.Error("invalid Enable Banking configuration", "error", err.Error())
		return 1
	}
	for _, p := range bankProviders {
		c := p.Capabilities()
		log.Info("Enable Banking application configured", "application", c.Application, "mode", string(c.Mode), "environment", string(c.Environment), "account_access", string(c.AccountAccess()))
	}

	// The reporting group is live (ADR-0066 point 16): a zone change through
	// the API (with its explicit reclassification) applies from the next
	// operation, and so does a currency change.
	reportingLive := newReportingLive(zone, cfg.Reporting.Currency)
	defer bindReporting(settingsSvc, reportingLive, log)()
	// The outbox writer takes the events.pulse switch and source (N3). Features
	// add their definitions to the registry (docs/events.md); today the alert
	// channel (L6) is the only one that enqueues.
	ob, err := outbox.New(outbox.Config{Registry: outbox.NewRegistry(alertRaisedEvent), Enabled: cfg.Events.Pulse.Enabled, Source: cfg.Events.Pulse.Source})
	if err != nil {
		log.Error("invalid event settings", "error", err.Error())
		return 1
	}

	ln, err := net.Listen("tcp", cfg.HTTP.Listen)
	if err != nil {
		log.Error("cannot listen", "address", cfg.HTTP.Listen, "error", err.Error())
		return 1
	}
	log.Info("listening", "address", ln.Addr().String())
	if env.Listening != nil {
		env.Listening(ln.Addr())
	}

	ui := env.UI
	if ui == nil {
		ui = web.Assets()
	}
	app := metrics.NewApp(version)
	// The pulse group is live (ADR-0066 point 16): the outbox switch and the
	// publisher follow the settings, reconnecting when a connection setting
	// or the credentials change.
	var pulseDial func(pulsebus.Config) outbox.Dialer
	if env.PulseDial != nil {
		pulseDial = func(pulsebus.Config) outbox.Dialer { return env.PulseDial }
	}
	pulse := newPulseLive(db, ob, log, app, pulseDial)
	defer bindPulse(settingsSvc, pulse)()
	ready := health.NewReadiness(log)
	// Per D17, readiness gates only on the database; optional integrations belong on a
	// status endpoint, never here.
	ready.Add(health.Func("database", db.Ping))
	parts, err := buildAPI(db, auditLog, cfg.Auth, cfg.KEK.Value, auth.NewArgon2id(auth.DefaultParams, hashConcurrency), nil, log)
	// Single sign-on is read per request and rebuilt when the oidc group
	// changes (ADR-0066 point 16); nothing is fetched from the provider at
	// startup.
	oidcLive := httpapi.NewLiveOIDC(nil)
	if err == nil {
		var d *httpapi.OIDCDeps
		d, _, err = liveOIDCDeps(settingsSvc.Snapshot(), nil, nil)
		// An unreadable stored client secret does not stop the server
		// (ADR-0066 point 12): sign-in by password still works, so start with
		// single sign-on off. The settings API shows the group as failed
		// with secret_unreadable, and writing the secret again turns single
		// sign-on back on without a restart. Never fall back to another
		// source.
		var ue *domsettings.SecretUnreadableError
		if errors.As(err, &ue) {
			err = nil
			log.Warn("single sign-on is off: the stored OIDC client secret does not open with the configured key-encryption key",
				"key", oidcSecretKey,
				"recovery", "write it again through the settings API (single sign-on comes back without a restart), run \"ledger settings reseal --old-kek-file <path>\" with serve stopped, run \"ledger settings reset oidc --host\", or pin it with LEDGER_AUTH_OIDC_CLIENT_SECRET")
		}
		oidcLive.Set(d)
		parts.oidc = oidcLive
	}
	if err != nil {
		log.Error("invalid sign-in settings", "error", err.Error())
		_ = ln.Close()
		return 1
	}
	// The auth and oidc groups are live (ADR-0066 point 16), and a write that
	// leaves password sign-in disabled must leave a usable single sign-on
	// (point 19a).
	defer bindAuth(settingsSvc, parts.auth, oidcLive, discoverOIDC, nil, log)()
	defer settingsSvc.Guard(signInGuard(parts.auth, func(ctx context.Context) (domsettings.CredentialStamp, error) {
		return settingsSvc.CredentialStamp(ctx, "oidc")
	}, discoverOIDC, log), "auth", "oidc")()
	parts.auth.SetPolicyLock(policyLock(settingsSvc))
	defer parts.auth.SetPolicyLock(nil)
	if oidcLive.Current() != nil {
		log.Info("single sign-on is enabled; the provider is contacted at the first sign-in", "provider", cfg.Auth.OIDC.Name,
			"provisioning", cfg.Auth.OIDC.Provisioning.Enabled, "password_sign_in", cfg.Auth.Password.Enabled)
	}
	// Bearer API tokens are tried before the session cookie (ADR-0029); every
	// state-changing token request is audited through the recorder.
	srv := httpapi.New(cfg.HTTP, log, httpapi.WithMetrics(app), httpapi.WithUI(opsPathsGuard(cfg.HTTP.ManagementListen != "", uiHandler(ui, iconsOn(settingsSvc)))), httpapi.WithAuditRecorder(auditLog, nil),
		httpapi.WithAuthenticators(httpapi.NewTokenAuth(parts.tokens), httpapi.NewSessionAuth(parts.auth)), httpapi.WithRecentAuth(parts.auth.Recent))
	// Automatic payment matching (X2, ADR-0039): after every bank refresh that
	// stored something, and on request through the API.
	// The optional matcher assist (X3, ADR-0078) asks the payment_matching
	// decision task through whichever decision service is in force now.
	var decisionSvc atomic.Pointer[decisions.Service]
	// enrichCtx ends where stop() runs (below), so a background pass (the
	// enrichment, the matcher assist) ends with the servers and none starts
	// afterwards, on a signal or on an error alike; the shutdown waits for
	// them after the refreshes.
	enrichCtx, enrichStop := context.WithCancel(ctx)
	defer enrichStop()
	matchAssist := &decisiontasks.MatchAssist{
		Runner: func() decisiontasks.Runner {
			if svc := decisionSvc.Load(); svc != nil {
				return svc
			}
			return nil
		},
		Suggestions: decstore.New(db, auditLog, time.Now, nil),
		Meter:       app,
		Log:         log,
	}
	parts.matching = newMatcher(db, auditLog, parts.matches, parts.rules, zone.ZoneFunc(), nil, log, matchAssist, enrichCtx)
	// Every background loop runs through the job runner, which keeps the
	// history of its runs (ADR-0125). Runs a previous process left open are
	// closed as interrupted before any new one starts.
	history := jobstore.New(db)
	runner := jobs.New(enrichCtx, history, log, nil)
	runner.Recover(ctx)
	matching := recordedMatching{engine: parts.matching, runner: runner, mu: &sync.Mutex{},
		income: linkIncome(incomeService(db, auditLog, bankfacts.New(db, nil).WithAudit(auditLog), zone.ZoneFunc(), time.Now), zone.ZoneFunc(), time.Now)}
	parts.matchingRunner = matching
	// The MCP tools run through the API's own routes, so they share its
	// validation, grants and token-write audit (ADR-0038). The endpoint is
	// always built: the mcp settings group switches it and changes its limits
	// while the server runs (ADR-0066).
	msrv, err := mcpserver.NewServer(mcpserver.Options{Caller: mcpserver.InProcess(srv.Handler()), Audit: auditLog, Version: version, Log: log})
	if err != nil {
		log.Error("cannot build the MCP server", "error", err.Error())
		_ = ln.Close()
		return 1
	}
	mcpEndpoint := mcpserver.NewEndpoint(msrv, mcpSettings(cfg.MCP), nil)
	parts.mcp = mcpEndpoint
	defer bindMCP(settingsSvc, mcpEndpoint, log)()
	if cfg.MCP.Enabled {
		log.Info("MCP endpoint enabled", "path", httpapi.MCPPath, "requests_per_minute", cfg.MCP.RequestsPerMinute)
	} else {
		log.Info("MCP endpoint disabled")
	}
	// Bank connections (B4, ADR-0040) and the background refresh (B6, ADR-0028)
	// share one engine, so one connection is never refreshed twice at once.
	facts := bankfacts.New(db, nil).WithAudit(auditLog)
	remoteCfg, err := enrichmentConfig(settingsSvc.Snapshot())
	if err != nil {
		// An unreadable stored key does not stop the server (ADR-0066 point
		// 12): the remote source stays off and the group shows as failed. Any
		// other error stops startup, as for OIDC.
		var ue *domsettings.SecretUnreadableError
		if !errors.As(err, &ue) {
			log.Error("invalid merchant enrichment settings", "error", err.Error())
			_ = ln.Close()
			return 1
		}
		remoteCfg.Enabled = false
		log.Warn("the remote merchant source is off: the stored API key does not open with the configured key-encryption key",
			"key", enrichmentKey,
			"recovery", "write it again through the settings API, run \"ledger settings reseal --old-kek-file <path>\" with serve stopped, run \"ledger settings reset merchant_enrichment --host\", or pin it with "+config.EnvName(enrichmentKey))
	}
	enricher, merchantSources, enrichKey, err := buildEnrichment(remoteCfg, parts.merchants, log)
	if err != nil {
		say(stderr, "ledger: "+err.Error())
		return 1
	}
	redact.Default().Add(enrichKey)
	enrichLiveState := newEnrichLive(enricher, merchantSources, parts.merchants, log)
	defer bindEnrichment(settingsSvc, enrichLiveState, log)()
	parts.enricher, parts.merchantSources = enricher, merchantSources
	logosState := newLogosLive(parts.presentation, log, nil)
	defer bindLogos(settingsSvc, logosState)()
	parts.logos, parts.icons = logosState, iconsOn(settingsSvc)
	parts.merchantSourcesFunc = logosState.withLogos(enrichLiveState.Sources)
	var enrichRunning atomic.Bool
	var enrichWG sync.WaitGroup
	// Alert detectors (L6, ADR-0065): after a refresh and on a schedule.
	alertRun := newAlertRunner(cfg.Alerts, db, auditLog, ob, parts, facts, zone.ZoneFunc(), nil, log)
	alertRun.done = app.JobDoneFor(alertJobName)
	alertRun.runner = runner
	alertRun.det.Jobs = alertJobs{runner}
	defer bindAlerts(settingsSvc, alertRun)()
	// The decision triggers (L6d) are set once the decision service exists,
	// below; a refresh before that, or with no task enabled, asks nothing.
	var decisionTrigger atomic.Pointer[decisiontasks.Trigger]
	var decisionMu sync.Mutex
	var decisionWG sync.WaitGroup
	// The same settings and service for a run over stored transactions
	// (ADR-0120), which shares the pass's lock and wait.
	var decisionNow atomic.Pointer[decisiontasks.Setup]
	// The rules and the assistant sort what is new after each enrichment pass.
	parts.sorting = parts.sorting.WithZoneFunc(zone.ZoneFunc())
	sorting, stopAssistant := wireAssistant(enrichCtx, runner, parts.sorting, settingsSvc, cfg.Database.Path, parts.matches.WithZoneFunc(zone.ZoneFunc()), facts,
		proposeCommitment(proposalService(db, auditLog, parts.commitments, time.Now), zone.ZoneFunc(), time.Now), log)
	defer stopAssistant()
	parts.sorter = sorting
	alertRun.det.Assistant = alertAssistant{state: sorting, runs: parts.sorting}
	parts.assistantOn = func() bool { return sorting.On(enrichCtx) }
	engine := bankimport.New(facts, bankimport.Options{Log: log, Meter: app, AfterRefresh: func(refreshCtx context.Context, res bankimport.Result) {
		// Questions to a model take seconds each and are never part of the
		// import: they run in the background, one pass at a time. The passes
		// are not run in refresh order (a mutex does not queue FIFO); each pass
		// is independent and idempotent, so the order does not matter. A
		// failure is counted and logged, never returned to the import.
		if tr := decisionTrigger.Load(); tr != nil {
			inserted := map[banking.AccountID][]banking.TransactionID{}
			for _, a := range res.Accounts {
				if len(a.Inserted) > 0 {
					inserted[a.ID] = a.Inserted
				}
			}
			if len(inserted) > 0 {
				decisionWG.Add(1)
				go func() {
					defer decisionWG.Done()
					decisionMu.Lock()
					defer decisionMu.Unlock()
					tr.AfterRefresh(enrichCtx, inserted)
				}()
			}
		}
		// A failed run is retried after the next refresh, or on request.
		// One run, one reporting zone: the one in force when it starts.
		if _, err := matching.Run(calendar.WithZone(refreshCtx, zone.Zone())); err != nil && refreshCtx.Err() == nil {
			log.Warn("automatic payment matching after a bank refresh failed", "error", err.Error())
		}
		// Alert detectors judge the data after matching, so a payment the
		// refresh just brought in is not reported as unmatched (ADR-0065).
		alertRun.AfterRefresh(refreshCtx)
		// Merchant identification is presentation only and runs after the
		// import is stored; its failure never affects the import (E2).
		// It runs in the background under the application's context, bounded
		// by enrichmentBudget, and never delays the refresh.
		enrichInBackground(enrichCtx, runner, domjobs.TriggerRefresh, enrichLiveState.Service(), log, &enrichRunning, &enrichWG, sorting.Sort)
	}})
	refresher := recordedEngine{Engine: engine, runner: runner}
	// One pass at startup also purges remote answers past their retention when
	// the remote source has been turned off since.
	enrichInBackground(enrichCtx, runner, domjobs.TriggerStartup, enrichLiveState.Service(), log, &enrichRunning, &enrichWG, sorting.Sort)
	// The scheduler always exists: banking.refresh.enabled is a runtime
	// setting, so a switch through the API starts or stops its passes live.
	bankLive := newBankingLive(cfg.Banking, providerMap(bankProviders))
	// Stored bank applications (task S7, ADR-0066 point 8) join the ones the
	// configuration defines: their adapters are built here and rebuilt live
	// after every write. A stored application that cannot be built (its key
	// does not open, say) is shown failed; it never stops the server.
	bankApps := bankapps.New(bankapps.Options{Store: bankappsstore.New(db, auditLog, nil), KEK: cfg.KEK.Value,
		Configured: configuredBankApps(cfg.Banking.EnableBanking, bankProviders, settingsSvc.Snapshot()), Redact: redact.Default().Add})
	bankLive.log = log
	bankLive.SetApps(bankApps.Runtime)
	bankApps.SetApplier(bankLive)
	if err := bankLive.Reload(ctx); err != nil {
		log.Warn("the bank applications could not be built at start", "code", "adapter_rebuild_failed")
	}
	parts.bankApps = bankApps
	sched := bankimport.NewScheduler(facts, refresher, bankLive.Providers(), bankimport.SchedulerOptions{
		Log: log, Meter: app, Interval: cfg.Banking.Refresh.Interval, MaxBackoff: cfg.Banking.Refresh.MaxBackoff, StaleAfter: cfg.Banking.StaleAfter,
	})
	sched.SetEnabled(cfg.Banking.Refresh.Enabled)
	defer bindBanking(settingsSvc, bankLive, sched, log)()
	bankTimeout, bankGrace := refreshBudget(cfg.HTTP.WriteTimeout)
	connSvc := &bankconnect.Service{Facts: facts, Providers: providerMap(bankProviders), Engine: refresher, Audit: auditLog, RedirectURL: cfg.Banking.RedirectURL,
		ConsentTTL: cfg.Banking.ConsentTTL, StaleAfter: cfg.Banking.StaleAfter, Log: log, RefreshTimeout: bankTimeout, RefreshStartGrace: bankGrace, RefreshCooldown: cfg.Banking.Refresh.RequestCooldown,
		Live: bankLive.Connect, LiveProviders: bankLive.Providers,
		PurgeBackup: purgeBackup(cfg.Database.Path, cfg.Database.BusyTimeout), PurgeTimeout: refreshTimeout(cfg.HTTP.WriteTimeout)}
	connSvc.Schedule = sched.Status
	parts.banking = connSvc
	parts.facts, parts.bankStaleAfter, parts.bankStaleAfterFn = facts, cfg.Banking.StaleAfter, bankLive.StaleAfter
	parts.convertTimeout = refreshTimeout(cfg.HTTP.WriteTimeout)
	// The reporting currency is read per operation: it is a runtime setting.
	parts.reportingCurrency = reportingLive.Currency
	// Exchange rates (FX2, ADR-0046): the service always exists (it serves the
	// cache); the refresh job exists when rates.enabled, and is idle while no
	// reporting currency is set.
	ratesLiveState, err := newRatesLive(cfg.Rates, func(c config.Rates) (*fx.Service, *fx.RefreshJob, error) {
		svc, job, err := buildRates(c, parts.reportingCurrency, db, time.Now, log)
		if job != nil {
			job.Meter = app
			job.Around = recordRates(runner)
		}
		return svc, job, err
	}, func(svc *fx.Service) { app.SetRatesProvider(svc.HasProvider()) }, log)
	if err != nil {
		log.Error("invalid exchange-rate settings", "error", err.Error())
		_ = ln.Close()
		return 1
	}
	defer bindRates(settingsSvc, ratesLiveState, log)()
	parts.rates = ratesLiveState
	// Decision providers (L1, ADR-0060): an enabled task must be servable, so a
	// misconfiguration stops startup.
	// The decision settings are live (ADR-0066 points 15 to 17, task S8): a
	// write to a provider or task rebuilds the service from the new snapshot.
	// A stored key that does not open does not stop the server: nothing is
	// asked of a provider until the key is written again, and the settings
	// API shows the object as failed with secret_unreadable.
	applyDecisions := func(snap *settings.Snapshot) error {
		svc, err := buildDecisionsFrom(snap, db, auditLog, time.Now)
		if err != nil {
			decisionNow.Store(decisionSetup(nil, snap.Config().Decisions))
			decisionTrigger.Store(nil)
			decisionSvc.Store(nil)
			return err
		}
		decisionSvc.Store(svc)
		decisionNow.Store(decisionSetup(svc, snap.Config().Decisions))
		tr := buildDecisionTrigger(svc, snap.Config().Decisions, db, auditLog, time.Now, facts, parts.organisation, log, app)
		if tr != nil {
			tr.Paused = sorting.On
		}
		decisionTrigger.Store(tr)
		return nil
	}
	if err := applyDecisions(settingsSvc.Snapshot()); err != nil {
		var ue *domsettings.SecretUnreadableError
		var ac interface{ ApplyCode() string }
		groups, stored := storedUnavailableTasks(settingsSvc.Snapshot())
		switch {
		case !errors.As(err, &ue) && errors.As(err, &ac) && ac.ApplyCode() == "provider_unavailable" && stored:
			// A stored task names a provider this build has no adapter for
			// (an older or different build, or a row written directly): warn,
			// start with the decision tasks off and show the objects as failed.
			// The write path refuses such a task, so this never blocks a
			// restart (decision C-S8-adapter-validation).
			for _, g := range groups {
				settingsSvc.MarkFailed(g, "provider_unavailable")
			}
			log.Warn("decision tasks are off: a stored decision task names a provider with no adapter in this build",
				"groups", strings.Join(groups, ","),
				"recovery", "write the task again through the settings API with a built-in provider, or run \"ledger settings reset decision_tasks.<task> --host\" with serve stopped")
		case !errors.As(err, &ue):
			log.Error("invalid decision-provider settings", "error", err.Error())
			_ = ln.Close()
			return 1
		default:
			log.Warn("decision tasks are off: a stored decision-provider key does not open with the configured key-encryption key",
				"key", ue.Key,
				"recovery", "write it again through the settings API, run \"ledger settings reseal --old-kek-file <path>\" with serve stopped, run \"ledger settings reset decision_providers.<provider> --host\", or pin it with the provider's API key variable")
		}
	}
	defer bindDecisions(settingsSvc, applyDecisions, log)()
	// The rates routes (FX2c, ADR-0048) list the cache and trigger a refresh. The
	// provider is optional, so its state is reported (status route, metrics)
	// and never gates readiness.
	parts.rateCache = &httpapi.RatesDeps{Lister: fxrates.New(db), Policy: ratesLiveState, Target: parts.reportingCurrency,
		RefresherFunc: ratesLiveState.Refresher, IntervalFunc: ratesLiveState.Interval,
		Timeout: parts.convertTimeout, Audit: recorder{db: db, w: auditLog}}
	// A new reporting currency reaches the job's next cycle, now.
	reportingLive.onCurrencyChange(ratesLiveState.Retarget)
	parts.settings = settingsSvc
	parts.suggestionRuns = newSuggestionRuns(parts, auditLog, facts, decisiontasks.BackfillDeps{
		Setup: func() decisiontasks.Setup {
			var s decisiontasks.Setup
			if now := decisionNow.Load(); now != nil {
				s = *now
			}
			s.Paused = sorting.On(enrichCtx)
			return s
		},
		Lock: &decisionMu, Wait: &decisionWG, Context: enrichCtx, Meter: app, Log: log,
	})
	alertPass := &passTimes{every: func() time.Duration { return cfg.Alerts.Interval }}
	cleanPass := &passTimes{every: func() time.Duration { return cleanUpEvery }}
	jobControls{runner: runner, banks: connSvc, sched: sched, matching: matching, alerts: alertRun, rates: ratesLiveState,
		enrich: enrichLiveState, sorter: sorting, logos: logosState, log: log, pulseOn: pulse.Publishing, alertPass: alertPass, cleanPass: cleanPass}.register()
	parts.jobs = &httpapi.JobsDeps{Runner: runner, Audit: recorder{db: db, w: auditLog}}
	parts.alertKinds = alertKinds{run: alertRun, pass: alertPass}
	registerAPI(srv, auditLog, parts, zone.ZoneFunc(), nil)

	// Metrics and health are unauthenticated. They go on a separate
	// management listener (loopback by default), or on the main one when
	// http.management_listen is empty.
	var mgmt *httpapi.Server
	var mln net.Listener
	if cfg.HTTP.ManagementListen == "" {
		registerOps(srv, app, ready)
		log.Warn("metrics and health are served on the main listener, unauthenticated; set http.management_listen to separate them")
	} else {
		mln, err = net.Listen("tcp", cfg.HTTP.ManagementListen)
		if err != nil {
			log.Error("cannot listen on the management address", "address", cfg.HTTP.ManagementListen, "error", err.Error())
			_ = ln.Close()
			return 1
		}
		log.Info("management listening", "address", mln.Addr().String())
		if !isLoopback(mln.Addr()) {
			log.Warn("the management listener is unauthenticated and is not on a loopback address; keep it off public interfaces",
				"address", mln.Addr().String())
		}
		if env.ManagementListening != nil {
			env.ManagementListening(mln.Addr())
		}
		mgmt = httpapi.New(cfg.HTTP, log, httpapi.WithMetrics(app))
		registerOps(mgmt, app, ready)
	}

	// Run both servers; when one stops, stop the other.
	rctx, stop := context.WithCancel(ctx)
	defer stop()
	errc := make(chan error, 2)
	n := 1
	go func() { errc <- srv.Run(rctx, ln) }()
	if mgmt != nil {
		n++
		go func() { errc <- mgmt.Run(rctx, mln) }()
	}
	// Pulse publishing is optional: disabled means no worker and no connection,
	// and a Pulse problem never affects startup or readiness (D17); the worker
	// retries and reports through logs and metrics.
	// Outbox retention (expiry and purge) runs whether or not publishing is on,
	// so history is bounded and enabling later never replays older rows.
	retentionDone := make(chan struct{})
	events := outbox.NewRetention(outbox.RetentionConfig{DB: db, Log: log, Meter: app, PublishingFunc: pulse.Publishing})
	go func() {
		defer close(retentionDone)
		cleanUpLoop(rctx, cleanUpEvery, func(ctx context.Context) {
			cleanPass.passed()
			cleanUp(ctx, runner, events, history, func() time.Duration { return settingsSvc.Snapshot().Config().Jobs.Retention }, time.Now)
		})
	}()
	// Alert detectors on a schedule: consent expiry and overdue dates change with
	// time, not only after a refresh. In-app only unless alerts.channels says
	// otherwise; stops with rctx and is waited for before the database closes.
	alertsDone := make(chan struct{})
	alertRun.onPass = alertPass.passed
	go func() { defer close(alertsDone); alertRun.Loop(rctx, cfg.Alerts.Interval) }()
	// Background refresh of bank connections (B6, ADR-0028). One engine is shared
	// with every other trigger of a refresh (the connection API, B4), so one
	// connection is never refreshed twice at once. It stops with rctx and is
	// waited for before the database closes.
	// The loop runs even while banking.refresh.enabled is false: it makes no
	// pass then, and starts passing at its next poll when the setting is
	// switched on.
	logosDone := logosState.start(rctx, runner) // company logos (ADR-0121)
	refreshDone := make(chan struct{})
	go func() { defer close(refreshDone); sched.Run(rctx) }()
	if sched.Enabled() {
		log.Info("background bank refresh is enabled", "interval", cfg.Banking.Refresh.Interval.String(), "applications", len(bankProviders))
	} else {
		log.Info("background bank refresh is disabled; connections are refreshed on request only")
	}
	// Daily exchange-rate refresh (FX2). It only adds to the cache, stops with
	// rctx and is waited for before the database closes.
	ratesLiveState.Start(rctx)
	switch rateSvc := ratesLiveState.Service(); {
	case ratesLiveState.Job() != nil:
		if reportingLive.Currency().IsZero() {
			// The job runs but stays idle until a reporting currency is set
			// (through the API, live, or the configuration).
			log.Warn("exchange rates are enabled but reporting.currency is not set: rates are fetched when a request asks for a converted total, not in the background, until a reporting currency is set")
		} else {
			log.Info("background exchange-rate refresh is enabled", "provider", rateSvc.ProviderName(), "source", rateSvc.Source(), "quote", cfg.Reporting.Currency, "interval", cfg.Rates.RefreshInterval.String())
		}
	default:
		log.Info("exchange rates are disabled; only cached rates are used")
	}
	// Pulse publishing is optional: a problem with it never affects startup or
	// readiness. An unreadable stored credential leaves it paused (the group
	// reports it), the same as any other failure to build the connection.
	if err := pulse.Start(rctx, settingsSvc.Snapshot()); err != nil {
		log.Warn("Pulse publishing did not start; the pulse settings group reports why", "error", err.Error())
	}
	code := 0
	for i := 0; i < n; i++ {
		if err := <-errc; err != nil {
			log.Error("server stopped with an error", "error", err.Error())
			code = 1
		}
		stop()
		enrichStop()
	}
	<-retentionDone // before the database closes
	<-alertsDone
	<-logosDone
	// A refresh on request that outlived its request is waited for too (bounded,
	// so a stuck provider cannot hold the shutdown): its audit entry needs the
	// database.
	wctx, wcancel := context.WithTimeout(context.Background(), refreshShutdownWait)
	if err := connSvc.Wait(wctx); err != nil {
		// Past the bound: cancel the runs so the engine records them as
		// interrupted (and audits them) while the database is still open.
		log.Error("a bank refresh was still running at shutdown; cancelling it", "error", err.Error())
		connSvc.CancelRefreshes()
		cctx, ccancel := context.WithTimeout(context.Background(), refreshCancelWait)
		if err := connSvc.Wait(cctx); err != nil {
			log.Error("a cancelled bank refresh did not end in time; its run stays open until its lease expires", "error", err.Error())
		}
		ccancel()
	}
	wcancel()
	<-refreshDone
	// Last of the refresh paths: one of them may have started a pass just before
	// it ended. enrichStop already ran, so none starts now; a running one needs
	// the database, so it is waited for before the database closes.
	enrichWG.Wait()
	sorting.Wait()
	decisionWG.Wait()
	runner.Wait()
	parts.matching.WaitAssist()
	ratesLiveState.Wait()
	pulse.Wait()
	return code
}

// refreshShutdownWait bounds how long shutdown waits for a bank refresh that
// outlived its request before the database closes.
const refreshShutdownWait = 30 * time.Second

// refreshCancelWait bounds the second wait, for cancelled runs to record
// their interruption.
const refreshCancelWait = 5 * time.Second

// refreshTimeout bounds a refresh on request below the HTTP write timeout
// (Go does not cancel a request when its response deadline passes, so an
// unbounded run would finish with nobody to answer). 5 seconds are left to
// write the answer, but never less than half the write timeout, so a write
// timeout of a second or less keeps room for the answer and the View read.
func refreshTimeout(write time.Duration) time.Duration {
	if write <= 0 {
		return 0
	}
	return max(write-5*time.Second, write/2)
}

// refreshBudget splits refreshTimeout between the wait for a bank refresh and
// the start grace that bankconnect adds after it (RefreshStartGrace), so the
// two together never exceed refreshTimeout: the grace is the default 2s, but
// at most half the budget, which keeps the margin for small write timeouts.
func refreshBudget(write time.Duration) (timeout, grace time.Duration) {
	total := refreshTimeout(write)
	if total == 0 {
		return 0, 0
	}
	grace = min(bankconnect.DefaultRefreshStartGrace, total/2)
	return total - grace, grace
}

// auditLog is what the API needs of the audit log: a writer for changes and a
// reader for GET /audit. store.AuditLog implements it.
type auditLog interface {
	store.AuditWriter
	audit.Reader
}

// registerAPI registers the Management API with its dependencies (see
// buildAPI). Changes record their audit entries in the same transaction
// through al (ADR-0025). zone is the reporting time zone; now defaults to
// time.Now.
func registerAPI(srv *httpapi.Server, al auditLog, parts apiParts, zone calendar.ZoneFunc, now func() time.Time) {
	// The reporting zone dates commitment creation (D38 1a, ADR-0042). It can
	// change while the server runs (ADR-0066 point 6a): the stores ask for it
	// per operation, and each API request pins the zone it started with.
	parts.payments = parts.payments.WithZoneFunc(zone)
	parts.matches = parts.matches.WithZoneFunc(zone)
	parts.deferrals = parts.deferrals.WithZoneFunc(zone)
	parts.sorting = parts.sorting.WithZoneFunc(zone)
	matching := parts.matchingRunner
	if parts.matchingRunner == nil {
		engine := parts.matching
		if engine == nil {
			engine = newMatcher(parts.db, al, parts.matches, parts.rules, zone, now, nil, nil, nil)
		}
		matching = engine
	}
	banks := parts.facts
	if banks == nil {
		banks = bankfacts.New(parts.db, nil).WithAudit(al)
	}
	runs := parts.suggestionRuns
	if runs == nil {
		runs = newSuggestionRuns(parts, al, banks, decisiontasks.BackfillDeps{})
	}
	httpapi.RegisterAPI(srv, httpapi.Deps{
		SuggestionRuns:      runs,
		Users:               parts.users,
		Commitments:         parts.commitments,
		Grace:               parts.commitments.Grace(),
		Occurrences:         parts.commitments.Occurrences(),
		Payments:            parts.payments,
		Matches:             parts.matches,
		Merchants:           parts.merchants,
		Presentation:        parts.presentation,
		AssistantOn:         parts.assistantOn,
		Logos:               parts.logos,
		IconsOn:             parts.icons,
		MerchantSources:     parts.merchantSources,
		MerchantSourcesFunc: parts.merchantSourcesFunc,
		Organisation:        parts.organisation,
		Sorting:             parts.sorting,
		Sorter:              parts.sorter,
		Rules:               parts.rules,
		Suggestions:         parts.suggestions,
		SuggestionActions:   parts.suggestionTasks,
		Alerts:              parts.alerts,
		Jobs:                parts.jobs,
		AlertKinds:          parts.alertKinds,
		Attention:           attentionstore.New(parts.db),
		Deferrals:           deferralsDep(parts.deferrals),
		Banking:             parts.banking,
		BankFacts:           banks,
		CashFlow:            cashFlowDep(parts.cashFlow),
		Spending:            spendingDeps(parts.db, al, parts.commitments, now),
		Income:              incomeService(parts.db, al, banks, zone, now),
		Matching:            matching,
		Audit:               al,
		Auth:                parts.auth,
		Tokens:              parts.tokens,
		OIDC:                parts.oidc,
		MCP:                 parts.mcp,
		// The outlook (ADR-0044) reads stored bank facts. Rates is the cached
		// rate service (FX2, ADR-0046); without one only amounts already in
		// the reporting currency convert and the rest are excluded and
		// flagged.
		Rates:              parts.rates,
		RateCache:          parts.rateCache,
		Settings:           parts.settings,
		BankApplications:   parts.bankApps,
		Consents:           consentsDep(parts.consents),
		ConvertTimeout:     parts.convertTimeout,
		Banks:              banks,
		Purposes:           banks,
		BankStaleAfter:     parts.bankStaleAfter,
		BankStaleAfterFunc: parts.bankStaleAfterFn,
		ReportingCurrency:  parts.reportingCurrency,
		Zone:               zone,
		Now:                now,
	})
}

// deferralsDep keeps a missing deferral store a nil interface, so the API
// leaves the plan routes out instead of calling a nil store.
func consentsDep(s *decisions.ConsentService) httpapi.ConsentService {
	if s == nil {
		return nil
	}
	return s
}

// cashFlowDep keeps a missing cash-flow store a nil interface.
func cashFlowDep(s *cashflowstore.Store) cashflow.Store {
	if s == nil {
		return nil
	}
	return s
}

func deferralsDep(s *deferralstore.Store) deferrals.Store {
	if s == nil {
		return nil
	}
	return s
}

// registerOps adds /metrics, /healthz and /readyz.
func registerOps(s *httpapi.Server, app *metrics.App, ready *health.Readiness) {
	s.Handle("GET /metrics", app.Registry.Handler())
	s.Handle("GET /healthz", health.Healthz())
	s.Handle("GET /readyz", ready.Handler())
}

// isLoopback reports whether a is a loopback address.
func isLoopback(a net.Addr) bool {
	t, ok := a.(*net.TCPAddr)
	return ok && t.IP.IsLoopback()
}

// opsPathsGuard answers GET and HEAD for the operational paths with a plain
// 404 instead of the UI shell when a management listener carries them. The
// shell answers 200 for any extension-less path, so a probe or scraper aimed
// at the main port would otherwise pass while the database is down
// (ADR-0080). With the management listener off the operational routes are
// registered on the main listener and this guard is not used.
func opsPathsGuard(managementOn bool, ui http.Handler) http.Handler {
	if !managementOn {
		return ui
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet || r.Method == http.MethodHead {
			switch r.URL.Path {
			case "/healthz", "/readyz", "/metrics":
				httpapi.WriteError(w, r, httpapi.NotFound("no such resource"))
				return
			}
		}
		ui.ServeHTTP(w, r)
	})
}
