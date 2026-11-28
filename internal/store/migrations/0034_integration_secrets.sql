-- Runtime settings (ADR-0066, task S2): integration secrets written through
-- the Management API. Each value is sealed with the key-encryption key (the
-- ADR-0030 sealer: AES-256-GCM under a key derived with HKDF-SHA256, the HKDF
-- info naming the owner type, format "v1." + base64url(nonce || ciphertext))
-- and bound to its row by the associated data owner_type|owner_key|secret_name.
-- The plain value is never stored. The owner carries the version: every change
-- of a secret through the API bumps it, so this table is not versioned. A
-- reseal after a key-encryption key change ("ledger settings reseal") replaces
-- sealed values and keeps set_at and set_by: the secret itself did not change.
CREATE TABLE integration_secrets (
    owner_type   TEXT NOT NULL CHECK (owner_type IN ('setting_group', 'decision_provider', 'bank_application')),
    owner_key    TEXT NOT NULL CHECK (length(owner_key) BETWEEN 1 AND 127 AND owner_key NOT GLOB '*[^A-Za-z0-9_.-]*'),
    secret_name  TEXT NOT NULL CHECK (length(secret_name) BETWEEN 1 AND 63 AND secret_name GLOB '[a-z]*' AND secret_name NOT GLOB '*[^a-z0-9_]*'),
    sealed       TEXT NOT NULL CHECK (length(sealed) > 3 AND substr(sealed, 1, 3) = 'v1.'),
    set_at       TEXT NOT NULL CHECK (length(set_at) = 30 AND set_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    set_by_kind  TEXT NOT NULL CHECK (set_by_kind IN ('user', 'token', 'system')),
    set_by_user  TEXT CHECK (set_by_user IS NULL OR (length(set_by_user) = 26 AND set_by_user GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]')),
    set_by_token TEXT CHECK (set_by_token IS NULL OR (length(set_by_token) = 26 AND set_by_token GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]')),
    PRIMARY KEY (owner_type, owner_key, secret_name),
    CHECK ((set_by_kind = 'system') = (set_by_user IS NULL)),
    CHECK ((set_by_kind = 'token') = (set_by_token IS NOT NULL))
) STRICT;
