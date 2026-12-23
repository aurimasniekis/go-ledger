# ADR-0006: HTTP server, logging and error envelope

- Status: accepted (amended 2026-12-01: client-cancelled requests)
- Date: 2026-11-20

Numbering: 0003 (SQLite), 0004 (configuration) and 0007 (CI) are taken, and 0005 is reserved for a pending ADR, so this one is 0006.

## Context

Every later slice (health and metrics, authentication, the Management API, the UI) sits behind one HTTP server and needs the same request identity, error shape and log hygiene. Ledger handles financial data, so logs and error responses must never carry secrets.

## Decision

- **Server.** `internal/httpapi` wraps `net/http` with the timeouts, body limit and shutdown timeout from `http.*` configuration. `Run` serves until its context is cancelled (SIGINT or SIGTERM under `ledger serve`), then calls `Shutdown`, which stops accepting connections and drains in-flight requests; if `http.shutdown_timeout` expires it closes what is left and returns the error.
- **Middleware order**, outermost first: request ID, access log, panic recovery, body limit.
- **Redaction scope.** Registered secret values are the main defence and are masked everywhere. As a backstop, `Text` masks bearer/basic credentials and URL-style `name=value` pairs for exact names (`access_token`, `id_token`, `refresh_token`, `client_secret`, `api_key`, `apikey`, `password`, `token`, `secret`; bare `code` and `key` only after `?` or `&`). It does not catch quoted values, `session=`, `pass=`, `otp=`, `sig=` or URL-encoded `%3D`; it is deliberately narrow so currency codes, status codes and config key names stay readable.
- **Request ID.** `X-Request-ID` is accepted if it is at most 64 characters of letters, digits, `-`, `_` and `.`; otherwise a ULID is generated. It is echoed in the response header, stored in the context, carried by a request-scoped logger in the context (`logging.FromContext`), which has `request_id` attached, so lines logged without a context carry it too. For context-taking calls on any other logger the log handler adds it. Error bodies return it as `request_id`. Known gap: on a logger without `request_id`, `WithGroup` puts the ID inside the group, not at the top level.
- **Error envelope.** Every non-2xx API response is `{"code","message","field"?,"request_id"}`. Stable codes: `validation_failed`, `unauthenticated`, `forbidden`, `conflict`, `rate_limited`, `dependency_unavailable`, `internal_error`, plus `not_found`, `payload_too_large` and `method_not_allowed`. Codes only grow. An error's cause is logged, never sent; anything that is not an `*httpapi.Error` becomes a generic 500. The envelope is flat; M1 may nest it under an `error` key only by superseding this ADR.
- **Body limit.** `http.max_body_bytes` is enforced twice: a declared `Content-Length` over the limit is rejected before the handler runs, and every body is wrapped in `http.MaxBytesReader` so chunked uploads fail with the same 413 envelope when read (`DecodeJSON` and `WriteError` map the error).
- **Panics** are recovered; the panic value and stack are logged, the client gets the generic 500 envelope.
- **Logging.** `log/slog`, JSON on stderr by default, `log.format=text`, `log.level`. The access log records method, path (never the query string, which may carry tokens or OIDC codes), status, bytes, duration and remote address; never headers or bodies.
- **Background logs (D17).** Each job run gets a new ULID `job_id` and a `job` name on every line (`logging.Job`). Request logs use `request_id`; the two fields are never mixed.
- **Redaction.** `internal/redact` masks (a) the value of any attribute whose key looks secret (password, token, secret, authorization, cookie, kek, totp, session, ...), (b) registered secret values wherever they occur in messages, errors and other values, and (c) bearer or basic credentials and `token=`, `code=`, `secret=`, `password=`, `...key=` pairs inside text, and (d) every member of a group whose name looks secret. `ledger serve` registers the configured KEK; the logger and the error writer both use the process-wide default redactor. Key-based redaction is deliberately broad, so an occasional harmless field is masked.
- **Startup logging.** `ledger serve` logs the names (never values) of variables loaded from the .env file and warns about unknown `LEDGER_*` variables. `config check` and `serve` also print those warnings when validation fails.

## Consequences

- Value-based redaction only covers secrets registered with the redactor. Secrets that other slices introduce (API tokens, session keys, provider credentials) must be registered where they are created.
- The catch-all `/` route matches every method, so once `GET /api/x` is registered, `POST /api/x` gets a 404 `not_found` envelope, not a 405. `method_not_allowed` is never produced yet. Slice M1 needs a 405-aware fallback: drop the catch-all and wrap the mux's own 404 and 405 responses in the envelope.
- `http.trusted_proxies` is validated but unused here: the access log records the socket peer (`r.RemoteAddr`), which is the safe default. The authentication slice (client address for login throttling and sessions) and the rate-limiting slice are the consumers; until then the setting has no effect.
- A request aborted with `http.ErrAbortHandler` is still logged (`aborted=true`, error level) before the panic propagates. A second SIGINT or SIGTERM during the shutdown drain ends the process immediately.
- The route template is not in the access log yet; F4 adds it with the metrics.
- Readiness and health endpoints are not part of this change. `ledger serve` has a TODO hook where the store and readiness (database only, per D17) are wired once the SQLite store lands.
- No endpoint is added here, so there is no OpenAPI change.

## Amendment: a request the client cancelled is not an internal error (2026-12-01)

A handler error whose every failure is `context.Canceled` while the request's own context is cancelled (the client closed the connection or navigated away) is not answered with the `internal_error` envelope. `WriteError` logs it at debug level, records status 499 (nginx's "client closed request") without a body, and counts no `ledger_errors_total` entry; the access line stays at info level. Nobody reads that reply. A deadline, or a cancellation while the request is still live, is still a 500 `internal_error`.

The store makes this visible: when a transaction's context ends, database/sql rolls the transaction back itself, and the commit that follows used to fail with a bare `sql: transaction has already been committed or rolled back`. `store.WriteTx` and `ReadTx` now wrap `ctx.Err()` in that error. The failing transaction committed nothing: its rollback is whole. Earlier transactions in the same handler may already have committed, and they are not undone; a handler that spans several transactions can leave earlier writes in place when the client goes away.

A joined error counts as the client's cancellation only when every branch is one. A real fault joined with the cancellation (for example an audit record that fails after a manual refresh was cut short) keeps the `internal_error` envelope, is logged at error level with its cause, and is counted in `ledger_errors_total`.

A request cut off when the graceful-shutdown timeout (`http.shutdown_timeout`) expires is cancelled the same way, so its reply is logged as 499, not as a server error.
