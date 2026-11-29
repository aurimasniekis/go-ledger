package config

import (
	"crypto/x509"
	"net/url"
	"strings"
	"unicode"
)

// resolvePulseFiles records which Pulse secret and CA a *_file key pins
// (ADR-0066 point 13) and refuses a file next to its value. The files are not
// opened here: a missing creds file must never stop startup, and the Pulse
// client reads them each time it connects, so a rotated file is picked up.
func resolvePulseFiles(c *Config, sources map[string]string) []Problem {
	var ps []Problem
	p := &c.Events.Pulse
	for _, f := range []struct{ value, file, valueKey, fileKey string }{
		{p.Creds, p.CredsFile, "events.pulse.creds", "events.pulse.creds_file"},
		{p.CAPEM, p.CAFile, "events.pulse.ca_pem", "events.pulse.ca_file"},
	} {
		if f.file == "" {
			continue
		}
		if f.value != "" {
			ps = append(ps, Problem{Source: sources[f.fileKey], Key: f.fileKey, Msg: "set only one of " + f.valueKey + " (" + EnvName(f.valueKey) + ") and " + f.fileKey})
			continue
		}
		sources[f.valueKey] = "file " + f.file
	}
	return ps
}

// validate checks events.pulse. The source rule runs even while publishing is
// off, so a typo shows up before anyone turns it on; the connection settings are
// required only when enabled. Files are not opened here: a missing creds file
// must never stop startup, the publisher reports it and retries.
func (p Pulse) validate(bad func(key, msg string)) {
	printable := func(s string) bool {
		s = strings.TrimSpace(s)
		return s != "" && len(s) <= 128 && strings.IndexFunc(s, func(r rune) bool { return !unicode.IsPrint(r) }) < 0
	}
	if !printable(p.Source) {
		bad("events.pulse.source", "must be 1 to 128 printable characters")
	}
	if !printable(p.Name) {
		bad("events.pulse.name", "must be 1 to 128 printable characters")
	}
	// The CA is public, so it is checked whether or not publishing is on: a
	// bad one is refused when written, not when the connection first fails.
	if p.CAPEM != "" && !x509.NewCertPool().AppendCertsFromPEM([]byte(p.CAPEM)) {
		bad("events.pulse.ca_pem", "must contain at least one PEM certificate")
	}
	if !p.Enabled {
		return
	}
	if p.URL == "" {
		bad("events.pulse.url", "required when events.pulse.enabled is true, for example tls://pulse.example.com:4222")
	} else if u, err := url.Parse(p.URL); err != nil || u.Scheme != "tls" || u.Hostname() == "" {
		bad("events.pulse.url", "must be a tls:// URL with a host, for example tls://pulse.example.com:4222 (plain connections are not supported)")
	}
	if p.Creds == "" && p.CredsFile == "" {
		bad("events.pulse.creds", "required when events.pulse.enabled is true: set "+EnvName("events.pulse.creds")+", events.pulse.creds_file or write it through the settings API")
	}
}
