package auth

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"log/slog"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf8"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/authz"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
	"github.com/aurimasniekis/go-ledger/internal/domain/users"
)

// Proposed defaults (ADR-0026). None of them is an operator decision yet;
// each is configurable (auth.* configuration keys).
const (
	DefaultIdleTimeout     = 30 * time.Minute
	DefaultAbsoluteTimeout = 12 * time.Hour
	DefaultReauthWindow    = 10 * time.Minute
)

// Proposed default sign-in limits (ADR-0026).
var (
	DefaultAccountLimit = Limit{Max: 10, Window: 15 * time.Minute}
	DefaultAddressLimit = Limit{Max: 30, Window: 15 * time.Minute}
)

// Config is the sign-in and session policy.
type Config struct {
	Policy PasswordPolicy
	// IdleTimeout ends a session not used for this long.
	IdleTimeout time.Duration
	// AbsoluteTimeout ends a session this long after sign-in, used or not.
	AbsoluteTimeout time.Duration
	// ReauthWindow is how long a password check counts as recent for
	// sensitive actions (credential changes, token creation, user management).
	ReauthWindow time.Duration
	// AccountLimit counts failures per submitted username, AddressLimit per
	// client address ([AddressKey]).
	AccountLimit Limit
	AddressLimit Limit
	// DeviceCookieTTL is how long a device cookie keeps a browser known
	// (decision D23-1b, [DeviceCookie]).
	DeviceCookieTTL time.Duration
	// Require2FA confines every signed-in user without TOTP enabled to
	// enrolment (auth.require_2fa, ADR-0030).
	Require2FA bool
	// PasswordSignInDisabled refuses password sign-in and password
	// re-authentication for everyone (auth.password.enabled=false, decision
	// D16); sign-in goes to OIDC. Linking an identity never sets it.
	PasswordSignInDisabled bool
	// OIDC is the single-sign-on policy (ADR-0033).
	OIDC OIDCPolicy
}

// DefaultConfig returns the proposed defaults.
func DefaultConfig() Config {
	return Config{Policy: PasswordPolicy{MinBytes: DefaultMinPasswordBytes}, IdleTimeout: DefaultIdleTimeout,
		AbsoluteTimeout: DefaultAbsoluteTimeout, ReauthWindow: DefaultReauthWindow,
		AccountLimit: DefaultAccountLimit, AddressLimit: DefaultAddressLimit, DeviceCookieTTL: DefaultDeviceCookieTTL}
}

// Validate checks the policy is usable.
func (c Config) Validate() error {
	switch {
	case c.Policy.MinBytes < 1 || c.Policy.MinBytes > MaxPasswordBytes:
		return errors.New("auth: minimum password length must be 1 to " + strconv.Itoa(MaxPasswordBytes) + " bytes")
	case c.IdleTimeout <= 0 || c.AbsoluteTimeout <= 0 || c.ReauthWindow <= 0:
		return errors.New("auth: session timeouts and the re-authentication window must be positive")
	case c.IdleTimeout > c.AbsoluteTimeout:
		return errors.New("auth: the idle timeout must not exceed the absolute timeout")
	case c.AccountLimit.Max < 1 || c.AddressLimit.Max < 1 || c.AccountLimit.Window <= 0 || c.AddressLimit.Window <= 0:
		return errors.New("auth: sign-in limits need a positive count and window")
	case c.DeviceCookieTTL <= 0:
		return errors.New("auth: the device cookie lifetime must be positive")
	case c.PasswordSignInDisabled && !c.OIDC.Enabled:
		return errors.New("auth: password sign-in can only be disabled when OIDC sign-in is enabled")
	}
	return c.OIDC.validate()
}

// Session is a server-side sign-in session. The cookie holds a random token;
// only its SHA-256 hash is stored. The session's CSRF token is derived from the
// cookie token ([CSRFToken]), so it is never stored either.
type Session struct {
	// ID identifies the session in lists and termination requests. It is not
	// a credential.
	ID     string
	UserID string
	// TokenHash is the hex SHA-256 hash of the cookie token.
	TokenHash string
	CreatedAt time.Time
	// LastSeenAt is updated at most once per touch interval (see
	// [Service.Authenticate]), so the idle timeout is exact to that interval.
	LastSeenAt time.Time
	// AuthenticatedAt is the last password check: the sign-in or a later
	// re-authentication.
	AuthenticatedAt time.Time
	// ExpiresAt is CreatedAt plus the absolute timeout.
	ExpiresAt time.Time
	// UserAgent and Address are what the client sent at sign-in, truncated;
	// shown in the session list to help a user recognise their sessions.
	UserAgent string
	Address   string
	// Method is how the session was started: [SessionMethodPassword] (with
	// a second factor when the user has one), [SessionMethodOIDC] or
	// [SessionMethodRecovery].
	Method string
	// AuthMethod is how the session last authenticated, at AuthenticatedAt:
	// the sign-in's method, or the method of the latest re-authentication
	// ([SessionMethodPassword] or [SessionMethodOIDC]). The usable-OIDC check
	// of a write that leaves password sign-in disabled reads it (ADR-0066
	// point 19a). Empty means Method.
	AuthMethod string
}

// How a session was started.
const (
	SessionMethodPassword = "password"
	SessionMethodOIDC     = "oidc"
	SessionMethodRecovery = "recovery"
)

// expiresUnder is when the session ends under the absolute timeout abs in
// force: its issued expiry, or earlier when abs was shortened since
// (ADR-0066 point 16). A longer abs never extends it.
func (s Session) expiresUnder(abs time.Duration) time.Time {
	if t := s.CreatedAt.Add(abs); t.Before(s.ExpiresAt) {
		return t
	}
	return s.ExpiresAt
}

// lastMethod is how the session last authenticated.
func (s Session) lastMethod() string {
	if s.AuthMethod != "" {
		return s.AuthMethod
	}
	return s.Method
}

// IdleExpiresAt is when the session ends if it is not used again.
func (s Session) IdleExpiresAt(idle time.Duration) time.Time {
	t := s.LastSeenAt.Add(idle)
	if t.After(s.ExpiresAt) {
		return s.ExpiresAt
	}
	return t
}

// Credential is what sign-in needs to know about an account.
type Credential struct {
	UserID   string
	Username string
	Disabled bool
	// Hash is the encoded password hash; empty when no password is set.
	Hash string
}

// Store is the persistence port; internal/store/auth implements it. Events
// passed to a write are recorded in the same transaction as the change.
type Store interface {
	TwoFactorStore
	OIDCStore
	DeviceStore
	// CredentialByUsername and CredentialByUser return resource.ErrNotFound
	// for an unknown account.
	CredentialByUsername(ctx context.Context, username string) (Credential, error)
	CredentialByUser(ctx context.Context, userID string) (Credential, error)
	// ReplaceHash swaps the hash of userID when it is still old (a rehash with
	// new parameters after a successful sign-in). Not audited: the password
	// itself does not change.
	ReplaceHash(ctx context.Context, userID, old, hash string) error
	// SetPassword stores hash for userID and deletes every session of the user
	// except keep (may be empty) and every device cookie of the user, then
	// writes events(ended) in the same transaction. resource.ErrNotFound for an unknown user.
	SetPassword(ctx context.Context, userID, hash, keep string, at time.Time, events func(ended, revokedCookies int) []audit.Event) (ended int, err error)
	CreateSession(ctx context.Context, s Session, events ...audit.Event) error
	// SessionByTokenHash returns resource.ErrNotFound for no such session.
	SessionByTokenHash(ctx context.Context, tokenHash string) (Session, error)
	TouchSession(ctx context.Context, id string, at time.Time) error
	// MarkAuthenticated records a fresh authentication of the session at at,
	// by method ([SessionMethodPassword] or [SessionMethodOIDC]).
	MarkAuthenticated(ctx context.Context, id string, at time.Time, method string, events ...audit.Event) error
	// LatestAuthentication returns when the user's most recent authentication
	// by method (a session's authenticated_at where authenticated_method is
	// method) happened, over every session of the user, and false when there
	// is none.
	LatestAuthentication(ctx context.Context, userID, method string) (time.Time, bool, error)
	// ListSessions returns the user's sessions, newest first.
	ListSessions(ctx context.Context, userID string) ([]Session, error)
	// DeleteSession deletes session id of userID: resource.ErrNotFound when the
	// user has no such session.
	DeleteSession(ctx context.Context, userID, id string, events ...audit.Event) error
	// DeleteOtherSessions deletes every session of userID except keep, then
	// writes events(ended) in the same transaction. ended, which it also
	// returns, counts the deleted sessions for which live is true. Other
	// users' sessions are never touched.
	DeleteOtherSessions(ctx context.Context, userID, keep string, live func(Session) bool, events func(ended int) []audit.Event) (int, error)
	// DeleteExpired deletes sessions past their absolute expiry (at or before
	// now) or idle since idleBefore.
	DeleteExpired(ctx context.Context, now, idleBefore time.Time) (int, error)
}

// Principals resolves the current principal of a user; users.Store implements
// it. It returns users.ErrDisabled or resource.ErrNotFound for a user who may
// not act.
type Principals interface {
	Principal(ctx context.Context, id string) (authz.Principal, error)
}

// Errors.
var (
	// ErrInvalidCredentials is the one answer to every failed password check:
	// unknown account, wrong password, no password set, disabled account.
	ErrInvalidCredentials = errors.New("the username or password is incorrect")
	// ErrInvalidSession: no such session, or it expired or was ended, or its
	// user can no longer act.
	ErrInvalidSession = errors.New("the session is not valid")
	// ErrPasswordSignInDisabled: auth.password.enabled is false, so passwords
	// are not checked at all; sign in with OIDC.
	ErrPasswordSignInDisabled = errors.New("password sign-in is disabled; sign in with single sign-on")
)

// RateLimitedError is returned while a sign-in limit is exhausted.
type RateLimitedError struct{ RetryAfter time.Duration }

func (e *RateLimitedError) Error() string {
	return "too many failed sign-in attempts; try again later"
}

// Service implements sign-in, sessions and re-authentication.
type Service struct {
	// cfg is the policy in force. It changes while the server runs
	// ([Service.Apply], ADR-0066 point 16): every operation reads it when it
	// needs it.
	cfg        atomic.Pointer[Config]
	store      Store
	principals Principals
	hasher     Hasher
	rec        audit.Recorder
	now        func() time.Time
	newID      func() string
	log        *slog.Logger
	accounts   *Limiter
	addresses  *Limiter
	// sealer seals TOTP secrets; nil disables enrolment (ErrTwoFactorUnavailable).
	sealer     Sealer
	challenges challenges
	// users creates accounts for OIDC provisioning; provision serialises it.
	users     UserCreator
	provision sync.Mutex
	// dummy is verified when there is no real hash to check, so every
	// failed sign-in costs one hash computation. It is made in NewService,
	// so no request pays for it.
	dummy string
	// policyLock, when set, runs a function with the stored sign-in policy
	// held ([Service.SetPolicyLock]).
	policyLock atomic.Pointer[PolicyLock]
}

// PolicyLock runs fn while nothing can change the stored sign-in policy, and
// passes it whether password sign-in is enabled in the policy stored at that
// moment (ledger serve: the runtime settings service's writes held).
type PolicyLock func(fn func(passwordEnabled bool) error) error

// SetPolicyLock makes the checks that depend on whether password sign-in is
// enabled run under lock (ADR-0066 point 19a): a user unlinking their
// single-sign-on identity then cannot interleave with a settings write that
// disables password sign-in, in either order. Nil removes it; the policy in
// memory is used then.
func (s *Service) SetPolicyLock(lock PolicyLock) {
	if lock == nil {
		s.policyLock.Store(nil)
		return
	}
	s.policyLock.Store(&lock)
}

// Options are the optional parts of a Service.
type Options struct {
	Now   func() time.Time
	NewID func() string
	// Logger receives device cookies that could not be issued (the sign-in
	// still succeeds); slog.Default when nil.
	Logger *slog.Logger
	// Sealer seals TOTP secrets (NewKEKSealer with TOTPPurpose). Without it,
	// TOTP cannot be enrolled or checked; recovery codes still work.
	Sealer Sealer
	// Users creates accounts when OIDC provisioning is enabled; required
	// then.
	Users UserCreator
}

// NewService returns a Service. rec records audit events that are not part
// of a change (failed attempts).
func NewService(cfg Config, st Store, principals Principals, hasher Hasher, rec audit.Recorder, o Options) (*Service, error) {
	if err := cfg.Validate(); err != nil {
		return nil, err
	}
	if st == nil || principals == nil || hasher == nil || rec == nil {
		return nil, errors.New("auth: store, principals, hasher and audit recorder are required")
	}
	if o.Now == nil {
		o.Now = time.Now
	}
	if o.NewID == nil {
		o.NewID = resource.NewID
	}
	if o.Logger == nil {
		o.Logger = slog.Default()
	}
	if cfg.OIDC.Provisioning && o.Users == nil {
		return nil, errors.New("auth: OIDC provisioning needs a user creator")
	}
	dummy, err := newDummyHash(hasher)
	if err != nil {
		return nil, err
	}
	s := &Service{store: st, principals: principals, hasher: hasher, rec: rec, now: o.Now, newID: o.NewID, log: o.Logger,
		accounts: NewLimiter(cfg.AccountLimit, DefaultLimiterKeys, o.Now), addresses: NewLimiter(cfg.AddressLimit, DefaultLimiterKeys, o.Now),
		sealer: o.Sealer, users: o.Users, dummy: dummy}
	s.cfg.Store(&cfg)
	return s, nil
}

// Config returns the policy in force.
func (s *Service) Config() Config { return *s.cfg.Load() }

// conf is [Service.Config] for the package's own reads.
func (s *Service) conf() *Config { return s.cfg.Load() }

// Apply puts a new policy in force without a restart (ADR-0066 point 16): the
// sign-in limits, session timeouts, re-authentication window, password
// policy, required second factor and the single-sign-on policy apply from the
// next request. Counted failures are kept under the new limits. A shorter
// absolute timeout ends sessions that are already older; a longer one never
// extends a session past the expiry it was issued with. Requests in flight
// finish with the policy they read. An invalid policy is refused and the
// policy in force stays.
func (s *Service) Apply(cfg Config) error {
	if err := cfg.Validate(); err != nil {
		return err
	}
	if cfg.OIDC.Provisioning && s.users == nil {
		return errors.New("auth: OIDC provisioning needs a user creator")
	}
	s.cfg.Store(&cfg)
	s.accounts.SetLimit(cfg.AccountLimit)
	s.addresses.SetLimit(cfg.AddressLimit)
	return nil
}

// SignInInput is a password sign-in attempt.
type SignInInput struct {
	Username string
	Password string
	// Address is the client address, UserAgent its User-Agent header.
	Address   string
	UserAgent string
	// DeviceToken is the browser's device cookie, if any ([DeviceCookie]).
	DeviceToken string
}

// Issued is a new session with its secrets. The secrets exist only here and
// in the response that sets them; the store keeps their hashes. When the
// password was right but the user has TOTP enabled, SecondFactor is set
// instead and there is no session yet ([Service.CompleteSignIn]).
type Issued struct {
	Session      Session
	Token        string
	CSRFToken    string
	SecondFactor *SecondFactorChallenge
	// DeviceToken is the browser's new device cookie, set by a complete
	// password sign-in, and DeviceExpiresAt its expiry. Empty when none
	// could be issued (the presented one, if any, then stays valid).
	DeviceToken     string
	DeviceExpiresAt time.Time
}

// normalizeUsername lower-cases a submitted username (usernames are lower
// case). A name longer than any username can be is not valid: it matches no
// account, and its rate-limit key is its first MaxUsername bytes, so the key
// stays bounded.
func normalizeUsername(u string) (name string, valid bool) {
	u = strings.ToLower(strings.TrimSpace(u))
	if len(u) > users.MaxUsername {
		return u[:users.MaxUsername], false
	}
	return u, true
}

func accountKey(username string) string { return "user:" + username }

// signInEvent is audit.SignIn, marked device=known when the attempt came
// from a known browser and so counted against its device cookie.
func signInEvent(actor audit.Actor, ok bool, method, reason string, at time.Time, device bool) audit.Event {
	ev := audit.SignIn(actor, ok, method, reason, at)
	if device {
		ev.Details["device"] = "known"
	}
	return ev
}

// attempt is a password check reserved in both limiters. It must end with
// failed or succeeded; done releases it otherwise (an error before the
// outcome was known), and does nothing after either.
type attempt struct {
	s               *Service
	accKey, addrKey string
	ended           bool
}

// begin reserves an attempt for the account and the address before any
// hashing, so concurrent requests count against the limits while in flight
// (ADR-0026). It returns a *RateLimitedError when either is blocked; the
// first refusal of a block is audited (reason locked_out).
func (s *Service) begin(accKey, addrKey string, audited func() error) (*attempt, error) {
	b1, r1, f1 := s.accounts.Begin(accKey)
	b2, r2, f2 := s.addresses.Begin(addrKey)
	if !b1 && !b2 {
		return &attempt{s: s, accKey: accKey, addrKey: addrKey}, nil
	}
	if !b1 {
		s.accounts.Release(accKey)
	}
	if !b2 {
		s.addresses.Release(addrKey)
	}
	if f1 || f2 {
		if err := audited(); err != nil {
			return nil, err
		}
	}
	return nil, &RateLimitedError{RetryAfter: max(r1, r2)}
}

// failed counts the attempt as a failure for the account and the address.
func (a *attempt) failed() {
	a.ended = true
	a.s.accounts.Confirm(a.accKey)
	a.s.addresses.Confirm(a.addrKey)
}

// succeeded clears the account's failures; the address keeps its count.
func (a *attempt) succeeded() {
	a.ended = true
	a.s.accounts.Release(a.accKey)
	a.s.accounts.Reset(a.accKey)
	a.s.addresses.Release(a.addrKey)
}

// passed releases the attempt without clearing the account's failures: the
// password was right but a second factor must follow, and only a complete
// sign-in clears the count. Otherwise a known password would reset the
// limit on second-factor guesses at will.
func (a *attempt) passed() {
	a.ended = true
	a.s.accounts.Release(a.accKey)
	a.s.addresses.Release(a.addrKey)
}

func (a *attempt) done() {
	if !a.ended {
		a.ended = true
		a.s.accounts.Release(a.accKey)
		a.s.addresses.Release(a.addrKey)
	}
}

func actorFor(c Credential, known bool) audit.Actor {
	if !known {
		return audit.Actor{Kind: audit.ActorAnonymous}
	}
	return audit.Actor{Kind: audit.ActorUser, UserID: c.UserID}
}

// verify checks pw against c's hash, or against the dummy hash when there
// is none, so every attempt costs one hash computation whatever the account.
// rehash reports that c's hash should be replaced ([Service.rehash]); the
// caller does that only for an account that may sign in, so a disabled
// account costs no extra work (no timing difference).
func (s *Service) verify(ctx context.Context, c Credential, known bool, pw string) (ok, rehash bool, err error) {
	hash := c.Hash
	if !known || hash == "" {
		hash = s.dummy
	}
	ok, rehash, err = s.hasher.Verify(ctx, hash, pw)
	if err != nil {
		return false, false, err
	}
	ok = ok && known && c.Hash != "" && len(pw) <= MaxPasswordBytes
	return ok, ok && rehash, nil
}

// rehash replaces c's hash, made with other parameters, after a successful
// password check. Best effort: a failed rehash leaves the old, still valid
// hash.
func (s *Service) rehash(ctx context.Context, c Credential, pw string) {
	if h, err := s.hasher.Hash(ctx, pw); err == nil {
		_ = s.store.ReplaceHash(ctx, c.UserID, c.Hash, h)
	}
}

// SignIn checks a username and password and starts a session. Every failure
// returns [ErrInvalidCredentials], whatever went wrong, after the same work
// (one lookup, one hash); a blocked account or address returns a
// *RateLimitedError before any hashing. The attempt is reserved in both
// limits before hashing, so concurrent attempts cannot exceed them.
// Successes and failures are audited (a failure never records the submitted
// username). For a user with TOTP enabled, a right password returns a
// second-factor challenge instead of a session; the password step is then
// not audited as a sign-in (the second step is).
//
// A valid device cookie of the account (in.DeviceToken) makes the attempt
// count against that cookie instead of the username: a known browser is
// exempt from the per-username lockout (decision D23-1b), never from the
// per-address limit, the password or the second factor. A complete sign-in
// issues a new device cookie in place of the presented one.
func (s *Service) SignIn(ctx context.Context, in SignInInput) (Issued, error) {
	if s.conf().PasswordSignInDisabled {
		return Issued{}, ErrPasswordSignInDisabled
	}
	username, valid := normalizeUsername(in.Username)
	accKey, addrKey := accountKey(username), AddressKey(in.Address)
	var cred Credential
	err := resource.ErrNotFound
	if valid {
		cred, err = s.store.CredentialByUsername(ctx, username)
	}
	known := err == nil
	if err != nil && !errors.Is(err, resource.ErrNotFound) {
		return Issued{}, err
	}
	now := s.now().UTC()
	device, isKnown, err := s.knownDevice(ctx, in.DeviceToken, cred.UserID, known, now)
	if err != nil {
		return Issued{}, err
	}
	if isKnown {
		accKey = deviceKey(device.ID)
	}
	at, err := s.begin(accKey, addrKey, func() error {
		return s.rec.Record(ctx, signInEvent(actorFor(cred, known), false, "password", "locked_out", now, isKnown))
	})
	if err != nil {
		return Issued{}, err
	}
	defer at.done()
	ok, rehash, err := s.verify(ctx, cred, known, in.Password)
	if err != nil {
		return Issued{}, err
	}
	if !ok || cred.Disabled {
		at.failed()
		reason := "invalid_credentials"
		if ok && cred.Disabled {
			reason = "account_disabled"
		}
		if err := s.rec.Record(ctx, signInEvent(actorFor(cred, known), false, "password", reason, now, isKnown)); err != nil {
			return Issued{}, err
		}
		return Issued{}, ErrInvalidCredentials
	}
	st, err := s.store.TwoFactor(ctx, cred.UserID)
	if err != nil {
		return Issued{}, err
	}
	if rehash {
		s.rehash(ctx, cred, in.Password)
	}
	if st.Enabled() {
		at.passed()
		exp := now.Add(ChallengeTTL)
		tok := s.challenges.add(now, &challenge{userID: cred.UserID, accKey: accKey, expires: exp, userAgent: in.UserAgent, method: SessionMethodPassword,
			deviceID: device.ID, knownDevice: isKnown})
		return Issued{SecondFactor: &SecondFactorChallenge{Token: tok, ExpiresAt: exp, Methods: []string{MethodTOTP, MethodRecoveryCode}}}, nil
	}
	at.succeeded()
	iss, err := s.startSession(ctx, cred.UserID, SessionMethodPassword, in.Address, in.UserAgent, now, now, signInEvent(actorFor(cred, true), true, "password", "", now, isKnown))
	if err != nil {
		return Issued{}, err
	}
	s.issueDevice(ctx, &iss, cred.UserID, device.ID, now)
	return iss, nil
}

// startSession creates a session for userID, started by method, and records
// ev with it. authAt is when the user last proved who they are (it starts the
// recent-authentication window): now for a password or a recovery link, the
// provider's auth_time for single sign-on.
func (s *Service) startSession(ctx context.Context, userID, method, address, userAgent string, now, authAt time.Time, ev audit.Event) (Issued, error) {
	// Expired sessions of anyone are removed here, so the table stays small
	// without a background job.
	if _, err := s.store.DeleteExpired(ctx, now, now.Add(-s.conf().IdleTimeout)); err != nil {
		return Issued{}, err
	}
	tok := newSecret()
	iss := Issued{Token: tok, CSRFToken: CSRFToken(tok)}
	iss.Session = Session{ID: s.newID(), UserID: userID, TokenHash: hashSecret(tok),
		CreatedAt: now, LastSeenAt: now, AuthenticatedAt: authAt, ExpiresAt: now.Add(s.conf().AbsoluteTimeout),
		UserAgent: clean(userAgent, 256), Address: clean(address, 64), Method: method, AuthMethod: method}
	if err := s.store.CreateSession(ctx, iss.Session, ev); err != nil {
		return Issued{}, err
	}
	return iss, nil
}

// touchEvery is how often LastSeenAt is written: a quarter of the idle
// timeout, at most a minute.
func (s *Service) touchEvery() time.Duration { return min(time.Minute, s.conf().IdleTimeout/4) }

// MaxTokenLength bounds a presented session or CSRF token.
const MaxTokenLength = 128

// Authenticate returns the session of token and its user's current principal
// (with SessionID and AuthTime set, and EnrollmentRequired when
// auth.require_2fa confines the user to enrolling a second factor). It returns [ErrInvalidSession] for an
// unknown, ended, idle or expired session, or a user who can no longer act;
// an expired session is deleted. Termination therefore takes effect on the
// next request: there is no cache.
func (s *Service) Authenticate(ctx context.Context, token string) (Session, authz.Principal, error) {
	if token == "" || len(token) > MaxTokenLength {
		return Session{}, authz.Principal{}, ErrInvalidSession
	}
	sess, err := s.store.SessionByTokenHash(ctx, hashSecret(token))
	if errors.Is(err, resource.ErrNotFound) {
		return Session{}, authz.Principal{}, ErrInvalidSession
	}
	if err != nil {
		return Session{}, authz.Principal{}, err
	}
	now := s.now().UTC()
	c := s.conf()
	sess.ExpiresAt = sess.expiresUnder(c.AbsoluteTimeout)
	if !now.Before(sess.ExpiresAt) || now.Sub(sess.LastSeenAt) >= c.IdleTimeout {
		if err := s.store.DeleteSession(ctx, sess.UserID, sess.ID); err != nil && !errors.Is(err, resource.ErrNotFound) {
			return Session{}, authz.Principal{}, err
		}
		return Session{}, authz.Principal{}, ErrInvalidSession
	}
	p, err := s.principals.Principal(ctx, sess.UserID)
	if errors.Is(err, users.ErrDisabled) || errors.Is(err, resource.ErrNotFound) {
		return Session{}, authz.Principal{}, ErrInvalidSession
	}
	if err != nil {
		return Session{}, authz.Principal{}, err
	}
	if now.Sub(sess.LastSeenAt) >= s.touchEvery() {
		if err := s.store.TouchSession(ctx, sess.ID, now); err != nil {
			return Session{}, authz.Principal{}, err
		}
		sess.LastSeenAt = now
	}
	if p.EnrollmentRequired, err = s.sessionConfined(ctx, sess); err != nil {
		return Session{}, authz.Principal{}, err
	}
	p.SessionID, p.AuthTime, p.AuthMethod = sess.ID, sess.AuthenticatedAt, sess.lastMethod()
	return sess, p, nil
}

// CSRFToken is the CSRF token of the session whose cookie token is
// sessionToken: HMAC-SHA256 keyed by the session token (OWASP's HMAC-based
// token pattern). A page on another origin cannot compute it without the
// HttpOnly cookie, the server needs no storage for it, and it changes with
// every session.
func CSRFToken(sessionToken string) string {
	m := hmac.New(sha256.New, []byte(sessionToken))
	m.Write([]byte("ledger csrf v1"))
	return base64.RawURLEncoding.EncodeToString(m.Sum(nil))
}

// VerifyCSRF reports, in constant time, whether csrf is the CSRF token of the
// session whose cookie token is sessionToken.
func VerifyCSRF(sessionToken, csrf string) bool {
	if sessionToken == "" || csrf == "" || len(csrf) > MaxTokenLength {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(CSRFToken(sessionToken)), []byte(csrf)) == 1
}

// Recent reports whether p proved its password within the re-authentication
// window. Only session principals can; API tokens are never "recent" and the
// HTTP layer exempts them by design (ADR-0026).
func (s *Service) Recent(p authz.Principal) bool {
	if p.Kind != authz.PrincipalUser || p.SessionID == "" || p.AuthTime.IsZero() {
		return false
	}
	age := s.now().Sub(p.AuthTime)
	return age >= -time.Minute && age < s.conf().ReauthWindow
}

// Reauthenticate checks the password of p's user again and, when it matches,
// marks the session as recently authenticated. Failures count towards the
// same limits as sign-in and return [ErrInvalidCredentials]; with a valid
// device cookie of p's user (deviceToken), they count against the cookie
// instead of the username, as for sign-in (decision D23-1b).
func (s *Service) Reauthenticate(ctx context.Context, p authz.Principal, password, address, deviceToken string) (time.Time, error) {
	if s.conf().PasswordSignInDisabled {
		return time.Time{}, ErrPasswordSignInDisabled
	}
	if p.Kind != authz.PrincipalUser || p.SessionID == "" {
		return time.Time{}, ErrInvalidSession
	}
	cred, err := s.store.CredentialByUser(ctx, p.UserID)
	if errors.Is(err, resource.ErrNotFound) {
		return time.Time{}, ErrInvalidSession
	}
	if err != nil {
		return time.Time{}, err
	}
	actor := audit.Actor{Kind: audit.ActorUser, UserID: p.UserID}
	ev := func(a audit.Action, d map[string]string, at time.Time) audit.Event {
		return audit.Event{Action: a, Actor: actor, TargetType: "user", TargetID: p.UserID, At: at, Details: d}
	}
	now := s.now().UTC()
	accKey, addrKey := accountKey(cred.Username), AddressKey(address)
	device, isKnown, err := s.knownDevice(ctx, deviceToken, cred.UserID, true, now)
	if err != nil {
		return time.Time{}, err
	}
	if isKnown {
		accKey = deviceKey(device.ID)
	}
	failure := func(reason string) map[string]string {
		d := map[string]string{"method": "password", "reason": reason}
		if isKnown {
			d["device"] = "known"
		}
		return d
	}
	at, err := s.begin(accKey, addrKey, func() error {
		return s.rec.Record(ctx, ev(audit.ReauthenticationFailed, failure("locked_out"), now))
	})
	if err != nil {
		return time.Time{}, err
	}
	defer at.done()
	ok, rehash, err := s.verify(ctx, cred, true, password)
	if err != nil {
		return time.Time{}, err
	}
	if !ok || cred.Disabled {
		at.failed()
		if err := s.rec.Record(ctx, ev(audit.ReauthenticationFailed, failure("invalid_credentials"), now)); err != nil {
			return time.Time{}, err
		}
		return time.Time{}, ErrInvalidCredentials
	}
	at.succeeded()
	if rehash {
		s.rehash(ctx, cred, password)
	}
	err = s.store.MarkAuthenticated(ctx, p.SessionID, now, SessionMethodPassword, ev(audit.Reauthenticated, map[string]string{"method": "password"}, now))
	if errors.Is(err, resource.ErrNotFound) {
		return time.Time{}, ErrInvalidSession
	}
	return now, err
}

// Who changed a password, for the audit entry.
const (
	ByUser          = "self"
	ByAdministrator = "administrator"
	ByHost          = "host"
)

// SetPassword sets the password of user target after checking the policy,
// and ends every session of that user except the caller's own current
// session (when the caller changes their own password). by is [ByUser],
// [ByAdministrator] or [ByHost]. It returns how many sessions ended. The
// policy error is a *PolicyError; an unknown user is resource.ErrNotFound.
func (s *Service) SetPassword(ctx context.Context, actor authz.Principal, system bool, target, password, by string) (int, error) {
	if err := s.conf().Policy.Check(password); err != nil {
		return 0, err
	}
	hash, err := s.hasher.Hash(ctx, password)
	if err != nil {
		return 0, err
	}
	keep := ""
	a := audit.System
	if !system {
		a = audit.ActorOf(actor)
		if actor.UserID == target && actor.SessionID != "" {
			keep = actor.SessionID
		}
	}
	now := s.now().UTC()
	return s.store.SetPassword(ctx, target, hash, keep, now, func(ended, revoked int) []audit.Event {
		return []audit.Event{{Action: audit.PasswordChanged, Actor: a, TargetType: "user", TargetID: target, At: now,
			Details: map[string]string{"by": by, "sessions_ended": strconv.Itoa(ended), "device_cookies_revoked": strconv.Itoa(revoked)}}}
	})
}

// live reports whether x has passed neither timeout in force at now.
func live(x Session, c *Config, now time.Time) bool {
	return now.Before(x.expiresUnder(c.AbsoluteTimeout)) && now.Sub(x.LastSeenAt) < c.IdleTimeout
}

// Sessions lists the active sessions of a user, newest first. Sessions past
// a timeout but not yet deleted are left out.
func (s *Service) Sessions(ctx context.Context, userID string) ([]Session, error) {
	all, err := s.store.ListSessions(ctx, userID)
	if err != nil {
		return nil, err
	}
	now := s.now().UTC()
	c := s.conf()
	out := all[:0]
	for _, x := range all {
		x.ExpiresAt = x.expiresUnder(c.AbsoluteTimeout)
		if live(x, c, now) {
			out = append(out, x)
		}
	}
	return out, nil
}

// EndSession ends session id of p's user: signing out when it is p's own
// session, terminating it otherwise. It takes effect on that session's next
// request. resource.ErrNotFound when the user has no such session.
func (s *Service) EndSession(ctx context.Context, p authz.Principal, id string) error {
	reason := "terminated"
	if id == p.SessionID {
		reason = "signed_out"
	}
	now := s.now().UTC()
	return s.store.DeleteSession(ctx, p.UserID, id, audit.Event{Action: audit.SessionEnded, Actor: audit.ActorOf(p),
		TargetType: "session", TargetID: id, At: now, Details: map[string]string{"reason": reason}})
}

// EndOtherSessions ends every session of p's user except the one p is
// signed in with, and returns how many it ended. Sessions past a timeout but
// not yet deleted are deleted too, but not counted: they had already ended and
// [Service.Sessions] does not list them. It is audited as one
// auth.other_sessions_ended entry on the user with the count, even when the
// count is zero. Each ended session fails on its next request. p must be a
// signed-in session: without a current session there is nothing to keep.
func (s *Service) EndOtherSessions(ctx context.Context, p authz.Principal) (int, error) {
	if p.Kind != authz.PrincipalUser || p.SessionID == "" {
		return 0, errors.New("auth: ending other sessions needs a signed-in session")
	}
	now := s.now().UTC()
	c := s.conf()
	return s.store.DeleteOtherSessions(ctx, p.UserID, p.SessionID, func(x Session) bool { return live(x, c, now) }, func(ended int) []audit.Event {
		return []audit.Event{{Action: audit.OtherSessionsEnded, Actor: audit.ActorOf(p), TargetType: "user", TargetID: p.UserID, At: now,
			Details: map[string]string{"sessions_ended": strconv.Itoa(ended)}}}
	})
}

func newSecret() string {
	b := make([]byte, 32)
	_, _ = rand.Read(b) // never fails (Go 1.24+)
	return base64.RawURLEncoding.EncodeToString(b)
}

func hashSecret(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:])
}

// clean keeps at most n bytes of valid, printable UTF-8.
func clean(s string, n int) string {
	var b strings.Builder
	for _, r := range s {
		if r == utf8.RuneError || r < 0x20 || r == 0x7f {
			continue
		}
		if b.Len()+utf8.RuneLen(r) > n {
			break
		}
		b.WriteRune(r)
	}
	return b.String()
}
