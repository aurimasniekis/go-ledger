package main

import (
	"context"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/config"
	"github.com/aurimasniekis/go-ledger/internal/domain/decisions"
	"github.com/aurimasniekis/go-ledger/internal/store"
)

// noAdapters makes the build behave as if no adapter were built in.
func noAdapters(t *testing.T) {
	t.Helper()
	old := decisionAdapters
	t.Cleanup(func() { decisionAdapters = old })
	decisionAdapters = func(config.Decisions) []decisions.Provider { return nil }
}

// TestTypeSafeAdapterNeedsAKey: the TypeSafe adapter is built only when a key is
// set (it is off by default), and serves decide tasks only.
func TestTypeSafeAdapterNeedsAKey(t *testing.T) {
	var cfg config.Decisions
	if got := decisionAdapters(cfg); len(got) != 0 {
		t.Fatalf("adapter built without a key: %v", got)
	}
	cfg.Providers.TypeSafe.APIKey = "SENTINEL-KEY"
	got := decisionAdapters(cfg)
	if len(got) != 1 || got[0].Descriptor().Name != "typesafe" || got[0].Descriptor().Supports(decisions.Generate) {
		t.Fatalf("got %v", got)
	}
}

func TestAnthropicAdapterNeedsAKey(t *testing.T) {
	var cfg config.Decisions
	if got := decisionAdapters(cfg); len(got) != 0 {
		t.Fatalf("adapter built without a key: %v", got)
	}
	cfg.Providers.Anthropic.APIKey = "SENTINEL-KEY"
	got := decisionAdapters(cfg)
	if len(got) != 1 || got[0].Descriptor().Name != "anthropic" {
		t.Fatalf("got %v", got)
	}
}

// TestOpenRouterAdapterBuilt: an OpenRouter task with a key and a named
// upstream passes the check; without an upstream the layer refuses it.
func TestOpenRouterAdapterBuilt(t *testing.T) {
	var cfg config.Decisions
	if got := decisionAdapters(cfg); len(got) != 0 {
		t.Fatalf("adapter built without a key: %v", got)
	}
	cfg.Tasks.Categorisation.Timeout, cfg.Tasks.Categorisation.MonthlyRequests, cfg.Tasks.Categorisation.Retries = 30*time.Second, 500, 2
	for _, tk := range []*config.DecisionTask{&cfg.Tasks.Categorisation, &cfg.Tasks.LabelSuggestion, &cfg.Tasks.Alerts, &cfg.Tasks.PaymentMatching} {
		tk.AutoApplyMinConfidence = "0.90"
	}
	cfg.Tasks.Categorisation.Enabled = true
	cfg.Tasks.Categorisation.Provider = "openrouter"
	cfg.Tasks.Categorisation.Model = "m"
	cfg.Providers.OpenRouter.APIKey = "SENTINEL-KEY"
	cfg.Providers.OpenRouter.AllowedUpstreams = []string{"azure"}
	got := decisionAdapters(cfg)
	if len(got) != 1 || got[0].Descriptor().Name != "openrouter" {
		t.Fatalf("got %v", got)
	}
	if err := checkDecisions(cfg); err != nil {
		t.Fatalf("openrouter with a key and an upstream: %v", err)
	}
	cfg.Providers.OpenRouter.AllowedUpstreams = nil
	if err := checkDecisions(cfg); err == nil || strings.Contains(err.Error(), "SENTINEL-KEY") {
		t.Fatalf("openrouter without a named upstream: %v", err)
	}
}

func TestCheckDecisionsMatchesServe(t *testing.T) {
	var cfg config.Decisions
	cfg.Tasks.Categorisation.Timeout, cfg.Tasks.Categorisation.MonthlyRequests, cfg.Tasks.Categorisation.Retries = 30*time.Second, 500, 2
	for _, tk := range []*config.DecisionTask{&cfg.Tasks.Categorisation, &cfg.Tasks.LabelSuggestion, &cfg.Tasks.Alerts, &cfg.Tasks.PaymentMatching} {
		tk.AutoApplyMinConfidence = "0.90"
	}
	if err := checkDecisions(cfg); err != nil {
		t.Fatalf("all off: %v", err)
	}
	cfg.Tasks.Categorisation.Enabled = true
	cfg.Tasks.Categorisation.Provider = "anthropic"
	cfg.Tasks.Categorisation.Model = "m"
	cfg.Providers.Anthropic.APIKey = "SENTINEL-KEY"
	if err := checkDecisions(cfg); err != nil {
		t.Fatalf("anthropic adapter is built in: %v", err)
	}
	noAdapters(t)
	err := checkDecisions(cfg)
	if err == nil || !strings.Contains(err.Error(), "not available") || strings.Contains(err.Error(), "SENTINEL-KEY") {
		t.Fatalf("enabled without an adapter: %v", err)
	}
}

func TestBuildDecisions(t *testing.T) {
	db, err := store.Open(context.Background(), filepath.Join(t.TempDir(), "ledger.db"), store.Options{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	aw := store.NewAuditLog(db)
	var off config.Decisions
	off.Tasks.Categorisation.Timeout, off.Tasks.Categorisation.MonthlyRequests, off.Tasks.Categorisation.Retries = 30*time.Second, 500, 2
	for _, tk := range []*config.DecisionTask{&off.Tasks.Categorisation, &off.Tasks.LabelSuggestion, &off.Tasks.Alerts, &off.Tasks.PaymentMatching} {
		tk.AutoApplyMinConfidence = "0.90"
	}
	if svc, err := buildDecisions(off, db, aw, time.Now); err != nil || svc != nil {
		t.Fatalf("all off: %v %v", svc, err)
	}
	on := off
	on.Tasks.Categorisation.Enabled = true
	on.Tasks.Categorisation.Provider = "anthropic"
	on.Tasks.Categorisation.Model = "m"
	on.Providers.Anthropic.APIKey = "SENTINEL-KEY"
	svc, err := buildDecisions(on, db, aw, time.Now)
	if err != nil || svc == nil {
		t.Fatalf("anthropic adapter is built in: %v %v", svc, err)
	}
	// OpenAI has an adapter too: the same task on it builds and passes the
	// configuration check.
	on.Tasks.Categorisation.Provider = "openai"
	on.Providers.OpenAI.APIKey = "SENTINEL-KEY"
	if svc, err := buildDecisions(on, db, aw, time.Now); err != nil || svc == nil {
		t.Fatalf("openai enabled: %v %v", svc, err)
	}
	if err := checkDecisions(on); err != nil {
		t.Fatalf("check: %v", err)
	}
	noAdapters(t)
	_, err = buildDecisions(on, db, aw, time.Now)
	if err == nil || !strings.Contains(err.Error(), "not available") || !strings.Contains(err.Error(), "no adapter for this provider") {
		t.Fatalf("enabled without an adapter: %v", err)
	}
	if strings.Contains(err.Error(), "SENTINEL-KEY") {
		t.Fatal("the key is in the error")
	}
}

// TestOpenRouterKeyLookedUpPerCall checks the OpenRouter key function: it
// returns the configured key on every call, returns an empty key with no error
// when none is set, and openRouterAdapter builds no adapter without a key.
func TestOpenRouterKeyLookedUpPerCall(t *testing.T) {
	var cfg config.Decisions
	cfg.Providers.OpenRouter.APIKey = "SENTINEL-KEY"
	key := openRouterKey(cfg)
	for i := range 3 {
		k, err := key(context.Background())
		if err != nil || k != "SENTINEL-KEY" {
			t.Fatalf("call %d: len %d, err %v", i, len(k), err)
		}
	}
	empty := openRouterKey(config.Decisions{})
	if k, err := empty(context.Background()); err != nil || k != "" {
		t.Fatalf("unset key: %q, %v", k, err)
	}
	if openRouterAdapter(config.Decisions{}) != nil {
		t.Fatal("adapter built without a key")
	}
}
