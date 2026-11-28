-- Runtime settings (ADR-0066 point 19a, task S5): how the session last
-- authenticated. sessions.method keeps how the session started; a later
-- password or OIDC re-authentication updates only authenticated_at, so the
-- method of the most recent authentication was known only from the audit log.
-- The usable-OIDC check of a write that leaves password sign-in disabled
-- accepts only a recent OIDC sign-in or OIDC re-authentication, so the method
-- is kept next to authenticated_at, written by every sign-in and every
-- re-authentication. Existing sessions last authenticated the way they
-- started.
ALTER TABLE sessions ADD COLUMN authenticated_method TEXT NOT NULL DEFAULT 'password' CHECK (authenticated_method IN ('password', 'oidc', 'recovery'));

UPDATE sessions SET authenticated_method = method;
