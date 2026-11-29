package config

import (
	"fmt"
	"net/url"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"
)

// resolveMerchantKeyFile reads merchants.enrichment.remote.api_key_file into
// the key, as the OIDC client secret file is read (ADR-0066 point 13): the
// file layer pins the secret, so a value written through the API does not
// replace it. The file is read at startup only.
func resolveMerchantKeyFile(c *Config, sources map[string]string, readFile func(string) ([]byte, error)) []Problem {
	r := &c.Merchants.Enrichment.Remote
	if r.APIKeyFile == "" {
		return nil
	}
	const key = "merchants.enrichment.remote.api_key_file"
	src := sources[key]
	if r.APIKey != "" {
		return []Problem{{Source: src, Key: key, Msg: "set only one of merchants.enrichment.remote.api_key (" + EnvName("merchants.enrichment.remote.api_key") + ") and " + key}}
	}
	data, err := readFile(r.APIKeyFile)
	if err != nil {
		return []Problem{{Source: src, Key: key, Msg: fmt.Sprintf("cannot read the file: %v", pathErr(err))}}
	}
	v := strings.TrimRight(string(data), "\r\n")
	if v == "" {
		return []Problem{{Source: src, Key: key, Msg: "the file is empty"}}
	}
	r.APIKey = v
	sources["merchants.enrichment.remote.api_key"] = "file " + r.APIKeyFile
	return nil
}

var countryCodePattern = regexp.MustCompile(`^[A-Z]{2}$`)

// validate checks the remote merchant source. Ranges are checked whether or not
// it is enabled; the URL only when it is.
func (r MerchantRemote) validate(bad func(key, msg string)) {
	const p = "merchants.enrichment.remote."
	if r.Timeout < time.Second || r.Timeout > time.Minute {
		bad(p+"timeout", "must be between 1s and 1m")
	}
	if r.Retention != 0 && (r.Retention < 24*time.Hour || r.Retention > 8760*time.Hour) {
		bad(p+"retention", "must be 0 or between 24h and 8760h")
	}
	if r.Country != "" && !countryCodePattern.MatchString(r.Country) {
		bad(p+"country", "must be a two-letter upper-case ISO 3166-1 code such as LT, or empty")
	}
	if utf8.RuneCountInString(r.Attribution) > 200 {
		bad(p+"attribution", "must be at most 200 characters")
	}
	if !r.Enabled {
		return
	}
	u, err := url.Parse(r.URL)
	if secure := err == nil && u.Host != "" && u.User == nil && u.RawQuery == "" && u.Fragment == "" &&
		(u.Scheme == "https" || u.Scheme == "http" && isLoopbackHost(u.Hostname())); !secure {
		bad(p+"url", "is required when enabled: an https URL without credentials or query (plain http only for a loopback test server)")
	}
}
