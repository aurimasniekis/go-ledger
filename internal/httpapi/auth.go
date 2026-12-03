package httpapi

import (
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"

	"github.com/aurimasniekis/go-ledger/internal/domain/audit"
	"github.com/aurimasniekis/go-ledger/internal/domain/authz"
	"github.com/aurimasniekis/go-ledger/internal/logging"
)

// Access is what an API route requires (ADR-0021). Every /api route declares
// one when it is registered ([Server.HandleAPI]); there is no default, so a
// route cannot be added without deciding who may call it.
type Access struct {
	kind  accessKind
	grant authz.Grant
	// anyOf: the principal must hold at least one of the first nAny grants
	// ([RequiresAny]); grant is then unset. An array keeps Access comparable.
	anyOf [maxAnyOf]authz.Grant
	nAny  int
	// recent: a signed-in user must have proved their password within the
	// re-authentication window (ADR-0026). API tokens are exempt by design.
	recent bool
	// enrollment: the route stays reachable for a session confined to
	// enrolling a second factor (auth.require_2fa, ADR-0030).
	enrollment bool
	// writer: the principal's role must hold a write grant, so the read-only
	// role is refused ([Access.ForWritingRoles]).
	writer bool
	// root: the sensitive-write gate of ADR-0066 point 19 ([Access.WithRootToken],
	// [Access.WithSensitiveMembers]).
	root rootMode
	// sensitive lists the sensitive members of a members-mode route, keyed
	// by the value of its path parameter (AnyKey for a route without one).
	// A pointer keeps Access comparable.
	sensitive *sensitiveMembers
}

type sensitiveMembers struct{ byKey map[string][]string }

const maxAnyOf = 4

type rootMode int

const (
	rootNone rootMode = iota
	// rootAll: every write on the route is sensitive.
	rootAll
	// rootMembers: a write is sensitive when it names (or resets) one of
	// the route's sensitive members; the handler decides.
	rootMembers
)

// AnyKey is the key of [Access.WithSensitiveMembers] for a route whose
// sensitive members do not depend on a path parameter.
const AnyKey = "*"

type accessKind int

const (
	accessGrant accessKind = iota + 1
	accessAuthenticated
	accessPublic
	accessSession
	accessSessionOrTokenCreator
	accessToken
)

// Requires is a route that needs grant g. The principal must hold it (a write
// grant also allows reading the same resource).
func Requires(g authz.Grant) Access {
	if !g.Valid() {
		panic(fmt.Sprintf("httpapi: route requires unknown grant %q", g.String()))
	}
	return Access{kind: accessGrant, grant: g}
}

// RequiresAny is a route that needs at least one of the grants gs (a write
// grant also allows reading the same resource). The handler may narrow it
// further, as the settings routes do with each group's own grant (ADR-0066
// point 18). OpenAPI's x-ledger-access lists the grants joined by "|".
func RequiresAny(gs ...authz.Grant) Access {
	if len(gs) < 2 || len(gs) > maxAnyOf {
		panic("httpapi: RequiresAny needs two to four grants; use Requires for one")
	}
	for _, g := range gs {
		if !g.Valid() {
			panic(fmt.Sprintf("httpapi: route requires unknown grant %q", g.String()))
		}
	}
	a := Access{kind: accessGrant, nAny: len(gs)}
	copy(a.anyOf[:], gs)
	return a
}

// Authenticated is a route any signed-in principal may call, whatever its
// grants (for example, who am I). It never changes shared state.
func Authenticated() Access { return Access{kind: accessAuthenticated} }

// Public is a route anyone may call without credentials (the API description,
// sign-in itself).
func Public() Access { return Access{kind: accessPublic} }

// SessionOnly is a route for a user signed in with a session cookie, acting
// on their own session or credentials (sign-out, their session list, their
// password), whatever their role. API tokens are refused with 403: a token has
// no session and cannot prove a password. It is the one access rule besides a
// write grant that may guard a state-changing method, because it only ever
// touches the caller's own sign-in state (ADR-0026).
func SessionOnly() Access { return Access{kind: accessSession} }

// SessionOrTokenCreator is [SessionOnly] that also admits the one kind of API
// token allowed to create tokens: a root token of the root account (decision
// D25, authz.Principal.CanCreateTokens). Every other token is refused with
// 403 before the handler runs or anything is audited. It guards token
// creation only (POST /auth/tokens); the token service checks the same rule
// again from current data.
func SessionOrTokenCreator() Access { return Access{kind: accessSessionOrTokenCreator} }

// TokenOnly is a route for a caller that authenticated with an API token (the
// MCP endpoint, ADR-0038): sessions are refused with 403, and no grant is
// checked here. The route itself does nothing with data: every operation it
// carries is dispatched to a Requires route, which checks its grant (and audits
// a token write) exactly as a direct call would. It may guard POST, because the
// operations inside decide whether state changes. A request on it is not
// recorded as token.write_used: the audited step is the inner write.
func TokenOnly() Access { return Access{kind: accessToken} }

// WithRecentAuth returns a with the requirement that a signed-in user proved
// their password recently (POST /auth/reauthenticate). Requests made with an
// API token are exempt: tokens skip interactive steps by design, and their
// state-changing requests are audited as token.write_used.
func (a Access) WithRecentAuth() Access {
	a.recent = true
	return a
}

// RecentAuth reports whether the route requires recent authentication.
func (a Access) RecentAuth() bool { return a.recent }

// WithRootToken returns a with every write on the route sensitive (ADR-0066
// point 19): an API token must be the root token of the root account (403
// root_token_required), a session needs recent authentication (declare
// [Access.WithRecentAuth] too), and a call through MCP is refused whatever
// the token. Checked before the handler runs. OpenAPI: x-ledger-root-token:
// true.
func (a Access) WithRootToken() Access {
	a.root = rootAll
	return a
}

// WithSensitiveMembers returns a with the sensitive-write gate applied by
// member (ADR-0066 point 19): a write is sensitive when it names one of the
// listed members, or a reset removes a stored one, and the handler then calls
// [Server.SensitiveWrite]. byKey maps the value of the route's path parameter
// (a settings group) to its sensitive members; [AnyKey] serves a route
// without one. OpenAPI: x-ledger-root-token: members, and
// x-ledger-sensitive-members lists them (an object keyed like byKey, or an
// array for AnyKey). Recent authentication follows the same rule, so
// x-ledger-recent-auth stays false on such a route.
func (a Access) WithSensitiveMembers(byKey map[string][]string) Access {
	a.root = rootMembers
	m := make(map[string][]string, len(byKey))
	for k, v := range byKey {
		m[k] = slices.Clone(v)
	}
	a.sensitive = &sensitiveMembers{byKey: m}
	return a
}

// RootToken is the route's sensitive-write mode as OpenAPI's
// x-ledger-root-token documents it: true (every write), "members", or nil.
func (a Access) RootToken() any {
	switch a.root {
	case rootAll:
		return true
	case rootMembers:
		return "members"
	}
	return nil
}

// SensitiveMembers returns a copy of a members-mode route's sensitive
// members, keyed as given to [Access.WithSensitiveMembers].
func (a Access) SensitiveMembers() map[string][]string {
	if a.sensitive == nil {
		return nil
	}
	out := make(map[string][]string, len(a.sensitive.byKey))
	for k, v := range a.sensitive.byKey {
		out[k] = slices.Clone(v)
	}
	return out
}

// ForWritingRoles returns a with the requirement that the principal's role
// holds at least one write grant: the read-only role is refused with 403
// before the handler runs or anything is audited. Only [SessionOnly] routes
// may be marked; a grant route already says what it needs. OpenAPI:
// x-ledger-writing-roles-only: true.
func (a Access) ForWritingRoles() Access {
	a.writer = true
	return a
}

// WritingRolesOnly reports whether the route refuses a role without a write
// grant (OpenAPI x-ledger-writing-roles-only).
func (a Access) WritingRolesOnly() bool { return a.writer }

func roleWrites(r authz.Role) bool {
	return slices.ContainsFunc(r.Grants(), func(g authz.Grant) bool { return g.Action == authz.ActionWrite })
}

// DuringEnrollment returns a with the route reachable by a session whose user
// must enrol a second factor first (auth.require_2fa). Every other non-public
// route refuses such a session with 403 two_factor_enrollment_required. Only
// [SessionOnly] routes may be marked: enrolment, the current session,
// re-authentication and sign-out (ADR-0030).
func (a Access) DuringEnrollment() Access {
	a.enrollment = true
	return a
}

// AllowedDuringEnrollment reports whether the route is reachable during
// required enrolment (OpenAPI x-ledger-during-enrollment).
func (a Access) AllowedDuringEnrollment() bool { return a.enrollment }

// Grant returns the required grant, if the route requires exactly one. A
// [RequiresAny] route has none: see [Access.Grants].
func (a Access) Grant() (authz.Grant, bool) {
	return a.grant, a.kind == accessGrant && a.nAny == 0
}

// Grants returns the grants of which the principal must hold one: the one
// grant of [Requires], the grants of [RequiresAny], or none.
func (a Access) Grants() []authz.Grant {
	switch {
	case a.kind != accessGrant:
		return nil
	case a.nAny > 0:
		return slices.Clone(a.anyOf[:a.nAny])
	}
	return []authz.Grant{a.grant}
}

// allows reports whether p holds one of the route's grants.
func (a Access) allows(p authz.Principal) bool {
	for _, g := range a.Grants() {
		if p.Allows(g) {
			return true
		}
	}
	return false
}

// String is the access as documented in OpenAPI's x-ledger-access: the grant
// ("users:write"), "authenticated" or "public".
func (a Access) String() string {
	switch a.kind {
	case accessGrant:
		parts := make([]string, 0, a.nAny+1)
		for _, g := range a.Grants() {
			parts = append(parts, g.String())
		}
		return strings.Join(parts, "|")
	case accessAuthenticated:
		return "authenticated"
	case accessPublic:
		return "public"
	case accessSession:
		return "session"
	case accessSessionOrTokenCreator:
		return "session-or-root-token"
	case accessToken:
		return "token"
	}
	return "invalid"
}

// Authenticator finds the principal of a request: a session cookie (task A2),
// an API token (task A4). It returns [ErrNoCredentials] when the request
// carries none of its kind, [ErrInvalidCredentials] when it carries some that
// are wrong, expired, revoked or belong to a disabled user, and any other error
// when it could not decide (the request then fails with 500). It must build the
// principal from current data on every request, so role changes, disabling and
// revocation take effect on the next request.
type Authenticator interface {
	Authenticate(r *http.Request) (authz.Principal, error)
}

// AuthenticatorFunc adapts a function to [Authenticator].
type AuthenticatorFunc func(r *http.Request) (authz.Principal, error)

// Authenticate calls f.
func (f AuthenticatorFunc) Authenticate(r *http.Request) (authz.Principal, error) { return f(r) }

// CSRFVerifier is implemented by an authenticator whose credentials a browser
// sends by itself (a session cookie). For every state-changing request of a
// user principal, the server asks the authenticator that produced it to check
// the request's CSRF token; an authenticator without this method cannot
// authorize such requests at all (fail closed).
type CSRFVerifier interface {
	VerifyCSRF(r *http.Request, p authz.Principal) bool
}

// Authentication outcomes.
var (
	ErrNoCredentials      = errors.New("no credentials")
	ErrInvalidCredentials = errors.New("invalid credentials")
)

// WithAuthenticators sets the authenticators tried, in order, for every API
// route that is not [Public]. Without any, such routes answer 401.
func WithAuthenticators(a ...Authenticator) Option {
	return func(s *Server) { s.authn = append(s.authn, a...) }
}

// WithRecentAuth sets the check behind [Access.WithRecentAuth] for user
// principals (auth.Service.Recent). Without it, such routes refuse every user
// principal with 403 reauthentication_required (fail closed).
func WithRecentAuth(recent func(authz.Principal) bool) Option {
	return func(s *Server) { s.recentAuth = recent }
}

// crossOrigin rejects browser requests that come from another origin, using
// the Sec-Fetch-Site and Origin headers (net/http's CrossOriginProtection).
// Requests without either header (non-browser clients) pass; the CSRF token
// still guards cookie-authenticated writes.
var crossOrigin = http.NewCrossOriginProtection()

func safeMethod(m string) bool { return m == http.MethodGet || m == http.MethodHead }

// checkAccess panics on an access rule that would let a reader change state:
// an unsafe method guarded only by a read grant or by Authenticated (which any
// read-only user or narrow token passes). A state-changing route a signed-in
// principal must reach whatever its grants (sign-out, task A2) will need an
// explicit, named exception here.
func checkAccess(method string, a Access) {
	if a.kind == 0 {
		panic("httpapi: API route without an access rule; use Requires, Authenticated or Public")
	}
	if a.recent && a.kind != accessGrant && a.kind != accessSession && a.kind != accessSessionOrTokenCreator {
		panic("httpapi: recent authentication applies to grant and session routes only")
	}
	if a.enrollment && a.kind != accessSession {
		panic("httpapi: only session routes may be reachable during required two-factor enrolment")
	}
	if a.writer && a.kind != accessSession {
		panic("httpapi: only session routes may be limited to roles with a write grant")
	}
	if a.kind == accessAuthenticated && !safeMethod(method) {
		panic(fmt.Sprintf("httpapi: %s route is Authenticated: state-changing routes must require a write grant", method))
	}
	for _, g := range a.Grants() {
		if !safeMethod(method) && g.Action != authz.ActionWrite {
			panic(fmt.Sprintf("httpapi: %s route guarded by %s: state-changing routes must require a write grant", method, g))
		}
	}
	switch {
	case a.root != rootNone && (safeMethod(method) || a.kind != accessGrant):
		panic("httpapi: the sensitive-write gate applies to state-changing grant routes only")
	case a.root == rootAll && !a.recent:
		panic("httpapi: a root-token route must also require recent authentication (ADR-0066 point 19)")
	case a.root == rootMembers && (a.recent || a.sensitive == nil || len(a.sensitive.byKey) == 0):
		panic("httpapi: a sensitive-members route lists its members and leaves recent authentication to the member rule")
	}
}

// SensitiveWrite is the gate of ADR-0066 point 19 for a write that is
// sensitive: from a session it needs recent authentication (403
// reauthentication_required), from an API token the root token of the root
// account (403 root_token_required), and it is never available through MCP
// (403 forbidden), whatever the client does. what names the write for the
// message ("changing auth.require_2fa"). A [Access.WithSensitiveMembers]
// handler calls it when the request turns out to be sensitive; a
// [Access.WithRootToken] route gets it before the handler runs. It is meant
// to be reused by every route with sensitive writes (rules, bank
// applications, consents).
func (s *Server) SensitiveWrite(r *http.Request, what string) error {
	p, _ := authz.FromContext(r.Context())
	if viaOf(r) == audit.ViaMCP {
		return Forbidden(what + " is a sensitive write: it is not available through MCP; use a signed-in session or the root token directly")
	}
	switch p.Kind {
	case authz.PrincipalToken:
		if !p.CanCreateTokens {
			return rootTokenRequired(what)
		}
	case authz.PrincipalUser:
		if s.recentAuth == nil || !s.recentAuth(p) {
			return reauthRequired()
		}
	default:
		return Forbidden(what + " needs a signed-in session or the root token")
	}
	return nil
}

// authorize wraps h so it runs only for a principal allowed by a.
func (s *Server) authorize(pattern string, a Access, h http.Handler) http.Handler {
	if a.kind == accessPublic {
		return h
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p, by, err := s.authenticate(r)
		switch {
		case errors.Is(err, ErrNoCredentials):
			w.Header().Set("WWW-Authenticate", `Bearer realm="ledger"`)
			WriteError(w, r, Unauthenticated("authentication required"))
			return
		case errors.Is(err, ErrInvalidCredentials):
			w.Header().Set("WWW-Authenticate", `Bearer realm="ledger", error="invalid_token"`)
			WriteError(w, r, Unauthenticated("invalid credentials"))
			return
		case err != nil:
			WriteError(w, r, Internal(err))
			return
		}
		if a.kind == accessSession && (p.Kind != authz.PrincipalUser || p.SessionID == "") {
			WriteError(w, r, Forbidden("this requires a signed-in session; API tokens cannot use it"))
			return
		}
		if a.writer && !roleWrites(p.Role) {
			WriteError(w, r, Forbidden("the "+string(p.Role)+" role cannot do this; it needs a role with a write grant"))
			return
		}
		if a.kind == accessToken && p.Kind != authz.PrincipalToken {
			WriteError(w, r, Forbidden("this requires an API token; sessions cannot use it"))
			return
		}
		isSession := p.Kind == authz.PrincipalUser && p.SessionID != ""
		isCreator := p.Kind == authz.PrincipalToken && p.CanCreateTokens
		if a.kind == accessSessionOrTokenCreator && !isSession && !isCreator {
			WriteError(w, r, Forbidden("this requires a signed-in session or a root token of the root account; other API tokens cannot create tokens"))
			return
		}
		// Required 2FA (ADR-0030): a session whose user has not enrolled a
		// second factor reaches only the routes marked DuringEnrollment.
		if p.EnrollmentRequired && !a.enrollment {
			WriteError(w, r, enrollmentRequired())
			return
		}
		// CSRF (ADR-0026): every state-changing request of a signed-in user
		// must come from Ledger's own origin and carry the session's CSRF
		// token. Bearer-token requests are exempt by design: a browser never
		// attaches them on its own.
		if !safeMethod(r.Method) && p.Kind == authz.PrincipalUser {
			v, ok := by.(CSRFVerifier)
			if err := crossOrigin.Check(r); err != nil || !ok || !v.VerifyCSRF(r, p) {
				logging.FromContext(r.Context()).InfoContext(r.Context(), "csrf check failed", "user_id", p.UserID)
				WriteError(w, r, csrfFailed())
				return
			}
		}
		if a.kind == accessGrant && !a.allows(p) {
			want := a.String()
			logging.FromContext(r.Context()).InfoContext(r.Context(), "permission denied",
				"principal_kind", string(p.Kind), "user_id", p.UserID, "grant", want)
			if a.nAny > 0 {
				want = strings.ReplaceAll(want, "|", " or ")
			}
			WriteError(w, r, Forbidden("this requires the "+want+" grant"))
			return
		}
		if a.recent && p.Kind == authz.PrincipalUser && (s.recentAuth == nil || !s.recentAuth(p)) {
			WriteError(w, r, reauthRequired())
			return
		}
		if a.root == rootAll {
			if err := s.SensitiveWrite(r.WithContext(authz.WithPrincipal(r.Context(), p)), "this write"); err != nil {
				WriteError(w, r, err)
				return
			}
		}
		if a.kind != accessToken && !s.auditTokenWrite(w, r, p, pattern) {
			return
		}
		h.ServeHTTP(w, r.WithContext(authz.WithPrincipal(r.Context(), p)))
	})
}

// authenticate returns the principal and the authenticator that found it.
func (s *Server) authenticate(r *http.Request) (authz.Principal, Authenticator, error) {
	for _, a := range s.authn {
		p, err := a.Authenticate(r)
		if errors.Is(err, ErrNoCredentials) {
			continue
		}
		if err != nil {
			return authz.Principal{}, nil, err
		}
		if p.Kind == "" || p.UserID == "" {
			return authz.Principal{}, nil, errors.New("httpapi: authenticator returned an empty principal")
		}
		return p, a, nil
	}
	return authz.Principal{}, nil, ErrNoCredentials
}
