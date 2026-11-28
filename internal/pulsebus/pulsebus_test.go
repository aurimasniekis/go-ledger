package pulsebus

import (
	"context"
	"errors"
	"os"
	"strings"
	"testing"

	"github.com/aurimasniekis/go-pulse/pkg/pulse/envelope"
	"github.com/nats-io/nats.go"

	"github.com/aurimasniekis/go-ledger/internal/outbox"
)

func TestDialerWithMissingCredsFailsWithoutLeakingPath(t *testing.T) {
	cfg := Config{URL: "tls://127.0.0.1:1", CredsFile: "/secret/place/pulse.creds", CAFile: "/secret/place/ca.pem", Source: "ledger"}
	_, err := Dialer(cfg)(context.Background())
	if err == nil {
		t.Fatal("expected an error")
	}
	if strings.Contains(err.Error(), "/secret/place") {
		t.Fatalf("path leaked: %v", err)
	}
}

func TestDialerHonoursCancelledContext(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := Dialer(Config{})(ctx); !errors.Is(err, context.Canceled) {
		t.Fatalf("err = %v", err)
	}
}

func TestClassify(t *testing.T) {
	if err := classify(envelope.ErrSubject); !errors.Is(err, outbox.ErrPermanent) {
		t.Fatalf("subject error: %v", err)
	}
	if err := classify(context.DeadlineExceeded); !errors.Is(err, outbox.ErrTimeout) {
		t.Fatalf("deadline: %v", err)
	}
	other := errors.New("other")
	if !errors.Is(classify(other), other) || errors.Is(classify(other), outbox.ErrTimeout) {
		t.Fatal("other errors pass through")
	}
}

func TestClassifyConnectionAndPayload(t *testing.T) {
	for _, e := range []error{nats.ErrConnectionClosed} {
		if err := classify(e); !errors.Is(err, outbox.ErrDisconnected) || !errors.Is(err, e) {
			t.Fatalf("%v: %v", e, err)
		}
	}
	for _, e := range []error{nats.ErrConnectionReconnecting, nats.ErrReconnectBufExceeded, nats.ErrDisconnected} {
		if err := classify(e); errors.Is(err, outbox.ErrDisconnected) {
			t.Fatalf("%v is recoverable, not a lost connection", e)
		}
	}
	if err := classify(nats.ErrMaxPayload); !errors.Is(err, outbox.ErrPermanent) {
		t.Fatalf("max payload: %v", err)
	}
}

func TestScrubKeepsIdentityAndHidesPaths(t *testing.T) {
	cfg := Config{CredsFile: "/a/b.creds", CAFile: "/a/ca.pem"}
	base := errors.New("open /a/b.creds: no such file; read /a/ca.pem")
	err := scrub(base, cfg)
	if strings.Contains(err.Error(), "/a/") || !errors.Is(err, base) {
		t.Fatalf("%v", err)
	}
	if scrub(base, Config{}).Error() != base.Error() {
		t.Fatal("unchanged errors are returned as is")
	}
}

func TestDialerTakesCredsAndCAFromMemoryWithoutLeakingThem(t *testing.T) {
	const creds, ca = "SENTINEL-creds-content-0123", "SENTINEL-ca-content-4567"
	cfg := Config{URL: "tls://127.0.0.1:1", Creds: creds, CAPEM: ca, Source: "ledger"}
	_, err := Dialer(cfg)(context.Background())
	if err == nil {
		t.Fatal("expected an error: the creds are not valid")
	}
	if strings.Contains(err.Error(), creds) || strings.Contains(err.Error(), ca) {
		t.Fatalf("a value leaked: %v", err)
	}
	// In memory means no file is read, so no file error either.
	if strings.Contains(err.Error(), "read creds") {
		t.Fatalf("read a file although the creds were given: %v", err)
	}
}

func TestMaterialPrefersTheValueAndReadsTheFileOtherwise(t *testing.T) {
	if b, err := material("v", "/does/not/exist", "creds"); err != nil || string(b) != "v" {
		t.Fatalf("%q %v", b, err)
	}
	if b, err := material("", "", "ca"); err != nil || b != nil {
		t.Fatalf("nothing set: %q %v", b, err)
	}
	if _, err := material("", "/does/not/exist", "creds"); err == nil {
		t.Fatal("a missing file is a dial error")
	}
	f := t.TempDir() + "/pulse.creds"
	if err := os.WriteFile(f, []byte("from-file"), 0o600); err != nil {
		t.Fatal(err)
	}
	if b, err := material("", f, "creds"); err != nil || string(b) != "from-file" {
		t.Fatalf("%q %v", b, err)
	}
}

func TestScrubHidesValues(t *testing.T) {
	cfg := Config{Creds: "CREDS-VALUE", CAPEM: "CA-VALUE"}
	err := scrub(errors.New("bad CREDS-VALUE and CA-VALUE"), cfg)
	if strings.Contains(err.Error(), "VALUE") {
		t.Fatalf("%v", err)
	}
}
