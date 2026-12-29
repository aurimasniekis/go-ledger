package main

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"encoding/pem"
	"log/slog"
	"math/big"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/config"
	"github.com/aurimasniekis/go-ledger/internal/domain/alerts"
	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/logging"
	"github.com/aurimasniekis/go-ledger/internal/outbox"
	"github.com/aurimasniekis/go-ledger/internal/pulsebus"
	"github.com/aurimasniekis/go-ledger/internal/store"
)

const (
	pulseCreds1 = "SENTINEL-pulse-creds-first-0123456789"
	pulseCreds2 = "SENTINEL-pulse-creds-second-9876543210"
)

// fakePulse stands in for the Pulse server: it records the settings of every
// connection that was dialled and every event published on it.
type fakePulse struct {
	mu     sync.Mutex
	dials  []pulsebus.Config
	closed int
	events []outbox.Message
}

func (p *fakePulse) dialFor(cfg pulsebus.Config) outbox.Dialer {
	return func(context.Context) (outbox.Bus, error) {
		p.mu.Lock()
		defer p.mu.Unlock()
		p.dials = append(p.dials, cfg)
		return &fakePulseBus{p: p}, nil
	}
}

func (p *fakePulse) snapshot() (dials []pulsebus.Config, closed int, events int) {
	p.mu.Lock()
	defer p.mu.Unlock()
	return append([]pulsebus.Config(nil), p.dials...), p.closed, len(p.events)
}

type fakePulseBus struct{ p *fakePulse }

func (b *fakePulseBus) Publish(_ context.Context, m outbox.Message) (outbox.Ack, error) {
	b.p.mu.Lock()
	defer b.p.mu.Unlock()
	b.p.events = append(b.p.events, m)
	return outbox.Ack{}, nil
}

func (b *fakePulseBus) Close() {
	b.p.mu.Lock()
	defer b.p.mu.Unlock()
	b.p.closed++
}

func eventually(t *testing.T, what string, ok func() bool) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for !ok() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

// raiseAlert records one alert.raised event through the Pulse alert channel.
func raiseAlert(t *testing.T, f *apiFixture, ob *outbox.Outbox, id string) {
	t.Helper()
	err := pulseAlertChannel(f.db, ob, always).Notify(t.Context(), alerts.Alert{ID: id, Kind: alerts.KindUnmatchedOverdue, ObjectType: alerts.ObjectOccurrence, ObjectID: "01JD3Y4C8V9M2Q7W5R6T0XZBNB"})
	if err != nil {
		t.Fatal(err)
	}
}

// The pulse group is live (ADR-0066 point 16): writing the credentials, the
// CA or the switch through the settings API reconnects, starts or stops the
// publisher without a restart, nothing is recorded while publishing is off,
// and the credentials never come back anywhere.
func TestPulseGroupIsLive(t *testing.T) {
	f := newAPIFixture(t)
	ca := testCA(t)
	ob := alertOutbox(t, f.db, false)
	fake := &fakePulse{}
	var logs syncBuffer
	log, err := logging.New(&logs, "info", "json", f.redactor)
	if err != nil {
		t.Fatal(err)
	}
	pl := newPulseLive(f.db, ob, log, nil, fake.dialFor)
	pl.poll = 5 * time.Millisecond
	t.Cleanup(bindPulse(f.settings, pl))
	t.Cleanup(pl.Wait)
	if err := pl.Start(t.Context(), f.settings.Snapshot()); err != nil {
		t.Fatal(err)
	}
	var all strings.Builder
	call := func(method, body, version string) (int, map[string]any) {
		code, got, raw := f.settingsCall(method, "/api/v1/settings/pulse", body, version, f.admin())
		all.WriteString(raw)
		return code, got
	}

	// Off: nothing is recorded and nothing connects.
	raiseAlert(t, f, ob, "01JD3Y4C8V9M2Q7W5R6T0XZBN1")
	if n := len(outboxRows(t, f.db)); n != 0 {
		t.Fatalf("%d rows recorded while publishing is off", n)
	}

	// Enabling without credentials is refused, naming the key, and changes nothing.
	code, got := call("PATCH", `{"enabled":true,"url":"tls://pulse.example.com:4222"}`, "1")
	if code != 400 || got["code"] != "validation_failed" || !strings.Contains(jsonString(got), "events.pulse.creds") {
		t.Fatalf("enable without creds: %d %v", code, got)
	}
	if code, got = call("PATCH", `{"ca_pem":"not a certificate"}`, "1"); code != 400 || !strings.Contains(jsonString(got), "events.pulse.ca_pem") {
		t.Fatalf("bad CA: %d %v", code, got)
	}
	if pl.Publishing() {
		t.Fatal("a refused write switched publishing on")
	}

	// Enabling with credentials and a CA connects with both, from memory.
	body, _ := json.Marshal(map[string]any{"enabled": true, "url": "tls://pulse.example.com:4222", "creds": pulseCreds1, "ca_pem": ca})
	code, got = call("PATCH", string(body), "1")
	as, _ := got["apply_state"].(map[string]any)
	if code != 200 || as["state"] != "applied" || got["creds_set"] != true || got["creds_source"] != "api" || got["creds_state"] != "ok" || got["creds_set_at"] == nil || got["ca_pem"] != ca {
		t.Fatalf("enable: %d %v", code, got)
	}
	if _, ok := got["creds"]; ok {
		t.Fatal("the credentials are a member of the representation")
	}
	raiseAlert(t, f, ob, "01JD3Y4C8V9M2Q7W5R6T0XZBN2")
	eventually(t, "the first event on the first connection", func() bool { _, _, n := fake.snapshot(); return n == 1 })
	dials, _, _ := fake.snapshot()
	if len(dials) != 1 || dials[0].Creds != pulseCreds1 || dials[0].CAPEM != ca || dials[0].URL != "tls://pulse.example.com:4222" || dials[0].CredsFile != "" {
		t.Fatalf("first connection: %d dials, %+v", len(dials), dials)
	}

	// A new connection name reconnects too (the old connection closes).
	if code, _ = call("PATCH", `{"name":"ledger-two"}`, "2"); code != 200 {
		t.Fatalf("rename: %d", code)
	}
	// New credentials replace the connection at once.
	body, _ = json.Marshal(map[string]any{"creds": pulseCreds2})
	if code, got = call("PATCH", string(body), "3"); code != 200 || got["version"] != float64(4) {
		t.Fatalf("replace creds: %d %v", code, got)
	}
	raiseAlert(t, f, ob, "01JD3Y4C8V9M2Q7W5R6T0XZBN3")
	eventually(t, "the event on the new credentials", func() bool { _, _, n := fake.snapshot(); return n == 2 })
	dials, closed, _ := fake.snapshot()
	if last := dials[len(dials)-1]; last.Creds != pulseCreds2 || closed != len(dials)-1 {
		t.Fatalf("after replacing the credentials: %d dials (%d closed), last %+v", len(dials), closed, last)
	}

	// Off again: the connection closes, nothing is recorded, and turning it on
	// later does not replay what happened while it was off.
	if code, _ = call("PATCH", `{"enabled":false}`, "4"); code != 200 {
		t.Fatalf("disable: %d", code)
	}
	if pl.Publishing() {
		t.Error("still publishing after the switch went off")
	}
	_, closed, _ = fake.snapshot()
	if dials, _, _ = fake.snapshot(); closed != len(dials) {
		t.Errorf("%d connections dialled, %d closed", len(dials), closed)
	}
	rows := len(outboxRows(t, f.db))
	raiseAlert(t, f, ob, "01JD3Y4C8V9M2Q7W5R6T0XZBN4")
	if n := len(outboxRows(t, f.db)); n != rows {
		t.Fatalf("recorded while off: %d -> %d rows", rows, n)
	}
	if code, _ = call("PATCH", `{"enabled":true}`, "5"); code != 200 {
		t.Fatalf("enable again: %d", code)
	}
	time.Sleep(50 * time.Millisecond)
	if _, _, n := fake.snapshot(); n != 2 {
		t.Errorf("%d events published, want the 2 from before (nothing replayed)", n)
	}

	// Clearing the stored credentials while publishing needs them is refused;
	// switching off and clearing works and the companions say it is unset.
	if code, got = call("PATCH", `{"creds":null}`, "6"); code != 400 || !strings.Contains(jsonString(got), "events.pulse.creds") {
		t.Errorf("clear needed creds: %d %v", code, got)
	}
	if code, got = call("PATCH", `{"enabled":false,"creds":null}`, "6"); code != 200 || got["creds_set"] != false || got["creds_source"] != nil || got["creds_state"] != nil {
		t.Errorf("disable and clear: %d %v", code, got)
	}

	// Audit: the group's fields and the secret's name, never a value.
	var actions []string
	for _, l := range auditLines(t, f.log.String()) {
		if l["target_id"] == "pulse" {
			actions = append(actions, l["action"].(string))
		}
	}
	if !strings.Contains(strings.Join(actions, " "), "integration_secret.set") || !strings.Contains(strings.Join(actions, " "), "integration_secret.cleared") {
		t.Errorf("audit actions: %v", actions)
	}
	recs, err := store.NewAuditLog(f.db).List(context.Background(), audit.Filter{Limit: 500})
	if err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(recs)
	all.Write(b)
	all.WriteString(f.log.String())
	all.WriteString(logs.String())
	all.WriteString(dumpDatabase(t, f.db))
	for _, s := range []string{pulseCreds1, pulseCreds2} {
		if i := strings.Index(all.String(), s); i >= 0 {
			t.Fatalf("a credential leaked: ...%s...", all.String()[max(0, i-80):min(all.Len(), i+80)])
		}
	}
	if f.redactor.Text("x "+pulseCreds2+" y") == "x "+pulseCreds2+" y" {
		t.Error("the stored credentials are not registered with the redactor")
	}
}

// A credential configured through the environment or events.pulse.creds_file
// pins the secret: a write is 409 setting_pinned and never echoes a value.
func TestPulseCredsPinnedByConfiguration(t *testing.T) {
	for _, c := range []struct {
		name, layer string
		env         map[string]string
	}{
		{"environment", "environment", map[string]string{"LEDGER_EVENTS_PULSE_CREDS": pulseCreds1}},
		{"creds file", "file", map[string]string{"LEDGER_EVENTS_PULSE_CREDS_FILE": "/run/secrets/pulse.creds"}},
	} {
		f := newAPIFixtureEnv(t, calendarUTC(), c.env)
		_, pulse, raw := f.settingsCall("GET", "/api/v1/settings/pulse", "", "", f.admin())
		if pulse["creds_set"] != true || pulse["creds_source"] != c.layer || pulse["creds_state"] != "ok" || !strings.Contains(jsonString(pulse["pinned"]), "creds") || strings.Contains(raw, pulseCreds1) {
			t.Errorf("%s: GET pulse: %s", c.name, raw)
		}
		for _, body := range []string{`{"creds":"` + pulseCreds2 + `"}`, `{"creds":null}`} {
			code, got, raw := f.settingsCall("PATCH", "/api/v1/settings/pulse", body, "1", f.admin())
			if code != 409 || got["code"] != "setting_pinned" || got["field"] != "events.pulse.creds" || strings.Contains(raw, pulseCreds1) || strings.Contains(raw, pulseCreds2) {
				t.Errorf("%s: PATCH %s: %d %s", c.name, body, code, raw)
			}
		}
	}
	// A CA file pins ca_pem the same way.
	f := newAPIFixtureEnv(t, calendarUTC(), map[string]string{"LEDGER_EVENTS_PULSE_CA_FILE": "/run/secrets/ca.pem"})
	code, got, raw := f.settingsCall("PATCH", "/api/v1/settings/pulse", `{"ca_pem":"x"}`, "1", f.admin())
	if code != 409 || got["code"] != "setting_pinned" || got["field"] != "events.pulse.ca_pem" {
		t.Errorf("CA file: %d %s", code, raw)
	}
}

// An unreadable stored credential (the key-encryption key changed) leaves
// publishing paused and the group failed with secret_unreadable; it does not
// stop startup, and writing the credentials again repairs it live.
func TestPulseUnreadableCredsPausePublishing(t *testing.T) {
	f := newAPIFixture(t)
	al := store.NewAuditLog(f.db)
	first, _ := newSettingsRig(t, f.db, al, map[string]string{"LEDGER_KEK_VALUE": "first-" + settingsSecret})
	patch := map[string]json.RawMessage{
		"enabled": json.RawMessage("true"), "url": json.RawMessage(`"tls://pulse.example.com:4222"`), "creds": json.RawMessage(`"` + pulseCreds1 + `"`)}
	if _, err := first.Update(t.Context(), audit.System, "pulse", 1, patch); err != nil {
		t.Fatal(err)
	}
	second, _ := newSettingsRig(t, f.db, al, map[string]string{"LEDGER_KEK_VALUE": "second-" + settingsSecret})
	ob := alertOutbox(t, f.db, false)
	fake := &fakePulse{}
	pl := newPulseLive(f.db, ob, slog.New(slog.DiscardHandler), nil, fake.dialFor)
	pl.poll = 5 * time.Millisecond
	t.Cleanup(bindPulse(second, pl))
	t.Cleanup(pl.Wait)
	err := pl.Start(t.Context(), second.Snapshot())
	if err == nil || strings.Contains(err.Error(), pulseCreds1) {
		t.Fatalf("Start with unreadable credentials: %v", err)
	}
	if st := second.ApplyState("pulse"); st.State != "failed" || st.Code != "secret_unreadable" {
		t.Errorf("apply state %+v", st)
	}
	raiseAlert(t, f, ob, "01JD3Y4C8V9M2Q7W5R6T0XZBN5")
	time.Sleep(50 * time.Millisecond)
	if d, _, _ := fake.snapshot(); len(d) != 0 {
		t.Fatalf("connected with unreadable credentials: %+v", d)
	}
	if _, err := second.Update(t.Context(), audit.System, "pulse", 2, map[string]json.RawMessage{"creds": json.RawMessage(`"` + pulseCreds2 + `"`)}); err != nil {
		t.Fatal(err)
	}
	raiseAlert(t, f, ob, "01JD3Y4C8V9M2Q7W5R6T0XZBN6")
	eventually(t, "a connection after the repair", func() bool { d, _, _ := fake.snapshot(); return len(d) == 1 && d[0].Creds == pulseCreds2 })
}

// The pulse group's writes need the root token (every member is sensitive,
// ADR-0066 point 19), and a token with only integrations:write is refused
// without the credentials echoed.
func TestPulseWritesNeedTheRootToken(t *testing.T) {
	e := newSignInEnvWith(t, nil, func(e *signInEnv, _ config.Auth) {
		e.parts.settings, _ = newSettingsRig(t, e.db, e.al, nil)
	})
	alice, _ := e.signIn("alice")
	rootTok := e.createToken(alice, `{"name":"terraform","root":true}`)
	narrow := e.createToken(alice, `{"name":"ci","grants":["integrations:write","integrations:read"]}`)
	body := `{"creds":"` + pulseCreds1 + `"}`
	w := e.req("PATCH", "/api/v1/settings/pulse", body, nil, merge(bearer(narrow.Secret), ifMatch("1")))
	if w.Code != 403 || errCodeOf(w.Body.Bytes()) != "root_token_required" || strings.Contains(w.Body.String(), pulseCreds1) {
		t.Errorf("ordinary token: %d %s", w.Code, w.Body.String())
	}
	w = e.req("PATCH", "/api/v1/settings/pulse", body, nil, merge(bearer(rootTok.Secret), map[string]string{"X-Ledger-MCP-Tool": "update_settings"}, ifMatch("1")))
	if w.Code != 403 || strings.Contains(w.Body.String(), pulseCreds1) {
		t.Errorf("root token through MCP: %d %s", w.Code, w.Body.String())
	}
	w = e.req("PATCH", "/api/v1/settings/pulse", body, nil, merge(bearer(rootTok.Secret), ifMatch("1")))
	if w.Code != 200 || strings.Contains(w.Body.String(), pulseCreds1) || !strings.Contains(w.Body.String(), `"creds_set":true`) {
		t.Errorf("root token: %d %s", w.Code, w.Body.String())
	}
}

// testCA returns a throwaway self-signed CA certificate as PEM.
func testCA(t *testing.T) string {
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
