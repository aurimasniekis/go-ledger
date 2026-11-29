-- Runtime settings (ADR-0066, task S7): Enable Banking applications written
-- through the Management API, next to the two applications the configuration
-- can still define (those are never rows here). An application is addressed by
-- its name, which every bank connection records; id is the stable ULID key of
-- the row and of its sealed private key (integration_secrets, owner type
-- bank_application, owner key = id, secret name private_key), so a rename
-- cannot detach the key. The private key itself is never stored here: only the
-- SHA-256 of its public key, so the person can compare it with the Control
-- Panel without the key leaving. base_url is optional; when it is NULL the
-- application uses the shared banking.enable_banking.base_url. Rows are
-- versioned (ADR-0011) and changed under If-Match.
CREATE TABLE bank_applications (
    id                TEXT PRIMARY KEY CHECK (length(id) = 26 AND id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    name              TEXT NOT NULL UNIQUE CHECK (length(name) BETWEEN 1 AND 64 AND name GLOB '[a-z0-9]*' AND name NOT GLOB '*[^a-z0-9_-]*'),
    provider          TEXT NOT NULL CHECK (provider IN ('enablebanking')),
    mode              TEXT NOT NULL CHECK (mode IN ('app', 'developer')),
    environment       TEXT NOT NULL CHECK (environment IN ('production', 'sandbox')),
    app_id            TEXT NOT NULL CHECK (length(app_id) = 36),
    base_url          TEXT CHECK (base_url IS NULL OR length(base_url) BETWEEN 1 AND 2048),
    enabled           INTEGER NOT NULL CHECK (enabled IN (0, 1)),
    public_key_sha256 TEXT NOT NULL CHECK (length(public_key_sha256) = 64 AND public_key_sha256 NOT GLOB '*[^0-9a-f]*'),
    version           INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
    created_at TEXT NOT NULL CHECK (length(created_at) = 30 AND created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    updated_at TEXT NOT NULL CHECK (length(updated_at) = 30 AND updated_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')
) STRICT;
