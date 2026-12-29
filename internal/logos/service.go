package logos

import (
	"context"
	"errors"
	"sync"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/jobs"
)

// Status is what is known about a merchant's logo.
type Status string

// Statuses.
const (
	StatusStored  Status = "stored"
	StatusNone    Status = "none"    // logo.dev has none
	StatusFailed  Status = "failed"  // the last try failed; tried again a day later
	StatusRemoved Status = "removed" // a person took it away; not looked up again by itself
)

// Logo is a stored logo, or the remembered outcome of looking for one.
type Logo struct {
	MerchantID string
	Status     Status
	Domain     string // the website it was looked up by
	Source     string
	Image      []byte // PNG, when stored
	SHA256     string
	ETag       string
	CheckedAt  time.Time
}

// RetryStored is the check time a stored picture gets when a look for a newer
// one failed at failedAt: it is due again after the wait of any failure, not
// at every run.
func RetryStored(failedAt time.Time) time.Time { return failedAt.Add(retryAfter - checkAgain) }

// Wanted is a merchant whose logo should be looked up. ETag is the version
// stored for the same website, if any.
type Wanted struct {
	MerchantID, Domain, ETag string
}

const (
	// checkAgain is how old an answer may get, retryAfter how long a failure
	// waits.
	checkAgain = 90 * 24 * time.Hour
	retryAfter = 24 * time.Hour
	// perRun bounds one pass, so a first run over many merchants does not use
	// a month's credits at once.
	perRun = 50
)

// Errors of the store and service.
var (
	// ErrNoDomain: the merchant has no website to look a logo up by.
	ErrNoDomain = errors.New("the merchant has no website, so there is nothing to look a logo up by")
	// ErrOff: logos are turned off or no key is set.
	ErrOff = errors.New("logos are turned off")
)

// Store keeps logos.
type Store interface {
	// Logo returns the merchant's logo row (resource.ErrNotFound without one).
	Logo(ctx context.Context, merchantID string) (Logo, error)
	// Due returns up to limit merchants with a website that were never looked
	// up, changed their website, were checked before checked, or failed
	// before failed.
	Due(ctx context.Context, checked, failed time.Time, limit int) ([]Wanted, error)
	// Want returns what to look up for one merchant (resource.ErrNotFound, or
	// ErrNoDomain).
	Want(ctx context.Context, merchantID string) (Wanted, error)
	// Save records an outcome, unless the merchant is gone or its website
	// changed meanwhile. A failure never replaces a stored picture; it only
	// sets the picture's check time to [RetryStored].
	Save(ctx context.Context, l Logo) error
	// Touch notes that the stored picture was checked and is current.
	Touch(ctx context.Context, merchantID string, at time.Time) error
	// Remove takes the logo away on a person's word; Requested notes in the
	// audit log that a person asked for a new look.
	Remove(ctx context.Context, actor audit.Actor, merchantID string) error
	Requested(ctx context.Context, actor audit.Actor, merchantID string) error
}

// Pause says why no logo is looked up now.
type Pause string

// Pauses.
const (
	PauseNone         Pause = ""
	PauseOutOfCredits Pause = "out_of_credits"
	PauseKeyRefused   Pause = "key_refused"
)

// State is what the service can do now. Until is when a pause ends; zero means
// only a new key ends it.
type State struct {
	Enabled bool
	Pause   Pause
	Until   time.Time
}

// Service looks logos up and stores them.
type Service struct {
	store Store
	now   func() time.Time

	mu    sync.Mutex
	fetch Fetcher // nil while logos are off
	pause Pause
	until time.Time
}

// NewService returns a Service that is off until [Service.Use] gives it a
// fetcher. now defaults to time.Now.
func NewService(st Store, now func() time.Time) *Service {
	if now == nil {
		now = time.Now
	}
	return &Service{store: st, now: now}
}

// Use puts a fetcher in force and ends any pause; nil turns the service off.
func (s *Service) Use(f Fetcher) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.fetch, s.pause, s.until = f, PauseNone, time.Time{}
}

// State returns what the service can do now.
func (s *Service) State() State {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.state()
}

func (s *Service) state() State {
	if s.pause != PauseNone && !s.until.IsZero() && !s.now().Before(s.until) {
		s.pause, s.until = PauseNone, time.Time{}
	}
	return State{Enabled: s.fetch != nil, Pause: s.pause, Until: s.until}
}

func (s *Service) ready() (Fetcher, State) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.fetch, s.state()
}

// stop pauses the lookups with fetcher f; an error of an earlier fetcher says
// nothing about the one in force.
func (s *Service) stop(f Fetcher, why error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.fetch != f {
		return
	}
	now := s.now().UTC()
	switch {
	case errors.Is(why, ErrOutOfCredits):
		// Credits come back with the month.
		s.pause, s.until = PauseOutOfCredits, time.Date(now.Year(), now.Month()+1, 1, 0, 0, 0, 0, time.UTC)
	case errors.Is(why, ErrKeyRefused):
		s.pause, s.until = PauseKeyRefused, time.Time{}
	}
}

// Run looks up what is due, one after the other, until the credits or the
// limit of one pass are used up. It logs counts only, never a name or website.
func (s *Service) Run(ctx context.Context, run *jobs.Run) error {
	f, st := s.ready()
	if f == nil || st.Pause != PauseNone {
		run.Idle()
		return nil
	}
	now := s.now().UTC()
	due, err := s.store.Due(ctx, now.Add(-checkAgain), now.Add(-retryAfter), perRun)
	if err != nil {
		return err
	}
	if len(due) == 0 {
		run.Idle()
		return nil
	}
	for _, w := range due {
		status, err := s.look(ctx, f, w)
		switch {
		case errors.Is(err, ErrLater):
			run.Count("later", 1)
			continue // this one is being prepared; the next may be ready
		case errors.Is(err, ErrOutOfCredits), errors.Is(err, ErrKeyRefused):
			run.Log().Warn("logos are paused", "reason", string(s.State().Pause))
			return nil
		case err != nil:
			return err
		}
		run.Count(string(status), 1)
	}
	run.Log().Info("logos looked up", "merchants", len(due))
	return nil
}

// look looks one logo up and records the outcome. It returns an error only
// when nothing was recorded.
func (s *Service) look(ctx context.Context, f Fetcher, w Wanted) (Status, error) {
	pic, err := f.Fetch(ctx, w.Domain, w.ETag)
	l := Logo{MerchantID: w.MerchantID, Domain: w.Domain, Source: Source, CheckedAt: s.now().UTC()}
	switch {
	case ctx.Err() != nil:
		return "", ctx.Err()
	case errors.Is(err, ErrOutOfCredits), errors.Is(err, ErrKeyRefused):
		s.stop(f, err)
		return "", err
	case errors.Is(err, ErrLater):
		return "", err
	case errors.Is(err, ErrUnchanged):
		return StatusStored, s.store.Touch(ctx, w.MerchantID, l.CheckedAt)
	case errors.Is(err, ErrNone):
		l.Status = StatusNone
	case err != nil:
		l.Status = StatusFailed
	default:
		l.Status, l.Image, l.ETag = StatusStored, pic.PNG, pic.ETag
	}
	return l.Status, s.store.Save(ctx, l)
}

// Refresh looks one merchant's logo up now, on a person's request, also when
// they had removed it.
func (s *Service) Refresh(ctx context.Context, actor audit.Actor, merchantID string) (Logo, error) {
	w, err := s.store.Want(ctx, merchantID)
	if err != nil {
		return Logo{}, err
	}
	f, st := s.ready()
	switch {
	case f == nil:
		return Logo{}, ErrOff
	case st.Pause == PauseOutOfCredits:
		return Logo{}, ErrOutOfCredits
	case st.Pause == PauseKeyRefused:
		return Logo{}, ErrKeyRefused
	}
	if err := s.store.Requested(ctx, actor, merchantID); err != nil {
		return Logo{}, err
	}
	if _, err := s.look(ctx, f, w); err != nil {
		return Logo{}, err
	}
	return s.store.Logo(ctx, merchantID)
}

// Logo returns a merchant's logo.
func (s *Service) Logo(ctx context.Context, merchantID string) (Logo, error) {
	return s.store.Logo(ctx, merchantID)
}

// Remove takes a merchant's logo away.
func (s *Service) Remove(ctx context.Context, actor audit.Actor, merchantID string) error {
	return s.store.Remove(ctx, actor, merchantID)
}
