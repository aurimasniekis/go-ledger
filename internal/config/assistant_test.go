package config

import (
	"strings"
	"testing"
	"time"
)

func TestAssistantIsOffByDefault(t *testing.T) {
	res, err := load(t, okEnv(nil), nil, nil, "")
	if err != nil {
		t.Fatal(err)
	}
	a := res.Config.Assistant
	if a.Enabled || a.Credential != "api_key" || a.Secret() != "" || a.Model != "claude-opus-5-6" || a.SendCounterparty || a.SkipTransfers {
		t.Errorf("defaults %+v", a)
	}
	if a.Allow != (AssistantAllow{true, true, true, true, true}) {
		t.Errorf("switches %+v", a.Allow)
	}
	if l := a.Limits; l.Batch != 20 || l.Turns != 12 || l.SessionTime != 5*time.Minute || l.Daily != 400 ||
		l.SessionCostMicroUSD() != 500_000 || l.MonthlyCostMicroUSD() != 10_000_000 {
		t.Errorf("limits %+v", l)
	}
	if res.Config.Learning.Mode != "automatic" {
		t.Errorf("learning %q", res.Config.Learning.Mode)
	}
}

func TestAssistantValidation(t *testing.T) {
	for name, tt := range map[string][3]string{
		"credential":   {"LEDGER_ASSISTANT_CREDENTIAL", "password", "assistant.credential"},
		"schedule":     {"LEDGER_ASSISTANT_SCHEDULE", "always", "assistant.schedule"},
		"model":        {"LEDGER_ASSISTANT_MODEL", "--help", "assistant.model"},
		"program":      {"LEDGER_ASSISTANT_PROGRAM_PATH", "claude", "assistant.program_path"},
		"batch":        {"LEDGER_ASSISTANT_LIMITS_BATCH", "21", "assistant.limits.batch"},
		"turns":        {"LEDGER_ASSISTANT_LIMITS_TURNS", "1", "assistant.limits.turns"},
		"time":         {"LEDGER_ASSISTANT_LIMITS_SESSION_TIME", "1h", "assistant.limits.session_time"},
		"daily":        {"LEDGER_ASSISTANT_LIMITS_DAILY", "0", "assistant.limits.daily"},
		"no cost":      {"LEDGER_ASSISTANT_LIMITS_SESSION_COST", "0", "assistant.limits.session_cost"},
		"half a cent":  {"LEDGER_ASSISTANT_LIMITS_SESSION_COST", "0.005", "assistant.limits.session_cost"},
		"too much":     {"LEDGER_ASSISTANT_LIMITS_MONTHLY_COST", "10000.01", "assistant.limits.monthly_cost"},
		"not a number": {"LEDGER_ASSISTANT_LIMITS_MONTHLY_COST", "1e3", "assistant.limits.monthly_cost"},
		"a line in it": {"LEDGER_ASSISTANT_API_KEY", "one two", "assistant.api_key"},
		"learning":     {"LEDGER_LEARNING_MODE", "always", "learning.mode"},
	} {
		t.Run(name, func(t *testing.T) {
			_, err := load(t, okEnv(env{tt[0]: tt[1]}), nil, nil, "")
			if err == nil || !strings.Contains(err.Error(), tt[2]) {
				t.Fatalf("want a problem with %s, got %v", tt[2], err)
			}
		})
	}
}

func TestAssistantCredentials(t *testing.T) {
	const key, token = "SENTINEL-assistant-key", "SENTINEL-assistant-token"
	res, err := load(t, okEnv(env{"LEDGER_ASSISTANT_API_KEY": key, "LEDGER_ASSISTANT_OAUTH_TOKEN_FILE": "/run/token"}), files{"/run/token": token + "\n"}, nil, "")
	if err != nil {
		t.Fatal(err)
	}
	a := res.Config.Assistant
	if a.Secret() != key || res.Sources["assistant.oauth_token"] != "file /run/token" {
		t.Errorf("secret %d bytes, source %q", len(a.Secret()), res.Sources["assistant.oauth_token"])
	}
	if a.Credential = "oauth_token"; a.Secret() != token {
		t.Error("the token of the file is not used")
	}
	for _, bad := range []struct {
		env   env
		files files
	}{
		{env{"LEDGER_ASSISTANT_OAUTH_TOKEN": token, "LEDGER_ASSISTANT_OAUTH_TOKEN_FILE": "/run/token"}, files{"/run/token": "x"}},
		{env{"LEDGER_ASSISTANT_OAUTH_TOKEN_FILE": "/run/token"}, nil},
		{env{"LEDGER_ASSISTANT_OAUTH_TOKEN_FILE": "/run/token"}, files{"/run/token": "\n"}},
	} {
		_, err := load(t, okEnv(bad.env), bad.files, nil, "")
		wantProblem(t, problems(t, err), "assistant.oauth_token_file")
		if strings.Contains(err.Error(), token) {
			t.Error("the error holds the token")
		}
	}
}
