package config

import (
	"strings"
	"testing"
	"time"
)

const testEBAppID = "0f6c3c1e-1b2a-4c3d-9e8f-123456789abc"

func TestEnableBankingDisabledByDefault(t *testing.T) {
	res, err := load(t, okEnv(nil), nil, nil, "")
	if err != nil {
		t.Fatal(err)
	}
	eb := res.Config.Banking.EnableBanking
	if eb.App.Enabled || eb.Developer.Enabled || eb.BaseURL != "https://api.enablebanking.com" ||
		eb.App.Environment != "production" || eb.Developer.AppName("developer") != "enablebanking-developer" {
		t.Fatalf("defaults %+v", eb)
	}
}

func TestBankRefreshDefaultsAndValidation(t *testing.T) {
	res, err := load(t, okEnv(nil), nil, nil, "")
	if err != nil {
		t.Fatal(err)
	}
	if r := res.Config.Banking.Refresh; !r.Enabled || r.Interval != 6*time.Hour || r.MaxBackoff != 6*time.Hour {
		t.Fatalf("defaults %+v", r)
	}
	_, err = load(t, okEnv(env{"LEDGER_BANKING_REFRESH_INTERVAL": "10s", "LEDGER_BANKING_REFRESH_MAX_BACKOFF": "0s"}), nil, nil, "")
	got := problems(t, err)
	wantProblem(t, got, "banking.refresh.interval")
	wantProblem(t, got, "banking.refresh.max_backoff")
}

func TestBankRefreshRequestCooldown(t *testing.T) {
	res, err := load(t, okEnv(nil), nil, nil, "")
	if err != nil || res.Config.Banking.Refresh.RequestCooldown != 5*time.Minute {
		t.Fatalf("default: %v %v", err, res.Config.Banking.Refresh.RequestCooldown)
	}
	for in, want := range map[string]time.Duration{"30s": 30 * time.Second, "0s": 0, "24h": 24 * time.Hour} {
		res, err := load(t, okEnv(env{"LEDGER_BANKING_REFRESH_REQUEST_COOLDOWN": in}), nil, nil, "")
		if err != nil || res.Config.Banking.Refresh.RequestCooldown != want {
			t.Errorf("%s: %v %v", in, err, res.Config.Banking.Refresh.RequestCooldown)
		}
	}
	for _, bad := range []string{"-1m", "25h", "soon"} {
		_, err := load(t, okEnv(env{"LEDGER_BANKING_REFRESH_REQUEST_COOLDOWN": bad}), nil, nil, "")
		wantProblem(t, problems(t, err), "banking.refresh.request_cooldown")
	}
}

func TestBankStaleAfter(t *testing.T) {
	res, err := load(t, okEnv(nil), nil, nil, "")
	if err != nil || res.Config.Banking.StaleAfter != 24*time.Hour {
		t.Fatalf("default: %v %v", err, res.Config.Banking.StaleAfter)
	}
	res, err = load(t, okEnv(env{"LEDGER_BANKING_STALE_AFTER": "36h"}), nil, nil, "")
	if err != nil || res.Config.Banking.StaleAfter != 36*time.Hour {
		t.Fatalf("36h: %v %v", err, res.Config.Banking.StaleAfter)
	}
	for _, bad := range []string{"30s", "0s", "721h"} {
		_, err := load(t, okEnv(env{"LEDGER_BANKING_STALE_AFTER": bad}), nil, nil, "")
		wantProblem(t, problems(t, err), "banking.stale_after")
	}
}

func TestBankRedirectURL(t *testing.T) {
	res, err := load(t, okEnv(nil), nil, nil, "")
	if err != nil || res.Config.Banking.RedirectURL != "" {
		t.Fatalf("unset by default: %v %q", err, res.Config.Banking.RedirectURL)
	}
	for _, ok := range []string{"https://ledger.example.com/connections/callback", "http://127.0.0.1:8080/connections/callback"} {
		if _, err := load(t, okEnv(env{"LEDGER_BANKING_REDIRECT_URL": ok}), nil, nil, ""); err != nil {
			t.Errorf("%s refused: %v", ok, err)
		}
	}
	for _, bad := range []string{"http://ledger.example.com/connections/callback", "https://ledger.example.com/", "https://ledger.example.com/connections/callback?x=1", "/connections/callback", "https://u:p@ledger.example.com/connections/callback"} {
		_, err := load(t, okEnv(env{"LEDGER_BANKING_REDIRECT_URL": bad}), nil, nil, "")
		wantProblem(t, problems(t, err), "banking.redirect_url")
	}
}

func TestEnableBankingEnabledRequiresIDAndKey(t *testing.T) {
	_, err := load(t, okEnv(env{"LEDGER_BANKING_ENABLE_BANKING_DEVELOPER_ENABLED": "true"}), nil, nil, "")
	got := problems(t, err)
	wantProblem(t, got, "banking.enable_banking.developer.app_id")
	wantProblem(t, got, "LEDGER_BANKING_ENABLE_BANKING_DEVELOPER_PRIVATE_KEY")
	_, err = load(t, okEnv(env{
		"LEDGER_BANKING_ENABLE_BANKING_APP_ENABLED": "true", "LEDGER_BANKING_ENABLE_BANKING_APP_APP_ID": "not-a-uuid",
		"LEDGER_BANKING_ENABLE_BANKING_APP_PRIVATE_KEY": sentinel,
	}), nil, nil, "")
	if err == nil || !strings.Contains(err.Error(), "app.app_id") {
		t.Fatalf("bad app id accepted: %v", err)
	}
	if strings.Contains(err.Error(), sentinel) {
		t.Fatal("error shows the key")
	}
}

func TestEnableBankingBothModesFromEnvAndFile(t *testing.T) {
	res, err := load(t, okEnv(env{
		"LEDGER_BANKING_ENABLE_BANKING_APP_ENABLED":                "true",
		"LEDGER_BANKING_ENABLE_BANKING_APP_APP_ID":                 testEBAppID,
		"LEDGER_BANKING_ENABLE_BANKING_APP_PRIVATE_KEY":            sentinel + "-app",
		"LEDGER_BANKING_ENABLE_BANKING_DEVELOPER_ENABLED":          "true",
		"LEDGER_BANKING_ENABLE_BANKING_DEVELOPER_APP_ID":           testEBAppID,
		"LEDGER_BANKING_ENABLE_BANKING_DEVELOPER_ENVIRONMENT":      "sandbox",
		"LEDGER_BANKING_ENABLE_BANKING_DEVELOPER_PRIVATE_KEY_FILE": "/keys/dev.pem",
	}), files{"/keys/dev.pem": sentinel + "-dev\n"}, nil, "")
	if err != nil {
		t.Fatal(err)
	}
	eb := res.Config.Banking.EnableBanking
	if eb.App.PrivateKey != sentinel+"-app" || eb.Developer.PrivateKey != sentinel+"-dev\n" || eb.Developer.Environment != "sandbox" {
		t.Fatalf("%+v", eb)
	}
	if res.Sources["banking.enable_banking.developer.private_key"] != "file /keys/dev.pem" {
		t.Fatalf("sources %v", res.Sources)
	}
}

func TestEnableBankingKeyProblems(t *testing.T) {
	base := env{
		"LEDGER_BANKING_ENABLE_BANKING_APP_ENABLED": "true", "LEDGER_BANKING_ENABLE_BANKING_APP_APP_ID": testEBAppID,
		"LEDGER_BANKING_ENABLE_BANKING_APP_PRIVATE_KEY_FILE": "/k.pem",
	}
	both := okEnv(base)
	both["LEDGER_BANKING_ENABLE_BANKING_APP_PRIVATE_KEY"] = sentinel
	_, err := load(t, both, files{"/k.pem": "x"}, nil, "")
	wantProblem(t, problems(t, err), "set only one of")
	_, err = load(t, okEnv(base), files{}, nil, "")
	wantProblem(t, problems(t, err), "cannot read the file")
	_, err = load(t, okEnv(base), files{"/k.pem": "  \n"}, nil, "")
	wantProblem(t, problems(t, err), "the file is empty")
}

func TestEnableBankingKeyNotInYAML(t *testing.T) {
	_, err := load(t, okEnv(nil), files{"c.yaml": "banking:\n  enable_banking:\n    app:\n      private_key: " + sentinel + "\n"}, nil, "c.yaml")
	if err == nil || strings.Contains(err.Error(), sentinel) {
		t.Fatalf("private key accepted in YAML or echoed: %v", err)
	}
}

func TestEnableBankingNamesAndBaseURL(t *testing.T) {
	e := okEnv(env{
		"LEDGER_BANKING_ENABLE_BANKING_APP_ENABLED": "true", "LEDGER_BANKING_ENABLE_BANKING_APP_APP_ID": testEBAppID,
		"LEDGER_BANKING_ENABLE_BANKING_APP_PRIVATE_KEY": sentinel, "LEDGER_BANKING_ENABLE_BANKING_APP_NAME": "main",
		"LEDGER_BANKING_ENABLE_BANKING_DEVELOPER_ENABLED": "true", "LEDGER_BANKING_ENABLE_BANKING_DEVELOPER_APP_ID": testEBAppID,
		"LEDGER_BANKING_ENABLE_BANKING_DEVELOPER_PRIVATE_KEY": sentinel, "LEDGER_BANKING_ENABLE_BANKING_DEVELOPER_NAME": "main",
		"LEDGER_BANKING_ENABLE_BANKING_BASE_URL": "http://api.example.com",
	})
	got := problems(t, load2(t, e))
	wantProblem(t, got, "names must differ")
	wantProblem(t, got, "banking.enable_banking.base_url")
}

func load2(t *testing.T, e env) error {
	t.Helper()
	_, err := load(t, e, nil, nil, "")
	return err
}

// The shared base_url is validated whether or not an application is enabled.
func TestEnableBankingBaseURLAlwaysValidated(t *testing.T) {
	for name, u := range map[string]string{
		"ftp":        "ftp://api.example.com",
		"userinfo":   "https://user:pass@api.example.com",
		"query":      "https://api.example.com/?k=1",
		"fragment":   "https://api.example.com/#x",
		"garbage":    "::not a url::",
		"no host":    "https://",
		"plain http": "http://api.example.com",
	} {
		t.Run(name, func(t *testing.T) {
			_, err := load(t, okEnv(env{"LEDGER_BANKING_ENABLE_BANKING_BASE_URL": u}), nil, nil, "")
			got := problems(t, err)
			wantProblem(t, got, "banking.enable_banking.base_url")
			for _, p := range got {
				if strings.Contains(p, "pass@") || strings.Contains(p, "user:pass") {
					t.Fatalf("problem echoes the credentials: %s", p)
				}
			}
		})
	}
	for _, u := range []string{"https://api.enablebanking.com", "http://127.0.0.1:9999"} {
		if _, err := load(t, okEnv(env{"LEDGER_BANKING_ENABLE_BANKING_BASE_URL": u}), nil, nil, ""); err != nil {
			t.Errorf("%s: %v", u, err)
		}
	}
}
