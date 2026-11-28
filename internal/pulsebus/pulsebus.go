// Package pulsebus adapts the Pulse SDK to [outbox.Bus]. It is the only place
// that imports the SDK, so provider details stay out of the publisher.
package pulsebus

import (
	"context"
	"errors"
	"fmt"
	"os"
	"strings"

	"github.com/aurimasniekis/go-pulse/pkg/pulse"
	"github.com/aurimasniekis/go-pulse/pkg/pulse/envelope"
	"github.com/nats-io/nats.go"

	"github.com/aurimasniekis/go-ledger/internal/outbox"
)

// Config is what Dial needs. The credentials and the extra CA reach the SDK
// from memory: Creds and CAPEM when set (they come from the settings, ADR-0066
// point 13), else the content of CredsFile and CAFile, read at each dial so a
// rotated file is picked up and a missing one is a retried dial error. Neither
// the content nor a path ever appears in an error or log line.
type Config struct {
	URL       string
	Creds     string // .creds content; secret
	CredsFile string // used when Creds is empty
	CAPEM     string // optional extra CA, appended to the system pool
	CAFile    string // used when CAPEM is empty
	Name      string // connection name shown on the server
	Source    string // default event source
}

// Dialer returns an [outbox.Dialer] for cfg. Nothing connects until it is called.
// The SDK dials without a context, so the call can outlast ctx by the SDK's own
// short connect timeout; the publisher dials from its own goroutine.
func Dialer(cfg Config) outbox.Dialer {
	return func(ctx context.Context) (outbox.Bus, error) {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		creds, err := material(cfg.Creds, cfg.CredsFile, "creds")
		if err != nil {
			return nil, scrub(err, cfg)
		}
		ca, err := material(cfg.CAPEM, cfg.CAFile, "ca")
		if err != nil {
			return nil, scrub(err, cfg)
		}
		opts := []pulse.Option{pulse.WithCreds(creds), pulse.WithSource(cfg.Source),
			// The only NATS option passed, and not configurable: with no reconnect
			// buffer a publish while disconnected fails at once instead of being
			// queued and sent after its row was marked failed (ADR-0016 §6).
			pulse.WithNATSOptions(nats.ReconnectBufSize(-1))}
		if len(ca) > 0 {
			opts = append(opts, pulse.WithCA(ca))
		}
		if cfg.Name != "" {
			opts = append(opts, pulse.WithName(cfg.Name))
		}
		// No other NATS options: TLS verification is never weakened.
		c, err := pulse.Connect(cfg.URL, opts...)
		if err != nil {
			return nil, scrub(err, cfg)
		}
		return &bus{c: c, cfg: cfg}, nil
	}
}

// material returns the value, else the content of the file. Nothing set is not
// an error here: the SDK reports missing creds, and an absent CA is fine.
func material(value, file, what string) ([]byte, error) {
	if value != "" {
		return []byte(value), nil
	}
	if file == "" {
		return nil, nil
	}
	b, err := os.ReadFile(file) //nolint:gosec // operator-configured path
	if err != nil {
		return nil, fmt.Errorf("pulse: read %s: %w", what, err)
	}
	return b, nil
}

type bus struct {
	c   *pulse.Client
	cfg Config
}

func (b *bus) Close() { b.c.Close() }

// Connected reports the real connection state (false while reconnecting).
func (b *bus) Connected() bool { return b.c.Conn().IsConnected() }

func (b *bus) Publish(ctx context.Context, m outbox.Message) (outbox.Ack, error) {
	ack, err := b.c.Publish(ctx, m.Subject, m.Type, m.Payload,
		pulse.WithID(m.ID), pulse.WithTime(m.Time), pulse.WithEventSource(m.Source))
	if err != nil {
		err = classify(err)
		if !errors.Is(err, outbox.ErrPermanent) && !errors.Is(err, outbox.ErrDisconnected) && b.c.Conn().IsClosed() {
			err = fmt.Errorf("%w: %w", outbox.ErrDisconnected, err)
		}
		return outbox.Ack{}, scrub(err, b.cfg)
	}
	return outbox.Ack{Duplicate: ack.Duplicate}, nil
}

func classify(err error) error {
	switch {
	case errors.Is(err, nats.ErrConnectionClosed):
		// Closed for good (for example repeated auth errors after the creds
		// expired). A connection that is merely reconnecting is not this: the
		// library recovers by itself and the attempt is retried as usual.
		return fmt.Errorf("%w: %w", outbox.ErrDisconnected, err)
	case errors.Is(err, envelope.ErrSubject), errors.Is(err, nats.ErrMaxPayload):
		return fmt.Errorf("%w: %w", outbox.ErrPermanent, err)
	case errors.Is(err, context.DeadlineExceeded), errors.Is(err, nats.ErrTimeout):
		return fmt.Errorf("%w: %w", outbox.ErrTimeout, err)
	}
	return err
}

// scrub replaces the creds and CA paths in an error text, keeping the error's
// identity for errors.Is.
func scrub(err error, cfg Config) error {
	s := err.Error()
	out := s
	// Longer texts first, so a value that contains another one is hidden whole.
	for _, r := range [][2]string{{cfg.Creds, "[creds]"}, {cfg.CAPEM, "[ca_pem]"}, {cfg.CredsFile, "[creds_file]"}, {cfg.CAFile, "[ca_file]"}} {
		if r[0] != "" {
			out = strings.ReplaceAll(out, r[0], r[1])
		}
	}
	if out == s {
		return err
	}
	return &scrubbed{msg: out, err: err}
}

type scrubbed struct {
	msg string
	err error
}

func (e *scrubbed) Error() string { return e.msg }
func (e *scrubbed) Unwrap() error { return e.err }
