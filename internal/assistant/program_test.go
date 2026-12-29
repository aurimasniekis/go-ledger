package assistant

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/aurimasniekis/go-x/claude/dist"
	"github.com/aurimasniekis/go-x/claude/dist/disttest"
	"github.com/aurimasniekis/go-x/claude/headless"
)

const testVersion = "2.1.7"

func hexSum(b []byte) string {
	s := sha256.Sum256(b)
	return hex.EncodeToString(s[:])
}

func testProgram(t *testing.T, srv *disttest.Server, sum string) (*Program, *time.Time) {
	t.Helper()
	dir := filepath.Join(t.TempDir(), "claude")
	now := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	p := NewProgram(ProgramOptions{
		Dir: dir, Now: func() time.Time { return now },
		Dist:    []dist.Option{dist.WithBaseURL(srv.BaseURL()), dist.WithPlatform(disttest.Platform), dist.WithHTTPClient(srv.Client())},
		version: testVersion, sums: map[string]string{disttest.Platform: sum},
	})
	t.Cleanup(func() { p.Close(); disttest.MakeWritable(dir) })
	return p, &now
}

func TestProgramIsFetchedOnceAndOnlyWhenAsked(t *testing.T) {
	srv := disttest.New(t)
	body := disttest.StubBinary(testVersion)
	srv.Add(testVersion, body)
	p, _ := testProgram(t, srv, hexSum(body))
	if _, err := os.Stat(p.o.Dir); !errors.Is(err, os.ErrNotExist) || p.Installed() != "" || srv.BinaryHits.Load() != 0 {
		t.Fatal("something happened before the first use")
	}
	for range 2 {
		path, release, err := p.Acquire(t.Context(), "")
		if err != nil {
			t.Fatal(err)
		}
		if got, _ := os.ReadFile(path); string(got) != string(body) {
			t.Fatal("another program")
		}
		release()
	}
	if n := srv.BinaryHits.Load(); n != 1 {
		t.Fatalf("downloads = %d", n)
	}
	if p.Installed() != testVersion {
		t.Fatalf("installed = %q", p.Installed())
	}
}

func TestProgramKeepsOneVersion(t *testing.T) {
	srv := disttest.New(t)
	body := disttest.StubBinary(testVersion)
	srv.Add(testVersion, body)
	srv.Add("2.1.6", disttest.StubBinary("2.1.6"))
	p, _ := testProgram(t, srv, hexSum(body))
	m, err := p.manager()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := m.Ensure(t.Context(), "2.1.6"); err != nil {
		t.Fatal(err)
	}
	_, release, err := p.Acquire(t.Context(), "")
	if err != nil {
		t.Fatal(err)
	}
	release()
	if got := m.Installed(); len(got) != 1 || got[0].Version != testVersion {
		t.Fatalf("installed: %v", got)
	}
}

// A release host that serves another program with a manifest that fits it is
// caught by the pinned sum only.
func TestProgramRefusesAnotherSumThanThePinnedOne(t *testing.T) {
	srv := disttest.New(t)
	srv.Add(testVersion, disttest.StubBinary("altered"))
	p, now := testProgram(t, srv, hexSum(disttest.StubBinary(testVersion)))
	if _, _, err := p.Acquire(t.Context(), ""); !errors.Is(err, ErrProgramAltered) {
		t.Fatalf("err = %v", err)
	}
	if p.Installed() != "" {
		t.Fatal("the altered program is still there")
	}
	if _, _, err := p.Acquire(t.Context(), ""); !errors.Is(err, ErrProgramWaiting) {
		t.Fatalf("second: %v", err)
	}
	*now = now.Add(retryAltered)
	if _, _, err := p.Acquire(t.Context(), ""); !errors.Is(err, ErrProgramAltered) {
		t.Fatalf("after the wait: %v", err)
	}
}

func TestProgramFailedDownload(t *testing.T) {
	srv := disttest.New(t)
	body := disttest.StubBinary(testVersion)
	srv.Add(testVersion, body)
	srv.SetBinary(testVersion, append([]byte("x"), body[1:]...))
	p, _ := testProgram(t, srv, hexSum(body))
	if _, _, err := p.Acquire(t.Context(), ""); !errors.Is(err, ErrProgramAltered) {
		t.Fatalf("damaged download: %v", err)
	}
	srv.SetBinary(testVersion, body)
	if _, _, err := p.Acquire(t.Context(), ""); !errors.Is(err, ErrProgramWaiting) {
		t.Fatalf("at once again: %v", err)
	}
	p.Retry()
	_, release, err := p.Acquire(t.Context(), "")
	if err != nil {
		t.Fatalf("after Retry: %v", err)
	}
	release()

	none := disttest.New(t)
	p, _ = testProgram(t, none, hexSum(body))
	if _, _, err := p.Acquire(t.Context(), ""); !errors.Is(err, ErrProgramDownload) {
		t.Fatalf("missing release: %v", err)
	}
}

func TestProgramPath(t *testing.T) {
	p := NewProgram(ProgramOptions{Dir: filepath.Join(t.TempDir(), "claude")})
	file := filepath.Join(t.TempDir(), "claude")
	if err := os.WriteFile(file, disttest.StubBinary("1"), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []string{file, filepath.Dir(file), file + "-none", "claude"} {
		if _, _, err := p.Acquire(t.Context(), bad); !errors.Is(err, ErrProgramPath) {
			t.Errorf("%s: %v", filepath.Base(bad), err)
		}
	}
	if err := os.Chmod(file, 0o700); err != nil {
		t.Fatal(err)
	}
	got, release, err := p.Acquire(t.Context(), file)
	if err != nil || got != file {
		t.Fatalf("%q, %v", got, err)
	}
	release()
	if _, err := os.Stat(p.o.Dir); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("the download directory was made")
	}
}

func TestPinnedProgram(t *testing.T) {
	if ProgramVersion != headless.TestedVersion {
		t.Errorf("pinned %s, but go-x is tested with %s", ProgramVersion, headless.TestedVersion)
	}
	for _, p := range []string{"linux-x64", "linux-arm64", "linux-x64-musl", "linux-arm64-musl", "darwin-x64", "darwin-arm64"} {
		if len(programSums[p]) != 64 {
			t.Errorf("%s has no checksum", p)
		}
	}
}
