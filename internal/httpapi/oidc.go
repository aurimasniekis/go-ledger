package httpapi

import (
	"errors"
	"html/template"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/config"
	"github.com/aurimasniekis/go-ledger/internal/domain/auth"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
	"github.com/aurimasniekis/go-ledger/internal/logging"
	"github.com/aurimasniekis/go-ledger/internal/oidc"
)

// Single sign-on with one OpenID Connect provider (task A6, ADR-0033).
//
// The browser legs (authorize, callback, recovery sign-in, the sign-in page
// redirect) answer with redirects, never JSON: a failure sends the browser to
// the sign-in page, or back where a link or re-authentication started, with
// an error code in the query (oidc_error, recovery_error). The JSON routes
// (methods, link status, starting a link or a re-authentication) follow the
// API's usual rules.

// Paths of the single-sign-on routes.
const (
	OIDCPath          = AuthPath + "/oidc"
	OIDCAuthorizePath = OIDCPath + "/authorize"
	// SignInPagePath is the UI's sign-in page. When password sign-in is
	// disabled, the server answers it with a redirect to the provider.
	SignInPagePath = "/sign-in"
	// OIDCCookie binds an authorization request to the browser that started
	// it: it holds the request's state. SameSite=Lax, not Strict, because the
	// callback is a top-level navigation from the provider's site.
	OIDCCookie = "__Host-ledger_oidc"
)

// OIDCRelyingParty is the protocol side ([oidc.Client]).
type OIDCRelyingParty interface {
	AuthCodeURL(r *http.Request, a oidc.AuthRequest) (string, error)
	Exchange(r *http.Request, code, verifier string, want oidc.Expect) (oidc.Identity, error)
}

// OIDCSource gives the single sign-on in force for each request. It changes
// while the server runs when the oidc settings group is written (ADR-0066
// point 16): [LiveOIDC]. A plain *OIDCDeps is a source that never changes.
type OIDCSource interface {
	// Current returns the single sign-on in force; nil when it is off.
	Current() *OIDCDeps
}

// LiveOIDC is an [OIDCSource] that can be replaced while the server runs.
// Each request reads it once and keeps what it read.
type LiveOIDC struct{ p atomic.Pointer[OIDCDeps] }

// NewLiveOIDC returns a LiveOIDC holding d (nil: off).
func NewLiveOIDC(d *OIDCDeps) *LiveOIDC {
	l := &LiveOIDC{}
	l.Set(d)
	return l
}

// Current returns the single sign-on in force; nil when it is off.
func (l *LiveOIDC) Current() *OIDCDeps {
	if l == nil {
		return nil
	}
	return l.p.Load()
}

// Set puts d in force (nil turns single sign-on off). Requests already
// running finish with what they read.
func (l *LiveOIDC) Set(d *OIDCDeps) { l.p.Store(d) }

// OIDCDeps configure single sign-on; nil (or a nil Client) means it is not
// configured, and its routes answer 404 (browser routes: a redirect with
// oidc_error=not_configured).
type OIDCDeps struct {
	Client       OIDCRelyingParty
	Transactions *oidc.Transactions
	// Name is the provider's name shown on the sign-in page.
	Name string
	// AuthorizeLimit counts anonymous sign-in starts per client address, so
	// they cannot evict pending transactions. Nil uses a default.
	AuthorizeLimit *auth.Limiter
}

// Current makes a fixed *OIDCDeps an [OIDCSource]; a nil one is off.
func (d *OIDCDeps) Current() *OIDCDeps { return d }

// DefaultAuthorizeLimit is 20 sign-in starts per address per minute.
var DefaultAuthorizeLimit = auth.Limit{Max: 20, Window: time.Minute}

// RelyingParty adapts an [oidc.Client] to [OIDCRelyingParty].
func RelyingParty(c *oidc.Client) OIDCRelyingParty { return relyingParty{c} }

type relyingParty struct{ c *oidc.Client }

func (p relyingParty) AuthCodeURL(r *http.Request, a oidc.AuthRequest) (string, error) {
	return p.c.AuthCodeURL(r.Context(), a)
}

func (p relyingParty) Exchange(r *http.Request, code, verifier string, want oidc.Expect) (oidc.Identity, error) {
	return p.c.Exchange(r.Context(), code, verifier, want)
}

// Error codes put in the oidc_error query parameter of a failed browser leg.
const (
	oidcErrNotConfigured = "not_configured"
	oidcErrUnavailable   = "provider_unavailable"
	oidcErrState         = "invalid_state"
	oidcErrDenied        = "access_denied"
	oidcErrResponse      = "invalid_response"
	oidcErrNotLinked     = "not_linked"
	oidcErrSignIn        = "sign_in_failed"
	oidcErrAlreadyLinked = "already_linked"
	oidcErrSession       = "session_ended"
	oidcErrMismatch      = "identity_mismatch"
	oidcErrInternal      = "internal_error"
	oidcErrRateLimited   = "rate_limited"
)

// returnPath reads a same-origin path to come back to: it must start with
// one slash, not lead into /api, and hold no control characters. Anything
// else becomes "/".
func returnPath(s string) string {
	if s == "" || len(s) > 512 || s[0] != '/' || strings.HasPrefix(s, "//") || strings.HasPrefix(s, "/\\") ||
		strings.ContainsAny(s, "\\\r\n\t") || s == "/api" || strings.HasPrefix(s, "/api/") {
		return "/"
	}
	for _, r := range s {
		if r < 0x20 || r == 0x7f {
			return "/"
		}
	}
	u, err := url.Parse(s)
	if err != nil || u.Scheme != "" || u.Host != "" || u.Fragment != "" {
		return "/"
	}
	return s
}

// withQuery appends key=value to the path p.
func withQuery(p, key, value string) string {
	u, err := url.Parse(p)
	if err != nil {
		u = &url.URL{Path: "/"}
	}
	q := u.Query()
	q.Set(key, value)
	u.RawQuery = q.Encode()
	return u.String()
}

func redirect(w http.ResponseWriter, r *http.Request, to string) {
	noStore(w)
	// The callback URL holds the authorization code: never leak it onwards.
	w.Header().Set("Referrer-Policy", "no-referrer")
	http.Redirect(w, r, to, http.StatusSeeOther)
}

func setOIDCCookie(w http.ResponseWriter, state string) {
	http.SetCookie(w, &http.Cookie{Name: OIDCCookie, Value: state, Path: "/", MaxAge: int(oidc.TransactionTTL / time.Second),
		Secure: true, HttpOnly: true, SameSite: http.SameSiteLaxMode})
}

func clearOIDCCookie(w http.ResponseWriter) {
	http.SetCookie(w, &http.Cookie{Name: OIDCCookie, Value: "", Path: "/", MaxAge: -1, Secure: true, HttpOnly: true, SameSite: http.SameSiteLaxMode})
}

type authorizationJSON struct {
	AuthorizationURL string `json:"authorization_url"`
}

type signInMethodsJSON struct {
	Password struct {
		Enabled bool `json:"enabled"`
	} `json:"password"`
	OIDC struct {
		Enabled      bool    `json:"enabled"`
		Name         *string `json:"name"`
		AuthorizeURL *string `json:"authorize_url"`
	} `json:"oidc"`
}

type oidcLinkJSON struct {
	Configured bool       `json:"configured"`
	Linked     bool       `json:"linked"`
	Provider   *string    `json:"provider"`
	Subject    *string    `json:"subject"`
	Email      *string    `json:"email"`
	CreatedAt  *time.Time `json:"created_at"`
	LastUsedAt *time.Time `json:"last_used_at"`
}

// oidcState is the single sign-on one request works with.
type oidcState struct {
	d          *OIDCDeps
	configured bool
	name       string
	limit      *auth.Limiter
}

func registerOIDC(s *Server, svc *auth.Service, src OIDCSource) {
	// The fallback start limit is shared by every single sign-on put in force
	// without one of its own.
	fallbackLimit := auth.NewLimiter(DefaultAuthorizeLimit, auth.DefaultLimiterKeys, nil)
	// current reads the single sign-on in force once per request: the
	// configuration can change while the server runs (ADR-0066 point 16).
	current := func() oidcState {
		var d *OIDCDeps
		if src != nil {
			d = src.Current()
		}
		if d == nil || d.Client == nil || d.Transactions == nil || !svc.Config().OIDC.Enabled {
			return oidcState{}
		}
		st := oidcState{d: d, configured: true, name: d.Name, limit: d.AuthorizeLimit}
		if st.limit == nil {
			st.limit = fallbackLimit
		}
		return st
	}
	log := func(r *http.Request, msg string, args ...any) {
		logging.FromContext(r.Context()).InfoContext(r.Context(), msg, args...)
	}

	// begin stores a transaction and answers with the provider's URL: as a
	// redirect (sign-in) or as JSON (link and re-authentication, started by
	// the UI with a CSRF-protected request).
	begin := func(d *OIDCDeps, w http.ResponseWriter, r *http.Request, t oidc.Transaction) (string, error) {
		state, t := d.Transactions.Begin(t)
		u, err := d.Client.AuthCodeURL(r, oidc.AuthRequest{State: state, Nonce: t.Nonce, Verifier: t.Verifier, Reauth: t.Mode == oidc.ModeReauth})
		if err != nil {
			d.Transactions.Take(state, state)
			return "", err
		}
		setOIDCCookie(w, state)
		return u, nil
	}

	s.HandleAPI("GET "+AuthPath+"/methods", Public(), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		o := current()
		var out signInMethodsJSON
		out.Password.Enabled = !svc.Config().PasswordSignInDisabled
		if o.configured {
			out.OIDC.Enabled = true
			u := OIDCAuthorizePath
			out.OIDC.Name, out.OIDC.AuthorizeURL = &o.name, &u
		}
		WriteJSON(w, http.StatusOK, out)
	}))

	s.HandleAPI("GET "+OIDCAuthorizePath, Public(), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		o := current()
		fail := withQuery(SignInPagePath, "oidc_error", oidcErrNotConfigured)
		if !o.configured {
			redirect(w, r, fail)
			return
		}
		// Anonymous and cheap to call, so every start counts against the
		// caller's address (not only failures): a flood cannot push pending
		// sign-ins out of the transaction store.
		key := auth.AddressKey(s.ClientAddress(r))
		if blocked, retry, _ := o.limit.Begin(key); blocked {
			w.Header().Set("Retry-After", strconv.Itoa(int(retry/time.Second)+1))
			redirect(w, r, withQuery(SignInPagePath, "oidc_error", oidcErrRateLimited))
			return
		}
		o.limit.Confirm(key)
		u, err := begin(o.d, w, r, oidc.Transaction{Mode: oidc.ModeSignIn, ReturnTo: returnPath(r.URL.Query().Get("return_to"))})
		if err != nil {
			logging.FromContext(r.Context()).WarnContext(r.Context(), "single sign-on: the identity provider is unavailable", "error", err.Error())
			redirect(w, r, withQuery(SignInPagePath, "oidc_error", oidcErrUnavailable))
			return
		}
		redirect(w, r, u)
	}))

	s.HandleAPI("GET "+config.OIDCCallbackPath, Public(), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		o := current()
		q := r.URL.Query()
		var cookie string
		if c, err := r.Cookie(OIDCCookie); err == nil {
			cookie = c.Value
		}
		clearOIDCCookie(w)
		if !o.configured {
			redirect(w, r, withQuery(SignInPagePath, "oidc_error", oidcErrNotConfigured))
			return
		}
		t, ok := o.d.Transactions.Take(q.Get("state"), cookie)
		if !ok {
			// Unknown, expired, replayed, or started in another browser.
			log(r, "single sign-on: callback with an unknown or replayed state")
			redirect(w, r, withQuery(SignInPagePath, "oidc_error", oidcErrState))
			return
		}
		back := func(code string) {
			if t.Mode == oidc.ModeSignIn {
				redirect(w, r, withQuery(SignInPagePath, "oidc_error", code))
				return
			}
			redirect(w, r, withQuery(t.ReturnTo, "oidc_error", code))
		}
		if e := q.Get("error"); e != "" {
			log(r, "single sign-on: the identity provider returned an error", "mode", t.Mode, "provider_error", truncateASCII(e, 64))
			back(oidcErrDenied)
			return
		}
		id, err := o.d.Client.Exchange(r, q.Get("code"), t.Verifier, oidc.Expect{Nonce: t.Nonce, Started: t.CreatedAt, Reauth: t.Mode == oidc.ModeReauth})
		var ve *oidc.ValidationError
		switch {
		case errors.As(err, &ve):
			logging.FromContext(r.Context()).WarnContext(r.Context(), "single sign-on: the identity provider's response was rejected", "mode", t.Mode, "check", ve.Check, "error", err.Error())
			if t.Mode == oidc.ModeSignIn {
				if err := svc.OIDCResponseRejected(r.Context()); err != nil {
					back(oidcErrInternal)
					return
				}
			}
			back(oidcErrResponse)
			return
		case errors.Is(err, oidc.ErrUnavailable):
			logging.FromContext(r.Context()).WarnContext(r.Context(), "single sign-on: the identity provider is unavailable", "error", err.Error())
			back(oidcErrUnavailable)
			return
		case err != nil:
			logging.FromContext(r.Context()).ErrorContext(r.Context(), "single sign-on: callback failed", "error", err.Error())
			back(oidcErrInternal)
			return
		}
		ident := auth.OIDCIdentity{Issuer: id.Issuer, Subject: id.Subject, Email: id.Email, PreferredUsername: id.PreferredUsername, Name: id.Name, AuthTime: id.AuthTime}
		switch t.Mode {
		case oidc.ModeSignIn:
			iss, err := svc.SignInOIDC(r.Context(), auth.OIDCSignInInput{Identity: ident, Address: s.ClientAddress(r), UserAgent: r.UserAgent()})
			switch {
			case errors.Is(err, auth.ErrOIDCNotLinked):
				back(oidcErrNotLinked)
			case errors.Is(err, auth.ErrInvalidCredentials):
				back(oidcErrSignIn)
			case err != nil:
				logging.FromContext(r.Context()).ErrorContext(r.Context(), "single sign-on: sign-in failed", "error", err.Error())
				back(oidcErrInternal)
			case iss.SecondFactor != nil:
				// The challenge goes in the fragment, which browsers never send
				// to a server nor put in a Referer header. The marker in the query
				// lets GET /sign-in tell this page from a bare visit.
				// The page the user was heading for travels in the query; the SPA
				// re-validates it before following it.
				next := ""
				if t.ReturnTo != "/" {
					next = "&redirect=" + url.QueryEscape(t.ReturnTo)
				}
				redirect(w, r, SignInPagePath+"?step="+signInStepSecondFactor+next+"#second_factor="+url.QueryEscape(iss.SecondFactor.Token))
			default:
				setSessionCookie(w, iss.Token, iss.Session.ExpiresAt, iss.Session.ExpiresAt.Sub(iss.Session.CreatedAt))
				redirect(w, r, t.ReturnTo)
			}
		case oidc.ModeLink:
			_, err := svc.LinkOIDC(r.Context(), t.UserID, t.SessionID, ident)
			switch {
			case errors.Is(err, auth.ErrOIDCAlreadyLinked):
				back(oidcErrAlreadyLinked)
			case errors.Is(err, auth.ErrInvalidSession):
				back(oidcErrSession)
			case err != nil:
				logging.FromContext(r.Context()).ErrorContext(r.Context(), "single sign-on: linking failed", "error", err.Error())
				back(oidcErrInternal)
			default:
				redirect(w, r, withQuery(t.ReturnTo, "oidc", "linked"))
			}
		case oidc.ModeReauth:
			_, err := svc.ReauthenticateOIDC(r.Context(), t.UserID, t.SessionID, ident, t.CreatedAt)
			switch {
			case errors.Is(err, auth.ErrOIDCIdentityMismatch):
				back(oidcErrMismatch)
			case errors.Is(err, auth.ErrInvalidSession):
				back(oidcErrSession)
			case err != nil:
				logging.FromContext(r.Context()).ErrorContext(r.Context(), "single sign-on: re-authentication failed", "error", err.Error())
				back(oidcErrInternal)
			default:
				redirect(w, r, withQuery(t.ReturnTo, "oidc", "reauthenticated"))
			}
		default:
			back(oidcErrInternal)
		}
	}))

	// The user's link. It is shown even when single sign-on is no longer
	// configured, so a stale link stays visible.
	s.HandleAPI("GET "+OIDCPath+"/link", SessionOnly(), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		o := current()
		p := principal(r)
		out := oidcLinkJSON{Configured: o.configured}
		l, err := svc.OIDCLinkOf(r.Context(), p.UserID)
		switch {
		case errors.Is(err, resource.ErrNotFound):
		case err != nil:
			WriteError(w, r, err)
			return
		default:
			out.Linked, out.Subject, out.CreatedAt, out.LastUsedAt = true, &l.Subject, &l.CreatedAt, l.LastUsedAt
			if l.Email != "" {
				out.Email = &l.Email
			}
			if o.configured {
				out.Provider = &o.name
			}
		}
		noStore(w)
		WriteJSON(w, http.StatusOK, out)
	}))

	// Linking starts here, with a recent password (or OIDC) check; the
	// browser then goes to authorization_url and comes back to the callback.
	s.HandleAPI("POST "+OIDCPath+"/link", SessionOnly().WithRecentAuth(), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		o := current()
		if !o.configured {
			WriteError(w, r, NotFound(auth.ErrOIDCNotConfigured.Error()))
			return
		}
		ret, err := returnBody(r)
		if err != nil {
			WriteError(w, r, err)
			return
		}
		p := principal(r)
		if _, err := svc.OIDCLinkOf(r.Context(), p.UserID); err == nil {
			WriteError(w, r, Conflict(auth.ErrOIDCAlreadyLinked.Error()))
			return
		} else if !errors.Is(err, resource.ErrNotFound) {
			WriteError(w, r, err)
			return
		}
		u, err := begin(o.d, w, r, oidc.Transaction{Mode: oidc.ModeLink, UserID: p.UserID, SessionID: p.SessionID, ReturnTo: ret})
		if err != nil {
			WriteError(w, r, Unavailable("the identity provider is unavailable", err))
			return
		}
		noStore(w)
		WriteJSON(w, http.StatusOK, authorizationJSON{AuthorizationURL: u})
	}))

	s.HandleAPI("DELETE "+OIDCPath+"/link", SessionOnly().WithRecentAuth(), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		err := svc.UnlinkOIDC(r.Context(), principal(r), false, "")
		if errors.Is(err, resource.ErrNotFound) {
			WriteError(w, r, NotFound("no single-sign-on link"))
			return
		}
		if err != nil {
			WriteError(w, r, authError(w, err, http.StatusForbidden))
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}))

	// Re-authentication with the provider, for users who sign in with OIDC
	// (and the only way when password sign-in is disabled).
	s.HandleAPI("POST "+OIDCPath+"/reauthenticate", SessionOnly().DuringEnrollment(), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		o := current()
		if !o.configured {
			WriteError(w, r, NotFound(auth.ErrOIDCNotConfigured.Error()))
			return
		}
		ret, err := returnBody(r)
		if err != nil {
			WriteError(w, r, err)
			return
		}
		p := principal(r)
		if _, err := svc.OIDCLinkOf(r.Context(), p.UserID); errors.Is(err, resource.ErrNotFound) {
			WriteError(w, r, Conflict("the account has no single-sign-on link"))
			return
		} else if err != nil {
			WriteError(w, r, err)
			return
		}
		u, err := begin(o.d, w, r, oidc.Transaction{Mode: oidc.ModeReauth, UserID: p.UserID, SessionID: p.SessionID, ReturnTo: ret})
		if err != nil {
			WriteError(w, r, Unavailable("the identity provider is unavailable", err))
			return
		}
		noStore(w)
		WriteJSON(w, http.StatusOK, authorizationJSON{AuthorizationURL: u})
	}))

	// Break-glass (decision D16): a one-time sign-in issued on the host with
	// ledger auth recovery-sign-in. The token is in the query so the printed
	// link works in any browser; Ledger never logs query strings. The GET
	// changes nothing: it shows a confirmation page, so a link previewer or URL
	// scanner cannot consume the token. The page posts the token (in the
	// body) to the same path, which consumes it on first use; a request from
	// another origin is refused.
	s.HandleAPI("GET "+AuthPath+"/recovery-sign-in", Public(), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		noStore(w)
		// same-origin, not no-referrer: a form POST from a no-referrer page sends
		// Origin: null, which browsers without Sec-Fetch-Site would have refused
		// by the cross-origin check. Nothing leaves the origin either way.
		w.Header().Set("Referrer-Policy", "same-origin")
		w.Header().Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'")
		w.Header().Set("X-Frame-Options", "DENY")
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_ = recoveryPage.Execute(w, struct{ Token, Action string }{r.URL.Query().Get("token"), AuthPath + "/recovery-sign-in"})
	}))

	s.HandleAPI("POST "+AuthPath+"/recovery-sign-in", Public(), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if err := crossOrigin.Check(r); err != nil {
			WriteError(w, r, csrfFailed())
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, 1<<10)
		if err := r.ParseForm(); err != nil {
			redirect(w, r, withQuery(SignInPagePath, "recovery_error", "invalid_or_expired"))
			return
		}
		iss, err := svc.RecoverySignIn(r.Context(), auth.RecoverySignInInput{Token: r.PostForm.Get("token"), Address: s.ClientAddress(r), UserAgent: r.UserAgent()})
		if err != nil {
			if !errors.Is(err, auth.ErrInvalidCredentials) {
				logging.FromContext(r.Context()).ErrorContext(r.Context(), "recovery sign-in failed", "error", err.Error())
			}
			redirect(w, r, withQuery(SignInPagePath, "recovery_error", "invalid_or_expired"))
			return
		}
		setSessionCookie(w, iss.Token, iss.Session.ExpiresAt, iss.Session.ExpiresAt.Sub(iss.Session.CreatedAt))
		redirect(w, r, "/")
	}))

	// The UI's sign-in page goes straight to the provider when password
	// sign-in is disabled, unless it is showing the outcome of an attempt.
	s.Handle("GET "+SignInPagePath, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		o := current()
		q := r.URL.Query()
		if o.configured && svc.Config().PasswordSignInDisabled && !q.Has("oidc_error") && !q.Has("recovery_error") && q.Get("step") != signInStepSecondFactor {
			to := OIDCAuthorizePath
			// The UI writes the way back as redirect; links and scripts use return_to. Both must stay inside Ledger.
			ret := returnPath(q.Get("return_to"))
			if ret == "/" {
				ret = returnPath(q.Get("redirect"))
			}
			if ret != "/" {
				to = withQuery(to, "return_to", ret)
			}
			redirect(w, r, to)
			return
		}
		if s.ui != nil {
			s.ui.ServeHTTP(w, r)
			return
		}
		WriteError(w, r, NotFound("no such resource"))
	}))
}

// signInStepSecondFactor marks /sign-in?step=second_factor, the page where the
// UI takes the second step after the provider. The marker is visible to the
// server (the fragment is not), so the page is served instead of redirected.
const signInStepSecondFactor = "second_factor"

// recoveryPage asks the person holding a recovery link to confirm the
// sign-in. It is plain HTML with no script, so it works before the UI loads.
// It has the look of the UI's sign-in page: its colours are copied from
// web/src/index.css under the same names (TestRecoveryPageColours compares
// them). Without a script it follows the system's theme, not the one chosen
// in Ledger.
var recoveryPage = template.Must(template.New("recovery").Parse(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><meta name="color-scheme" content="light dark"><title>Ledger recovery sign-in</title>
<style>
:root{--background:#edf1f6;--foreground:#15233a;--surface:#ffffff;--border:#e1e7ef;--muted-foreground:#556378;--primary:#2f4f86;--primary-foreground:#ffffff;--ring:#2f4f86}
@media (prefers-color-scheme:dark){:root{--background:#08131f;--foreground:#e3e9f2;--surface:#0f1e2e;--border:#1e3348;--muted-foreground:#a6b4c6;--primary:#8fb4ff;--primary-foreground:#08131f;--ring:#eef3fb}}
*{box-sizing:border-box}
body{margin:0;background:var(--background);color:var(--foreground);font:.875rem/1.25rem ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:27rem;margin:0 auto;padding:clamp(1rem,12vh,7.5rem) 1rem 2rem}
.brand{display:flex;align-items:center;justify-content:center;gap:.75rem;margin:0 0 1.5rem;font-size:1.375rem;line-height:1.75rem;font-weight:600}
.brand span{display:grid;place-items:center;width:2.75rem;height:2.75rem;border-radius:12px;background:var(--primary);color:var(--primary-foreground)}
.brand svg{width:1.5rem;height:1.5rem}
.card{background:var(--surface);border:1px solid var(--border);border-radius:16px;box-shadow:0 8px 24px -12px rgb(0 0 0/.15);padding:2rem min(2rem,6vw)}
h1{margin:0;font-size:1.375rem;line-height:1.75rem;font-weight:600}
.card p{margin:.5rem 0 1.25rem;color:var(--muted-foreground)}
button{width:100%;min-height:2.75rem;padding:.375rem 1rem;border:0;border-radius:12px;background:var(--primary);color:var(--primary-foreground);font:inherit;font-weight:500;cursor:pointer}
button:focus-visible{outline:2px solid var(--ring);outline-offset:2px}
</style></head>
<body><main><p class="brand"><span aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2v4M16 2v4"/><rect width="18" height="18" x="3" y="4" rx="2"/><path d="M3 10h18M9 16l2 2 4-4"/></svg></span>Ledger</p>
<div class="card"><h1>Recovery sign-in</h1>
<p>This one-time link signs you in to Ledger without a password or second factor. Continue only if you issued it on the host. It stops working once used.</p>
<form method="post" action="{{.Action}}"><input type="hidden" name="token" value="{{.Token}}"><button type="submit">Sign in</button></form>
</div></main></body></html>`))

// returnBody reads an optional {"return_to": "/path"} body.
func returnBody(r *http.Request) (string, error) {
	if r.ContentLength == 0 {
		return "/", nil
	}
	var in struct {
		ReturnTo string `json:"return_to"`
	}
	if err := DecodeJSON(r, &in); err != nil {
		return "", err
	}
	return returnPath(in.ReturnTo), nil
}

func truncateASCII(s string, n int) string {
	var b strings.Builder
	for i := 0; i < len(s) && b.Len() < n; i++ {
		if c := s[i]; c >= 0x20 && c < 0x7f {
			b.WriteByte(c)
		}
	}
	return b.String()
}
