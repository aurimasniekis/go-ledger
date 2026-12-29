package config

import (
	"fmt"
	"path/filepath"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/aurimasniekis/go-ledger/internal/domain/money"
)

// resolveAssistantFiles reads the assistant's two credentials from their files,
// as the other integration secrets are read (ADR-0066 point 13).
func resolveAssistantFiles(c *Config, sources map[string]string, readFile func(string) ([]byte, error)) []Problem {
	var ps []Problem
	for _, s := range []struct {
		key  string
		dst  *string
		path string
	}{
		{"assistant.api_key", &c.Assistant.APIKey, c.Assistant.APIKeyFile},
		{"assistant.oauth_token", &c.Assistant.OAuthToken, c.Assistant.OAuthTokenFile},
	} {
		if s.path == "" {
			continue
		}
		key := s.key + "_file"
		src := sources[key]
		if *s.dst != "" {
			ps = append(ps, Problem{Source: src, Key: key, Msg: "set only one of " + s.key + " (" + EnvName(s.key) + ") and " + key})
			continue
		}
		data, err := readFile(s.path)
		if err != nil {
			ps = append(ps, Problem{Source: src, Key: key, Msg: fmt.Sprintf("cannot read the file: %v", pathErr(err))})
			continue
		}
		v := strings.TrimRight(string(data), "\r\n")
		if v == "" {
			ps = append(ps, Problem{Source: src, Key: key, Msg: "the file is empty"})
			continue
		}
		*s.dst = v
		sources[s.key] = "file " + s.path
	}
	return ps
}

var modelPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:/@\[\]-]*$`)

// validate checks the assistant's settings. A missing credential is not a
// problem: the assistant then waits and says so.
func (a Assistant) validate(bad func(key, msg string)) {
	const p = "assistant."
	if utf8.RuneCountInString(a.Model) > 200 || !modelPattern.MatchString(a.Model) {
		bad(p+"model", "must be a model name such as claude-opus-5-6")
	}
	if a.ProgramPath != "" && !filepath.IsAbs(a.ProgramPath) {
		bad(p+"program_path", "must be an absolute path")
	}
	// What goes into an environment variable must be one line.
	for key, v := range map[string]string{"api_key": a.APIKey, "oauth_token": a.OAuthToken} {
		if strings.ContainsFunc(v, func(r rune) bool { return r <= ' ' || r > '~' }) {
			bad(p+key, "holds white space or characters that no credential has")
		}
	}
	l := a.Limits
	if l.Batch < 1 || l.Batch > 20 {
		bad(p+"limits.batch", "must be between 1 and 20")
	}
	if l.Turns < 2 || l.Turns > 50 {
		bad(p+"limits.turns", "must be between 2 and 50")
	}
	if l.SessionTime < 30*time.Second || l.SessionTime > 30*time.Minute {
		bad(p+"limits.session_time", "must be between 30s and 30m")
	}
	if l.Daily < 1 || l.Daily > 100000 {
		bad(p+"limits.daily", "must be between 1 and 100000")
	}
	if _, ok := dollars(l.SessionCost, 100); !ok {
		bad(p+"limits.session_cost", "must be a decimal between 0.01 and 100 with at most two digits after the point")
	}
	if _, ok := dollars(l.MonthlyCost, 10000); !ok {
		bad(p+"limits.monthly_cost", "must be a decimal between 0.01 and 10000 with at most two digits after the point")
	}
}

// dollars reads an amount of 0.01 up to most and returns it in millionths of a
// dollar, the unit the assistant's use is counted in.
func dollars(s string, most int64) (int64, bool) {
	d, err := money.ParseDecimal(s)
	if err != nil || d.Scale() > 2 || d.Sign() <= 0 || d.Cmp(money.NewDecimal(most, 0)) > 0 {
		return 0, false
	}
	return d.Mul(money.NewDecimal(1_000_000, 0)).RoundHalfEven(0).Coefficient().Int64(), true
}

// SessionCostMicroUSD is the session limit in millionths of a dollar.
func (l AssistantLimits) SessionCostMicroUSD() int64 { n, _ := dollars(l.SessionCost, 100); return n }

// MonthlyCostMicroUSD is the monthly limit in millionths of a dollar.
func (l AssistantLimits) MonthlyCostMicroUSD() int64 { n, _ := dollars(l.MonthlyCost, 10000); return n }

// Secret returns the credential the assistant uses, "" when it is not set.
func (a Assistant) Secret() string {
	if a.Credential == "oauth_token" {
		return a.OAuthToken
	}
	return a.APIKey
}
