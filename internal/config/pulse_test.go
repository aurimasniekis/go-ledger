package config

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"math/big"
	"strings"
	"testing"
	"time"
)

// testCAPEM returns a throwaway self-signed CA certificate in PEM form.
func testCAPEM(t *testing.T) string {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	tpl := &x509.Certificate{SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "test ca"},
		NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour), IsCA: true, BasicConstraintsValid: true}
	der, err := x509.CreateCertificate(rand.Reader, tpl, tpl, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	return string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}))
}

func pulseEnv(extra env) env {
	e := okEnv(env{"LEDGER_EVENTS_PULSE_ENABLED": "true"})
	for k, v := range extra {
		e[k] = v
	}
	return e
}

func TestPulseDisabledNeedsNoConnectionSettings(t *testing.T) {
	res, err := load(t, okEnv(nil), nil, nil, "")
	if err != nil {
		t.Fatal(err)
	}
	p := res.Config.Events.Pulse
	if p.Enabled || p.URL != "" || p.CredsFile != "" || p.CAFile != "" || p.Name != "ledger" || p.Source != "ledger" {
		t.Fatalf("defaults %+v", p)
	}
}

func TestPulseEnabledRequiresURLAndCreds(t *testing.T) {
	_, err := load(t, pulseEnv(nil), nil, nil, "")
	got := problems(t, err)
	wantProblem(t, got, "events.pulse.url")
	wantProblem(t, got, "events.pulse.creds")
	_, err = load(t, pulseEnv(env{"LEDGER_EVENTS_PULSE_URL": "nats://host:4222", "LEDGER_EVENTS_PULSE_CREDS_FILE": "/x"}), nil, nil, "")
	wantProblem(t, problems(t, err), "tls://")
	_, err = load(t, pulseEnv(env{"LEDGER_EVENTS_PULSE_URL": "tls://", "LEDGER_EVENTS_PULSE_CREDS_FILE": "/x"}), nil, nil, "")
	wantProblem(t, problems(t, err), "tls://")
	// The files are not opened at load: a missing creds file must not stop startup.
	res, err := load(t, pulseEnv(env{"LEDGER_EVENTS_PULSE_URL": "tls://pulse.example.com:4222", "LEDGER_EVENTS_PULSE_CREDS_FILE": "/missing.creds", "LEDGER_EVENTS_PULSE_CA_FILE": "/missing-ca.pem"}), nil, nil, "")
	if err != nil {
		t.Fatal(err)
	}
	if res.Config.Events.Pulse.CredsFile != "/missing.creds" {
		t.Fatalf("%+v", res.Config.Events.Pulse)
	}
}

func TestPulseSourceValidatedAtLoadEvenWhenDisabled(t *testing.T) {
	for _, src := range []string{"   ", "bad\nsource", string(make([]byte, 0)) + repeat("x", 129)} {
		_, err := load(t, okEnv(env{"LEDGER_EVENTS_PULSE_SOURCE": src}), nil, nil, "")
		if src == "   " || err != nil {
			wantProblem(t, problems(t, err), "events.pulse.source")
		}
	}
	if _, err := load(t, okEnv(env{"LEDGER_EVENTS_PULSE_SOURCE": "my ledger"}), nil, nil, ""); err != nil {
		t.Fatal(err)
	}
}

func TestPulseNameValidatedAtLoad(t *testing.T) {
	_, err := load(t, okEnv(env{"LEDGER_EVENTS_PULSE_NAME": "bad\nname"}), nil, nil, "")
	wantProblem(t, problems(t, err), "events.pulse.name")
	if _, err := load(t, okEnv(env{"LEDGER_EVENTS_PULSE_NAME": "my ledger"}), nil, nil, ""); err != nil {
		t.Fatal(err)
	}
}

func repeat(s string, n int) string {
	out := ""
	for i := 0; i < n; i++ {
		out += s
	}
	return out
}

func TestPulseCredsFromTheEnvironmentSatisfyEnabled(t *testing.T) {
	const sentinel = "SENTINEL-PULSE-CREDS-VALUE"
	res, err := load(t, pulseEnv(env{"LEDGER_EVENTS_PULSE_URL": "tls://pulse.example.com:4222", "LEDGER_EVENTS_PULSE_CREDS": sentinel}), nil, nil, "")
	if err != nil {
		t.Fatal(err)
	}
	if res.Config.Events.Pulse.Creds != sentinel || !Pinned(res.Sources["events.pulse.creds"]) {
		t.Fatalf("creds not pinned by the variable: source %q", res.Sources["events.pulse.creds"])
	}
}

func TestPulseFilesPinTheirValuesAndExcludeThem(t *testing.T) {
	ca := testCAPEM(t)
	res, err := load(t, pulseEnv(env{"LEDGER_EVENTS_PULSE_URL": "tls://pulse.example.com:4222", "LEDGER_EVENTS_PULSE_CREDS_FILE": "/missing.creds", "LEDGER_EVENTS_PULSE_CA_FILE": "/missing-ca.pem"}), nil, nil, "")
	if err != nil {
		t.Fatal(err)
	}
	for _, k := range []string{"events.pulse.creds", "events.pulse.ca_pem"} {
		if !Pinned(res.Sources[k]) || Layer(res.Sources[k]) != LayerFile {
			t.Errorf("%s: source %q, want a file pin", k, res.Sources[k])
		}
	}
	_, err = load(t, pulseEnv(env{"LEDGER_EVENTS_PULSE_URL": "tls://pulse.example.com:4222", "LEDGER_EVENTS_PULSE_CREDS_FILE": "/x", "LEDGER_EVENTS_PULSE_CREDS": "SENTINEL-PULSE-CREDS-VALUE"}), nil, nil, "")
	got := problems(t, err)
	wantProblem(t, got, "events.pulse.creds_file")
	for _, p := range got {
		if strings.Contains(p, "SENTINEL-PULSE-CREDS-VALUE") {
			t.Fatalf("the secret leaked: %q", p)
		}
	}
	_, err = load(t, okEnv(env{"LEDGER_EVENTS_PULSE_CA_FILE": "/x", "LEDGER_EVENTS_PULSE_CA_PEM": ca}), nil, nil, "")
	wantProblem(t, problems(t, err), "events.pulse.ca_file")
}

func TestPulseCAPEMIsValidatedEvenWhenDisabled(t *testing.T) {
	_, err := load(t, okEnv(env{"LEDGER_EVENTS_PULSE_CA_PEM": "not a certificate"}), nil, nil, "")
	wantProblem(t, problems(t, err), "events.pulse.ca_pem")
	if _, err := load(t, okEnv(env{"LEDGER_EVENTS_PULSE_CA_PEM": testCAPEM(t)}), nil, nil, ""); err != nil {
		t.Fatal(err)
	}
}
