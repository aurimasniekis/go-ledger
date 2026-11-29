package main

import (
	"context"
	"log/slog"
	"sync"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/outbox"
	"github.com/aurimasniekis/go-ledger/internal/pulsebus"
	"github.com/aurimasniekis/go-ledger/internal/settings"
	"github.com/aurimasniekis/go-ledger/internal/store"
)

// pulseCredsKey is the secret of the pulse group.
const pulseCredsKey = "events.pulse.creds"

// pulseLive makes the pulse group live (ADR-0066 point 16): a write through
// the settings API switches the outbox recording, and the publisher, which
// holds the connection to Pulse, is stopped and started again (a reconnect)
// whenever a setting that its connection depends on changes. The credentials
// and the extra CA reach the client from memory; nothing here logs or returns
// them. While publishing is off nothing is recorded and no connection exists.
type pulseLive struct {
	db    *store.DB
	ob    *outbox.Outbox
	log   *slog.Logger
	meter outbox.Meter
	// dial builds the dialer for a connection's settings (a test replaces it).
	dial func(pulsebus.Config) outbox.Dialer
	// poll is the publisher's polling interval; zero means its default.
	poll time.Duration

	mu      sync.Mutex
	ctx     context.Context // nil until Start: nothing is published before then
	running *pulseRun
	enabled bool
}

type pulseRun struct {
	cfg    pulsebus.Config
	cancel context.CancelFunc
	done   chan struct{}
}

func newPulseLive(db *store.DB, ob *outbox.Outbox, log *slog.Logger, meter outbox.Meter, dial func(pulsebus.Config) outbox.Dialer) *pulseLive {
	if dial == nil {
		dial = pulsebus.Dialer
	}
	return &pulseLive{db: db, ob: ob, log: log, meter: meter, dial: dial}
}

// Publishing reports whether events.pulse.enabled is on now (the outbox
// retention job asks it at every pass).
func (p *pulseLive) Publishing() bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.enabled
}

// Start begins publishing from snap when it is enabled, under ctx. Stopping
// ctx ends the publisher; Wait then returns once it has.
func (p *pulseLive) Start(ctx context.Context, snap *settings.Snapshot) error {
	p.mu.Lock()
	p.ctx = ctx
	p.mu.Unlock()
	return p.Apply(ctx, snap)
}

// pulseUnreadable is the apply error of a stored credential that does not
// open: the group reports secret_unreadable (ADR-0066 points 12 and 17).
type pulseUnreadable struct{ error }

func (pulseUnreadable) ApplyCode() string { return settings.CodeSecretUnreadable }

// Apply is the subscriber of the pulse group. It stops the old publisher
// under p.mu, inside the settings write that triggered it, so a settings write
// can stall for about 2 s (the NATS connect timeout) while the old connection
// closes. That is bounded and intentional: the new publisher must not start
// until the old one has stopped.
func (p *pulseLive) Apply(_ context.Context, snap *settings.Snapshot) error {
	c := snap.Config().Events.Pulse
	creds, credsErr := snap.Secret(pulseCredsKey)

	p.mu.Lock()
	defer p.mu.Unlock()
	p.enabled = c.Enabled
	// The switch and the source apply to the next event that is recorded.
	// Recording follows the switch even when the connection cannot be built:
	// the events wait for it (and expire with the retry window) rather than
	// being lost to a fixable setting.
	if err := p.ob.Configure(c.Enabled, c.Source); err != nil {
		p.stop()
		return err
	}
	if credsErr != nil {
		p.stop()
		p.log.Warn("Pulse publishing is paused: the stored Pulse credentials cannot be opened; write them again or run ledger settings reseal on the host")
		return pulseUnreadable{credsErr}
	}
	want := pulsebus.Config{URL: c.URL, Creds: creds, CredsFile: c.CredsFile, CAPEM: c.CAPEM, CAFile: c.CAFile, Name: c.Name, Source: c.Source}
	if p.running != nil && p.running.cfg == want && c.Enabled {
		return nil // nothing the connection depends on changed
	}
	p.stop()
	if !c.Enabled || p.ctx == nil {
		return nil
	}
	pub, err := outbox.NewPublisher(outbox.PublisherConfig{DB: p.db, Dial: p.dial(want), Log: p.log, Meter: p.meter, Poll: p.poll})
	if err != nil {
		p.log.Error("cannot start the event publisher", "error", err.Error())
		return err
	}
	rctx, cancel := context.WithCancel(p.ctx)
	run := &pulseRun{cfg: want, cancel: cancel, done: make(chan struct{})}
	p.running = run
	go func() { defer close(run.done); pub.Run(rctx) }()
	p.log.Info("event publishing to Pulse is enabled; events leave this machine", "source", c.Source)
	return nil
}

// stop ends the running publisher, which closes its connection, and waits for
// it. The caller holds mu.
func (p *pulseLive) stop() {
	if p.running == nil {
		return
	}
	p.running.cancel()
	<-p.running.done
	p.running = nil
}

// Wait returns when the publisher has ended; it is called after the context
// given to Start was cancelled.
func (p *pulseLive) Wait() {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.stop()
}

// bindPulse subscribes the publisher to the pulse group. The returned
// function removes the subscription.
func bindPulse(svc *settings.Service, p *pulseLive) (cancel func()) {
	return svc.Subscribe(p.Apply, "pulse")
}
