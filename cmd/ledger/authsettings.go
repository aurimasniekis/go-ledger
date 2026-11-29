package main

import (
	"context"
	"errors"
	"log/slog"
	"slices"
	"sync"
	"time"

	"github.com/aurimasniekis/go-ledger/internal/config"
	"github.com/aurimasniekis/go-ledger/internal/domain/auth"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
	domsettings "github.com/aurimasniekis/go-ledger/internal/domain/settings"
	"github.com/aurimasniekis/go-ledger/internal/httpapi"
	"github.com/aurimasniekis/go-ledger/internal/oidc"
	"github.com/aurimasniekis/go-ledger/internal/settings"
)

// oidcSecretKey is the configuration key of the OIDC client secret.
const oidcSecretKey = "auth.oidc.client_secret"

// applyError is an applier's failure with a stable code for the group's
// apply state (ADR-0066 point 17). The cause is logged, never shown.
type applyError struct {
	code string
	err  error
}

func (e *applyError) Error() string {
	if e.err == nil {
		return e.code
	}
	return e.code + ": " + e.err.Error()
}
func (e *applyError) Unwrap() error     { return e.err }
func (e *applyError) ApplyCode() string { return e.code }

// liveOIDCDeps builds single sign-on from a settings snapshot: nil when it is
// off. The client secret is read through Snapshot.Secret, so a stored secret
// that does not open is a *settings.SecretUnreadableError and never falls
// back to another source (ADR-0066 point 12). prev, the single sign-on in
// force, hands over its pending sign-ins and its start limit, so a change
// that keeps the provider does not break a sign-in in progress ([bindAuth]
// drops the pending sign-ins when the issuer or client ID changes).
func liveOIDCDeps(snap *settings.Snapshot, prev *httpapi.OIDCDeps, now func() time.Time) (*httpapi.OIDCDeps, config.AuthOIDC, error) {
	c := snap.Config().Auth.OIDC
	if !c.Enabled {
		return nil, c, nil
	}
	secret, err := snap.Secret(oidcSecretKey)
	if err != nil {
		return nil, c, err
	}
	c.ClientSecret = secret
	d, err := oidcDeps(c, now)
	if err != nil || d == nil {
		return nil, c, err
	}
	if prev != nil {
		d.Transactions, d.AuthorizeLimit = prev.Transactions, prev.AuthorizeLimit
	}
	return d, c, nil
}

// policyLock serialises the auth service's password-dependent checks (a user
// unlinking their single-sign-on identity) with the settings writes, and
// reads whether password sign-in is enabled from the snapshot in force under
// it, which is the stored policy while the writes are held (ADR-0066 point
// 19a, review finding F4).
func policyLock(svc *settings.Service) auth.PolicyLock {
	return func(fn func(passwordEnabled bool) error) error {
		return svc.Exclusive(func(snap *settings.Snapshot) error {
			return fn(snap.Config().Auth.Password.Enabled)
		})
	}
}

// discoverOIDC checks the provider's discovery document now (oidc.Client.Discover).
func discoverOIDC(ctx context.Context, c config.AuthOIDC) error {
	cl, err := newOIDCClient(c, nil)
	if err != nil {
		return err
	}
	return cl.Discover(ctx)
}

// bindAuth makes the auth and oidc settings groups live (ADR-0066 point 16):
// after a write commits, the sign-in limits, session timeouts,
// re-authentication window, password policy and required second factor apply
// from the next request, and single sign-on is rebuilt from the new snapshot
// (it comes back without a restart once an unreadable client secret is written
// again). A rebuild that fails leaves the setting stored and the group failed
// (point 17): single sign-on is then off, not the previous instance, and
// discovery is checked so an unreachable provider shows as failed at once.
// The returned function removes both subscriptions.
func bindAuth(svc *settings.Service, a *auth.Service, live *httpapi.LiveOIDC, discover func(context.Context, config.AuthOIDC) error, now func() time.Time, log *slog.Logger) (cancel func()) {
	applyPolicy := func(snap *settings.Snapshot) error {
		if err := a.Apply(authConfig(snap.Config().Auth)); err != nil {
			log.Error("the sign-in settings could not be applied; the previous ones stay in force", "error", err.Error())
			return &applyError{code: "auth_invalid", err: err}
		}
		return nil
	}
	c1 := svc.Subscribe(func(_ context.Context, snap *settings.Snapshot) error {
		if err := applyPolicy(snap); err != nil {
			return err
		}
		log.Info("sign-in settings applied")
		return nil
	}, "auth")
	// Pending sign-ins are handed to the rebuilt single sign-on only while
	// the issuer and client ID stay the same (C-S5-guard-scope): a sign-in
	// started with another issuer or client is dropped, not left to fail its
	// callback. The start limit is always kept.
	var mu sync.Mutex
	last := svc.Snapshot().Config().Auth.OIDC
	c2 := svc.Subscribe(func(ctx context.Context, snap *settings.Snapshot) error {
		if err := applyPolicy(snap); err != nil {
			return err
		}
		next := snap.Config().Auth.OIDC
		mu.Lock()
		same := last.Issuer == next.Issuer && last.ClientID == next.ClientID
		last = next
		mu.Unlock()
		d, c, err := liveOIDCDeps(snap, live.Current(), now)
		if err == nil && d != nil && !same {
			d.Transactions = oidc.NewTransactions(now)
		}
		if err != nil {
			live.Set(nil)
			var ue *domsettings.SecretUnreadableError
			if errors.As(err, &ue) {
				log.Warn("single sign-on is off: the stored OIDC client secret does not open with the configured key-encryption key", "key", oidcSecretKey)
				return &applyError{code: settings.CodeSecretUnreadable, err: err}
			}
			log.Error("single sign-on is off: it could not be rebuilt from the new settings", "error", err.Error())
			return &applyError{code: "oidc_invalid", err: err}
		}
		live.Set(d)
		if d == nil {
			log.Info("single sign-on settings applied", "enabled", false)
			return nil
		}
		if discover != nil {
			if err := discover(ctx, c); err != nil {
				log.Warn("single sign-on settings applied, but the provider's discovery failed; sign-ins fail until it answers", "provider", c.Name, "error", err.Error())
				return &applyError{code: "discovery_failed", err: err}
			}
		}
		log.Info("single sign-on settings applied", "enabled", true, "provider", c.Name)
		return nil
	}, "oidc")
	return func() { c1(); c2() }
}

// Field names of the usable-OIDC check.
const (
	keyPasswordEnabled = "auth.password.enabled"
	keyOIDCIssuer      = "auth.oidc.issuer"
)

// changedCredentials lists the credential members a write changes: the
// effective client_id, redirect_url and scopes, and the client secret when the
// write sets or clears it (a secret is never compared).
func changedCredentials(w settings.WriteContext) []string {
	b, a := w.Before.Auth.OIDC, w.After.Auth.OIDC
	var out []string
	if b.ClientID != a.ClientID {
		out = append(out, "auth.oidc.client_id")
	}
	if slices.Contains(w.Changed, oidcSecretKey) {
		out = append(out, oidcSecretKey)
	}
	if b.RedirectURL != a.RedirectURL {
		out = append(out, "auth.oidc.redirect_url")
	}
	if !slices.Equal(b.Scopes, a.Scopes) {
		out = append(out, "auth.oidc.scopes")
	}
	return out
}

// signInChanged reports whether a write changes what single sign-on is usable
// by: whether it is on, its issuer, its client credentials or provisioning.
// Its name, require_2fa and clock_skew do not decide who can sign in.
func signInChanged(w settings.WriteContext) bool {
	b, a := w.Before.Auth.OIDC, w.After.Auth.OIDC
	return b.Enabled != a.Enabled || b.Issuer != a.Issuer || b.Provisioning != a.Provisioning ||
		len(changedCredentials(w)) > 0
}

// signInGuard is the usable-OIDC check of ADR-0066 point 19a (as amended by
// control decisions C-S5-19a-provisioning, C-S5-credentials and
// C-S5-guard-scope). It checks a write to the auth or oidc group that turns
// password sign-in off, or that changes the effective single sign-on (see
// [signInChanged]) while password sign-in stays off. Other writes (timeouts,
// limits, require_2fa) and turning passwords back on are not checked, so an
// unreachable provider does not block them. A checked write is accepted only
// when single sign-on is usable by the person writing it, so the write cannot
// lock everyone out:
//
//   - it changes none of the client credentials (client_id, client_secret,
//     redirect_url, scopes): discovery cannot check them, so a change while
//     password sign-in is off is 409 passwords_required_for_credential_change.
//     Only a write that leaves password sign-in on escapes it; since
//     auth.password.enabled is in the auth group and the credentials in the
//     oidc group, that means turning passwords on first (C-S5-credentials);
//   - the effective oidc group is enabled, valid (the settings service has
//     validated the whole configuration already) and its client secret opens;
//   - the acting person (a token acts as its owner) has an identity linked for
//     the effective issuer; provisioning does not count, since it gives a new
//     identity a new account, not the caller's rights;
//   - from a session, the recent authentication behind the write is a single
//     sign-on (an OIDC sign-in or an OIDC re-authentication), not a password
//     or a recovery link: the password about to be disabled cannot authorise
//     its own removal;
//   - when the credentials were changed through the API, the person (a token's
//     owner) has authenticated with single sign-on after the last change
//     (C-S5-rotation-proof): the proof step of the rotation;
//   - discovery against the effective issuer succeeds, inside the request,
//     before the commit (checked last, only when everything else holds).
//
// The settings service runs the guard again inside the write transaction
// (WriteContext.InTx): the link is read again there, so an unlink committed
// while discovery ran refuses the write; discovery is not repeated.
//
// A failure is 400 validation_failed naming auth.password.enabled and the
// other fields involved. The environment (for example
// LEDGER_AUTH_PASSWORD_ENABLED=true and a restart) and "ledger auth
// recovery-sign-in" stay the way back; host commands are not guarded.
func signInGuard(a *auth.Service, stamp func(context.Context) (domsettings.CredentialStamp, error), discover func(context.Context, config.AuthOIDC) error, log *slog.Logger) settings.Guard {
	return func(ctx context.Context, w settings.WriteContext) error {
		after := w.After.Auth
		if after.Password.Enabled {
			return nil
		}
		if !w.Before.Auth.Password.Enabled && !signInChanged(w) {
			return nil
		}
		if creds := changedCredentials(w); len(creds) > 0 {
			re := &domsettings.RefusalError{Code: string(httpapi.CodePasswordsRequiredForCredentialChange),
				Message: "the single sign-on client credentials cannot change while password sign-in is disabled: " +
					"the provider cannot confirm them before the change is stored. Enable password sign-in first (auth.password.enabled true), " +
					"change the credentials, sign in or re-authenticate with single sign-on to check them, then disable password sign-in again (ADR-0066 point 19a)"}
			for _, k := range creds {
				re.Fields = append(re.Fields, domsettings.FieldError{Field: k, Message: "cannot change while password sign-in is disabled"})
			}
			return re
		}
		o := after.OIDC
		fes := []domsettings.FieldError{{Field: keyPasswordEnabled,
			Message: "can only be false while single sign-on is usable by you: otherwise this write could lock everyone out (ADR-0066 point 19a)"}}
		// One entry per field: a second problem with the same field (the
		// password switch is named by several checks) extends its message.
		problems := 0
		bad := func(key, msg string) {
			problems++
			for i := range fes {
				if fes[i].Field == key {
					fes[i].Message += "; " + msg
					return
				}
			}
			fes = append(fes, domsettings.FieldError{Field: key, Message: msg})
		}
		refuse := func() error { return &domsettings.ValidationError{Fields: fes} }
		if !o.Enabled {
			bad("auth.oidc.enabled", "must be true while password sign-in is disabled")
			return refuse()
		}
		if slices.Contains(w.Unreadable, oidcSecretKey) {
			bad(oidcSecretKey, "the stored client secret does not open with the configured key-encryption key; write it again first")
			return refuse()
		}
		if o.ClientSecret == "" {
			bad(oidcSecretKey, "required while password sign-in is disabled")
			return refuse()
		}
		p := w.Principal
		if p.UserID == "" {
			bad(keyPasswordEnabled, "the write names no person or token to check single sign-on for")
		} else {
			l, err := a.OIDCLinkOf(ctx, p.UserID)
			switch {
			case errors.Is(err, resource.ErrNotFound):
				bad(keyOIDCIssuer, "your account (a token's owner) has no single-sign-on identity linked: link one for this issuer first (provisioning does not count: it creates another account)")
			case err != nil:
				return err
			case l.Issuer != o.Issuer:
				bad(keyOIDCIssuer, "your account's (a token's owner's) single-sign-on identity is linked for another issuer: link one for this issuer first (provisioning does not count: it creates another account)")
			}
		}
		if p.SessionID != "" && (p.AuthMethod != auth.SessionMethodOIDC || !a.Recent(p)) {
			bad(keyPasswordEnabled, "from a session, the recent authentication must be a single sign-on: sign in with it, or re-authenticate with it (POST /api/v1/auth/oidc/reauthenticate), then repeat the write")
		}
		// The rotation's proof step (C-S5-rotation-proof): the credentials
		// were changed through the API at some point, and discovery cannot
		// check them, so the person writing must have authenticated with
		// single sign-on after the last such change. That shows the stored
		// client_id, secret, redirect URL and scopes work.
		if p.UserID != "" && problems == 0 {
			st, err := stamp(ctx)
			if err != nil {
				return err
			}
			if !st.At.IsZero() {
				var at time.Time
				if p.SessionID != "" {
					at = p.AuthTime // the session checks above made it an OIDC authentication
				} else if t, ok, err := a.LatestOIDCAuthentication(ctx, p.UserID); err != nil {
					return err
				} else if ok {
					at = t
				}
				if !at.After(st.At) {
					for _, k := range st.Keys {
						bad(k, "changed after your last single sign-on authentication")
					}
					bad(keyPasswordEnabled, "sign in with single sign-on after the credential change first (sign in again, or re-authenticate with POST /api/v1/auth/oidc/reauthenticate), to show the changed client credentials work, then repeat the write")
				}
			}
		}
		if problems > 0 {
			return refuse()
		}
		if w.InTx {
			return nil
		}
		if err := discover(ctx, o); err != nil {
			log.Warn("a settings write that leaves password sign-in disabled was refused: the provider's discovery failed", "issuer", o.Issuer, "error", err.Error())
			bad(keyOIDCIssuer, "discovery against this issuer failed: the provider must answer, name exactly this issuer and support PKCE with S256")
			return refuse()
		}
		return nil
	}
}
