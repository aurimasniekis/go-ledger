package assistant

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// TestRealProgramOffline starts the real Claude Code without a network and
// with a credential that is none, and checks that it starts and offers
// Ledger's own tools only. It runs only when LEDGER_TEST_CLAUDE names the
// program; run it where nothing can be reached (docker run --network none), in
// the base image of Dockerfile, with this test built by:
//
//	CGO_ENABLED=0 go test -c -o assistant.test ./internal/assistant
func TestRealProgramOffline(t *testing.T) {
	program := os.Getenv("LEDGER_TEST_CLAUDE")
	if program == "" {
		t.Skip("LEDGER_TEST_CLAUDE is not set")
	}
	peak := make(chan string)
	stop := make(chan struct{})
	go func() { peak <- peakMemory(stop) }()
	t.Setenv("HTTPS_PROXY", "http://127.0.0.1:9") // never reaches a host, even with a network
	out, err := Run(t.Context(), Options{
		Program: program, Credential: Credential{Kind: CredentialAPIKey, Secret: "not-a-credential"},
		Model: "claude-sonnet-5-6", MaxTurns: 2, Timeout: 20 * time.Second, MaxCostMicroUSD: 1000,
	}, testBatch(), &memDesk{})
	close(stop)
	t.Logf("peak memory of the program: %s", <-peak)
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("%+v", out)
	if out.Version != ProgramVersion {
		t.Errorf("version %q: the start message was refused or never came", out.Version)
	}
	if out.Code == CodeUnexpectedTools || len(out.Answered) != 0 {
		t.Errorf("outcome %+v", out)
	}
}

// peakMemory reads the peak resident memory of processes named claude from
// /proc until stop is closed; "" where there is no /proc.
func peakMemory(stop <-chan struct{}) string {
	var last string
	for {
		files, _ := filepath.Glob("/proc/[0-9]*/status")
		for _, f := range files {
			raw, _ := os.ReadFile(f)
			if !strings.HasPrefix(string(raw), "Name:\tclaude\n") {
				continue
			}
			for line := range strings.Lines(string(raw)) {
				if v, ok := strings.CutPrefix(line, "VmHWM:"); ok {
					last = strings.TrimSpace(v)
				}
			}
		}
		select {
		case <-stop:
			return last
		case <-time.After(500 * time.Millisecond):
		}
	}
}
