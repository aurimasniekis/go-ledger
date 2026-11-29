package main

import (
	"errors"
	"fmt"

	"github.com/aurimasniekis/go-ledger/internal/bankapps"
	"github.com/aurimasniekis/go-ledger/internal/config"
	"github.com/aurimasniekis/go-ledger/internal/domain/banking"
	"github.com/aurimasniekis/go-ledger/internal/providers/enablebanking"
	"github.com/aurimasniekis/go-ledger/internal/settings"
)

// providerMap indexes providers by application name, as connections record it.
func providerMap(ps []*enablebanking.Provider) map[string]banking.Provider {
	m := make(map[string]banking.Provider, len(ps))
	for _, p := range ps {
		m[p.Capabilities().Application] = p
	}
	return m
}

// bankingProviders builds the configured Enable Banking applications, one per
// enabled mode slot (decision D10, ADR-0023). It parses the private keys, so
// a bad key stops startup; it makes no network call. Errors name the
// configuration key, never the app id or the key.
func bankingProviders(cfg config.EnableBanking) ([]*enablebanking.Provider, error) {
	var out []*enablebanking.Provider
	for _, s := range cfg.Slots() {
		if !s.App.Enabled {
			continue
		}
		prefix := "banking.enable_banking." + s.Mode
		key, err := enablebanking.ParsePrivateKey([]byte(s.App.PrivateKey))
		if err != nil {
			return nil, fmt.Errorf("%s.private_key: %w", prefix, err)
		}
		p, err := enablebanking.New(enablebanking.Config{
			Application: s.App.AppName(s.Mode),
			AppID:       s.App.AppID,
			Mode:        banking.Mode(s.Mode),
			Environment: banking.Environment(s.App.Environment),
			PrivateKey:  key,
			BaseURL:     cfg.BaseURL,
		})
		if err != nil {
			return nil, fmt.Errorf("%s: %w", prefix, err)
		}
		out = append(out, p)
	}
	return out, nil
}

// storedProvider builds the adapter of a stored bank application (task S7):
// its own base_url, else the shared one. It makes no network call. Errors
// carry no key material and no address.
func storedProvider(rt bankapps.Runtime, sharedBaseURL string) (*enablebanking.Provider, error) {
	key, err := enablebanking.ParsePrivateKey([]byte(rt.PrivateKey))
	if err != nil {
		return nil, errors.New("the private key cannot be parsed")
	}
	base := rt.BaseURL
	if base == "" {
		base = sharedBaseURL
	}
	return enablebanking.New(enablebanking.Config{
		Application: rt.Name, AppID: rt.AppID, Mode: rt.Mode, Environment: rt.Environment, PrivateKey: key, BaseURL: base,
	})
}

// configuredBankApps lists the applications the configuration defines, with
// the layer that enables each and the public key's fingerprint, for the
// bank-application service (task S7). They are read-only through the API.
func configuredBankApps(cfg config.EnableBanking, built []*enablebanking.Provider, snap *settings.Snapshot) []bankapps.Configured {
	prints := map[string]string{}
	for _, p := range built {
		prints[p.Capabilities().Application] = p.PublicKeySHA256()
	}
	var out []bankapps.Configured
	for _, s := range cfg.Slots() {
		if !s.App.Enabled {
			continue
		}
		key := "banking.enable_banking." + s.Mode
		name := s.App.AppName(s.Mode)
		out = append(out, bankapps.Configured{Name: name, Mode: banking.Mode(s.Mode), Environment: banking.Environment(s.App.Environment),
			Key: key, Layer: config.Layer(snap.Source(key + ".enabled")), PublicKeySHA256: prints[name]})
	}
	return out
}
