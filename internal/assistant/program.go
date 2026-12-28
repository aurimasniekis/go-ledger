package assistant

import (
	"context"
	"errors"
	"io/fs"
	"log/slog"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/aurimasniekis/go-x/claude/dist"
)

// ProgramVersion is the release of Claude Code Ledger fetches: the one go-x is
// tested with. A new one is a change of this constant and of programSums.
const ProgramVersion = "2.1.346"

// programSums are the SHA-256 sums of ProgramVersion by platform. dist checks a
// download against the release manifest, but not the manifest's signature, so
// what may run is decided here (ADR-0122, point 13). They were copied from the
// manifest after its signature was checked with Anthropic's release key,
// fingerprint 31DD DE24 DDFA B679 F42D 7BD2 BAA9 29FF 1A7E CACE.
var programSums = map[string]string{
	"linux-x64":        "b76dfbed1b73751a5485bb8d44ea15325854909ac82010a77143b6210c220d06",
	"linux-arm64":      "da5e5a2b886c5d1322ceaeb7f187007f7fb43bed5420e570d8de7f136d2f9efb",
	"linux-x64-musl":   "8c07fd11c7a81970e15fd44fc94ebd1cb5afe83ffd013ef35fceab64185a15d2",
	"linux-arm64-musl": "316c7820a6f841eb7cffb2613ac39fe37d921d8e440a47d4b8f9c003c67ccbb5",
	"darwin-x64":       "f82a20200d901a49b42fcfba618eabcce33c6f51858f96220ab3c6634bc63fba",
	"darwin-arm64":     "65f4f3b6c732e4207d2aec33a56242f7d56174de531c76ac7ac5af402dc62136",
}

// Errors of the program. Their texts are shown to the person.
var (
	ErrProgramPlatform = errors.New("there is no Claude Code release for this system")
	ErrProgramAltered  = errors.New("the downloaded Claude Code is not the expected one, so it was removed")
	ErrProgramDownload = errors.New("the assistant's program could not be downloaded")
	ErrProgramPath     = errors.New("there is no program at the configured path")
	ErrProgramWaiting  = errors.New("an earlier download failed; Ledger waits before it tries again")
)

const (
	retryDownload = time.Hour
	retryAltered  = 24 * time.Hour
)

// ProgramOptions configures a [Program].
type ProgramOptions struct {
	// Dir is the directory for the downloaded program. It is made when the
	// program is fetched, not before.
	Dir string
	Log *slog.Logger
	Now func() time.Time
	// Dist adds options for the download; tests point it at a local server.
	Dist []dist.Option

	version string
	sums    map[string]string
}

// Program finds the Claude Code to run. Nothing is fetched before the first
// [Program.Acquire].
type Program struct {
	o ProgramOptions

	mu      sync.Mutex
	m       *dist.Manager
	waitTil time.Time
}

// NewProgram returns a Program. It touches neither the disk nor the network.
func NewProgram(o ProgramOptions) *Program {
	if o.Log == nil {
		o.Log = slog.New(slog.DiscardHandler)
	}
	if o.Now == nil {
		o.Now = time.Now
	}
	if o.version == "" {
		o.version, o.sums = ProgramVersion, programSums
	}
	return &Program{o: o}
}

// Installed returns the version that is already on the disk, or "".
func (p *Program) Installed() string {
	if _, err := os.Stat(filepath.Join(p.o.Dir, p.o.version, dist.BinaryName)); err != nil {
		return ""
	}
	return p.o.version
}

// Retry forgets an earlier failure, for a person who asks to try again.
func (p *Program) Retry() {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.waitTil = time.Time{}
}

// Close stops a running download.
func (p *Program) Close() {
	p.mu.Lock()
	m := p.m
	p.mu.Unlock()
	if m != nil {
		m.Close()
	}
}

func (p *Program) manager() (*dist.Manager, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.o.Now().Before(p.waitTil) {
		return nil, ErrProgramWaiting
	}
	if p.m != nil {
		return p.m, nil
	}
	opts := append([]dist.Option{dist.WithKeep(1), dist.WithLogger(p.o.Log)}, p.o.Dist...)
	m, err := dist.New(p.o.Dir, opts...)
	if err != nil {
		if errors.Is(err, dist.ErrUnsupportedPlatform) {
			return nil, ErrProgramPlatform
		}
		p.o.Log.Warn("the assistant's program directory cannot be used", "error", err.Error())
		return nil, ErrProgramDownload
	}
	p.m = m
	return m, nil
}

func (p *Program) wait(d time.Duration) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.waitTil = p.o.Now().Add(d)
}

// Acquire returns the path of the program to run, fetching it when it is not
// there yet. The caller calls release when the program has ended. path, when
// not empty, names a program that is already there and is used as it is: the
// person who set it answers for it.
func (p *Program) Acquire(ctx context.Context, path string) (program string, release func(), err error) {
	if path != "" {
		fi, err := os.Stat(path)
		if err != nil || !filepath.IsAbs(path) || !fi.Mode().IsRegular() || fi.Mode().Perm()&0o111 == 0 {
			return "", nil, ErrProgramPath
		}
		return path, func() {}, nil
	}
	m, err := p.manager()
	if err != nil {
		return "", nil, err
	}
	want, ok := p.o.sums[m.Platform()]
	if !ok {
		return "", nil, ErrProgramPlatform
	}
	res, release, err := m.Acquire(ctx, dist.Request{Target: p.o.version})
	if err != nil {
		if ctx.Err() != nil {
			return "", nil, ctx.Err()
		}
		p.o.Log.Warn("the assistant's program could not be fetched", "error", err.Error())
		p.wait(retryDownload)
		if errors.Is(err, dist.ErrVerify) {
			return "", nil, ErrProgramAltered
		}
		return "", nil, ErrProgramDownload
	}
	if sum(m, res.Version) != want {
		release()
		p.o.Log.Error("the assistant's program does not have the expected checksum; it was removed", "version", res.Version.String())
		p.wait(retryAltered)
		p.remove(res.Version)
		return "", nil, ErrProgramAltered
	}
	// Only one version is kept, about 300 MB.
	if _, err := m.GC(ctx, []dist.Version{res.Version}, nil); err != nil {
		p.o.Log.Warn("an older program of the assistant was not removed", "error", err.Error())
	}
	return res.Path, release, nil
}

func sum(m *dist.Manager, v dist.Version) string {
	for _, i := range m.Installed() {
		if i.Version == v {
			return i.SHA256
		}
	}
	return ""
}

// remove deletes a version that must not run. dist makes its directories
// read-only, so that is undone first.
func (p *Program) remove(v dist.Version) {
	dir := filepath.Join(p.o.Dir, v.String())
	_ = filepath.WalkDir(dir, func(path string, d fs.DirEntry, err error) error {
		if err == nil && d.IsDir() {
			return os.Chmod(path, 0o700)
		}
		return nil
	})
	if err := os.RemoveAll(dir); err != nil {
		p.o.Log.Error("an unexpected program of the assistant could not be removed", "error", err.Error())
	}
}
