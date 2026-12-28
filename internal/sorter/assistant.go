package sorter

import (
	"context"
	"errors"
	"slices"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/assistant"
	"github.com/aurimasniekis/go-ledger/internal/config"
	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/calendar"
	"github.com/aurimasniekis/go-ledger/internal/domain/jobs"
	"github.com/aurimasniekis/go-ledger/internal/domain/sorting"
	sortingstore "github.com/aurimasniekis/go-ledger/internal/store/sorting"
)

// Reason says why the assistant reads or why it does not. The values are
// public.
type Reason string

// Reasons. A limit, a refusal and an outage have the code of the assistant.
const (
	ReasonReady          Reason = "ready"
	ReasonOff            Reason = "off"
	ReasonNoCredential   Reason = "no_credential"
	ReasonKeyUnreadable  Reason = "key_unreadable"
	ReasonNoConsent      Reason = "no_consent"
	ReasonConsentChanged Reason = "consent_changed"
	ReasonUnknown        Reason = "unknown"
)

// Reasons why Ledger stopped a run.
const (
	stopConsent  = "consent_revoked"
	stopSettings = "settings_changed"
)

// NotReadyError says why the assistant cannot start.
type NotReadyError struct{ Reason Reason }

func (e *NotReadyError) Error() string { return "the assistant cannot start: " + string(e.Reason) }

// ErrListChanged means that a person agreed to a list that is not the one in
// force.
var ErrListChanged = errors.New("what is sent has changed: read the list again")

// Sends is what the assistant sends with the settings in force.
func (s *Service) Sends() []assistant.Sent {
	set := s.o.Settings().Assistant
	return assistant.Sends(set.SendCounterparty, set.Allow.Commitments)
}

func terms(set config.Assistant) sortingstore.Terms {
	t := sortingstore.Terms{TextVersion: assistant.ConsentText}
	for _, x := range assistant.Sends(set.SendCounterparty, set.Allow.Commitments) {
		t.Fields = append(t.Fields, x.ID)
	}
	return t
}

func credential(set config.Assistant) assistant.Credential {
	if set.Credential == "oauth_token" {
		return assistant.Credential{Kind: assistant.CredentialOAuthToken, Secret: set.OAuthToken}
	}
	return assistant.Credential{Kind: assistant.CredentialAPIKey, Secret: set.APIKey}
}

// setUp says what a person still has to do before the assistant can start.
func (s *Service) setUp(ctx context.Context) (Reason, *sorting.Consent) {
	set := s.o.Settings()
	c, err := s.o.Store.Consent(ctx)
	t := terms(set.Assistant)
	switch {
	case err != nil:
		return ReasonUnknown, nil
	case !set.Assistant.Enabled:
		return ReasonOff, c
	case set.KeyUnreadable && set.Assistant.Credential != "oauth_token":
		return ReasonKeyUnreadable, c
	case credential(set.Assistant).Secret == "":
		return ReasonNoCredential, c
	case c == nil:
		return ReasonNoConsent, nil
	case !c.Covers(t.Fields, t.TextVersion):
		return ReasonConsentChanged, c
	}
	return ReasonReady, c
}

// reason is [Service.setUp], then what stopped the assistant, then its limits.
func (s *Service) reason(ctx context.Context) Reason {
	r, _ := s.setUp(ctx)
	if r != ReasonReady {
		return r
	}
	if h := s.halted(); h.code != assistant.CodeOK {
		return Reason(h.code)
	}
	u, err := s.o.Store.Usage(ctx)
	if err != nil {
		return ReasonUnknown
	}
	l := s.o.Settings().Assistant.Limits
	switch {
	case u.Today >= l.Daily:
		return Reason(assistant.CodeLimitDaily)
	case u.MonthlyMicro >= l.MonthlyCostMicroUSD():
		return Reason(assistant.CodeLimitMonthly)
	}
	return ReasonReady
}

// halted returns what stopped the assistant, until its time is over.
func (s *Service) halted() halt {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.halt.until.IsZero() && !s.o.Now().Before(s.halt.until) {
		s.halt = halt{}
	}
	return s.halt
}

func (s *Service) setHalt(h halt) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.halt = h
}

// State is what the Assistant page shows.
type State struct {
	Reason Reason
	// Until is when a rate limit or an outage is over.
	Until *time.Time
	// ProgramVersion is the version on the disk, empty before it was fetched.
	ProgramVersion string
	Fetching       bool
	Consent        *sorting.Consent
	Waiting        sorting.Waiting
	Usage          sorting.Usage
	Settings       config.Assistant
}

// State returns the state of the assistant. The settings in it hold secrets:
// only whether they are set may be shown.
func (s *Service) State(ctx context.Context) (State, error) {
	st := State{Settings: s.o.Settings().Assistant, ProgramVersion: s.o.Program.Installed()}
	st.Reason = s.reason(ctx)
	if h := s.halted(); !h.until.IsZero() {
		st.Until = &h.until
	}
	s.mu.Lock()
	st.Fetching = s.fetching
	s.mu.Unlock()
	var err error
	if st.Consent, err = s.o.Store.Consent(ctx); err != nil {
		return st, err
	}
	var since *time.Time
	if st.Consent != nil {
		since = &st.Consent.GrantedAt
	}
	if st.Waiting, err = s.o.Store.Waiting(ctx, since, nil, st.Settings.SkipTransfers); err != nil {
		return st, err
	}
	st.Usage, err = s.o.Store.Usage(ctx)
	return st, err
}

// On reports whether the assistant is switched on and may read: the older
// tasks for categories and labels pause then (ADR-0122 point 6).
func (s *Service) On(ctx context.Context) bool {
	r, _ := s.setUp(ctx)
	return r == ReasonReady
}

// Grant records that a person agreed to what is sent. fields and textVersion
// are what they saw.
func (s *Service) Grant(ctx context.Context, actor audit.Actor, fields []string, textVersion int) (*sorting.Consent, error) {
	t := terms(s.o.Settings().Assistant)
	if textVersion != t.TextVersion || !slices.Equal(fields, t.Fields) {
		return nil, ErrListChanged
	}
	c, err := s.o.Store.Grant(ctx, actor, t.Fields, t.TextVersion)
	if err == nil {
		s.Sort()
	}
	return c, err
}

// Revoke takes the consent back and stops the run at once.
func (s *Service) Revoke(ctx context.Context, actor audit.Actor) error {
	if err := s.o.Store.Revoke(ctx, actor); err != nil {
		return err
	}
	return s.stopAssistant(ctx, actor, stopConsent)
}

// SettingsChanged puts new settings in force: a run with the old ones stops,
// and what a refused credential had stopped may start again.
func (s *Service) SettingsChanged(ctx context.Context) {
	if err := s.stopAssistant(ctx, audit.System, stopSettings); err != nil {
		s.o.Log.Warn("the assistant's run was not marked as stopped", "error", err.Error())
	}
	s.setHalt(halt{})
	s.o.Program.Retry()
	s.Sort()
}

// fetch gets the program when it is not there yet, as a job of its own.
func (s *Service) fetch(ctx context.Context, set config.Assistant) error {
	if set.ProgramPath != "" || s.o.Program.Installed() != "" {
		return nil
	}
	s.mu.Lock()
	s.fetching = true
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		s.fetching = false
		s.mu.Unlock()
	}()
	err := s.o.Jobs.Run(ctx, jobs.AssistantProgram, "", jobs.TriggerRefresh, audit.System, func(ctx context.Context, jr *jobs.Run) error {
		_, release, err := s.o.Program.Acquire(ctx, "")
		if err != nil {
			return err
		}
		release()
		jr.Log().Info("the assistant's program is ready", "version", s.o.Program.Installed())
		return nil
	})
	if err != nil && ctx.Err() == nil {
		s.o.Log.Warn("the assistant's program is not ready", "error", err.Error())
		s.setHalt(halt{code: assistant.CodeProgramMissing, until: s.o.Now().Add(programPause)})
	}
	return err
}

// readNew lets the assistant read what came in since the consent.
func (s *Service) readNew(ctx context.Context) error {
	c, err := s.o.Store.Consent(ctx)
	if err != nil || c == nil {
		return err
	}
	set := s.o.Settings().Assistant
	w, err := s.o.Store.Waiting(ctx, &c.GrantedAt, nil, set.SkipTransfers)
	if err != nil || w.New == 0 {
		return err
	}
	return s.o.Jobs.Run(ctx, jobs.Assistant, "", jobs.TriggerRefresh, audit.System, func(ctx context.Context, jr *jobs.Run) error {
		run, ctx, err := s.begin(ctx, audit.System, sorting.RunAssistant, sorting.TriggerRefresh, w.New)
		if err != nil {
			return err
		}
		return s.read(ctx, jr, run, set, &c.GrantedAt, nil)
	})
}

func (s *Service) startAssistant(ctx context.Context, actor audit.Actor, scope sorting.Scope, confirmed int) (sorting.Run, error) {
	switch r := s.reason(ctx); r {
	case ReasonReady:
	case Reason(assistant.CodeRateLimited), Reason(assistant.CodeUnavailable), Reason(assistant.CodeBilling), Reason(assistant.CodeProgramMissing), Reason(assistant.CodeProgramFailed):
		// A person may try again: it can be over by now.
		s.setHalt(halt{})
		s.o.Program.Retry()
	default:
		return sorting.Run{}, &NotReadyError{r}
	}
	n, err := s.Count(ctx, sorting.RunAssistant, scope)
	if err != nil {
		return sorting.Run{}, err
	}
	planned := min(n.Transactions, confirmed)
	if planned <= 0 {
		return sorting.Run{}, ErrNothing
	}
	run, runCtx, err := s.begin(ctx, actor, sorting.RunAssistant, sorting.TriggerPerson, planned)
	if err != nil {
		return run, err
	}
	set := s.o.Settings().Assistant
	s.background(jobs.Assistant, actor, runCtx, run, func(ctx context.Context, jr *jobs.Run) error {
		return s.read(ctx, jr, run, set, nil, scope.From)
	})
	return run, nil
}

// off lists what the person switched off.
func off(a config.AssistantAllow) []assistant.Field {
	var out []assistant.Field
	if !a.Titles {
		out = append(out, assistant.FieldTitle, assistant.FieldBranch)
	}
	if !a.Categories {
		out = append(out, assistant.FieldCategory, assistant.FieldLabels)
	}
	if !a.Merchants {
		out = append(out, assistant.FieldMerchant, assistant.FieldWebsite)
	}
	if !a.Commitments {
		out = append(out, assistant.FieldCommitment)
	}
	return out
}

// programPause is how long the assistant waits after the program could not be
// fetched. A person can try again at once.
const programPause = time.Hour

// read is one run of the assistant.
func (s *Service) read(ctx context.Context, jr *jobs.Run, run sorting.Run, set config.Assistant, since *time.Time, from *calendar.Date) error {
	program, release, err := s.o.Program.Acquire(ctx, set.ProgramPath)
	if err != nil {
		s.end(ctx, run, sorting.RunFailed, string(assistant.CodeProgramMissing))
		if ctx.Err() != nil {
			return nil
		}
		s.setHalt(halt{code: assistant.CodeProgramMissing, until: s.o.Now().Add(programPause)})
		return err
	}
	defer release()
	b := sortingstore.BookOptions{Run: run, NewSince: since, From: from, SendCounterparty: set.SendCounterparty, SkipTransfers: set.SkipTransfers,
		Off: off(set.Allow), NoNewLabels: !set.Allow.NewLabels || !set.Allow.Categories, Consent: terms(set)}
	if set.Allow.Commitments {
		b.Suggest, b.Propose = s.o.Suggest, s.o.Propose
	}
	res, err := s.o.Read(ctx, s.o.Store.Book(b),
		assistant.Options{Program: program, Credential: credential(set), Model: set.Model, MaxTurns: set.Limits.Turns, Timeout: set.Limits.SessionTime,
			MaxCostMicroUSD: set.Limits.SessionCostMicroUSD(), Log: jr.Log()},
		assistant.Limits{Batch: set.Limits.Batch, Daily: set.Limits.Daily, MonthlyCostMicroUSD: set.Limits.MonthlyCostMicroUSD()}, run.Planned, s.o.Now)
	jr.Count("asked", res.Asked)
	jr.Count("read", res.Read)
	jr.Count("unsure", res.Unsure)
	switch {
	case ctx.Err() != nil, errors.Is(err, sorting.ErrNotRunning):
		s.end(ctx, run, sorting.RunInterrupted, "")
		return nil
	case errors.Is(err, sorting.ErrNoConsent):
		s.end(ctx, run, sorting.RunStopped, stopConsent)
		return nil
	case err != nil:
		s.end(ctx, run, sorting.RunFailed, "error")
		return err
	case res.Stop == assistant.CodeOK:
		s.end(ctx, run, sorting.RunFinished, "")
	default:
		s.end(ctx, run, sorting.RunStopped, string(res.Stop))
		if res.Stop.Blocked() || !res.Until.IsZero() {
			s.setHalt(halt{code: res.Stop, until: res.Until})
		}
	}
	jr.Log().Info("the assistant read transactions", "run", run.ID, "asked", res.Asked, "read", res.Read, "unsure", res.Unsure, "stopped_by", string(res.Stop))
	return nil
}
