package assistant

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/aurimasniekis/go-x/claude/headless"
	"github.com/aurimasniekis/go-x/mcpbridge"
)

// Code says how a session ended. The codes are stored and shown, so they are
// stable.
type Code string

// Session outcomes. CodeOK also covers a session that left transactions out.
const (
	CodeOK                Code = ""
	CodeLimitTurns        Code = "limit_turns"
	CodeLimitTime         Code = "limit_time"
	CodeLimitCost         Code = "limit_session_cost"
	CodeRateLimited       Code = "rate_limited"
	CodeCredentialRefused Code = "credential_refused"
	CodeBilling           Code = "billing"
	CodeUnavailable       Code = "service_unavailable"
	CodeUnexpectedTools   Code = "unexpected_tools"
	CodeProgramMissing    Code = "program_missing"
	CodeProgramFailed     Code = "program_failed"
	CodeCanceled          Code = "canceled"
)

// Options is what a session runs with. Limits are required: there is no
// session without one.
type Options struct {
	// Program is the absolute path of Claude Code.
	Program    string
	Credential Credential
	// Model is passed on as it is.
	Model string
	// MaxTurns, Timeout and MaxCostMicroUSD end the session.
	MaxTurns        int
	Timeout         time.Duration
	MaxCostMicroUSD int64
	// TempDir is where the session's own directories are made; empty is the
	// system's.
	TempDir string
	// Grace is how long each step of stopping the program waits; zero is a
	// few seconds.
	Grace time.Duration
	Log   *slog.Logger
}

const defaultGrace = 3 * time.Second

func (o Options) validate() error {
	switch {
	case !filepath.IsAbs(o.Program):
		return errors.New("assistant: the program needs an absolute path")
	case !o.Credential.usable():
		return errors.New("assistant: no usable credential")
	case o.Model == "" || strings.HasPrefix(o.Model, "-"):
		return errors.New("assistant: no usable model")
	case o.MaxTurns < 1 || o.Timeout <= 0 || o.MaxCostMicroUSD < 1:
		return errors.New("assistant: a session needs its limits")
	}
	return nil
}

// Usage is what the program reports about a session. Cost is in millionths of
// a US dollar. Reported is false when the program ended without a report; the
// real cost is then unknown, not zero.
type Usage struct {
	Turns        int
	InputTokens  int64
	CachedTokens int64
	OutputTokens int64
	CostMicroUSD int64
	Reported     bool
}

// Outcome is how a session ended.
type Outcome struct {
	Code Code
	// ResetsAt is when a rate limit ends, zero when the program did not say.
	ResetsAt time.Time
	// Answered holds the transactions that were saved; the value is false for
	// one the assistant is unsure about. A transaction that is not in the map
	// was left out.
	Answered map[string]bool
	// Asked holds the transactions the assistant asked the person about.
	Asked map[string]bool
	// NewLabels is how many labels were created.
	NewLabels int
	Model     string
	Version   string
	Usage     Usage
}

type session struct {
	batch Batch
	desk  Desk
	log   *slog.Logger

	categories, labels, merchants, commitments *refs
	transactions, others, numbers              *refs

	// verified is closed once the start message was checked. ended is closed
	// when no tool may run any more.
	verified, ended chan struct{}
	verifyOnce      sync.Once
	endOnce         sync.Once

	// saving serialises what is stored; it also guards the four below.
	saving     sync.Mutex
	labelsLeft int
	created    map[string]bool
	refusals   map[string]int
	asked      map[string]bool

	mu       sync.Mutex
	calls    int
	offers   map[string]bool
	answered map[string]bool
}

func newSession(b Batch, d Desk, log *slog.Logger) *session {
	if log == nil {
		log = slog.New(slog.DiscardHandler)
	}
	return &session{
		batch: b, desk: d, log: log,
		categories: newRefs("c"), labels: newRefs("l"), merchants: newRefs("m"), commitments: newRefs("o"),
		transactions: newRefs("t"), others: newRefs("x"), numbers: newRefs("number "),
		verified: make(chan struct{}), ended: make(chan struct{}),
		labelsLeft: max(0, b.NewLabels), created: map[string]bool{}, refusals: map[string]int{}, asked: map[string]bool{},
		offers: map[string]bool{}, answered: map[string]bool{},
	}
}

func (s *session) offer(transaction, other string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.offers[transaction+"/"+other] = true
}

func (s *session) offered(transaction, other string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.offers[transaction+"/"+other]
}

var errEnded = errors.New("the session has ended")

// admit holds a tool call until the start message was checked.
func (s *session) admit(ctx context.Context) error {
	select {
	case <-s.verified:
	case <-s.ended:
		return errEnded
	case <-ctx.Done():
		return errEnded
	}
	select {
	case <-s.ended:
		return errEnded
	default:
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.calls++; s.calls > maxCalls {
		return errors.New("too many calls in this session; stop now")
	}
	return nil
}

func (s *session) end() { s.endOnce.Do(func() { close(s.ended) }) }

// checkStart checks the message a session starts with: no tool but Ledger's
// own, and no other tool server (ADR-0122, point 7).
func checkStart(m *headless.SystemInit) bool {
	for _, t := range m.Tools {
		name, own := strings.CutPrefix(t, toolPrefix)
		if !own || !slices.Contains(ToolNames(), name) {
			return false
		}
	}
	for _, srv := range m.MCPServers {
		if srv.Name != serverName {
			return false
		}
	}
	return true
}

// Run gives one batch to a new Claude Code process and waits for its end. What
// the assistant answered was stored through the desk by then. The error is for
// a session that could not be prepared; how a started one ended is in the
// Outcome. Neither holds a secret, bank text or anything the program wrote.
func Run(ctx context.Context, o Options, b Batch, d Desk) (Outcome, error) {
	if err := o.validate(); err != nil {
		return Outcome{}, err
	}
	if err := b.validate(); err != nil {
		return Outcome{}, err
	}
	s := newSession(b, d, o.Log)
	prompt, err := s.firstMessage()
	if err != nil {
		return Outcome{}, err
	}
	dir, err := makeDirs(o.TempDir)
	if err != nil {
		return Outcome{}, err
	}
	defer func() {
		if err := os.RemoveAll(filepath.Dir(dir.home)); err != nil {
			s.log.Warn("the assistant's temporary directory was not removed")
		}
	}()

	dropUnportable()
	unset, set := environment(os.Environ(), dir, o.Credential)
	grace := o.Grace
	if grace <= 0 {
		grace = defaultGrace
	}
	opts := []headless.Option{
		headless.WithBinary(o.Program),
		headless.WithDir(dir.work),
		headless.WithoutEnv(unset...),
		headless.WithTools(),
		headless.WithRestricted(),
		headless.WithStrictMCPConfig(),
		headless.WithSettingSources(),
		headless.WithDisableSlashCommands(),
		headless.WithNoSessionPersistence(),
		headless.WithPermissionPrompts(headless.PromptsNone),
		headless.WithSystemPrompt(systemPrompt),
		headless.WithSDKMCPServer(serverName, mcpbridge.New(s.server())),
		headless.WithModel(o.Model),
		headless.WithMaxTurns(o.MaxTurns),
		headless.WithMaxBudgetUSD(dollars(o.MaxCostMicroUSD)),
		headless.WithShutdownGrace(grace),
	}
	for _, t := range ToolNames() {
		opts = append(opts, headless.WithAllowedTools(toolPrefix+t))
	}
	for _, v := range set {
		opts = append(opts, headless.WithEnv(v.name, v.value))
	}

	runCtx, cancel := context.WithTimeout(ctx, o.Timeout)
	defer cancel()
	out := s.read(runCtx, headless.New(opts...), prompt)
	if ctx.Err() == nil && runCtx.Err() != nil && out.Code == CodeCanceled {
		out.Code = CodeLimitTime
	}
	// Every handler has returned by now, because the process is gone.
	out.Answered, out.Asked = s.answered, s.asked
	out.NewLabels = max(0, b.NewLabels) - s.labelsLeft
	return out, nil
}

// read reads the messages of the session until it ends or must be ended.
func (s *session) read(ctx context.Context, c *headless.Client, prompt string) Outcome {
	defer s.end()
	var out Outcome
	stop := false
	for m, err := range c.Query(ctx, prompt) {
		if err != nil {
			if out.Code == CodeOK {
				out.Code = s.failure(ctx, err)
			}
			break
		}
		switch m := m.(type) {
		case *headless.SystemInit:
			if !checkStart(m) {
				s.end()
				out.Code, stop = CodeUnexpectedTools, true
				break
			}
			out.Model, out.Version = cut(m.Model, 200), cut(m.CLIVersion, 40)
			s.verifyOnce.Do(func() { close(s.verified) })
		case *headless.RateLimitEvent:
			if m.Info.Status == "rejected" {
				out.Code, stop = CodeRateLimited, true
				out.ResetsAt = resetTime(m.Info.ResetsAt)
			}
		case *headless.APIRetry:
			if code := statusCode(m.ErrorStatus); code == CodeCredentialRefused || code == CodeBilling {
				out.Code, stop = code, true
			}
		case *headless.AssistantMessage:
			if code := messageCode(m.Error); code != CodeOK {
				out.Code, stop = code, true
			}
		case *headless.Result:
			out.Usage = usage(m)
		}
		if stop {
			break
		}
	}
	return out
}

// failure names the end of a session that went wrong. The program's own words
// can hold anything, so they are neither returned nor logged.
func (s *session) failure(ctx context.Context, err error) Code {
	if ctx.Err() != nil {
		return CodeCanceled
	}
	var re *headless.ResultError
	if errors.As(err, &re) {
		switch re.Subtype {
		case headless.ResultErrorMaxTurns:
			return CodeLimitTurns
		case headless.ResultErrorMaxBudgetUSD:
			return CodeLimitCost
		}
		if code := statusCode(re.APIErrorStatus); code != CodeOK {
			return code
		}
		return CodeProgramFailed
	}
	if errors.Is(err, headless.ErrNotFound) || errors.Is(err, os.ErrNotExist) || errors.Is(err, os.ErrPermission) {
		return CodeProgramMissing
	}
	var ee *headless.ExitError
	if errors.As(err, &ee) {
		s.log.Warn("the assistant's program ended with an error", "exit_code", ee.Code, "signal", ee.Signal)
	} else {
		s.log.Warn("the assistant's program could not be used", "kind", fmt.Sprintf("%T", err))
	}
	return CodeProgramFailed
}

func statusCode(status int) Code {
	switch {
	case status == 401 || status == 403:
		return CodeCredentialRefused
	case status == 402:
		return CodeBilling
	case status == 429:
		return CodeRateLimited
	case status >= 500:
		return CodeUnavailable
	}
	return CodeOK
}

// messageCode reads why a request to the model failed for good.
func messageCode(reason string) Code {
	switch reason {
	case "authentication_failed", "oauth_org_not_allowed":
		return CodeCredentialRefused
	case "billing_error":
		return CodeBilling
	case "rate_limit":
		return CodeRateLimited
	}
	return CodeOK
}

func resetTime(unix int64) time.Time {
	if unix <= 0 {
		return time.Time{}
	}
	return time.Unix(unix, 0).UTC()
}

func usage(r *headless.Result) Usage {
	return Usage{
		Turns:        max(0, r.NumTurns),
		InputTokens:  max(0, r.Usage.InputTokens) + max(0, r.Usage.CacheCreationInputTokens),
		CachedTokens: max(0, r.Usage.CacheReadInputTokens),
		OutputTokens: max(0, r.Usage.OutputTokens),
		CostMicroUSD: microDollars(r.TotalCostUSD),
		Reported:     true,
	}
}

// The program counts its cost in binary floating point. These two are the only
// places where that is turned into whole millionths of a dollar and back
// (ADR-0122); it is a usage figure, never an amount of the person's money.

const microPerDollar = 1_000_000

func microDollars(usd float64) int64 {
	v := math.Round(usd * microPerDollar)
	switch {
	case math.IsNaN(v) || v <= 0:
		return 0
	case v >= math.MaxInt64/2:
		return math.MaxInt64 / 2
	}
	return int64(v)
}

func dollars(micro int64) float64 { return float64(micro) / microPerDollar }

// makeDirs makes the empty directories of one session, readable by Ledger's
// user only. The path of the working directory is sent to Anthropic by Claude
// Code itself, which the consent says.
func makeDirs(parent string) (dirs, error) {
	base, err := os.MkdirTemp(parent, "ledger-assistant-")
	if err != nil {
		return dirs{}, errors.New("assistant: no temporary directory can be made")
	}
	d := dirs{
		home: filepath.Join(base, "home"), config: filepath.Join(base, "config"),
		work: filepath.Join(base, "work"), tmp: filepath.Join(base, "tmp"),
	}
	for _, p := range []string{d.home, d.config, d.work, d.tmp} {
		if err := os.Mkdir(p, 0o700); err != nil {
			_ = os.RemoveAll(base)
			return dirs{}, errors.New("assistant: no temporary directory can be made")
		}
	}
	return d, nil
}
