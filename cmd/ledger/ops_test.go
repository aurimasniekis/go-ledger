package main

import (
	"context"
	"io"
	"net"
	"net/http"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/reporting"
	"github.com/aurimasniekis/go-ledger/internal/store"
)

// startOps runs "ledger serve" with args and returns the main and management
// addresses (management is nil when there is no such listener).
func startOps(t *testing.T, args ...string) (main, mgmt net.Addr, errOut *syncBuffer) {
	t.Helper()
	opts := testOpts(map[string]string{"LEDGER_KEK_VALUE": cmdSentinel,
		"LEDGER_DATABASE_PATH": filepath.Join(t.TempDir(), "ledger.db")}, nil)
	errOut = &syncBuffer{}
	mainc, mgmtc := make(chan net.Addr, 1), make(chan net.Addr, 1)
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan int, 1)
	go func() {
		done <- runServe(ctx, args, errOut, serveEnv{Options: opts, Reporting: reporting.Options{HostZoneName: hostIs("UTC")},
			Listening:           func(a net.Addr) { mainc <- a },
			ManagementListening: func(a net.Addr) { mgmtc <- a }})
	}()
	t.Cleanup(func() {
		cancel()
		select {
		case <-done:
		case <-time.After(5 * time.Second):
			t.Error("server did not stop")
		}
	})
	select {
	case main = <-mainc:
	case code := <-done:
		t.Fatalf("exited %d: %s", code, errOut.String())
	case <-time.After(5 * time.Second):
		t.Fatal("server did not start")
	}
	// The management listener opens after the API is built, which includes
	// one Argon2id hash with the production parameters (the dummy hash, slow
	// under -race): wait for it unless the arguments turn it off.
	wait := 5 * time.Second
	for _, a := range args {
		if a == "--http.management_listen=" {
			wait = 200 * time.Millisecond
		}
	}
	select {
	case mgmt = <-mgmtc:
	case <-time.After(wait):
	}
	return main, mgmt, errOut
}

func fetch(t *testing.T, addr net.Addr, path string) (int, string) {
	t.Helper()
	resp, err := http.Get("http://" + addr.String() + path)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()
	b, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, string(b)
}

func TestManagementListenerServesOpsEndpoints(t *testing.T) {
	main, mgmt, _ := startOps(t, "--http.listen=127.0.0.1:0", "--http.management_listen=127.0.0.1:0")
	if mgmt == nil {
		t.Fatal("no management listener")
	}
	fetch(t, main, "/api/some/user/path-12345") // a 404 on the main listener
	if code, body := fetch(t, mgmt, "/metrics"); code != 200 ||
		!strings.Contains(body, "ledger_build_info{") ||
		!strings.Contains(body, `ledger_http_requests_total{route="unmatched",method="GET",status="404"} 1`) ||
		strings.Contains(body, "path-12345") {
		t.Errorf("metrics: %d\n%s", code, body)
	}
	if code, _ := fetch(t, mgmt, "/healthz"); code != 200 {
		t.Errorf("healthz %d", code)
	}
	if code, body := fetch(t, mgmt, "/readyz"); code != 200 || !strings.Contains(body, `"database":"ok"`) {
		t.Errorf("readyz %d %s", code, body)
	}
	// The main listener answers 404, not the UI shell, so a misdirected probe
	// or scraper fails loudly (ADR-0080). HEAD too.
	for _, p := range []string{"/metrics", "/healthz", "/readyz"} {
		if code, body := fetch(t, main, p); code != http.StatusNotFound || strings.Contains(body, "ledger_build_info") || strings.Contains(body, "<html") {
			t.Errorf("main listener %s: %d %s", p, code, body)
		}
		resp, err := http.Head("http://" + main.String() + p)
		if err != nil {
			t.Fatal(err)
		}
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusNotFound {
			t.Errorf("main listener HEAD %s: %d", p, resp.StatusCode)
		}
	}
}

func TestEmptyManagementListenUsesMainListener(t *testing.T) {
	main, mgmt, errOut := startOps(t, "--http.listen=127.0.0.1:0", "--http.management_listen=")
	if mgmt != nil {
		t.Fatal("unexpected management listener")
	}
	for _, p := range []string{"/metrics", "/healthz", "/readyz"} {
		if code, _ := fetch(t, main, p); code != 200 {
			t.Errorf("%s: %d", p, code)
		}
	}
	if !strings.Contains(errOut.String(), "main listener, unauthenticated") {
		t.Errorf("no exposure warning in log:\n%s", errOut.String())
	}
}

func TestNonLoopbackManagementListenerWarns(t *testing.T) {
	_, mgmt, errOut := startOps(t, "--http.listen=127.0.0.1:0", "--http.management_listen=0.0.0.0:0")
	if mgmt == nil {
		t.Fatal("no management listener")
	}
	if !strings.Contains(errOut.String(), "keep it off public interfaces") {
		t.Errorf("no warning in log:\n%s", errOut.String())
	}
}

func TestReadyzNamesDatabaseAndFailsWhenUnreachable(t *testing.T) {
	opts := testOpts(map[string]string{"LEDGER_KEK_VALUE": cmdSentinel,
		"LEDGER_DATABASE_PATH": filepath.Join(t.TempDir(), "ledger.db")}, nil)
	errOut := &syncBuffer{}
	addrc := make(chan net.Addr, 1)
	var db *store.DB
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan int, 1)
	go func() {
		done <- runServe(ctx, []string{"--http.listen=127.0.0.1:0", "--http.management_listen="}, errOut, serveEnv{
			Options: opts, Reporting: reporting.Options{HostZoneName: hostIs("UTC")},
			Listening: func(a net.Addr) { addrc <- a },
			AfterOpen: func(d *store.DB) { db = d },
		})
	}()
	t.Cleanup(func() { cancel(); <-done })
	var addr net.Addr
	select {
	case addr = <-addrc:
	case code := <-done:
		t.Fatalf("exited %d: %s", code, errOut.String())
	case <-time.After(5 * time.Second):
		t.Fatal("server did not start")
	}
	if code, body := fetch(t, addr, "/readyz"); code != 200 || !strings.Contains(body, `"database":"ok"`) {
		t.Fatalf("readyz %d %s", code, body)
	}
	_ = db.Close() // the database becomes unreachable
	code, body := fetch(t, addr, "/readyz")
	if code != 503 || !strings.Contains(body, `"database":"failed"`) {
		t.Errorf("readyz with a closed database: %d %s", code, body)
	}
	if code, _ := fetch(t, addr, "/healthz"); code != 200 {
		t.Errorf("healthz must not depend on the database: %d", code)
	}
}
