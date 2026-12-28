package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"strings"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/config"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/domain/decisions"
	"github.com/aurimasniekis/go-ledger/internal/domain/decisiontasks"
	domsettings "github.com/aurimasniekis/go-ledger/internal/domain/settings"
	"github.com/aurimasniekis/go-ledger/internal/providers/anthropic"
	"github.com/aurimasniekis/go-ledger/internal/providers/openai"
	"github.com/aurimasniekis/go-ledger/internal/providers/openrouter"
	"github.com/aurimasniekis/go-ledger/internal/providers/typesafe"
	"github.com/aurimasniekis/go-ledger/internal/settings"
	"github.com/aurimasniekis/go-ledger/internal/store"
	decstore "github.com/aurimasniekis/go-ledger/internal/store/decisions"
	organisationstore "github.com/aurimasniekis/go-ledger/internal/store/organisation"
)

// decisionAdapters are the decision-provider adapters built into this
// version (internal/providers): OpenAI (L3), Anthropic (L4) and OpenRouter
// (L2) and TypeSafe (L5, decide tasks only, off unless selected). An adapter is left out when its key is
// unset, so a task that uses it fails the configuration check with the key
// named, never silently.
var decisionAdapters = func(cfg config.Decisions) []decisions.Provider {
	var out []decisions.Provider
	if p := openAIAdapter(cfg); p != nil {
		out = append(out, p)
	}
	if p := anthropicAdapter(cfg); p != nil {
		out = append(out, p)
	}
	if p := openRouterAdapter(cfg); p != nil {
		out = append(out, p)
	}
	if p := typeSafeAdapter(cfg); p != nil {
		out = append(out, p)
	}
	return out
}

// openAIKey is the one place the OpenAI key is looked up: the effective
// configuration's key, which is the environment or key file when one is set
// and else the sealed key written through the settings API (ADR-0066 point
// 12, task S8); the settings snapshot a rebuild starts from carries it. The
// adapter is rebuilt when the key changes.
func openAIKey(cfg config.Decisions) func() string {
	return func() string { return cfg.APIKey("openai") }
}

func openAIAdapter(cfg config.Decisions) decisions.Provider {
	key := openAIKey(cfg)
	if key() == "" {
		return nil
	}
	p, err := openai.New(openai.Options{Key: key})
	if err != nil {
		return nil
	}
	return p
}

// openRouterKey is the one place the OpenRouter key is looked up, like
// openAIKey.
func openRouterKey(cfg config.Decisions) openrouter.KeyFunc {
	return func(context.Context) (string, error) { return cfg.APIKey("openrouter"), nil }
}

func openRouterAdapter(cfg config.Decisions) decisions.Provider {
	key := openRouterKey(cfg)
	if k, err := key(context.Background()); err != nil || k == "" {
		return nil
	}
	p, err := openrouter.New(openrouter.Options{Key: key})
	if err != nil {
		return nil
	}
	return p
}

// typeSafeKey is the one place the TypeSafe key is looked up, like
// openRouterKey.
func typeSafeKey(cfg config.Decisions) typesafe.KeyFunc {
	return func(context.Context) (string, error) { return cfg.APIKey("typesafe"), nil }
}

// typeSafeAdapter is built only when a key is set; the adapter is used only
// when an operator selects it for a task and grants consent.
func typeSafeAdapter(cfg config.Decisions) decisions.Provider {
	key := typeSafeKey(cfg)
	if k, err := key(context.Background()); err != nil || k == "" {
		return nil
	}
	p, err := typesafe.New(typesafe.Options{Key: key})
	if err != nil {
		return nil
	}
	return p
}

// anthropicKey is the one place the Anthropic key is looked up, like
// openAIKey.
func anthropicKey(cfg config.Decisions) func() string {
	return func() string { return cfg.APIKey("anthropic") }
}

func anthropicAdapter(cfg config.Decisions) decisions.Provider {
	key := anthropicKey(cfg)
	if key() == "" {
		return nil
	}
	p, err := anthropic.New(anthropic.Options{Key: key})
	if err != nil {
		return nil
	}
	return p
}

// builtInDecisionProviders names the providers this binary has an adapter
// for, whether or not a key is set.
var builtInDecisionProviders = []string{"openrouter", "openai", "anthropic", "typesafe"}

// builtInDecisionDescriptors are the descriptors of the built-in adapters.
func builtInDecisionDescriptors() []decisions.Descriptor {
	var out []decisions.Descriptor
	for _, d := range decisions.KnownProviders() {
		if slices.Contains(builtInDecisionProviders, d.Name) {
			out = append(out, d)
		}
	}
	return out
}

// checkDecisionWrite is the settings write hook (R201 F1, decision
// C-S8-adapter-validation): a task write that names a provider (main route or
// fallback) with no adapter in this build is refused, naming the key. Other
// groups, and a task that is off, pass. Messages never carry a value other than
// the provider name the caller wrote.
func checkDecisionWrite(group string, cfg config.Config) []config.Problem {
	task, ok := strings.CutPrefix(group, "decision_tasks.")
	if !ok {
		return nil
	}
	dc, _ := cfg.Decisions.Domain()
	tc, ok := dc.Tasks[decisions.TaskName(task)]
	if !ok || !tc.Enabled {
		return nil
	}
	have := func(p string) bool {
		return slices.ContainsFunc(builtInDecisionDescriptors(), func(d decisions.Descriptor) bool { return d.Name == p })
	}
	key := "decisions.tasks." + task
	var ps []config.Problem
	if !have(tc.Provider) && tc.Provider != "" {
		ps = append(ps, config.Problem{Source: config.LayerAPI, Key: key + ".provider", Msg: fmt.Sprintf("provider %q has no adapter in this build (built in: %s)", tc.Provider, strings.Join(builtInDecisionProviders, ", "))})
	}
	for _, f := range tc.Fallback {
		if !have(f.Provider) {
			ps = append(ps, config.Problem{Source: config.LayerAPI, Key: key + ".fallback", Msg: fmt.Sprintf("fallback provider %q has no adapter in this build (built in: %s)", f.Provider, strings.Join(builtInDecisionProviders, ", "))})
		}
	}
	return ps
}

// storedUnavailableTasks returns the settings groups of the enabled decision
// tasks that name a provider with no adapter in this build, and whether every
// one of them got that provider from the stored (API) layer. Only then does
// startup tolerate the failure: a deployment configuration that names such a
// provider is still an error (ADR-0066 S8 notes).
func storedUnavailableTasks(snap *settings.Snapshot) (groups []string, allStored bool) {
	cfg := snap.Config()
	dc, _ := cfg.Decisions.Domain()
	var names []string
	for n := range dc.Tasks {
		names = append(names, string(n))
	}
	slices.Sort(names)
	allStored = true
	for _, n := range names {
		group := "decision_tasks." + n
		if len(checkDecisionWrite(group, cfg)) == 0 {
			continue
		}
		groups = append(groups, group)
		// A provider or fallback from a configuration layer is a deployment
		// choice: look only at the source of the field that is unavailable.
		for _, p := range checkDecisionWrite(group, cfg) {
			if snap.Source(p.Key) != config.LayerAPI {
				allStored = false
			}
		}
	}
	return groups, allStored && len(groups) > 0
}

// decisionProviderNames lists the providers whose key may be configured.
var decisionProviderNames = []string{"openrouter", "openai", "anthropic", "typesafe"}

// checkDecisions is what `ledger config check` runs: the checks serve makes at
// startup that need no database, so a configuration that check accepts is not
// refused by serve for its decision settings. Both use ValidateConfig against
// the adapters built into this binary.
func checkDecisions(cfg config.Decisions) error {
	dc, ps := cfg.Domain()
	if len(ps) > 0 {
		return fmt.Errorf("decision settings: %s: %s", ps[0].Key, ps[0].Msg)
	}
	var descs []decisions.Descriptor
	for _, p := range decisionAdapters(cfg) {
		descs = append(descs, p.Descriptor())
	}
	if ps := decisions.ValidateConfig(dc, descs); len(ps) > 0 {
		return fmt.Errorf("%w (no adapter for this provider in this version, or its key is unset; set that provider's key, or switch the decisions.tasks.* off)", &decisions.ConfigError{Problems: ps})
	}
	return nil
}

// buildDecisions returns the decision service (ADR-0060), or nil when no task
// is enabled. An enabled task whose provider has no adapter in this build is
// a startup error, never a silent no-op: the operator asked for something
// Ledger cannot do.
func buildDecisions(cfg config.Decisions, db *store.DB, aw store.AuditWriter, now func() time.Time) (*decisions.Service, error) {
	dc, ps := cfg.Domain()
	if len(ps) > 0 {
		return nil, fmt.Errorf("decision settings: %s: %s", ps[0].Key, ps[0].Msg)
	}
	if !dc.AnyEnabled() {
		return nil, nil
	}
	st := decstore.New(db, aw, now, nil)
	svc, err := decisions.New(dc, decisionAdapters(cfg), decisions.Deps{Consents: st, Usage: st, Suggestions: st, Now: now})
	if err != nil {
		return nil, fmt.Errorf("%w (no adapter for this provider in this version, or its key is unset; set that provider's key, or switch the decisions.tasks.* off)", err)
	}
	return svc, nil
}

// decisionApplyError is a rebuild failure with a stable code for the group's
// apply state (ADR-0066 point 17). It never carries a value.
type decisionApplyError struct {
	code string
	err  error
}

func (e *decisionApplyError) Error() string     { return e.err.Error() }
func (e *decisionApplyError) Unwrap() error     { return e.err }
func (e *decisionApplyError) ApplyCode() string { return e.code }

// buildDecisionsFrom builds the decision service from a settings snapshot:
// the same build as startup, after checking that every provider key an
// enabled task needs opens. A stored key that does not open is a
// *settings.SecretUnreadableError, never a fall back to another source.
func buildDecisionsFrom(snap *settings.Snapshot, db *store.DB, aw store.AuditWriter, now func() time.Time) (*decisions.Service, error) {
	cfg := snap.Config().Decisions
	for _, p := range decisionProviderNames {
		if _, err := snap.Secret("decisions.providers." + p + ".api_key"); err != nil {
			var ue *domsettings.SecretUnreadableError
			if errors.As(err, &ue) && providerInUse(cfg, p) {
				return nil, &decisionApplyError{code: "secret_unreadable", err: err}
			}
		}
	}
	svc, err := buildDecisions(cfg, db, aw, now)
	if err != nil {
		return nil, &decisionApplyError{code: "provider_unavailable", err: err}
	}
	return svc, nil
}

// providerInUse reports whether an enabled task uses the provider as its main
// route or a fallback.
func providerInUse(cfg config.Decisions, provider string) bool {
	dc, _ := cfg.Domain()
	for _, t := range dc.Tasks {
		if !t.Enabled {
			continue
		}
		if t.Provider == provider {
			return true
		}
		for _, f := range t.Fallback {
			if f.Provider == provider {
				return true
			}
		}
	}
	return false
}

// bindDecisions makes the decision providers and tasks live: after a write to
// any of them commits, apply rebuilds the decision service from the new
// snapshot (the previous instance is not kept when that fails). Work in flight
// finishes with the instance it started with. The returned function removes
// the subscriptions.
func bindDecisions(svc *settings.Service, apply func(*settings.Snapshot) error, log *slog.Logger) (cancel func()) {
	var groups []string
	for _, g := range domsettings.Groups() {
		if g.Kind == domsettings.Keyed && (strings.HasPrefix(g.Name, "decision_providers.") || strings.HasPrefix(g.Name, "decision_tasks.")) {
			groups = append(groups, g.Name)
		}
	}
	return svc.Subscribe(func(_ context.Context, snap *settings.Snapshot) error {
		if err := apply(snap); err != nil {
			log.Warn("decision settings could not be applied; decision tasks are off until they are fixed", "error", err.Error())
			return err
		}
		log.Info("decision settings applied")
		return nil
	}, groups...)
}

// newSuggestionRuns returns what previews and runs the category and label
// tasks over stored transactions (ADR-0120). setup returns the decision
// settings in force; d's stores are the API's own.
func newSuggestionRuns(parts apiParts, al store.AuditWriter, facts decisiontasks.StoredTransactions, d decisiontasks.BackfillDeps) *decisiontasks.Backfill {
	d.Suggestions, d.Consents, d.Usage = parts.suggestions, parts.suggestions, parts.suggestions
	d.Organisation, d.Transactions = parts.organisation, facts
	d.Audit = recorder{db: parts.db, w: al}
	if d.Setup == nil {
		d.Setup = func() decisiontasks.Setup { return decisiontasks.Setup{} }
	}
	return decisiontasks.NewBackfill(d)
}

// decisionSetup is the settings and service a run over stored transactions
// works with; svc is nil when no task is on or the service cannot be built.
func decisionSetup(svc *decisions.Service, cfg config.Decisions) *decisiontasks.Setup {
	dc, _ := cfg.Domain()
	s := &decisiontasks.Setup{Config: dc}
	if svc != nil {
		s.Runner = svc
	}
	return s
}

// buildDecisionTrigger returns what asks the decision tasks about the
// transactions a bank refresh stored (L6d, ADR-0065), or nil when svc is nil
// (no task enabled). It never fails an import: the import engine calls it after
// the refresh was stored, every question is counted on meter and every failure
// is logged. No merchant lookup is given: nothing classifies a merchant as a
// transfer yet (ADR-0060 note N4), so the merchant name is never sent rather
// than sent for a transfer.
func buildDecisionTrigger(svc *decisions.Service, cfg config.Decisions, db *store.DB, aw store.AuditWriter, now func() time.Time, facts banking.FactStore, org *organisationstore.Store, log *slog.Logger, meter decisiontasks.Meter) *decisiontasks.Trigger {
	if svc == nil {
		return nil
	}
	dc, _ := cfg.Domain()
	st := decstore.New(db, aw, now, nil)
	st.UseCategoryResetter(org)
	st.UseAssigner(org)
	return &decisiontasks.Trigger{
		Tasks:   decisiontasks.New(svc, st, org),
		Source:  facts,
		Enabled: func(n decisions.TaskName) bool { return dc.Tasks[n].Enabled },
		Meter:   meter,
		OnError: func(task decisions.TaskName, err error) {
			log.Warn("decision task after a bank refresh failed", "task", string(task), "error", err.Error())
		},
	}
}
