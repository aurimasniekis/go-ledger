package httpapi

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"

	"github.com/aurimasniekis/go-ledger/internal/domain/auth"
	"github.com/aurimasniekis/go-ledger/internal/domain/resource"
	"github.com/aurimasniekis/go-ledger/internal/logging"
	"github.com/aurimasniekis/go-ledger/internal/redact"
)

// Code is a stable, machine-readable error code. Clients may switch on it; the
// set only grows, and a code's meaning never changes.
type Code string

const (
	CodeValidation      Code = "validation_failed"      // 400/422: the request is malformed or a field is invalid
	CodeUnauthenticated Code = "unauthenticated"        // 401: no or invalid credentials
	CodeForbidden       Code = "forbidden"              // 403: authenticated but not allowed
	CodeConflict        Code = "conflict"               // 409: the request conflicts with current state
	CodeRateLimited     Code = "rate_limited"           // 429
	CodeUnavailable     Code = "dependency_unavailable" // 503: a required dependency is down
	CodeInternal        Code = "internal_error"         // 500: unexpected; details are in the server log
	CodeNotFound        Code = "not_found"              // 404
	CodeTooLarge        Code = "payload_too_large"      // 413
	CodeMethod          Code = "method_not_allowed"     // 405
	CodePrecondition    Code = "precondition_required"  // 428: a write did not say which version it applies to
	CodeVersionConflict Code = "version_conflict"       // 409: the write was based on a stale version; carries reconciliation
	CodeUnsupportedType Code = "unsupported_media_type" // 415: the request body's media type is not accepted here
	// CodeInvalidCredentials: a username and password (sign-in, 401) or a
	// password (re-authentication, 403: the session stays valid) did not
	// match. The same answer for every reason (ADR-0026).
	CodeInvalidCredentials Code = "invalid_credentials"
	CodeCSRF               Code = "csrf_failed" // 403: a cookie-authenticated write without the session's CSRF token, or from another origin
	// CodeSignedInUserChanged: 409, the request names another user in
	// X-Ledger-User than its session cookie's. Nothing was read or changed
	// (ADR-0117).
	CodeSignedInUserChanged      Code = "signed_in_user_changed"
	CodeReauthRequired           Code = "reauthentication_required"    // 403: the action needs a recent password check (POST /auth/reauthenticate)
	CodeRootTokenRequired        Code = "root_token_required"          // 403: only a root token of the root account may do this with a token (D32)
	CodeDeferralCurrency         Code = "deferral_plan_currency"       // 409: a terms edit would change the currency of an occurrence with an active deferral plan
	CodeBankApplicationNameInUse Code = "bank_application_name_in_use" // 409: bank connections already record this application name with another mode or environment
	CodePendingTerms             Code = "pending_terms_change"         // 409: a commitment terms edit is refused because an earlier edit takes effect later
	// CodeEnrollmentRequired: 403, auth.require_2fa is on and the signed-in
	// user has not enrolled a second factor; only enrolment, the current
	// session, re-authentication and sign-out are reachable (ADR-0030).
	CodeEnrollmentRequired Code = "two_factor_enrollment_required"
	// CodeInvalidSecondFactor: a TOTP or recovery code did not match, was
	// malformed or was already used (401 at sign-in, 400 when confirming an
	// enrolment). The same answer for every reason.
	CodeInvalidSecondFactor Code = "invalid_second_factor"
	CodeEvidenceRequired    Code = "payment_evidence_required" // 409: a "paid" status override for an occurrence with no payment evidence
	// CodeOccurrenceCancelled: 409, a payment, match or status override for a
	// cancelled occurrence (D31).
	CodeOccurrenceCancelled Code = "occurrence_cancelled"
	// CodeNotLeftOver refuses removing an occurrence that a change of schedule
	// did not leave over: 409.
	CodeNotLeftOver Code = "occurrence_not_left_over"
	// CodePasswordSignInDisabled: 403, auth.password.enabled is false, so
	// password sign-in and password re-authentication are refused; use
	// single sign-on (ADR-0033).
	CodePasswordSignInDisabled Code = "password_sign_in_disabled"
	// Starting a background job by hand (ADR-0125), all 409.
	CodeJobRunning      Code = "job_running"       // the job already runs
	CodeJobNeedsCount   Code = "job_needs_count"   // send the number of items to run for
	CodeJobNotStartable Code = "job_not_startable" // the job is not started by hand
	CodeJobUnavailable  Code = "job_unavailable"   // what the job needs is off or not set up
)

// ErrorBody is the JSON error envelope sent for every non-2xx API response.
type ErrorBody struct {
	Code    Code   `json:"code"`
	Message string `json:"message"`
	Field   string `json:"field,omitempty"`
	// Errors lists every invalid field of a validation error that found more
	// than one problem (Field and Message repeat the first). Absent otherwise.
	Errors    []FieldDetail `json:"errors,omitempty"`
	RequestID string        `json:"request_id"`
	// Reconciliation is present on a version conflict (409) only.
	Reconciliation *Reconciliation `json:"reconciliation,omitempty"`
	// Reclassification is present on a reclassification_required (409) only.
	Reclassification *Reclassification `json:"reclassification,omitempty"`
	// SortingRules are the rules that stand in the way: the one that a
	// sorting_rule_conflict (409) names, or those of a sorting_rule_in_use or a
	// definition_in_use (409). Absent otherwise.
	SortingRules []sortingRuleRef `json:"sorting_rules,omitempty"`
}

// Reclassification names what a refused reporting-zone change would do
// (ADR-0066 point 6a): the configuration key, the zone in force now and the
// zone the write would put in force. Repeat the write with reclassify: true to
// confirm it.
type Reclassification struct {
	Key       string `json:"key"`
	Current   string `json:"current"`
	Resulting string `json:"resulting"`
}

// FieldDetail is one invalid field of a validation error.
type FieldDetail struct {
	Field   string `json:"field"`
	Message string `json:"message"`
}

// Reconciliation tells a client whose write lost an optimistic-concurrency
// race what the object looks like now, so it can merge and retry with
// current_version (ADR-0011, decision D17).
type Reconciliation struct {
	// CurrentVersion is the object's version now; retry with it in If-Match.
	CurrentVersion int64 `json:"current_version"`
	// Current is the object's current representation, when the handler
	// supplied it.
	Current any `json:"current,omitempty"`
}

// Error is an error that knows how to present itself to API clients. Message
// must be safe to show: never put secrets, SQL or stack traces in it.
type Error struct {
	Status  int
	Code    Code
	Message string
	Field   string
	// Errors are every invalid field when a validation found several; see
	// [ValidationFields].
	Errors []FieldDetail
	// Reconciliation is sent with a version conflict; see [VersionConflict].
	Reconciliation *Reconciliation
	// etagVersion is the ETag to send when the reconciliation is of another
	// object than the one the URL names: that object's version.
	etagVersion int64
	// Reclassification is sent with reclassification_required.
	Reclassification *Reclassification
	// sortingRules are sent with sorting_rule_conflict, sorting_rule_in_use and
	// definition_in_use.
	sortingRules []sortingRuleRef
	// Cause is logged, never sent.
	Cause error
}

func (e *Error) Error() string {
	if e.Cause != nil {
		return fmt.Sprintf("%s: %s: %v", e.Code, e.Message, e.Cause)
	}
	return fmt.Sprintf("%s: %s", e.Code, e.Message)
}

func (e *Error) Unwrap() error { return e.Cause }

// Validation is a 400 about the named field ("" for the request as a whole).
func Validation(field, message string) *Error {
	return &Error{Status: http.StatusBadRequest, Code: CodeValidation, Message: message, Field: field}
}

// ValidationFields is a 400 listing every invalid field. Field and Message
// are the first entry's; Errors carries all of them when there are several.
// It panics on an empty list.
func ValidationFields(fields []FieldDetail) *Error {
	e := Validation(fields[0].Field, fields[0].Message)
	if len(fields) > 1 {
		e.Errors = fields
	}
	return e
}

func Unauthenticated(message string) *Error {
	return &Error{Status: http.StatusUnauthorized, Code: CodeUnauthenticated, Message: message}
}

func Forbidden(message string) *Error {
	return &Error{Status: http.StatusForbidden, Code: CodeForbidden, Message: message}
}

func NotFound(message string) *Error {
	return &Error{Status: http.StatusNotFound, Code: CodeNotFound, Message: message}
}

// Conflict is a 409 for a state conflict other than a stale version, such as
// a name that is already taken. A stale version is [VersionConflict].
func Conflict(message string) *Error {
	return &Error{Status: http.StatusConflict, Code: CodeConflict, Message: message}
}

// MethodNotAllowed is a 405; allow is the Allow header the mux computed.
func MethodNotAllowed(allow string) *Error {
	msg := "method not allowed"
	if allow != "" {
		msg += "; allowed: " + allow
	}
	return &Error{Status: http.StatusMethodNotAllowed, Code: CodeMethod, Message: msg}
}

func RateLimited(message string) *Error {
	return &Error{Status: http.StatusTooManyRequests, Code: CodeRateLimited, Message: message}
}

// Unavailable reports a failed dependency; cause is logged, not sent.
func Unavailable(message string, cause error) *Error {
	return &Error{Status: http.StatusServiceUnavailable, Code: CodeUnavailable, Message: message, Cause: cause}
}

// Internal wraps an unexpected failure. The client sees a generic message.
func Internal(cause error) *Error {
	return &Error{Status: http.StatusInternalServerError, Code: CodeInternal, Message: "internal error", Cause: cause}
}

func signedInUserChanged() *Error {
	return &Error{Status: http.StatusConflict, Code: CodeSignedInUserChanged, Message: "another user is signed in; nothing was read or changed"}
}

func csrfFailed() *Error {
	return &Error{Status: http.StatusForbidden, Code: CodeCSRF, Message: "missing or invalid CSRF token, or a cross-origin request"}
}

func enrollmentRequired() *Error {
	return &Error{Status: http.StatusForbidden, Code: CodeEnrollmentRequired,
		Message: "two-factor authentication is required: enrol an authenticator (POST /auth/two-factor/totp) before anything else"}
}

func invalidSecondFactor(status int) *Error {
	return &Error{Status: status, Code: CodeInvalidSecondFactor, Message: auth.ErrInvalidSecondFactor.Error()}
}

// rootTokenRequired refuses a token principal that is not the root token of the
// root account from an action that could escalate privileges (decision D32).
func rootTokenRequired(what string) *Error {
	return &Error{Status: http.StatusForbidden, Code: CodeRootTokenRequired,
		Message: what + " with an API token needs the root token of the root account; use a signed-in session or that token"}
}

func reauthRequired() *Error {
	return &Error{Status: http.StatusForbidden, Code: CodeReauthRequired, Message: "this action needs recent authentication: confirm your password first"}
}

func unsupportedMediaType(message string) *Error {
	return &Error{Status: http.StatusUnsupportedMediaType, Code: CodeUnsupportedType, Message: message}
}

func tooLarge(limit int64) *Error {
	return &Error{Status: http.StatusRequestEntityTooLarge, Code: CodeTooLarge,
		Message: fmt.Sprintf("request body exceeds the limit of %d bytes", limit)}
}

// WriteError sends err as the error envelope. Anything that is not an *Error
// (other than an oversized body) becomes a generic 500 and its detail goes to
// the request's log only. The message is passed through the redactor.
func WriteError(w http.ResponseWriter, r *http.Request, err error) {
	var apiErr *Error
	var maxErr *http.MaxBytesError
	var conflict *resource.VersionConflictError
	switch {
	case errors.As(err, &apiErr):
	case errors.As(err, &maxErr):
		apiErr = tooLarge(maxErr.Limit)
	case errors.As(err, &conflict):
		// The handler did not attach the current object; the version alone
		// still lets the client re-read and retry.
		apiErr = VersionConflict(conflict.Current, nil)
	case errors.Is(err, resource.ErrNotFound):
		apiErr = NotFound("no such resource")
	default:
		apiErr = Internal(err)
	}
	log := logging.FromContext(r.Context())
	if apiErr.Status >= 500 && clientGone(r, err) {
		// The client cancelled the request (closed the connection or
		// navigated away) and the failure is that cancellation, not a
		// server fault: no internal_error, no error log line and no error
		// metric. Nobody reads the reply; 499 marks it in the access log
		// and the request metrics.
		log.DebugContext(r.Context(), "request cancelled by the client", "error", errString(err))
		w.WriteHeader(StatusClientClosedRequest)
		return
	}
	if i := infoFrom(r.Context()); i != nil {
		i.kind = string(apiErr.Code)
	}
	if apiErr.Status >= 500 {
		log.ErrorContext(r.Context(), "request failed", "code", string(apiErr.Code), "error", errString(apiErr))
	}
	body := ErrorBody{
		Code:      apiErr.Code,
		Message:   redact.Default().Text(apiErr.Message),
		Field:     apiErr.Field,
		RequestID: logging.RequestID(r.Context()),
	}
	for _, fd := range apiErr.Errors {
		body.Errors = append(body.Errors, FieldDetail{Field: fd.Field, Message: redact.Default().Text(fd.Message)})
	}
	body.Reclassification = apiErr.Reclassification
	body.SortingRules = apiErr.sortingRules
	if rc := apiErr.Reconciliation; rc != nil {
		body.Reconciliation = rc
		v := rc.CurrentVersion
		if apiErr.etagVersion != 0 {
			v = apiErr.etagVersion
		}
		w.Header().Set("ETag", ETag(v))
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if apiErr.Status == http.StatusRequestEntityTooLarge {
		w.Header().Set("Connection", "close")
	}
	w.WriteHeader(apiErr.Status)
	_ = json.NewEncoder(w).Encode(body)
}

// StatusClientClosedRequest is the status recorded for a request whose client
// went away before it was answered (nginx's 499 convention). It never reaches
// a client.
const StatusClientClosedRequest = 499

// clientGone reports whether err is the request's own cancellation: the
// request context was cancelled and every failure in err is context.Canceled.
// A deadline, a cancellation while the request is still live, or a joined
// error with any other branch (an audit or store fault that happened next to
// the cancellation) stays a server error.
func clientGone(r *http.Request, err error) bool {
	return errors.Is(r.Context().Err(), context.Canceled) && errors.Is(err, context.Canceled) && onlyCancellation(err)
}

// onlyCancellation reports whether each leaf failure of err is the
// cancellation or its rollback: context.Canceled, or sql.ErrTxDone, which the
// store wraps next to a cancellation when database/sql has already rolled the
// transaction back (store.WriteTx). Wrappers are transparent: the cause
// decides. A joined error counts only when every branch does, and an empty
// join or a nil cause never counts.
func onlyCancellation(err error) bool {
	if err == nil {
		return false
	}
	// The shape is tested on the interface value, not the error itself.
	v := any(err)
	if j, ok := v.(interface{ Unwrap() []error }); ok {
		kids := j.Unwrap()
		if len(kids) == 0 {
			return false
		}
		for _, k := range kids {
			if !onlyCancellation(k) {
				return false
			}
		}
		return true
	}
	if w, ok := v.(interface{ Unwrap() error }); ok {
		return onlyCancellation(w.Unwrap())
	}
	return errors.Is(err, context.Canceled) || errors.Is(err, sql.ErrTxDone)
}

func errString(err error) string {
	if err == nil {
		return ""
	}
	return err.Error()
}

// DecodeJSON reads the request body as one JSON value into dst. Unknown fields
// are rejected. An oversized body yields the 413 error, anything else
// malformed a validation error; pass the result to WriteError.
func DecodeJSON(r *http.Request, dst any) error {
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			return tooLarge(maxErr.Limit)
		}
		return Validation("", "request body is not valid JSON for this endpoint")
	}
	if dec.More() {
		return Validation("", "request body must contain a single JSON value")
	}
	return nil
}
