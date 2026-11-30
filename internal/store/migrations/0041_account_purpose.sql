-- Account purpose (task B8a). Three things, kept apart:
--
--   bank facts, on bank_accounts, written by every import like product:
--     provider_account_type  the provider's account-type code as reported
--                            (Enable Banking cash_account_type, an ISO 20022
--                            code such as CACC), upper-cased; NULL when the
--                            provider reported none or reported something that
--                            is not 1 to 35 of A-Z and 0-9 after trimming and
--                            upper-casing (that never fails an import)
--     default_purpose        the purpose that code defaults to, mapped by the
--                            adapter; 'other' for a code it does not map and
--                            for none. NULL means the type has not been read
--                            yet: rows that exist before this migration, until
--                            their next successful import. Such an account
--                            reads as purpose_source not_read with the default
--                            purpose day_to_day, so it keeps counting in the
--                            balance as before.
--
--   the person's choice, in bank_account_purposes: one row per account whose
--   purpose the person set. It is versioned (ADR-0011): created without a
--   version, replaced or deleted with one; the audit log keeps the history. An
--   import never touches it, and it follows the account across a reconnect
--   because the account keeps its row. Deleting the row falls back to the
--   default.
--
--   a setting per purpose, in account_purpose_settings: whether accounts of
--   that purpose count toward the balance, versioned the same way. A purpose
--   without a row uses its default (only day_to_day counts); deleting the row
--   returns it to the default. Nothing reads it for a total yet.
ALTER TABLE bank_accounts ADD COLUMN provider_account_type TEXT
    CHECK (provider_account_type IS NULL OR (length(provider_account_type) BETWEEN 1 AND 35 AND provider_account_type NOT GLOB '*[^A-Z0-9]*'));
ALTER TABLE bank_accounts ADD COLUMN default_purpose TEXT
    CHECK (default_purpose IS NULL OR default_purpose IN ('day_to_day', 'savings', 'emergency_fund', 'credit_card', 'loan', 'investment', 'other'));

CREATE TABLE bank_account_purposes (
    account_id  TEXT PRIMARY KEY REFERENCES bank_accounts (id) ON DELETE RESTRICT,
    purpose     TEXT NOT NULL CHECK (purpose IN ('day_to_day', 'savings', 'emergency_fund', 'credit_card', 'loan', 'investment', 'other')),
    set_by_kind TEXT NOT NULL CHECK (set_by_kind IN ('user', 'token', 'system')),
    set_by_user TEXT CHECK (set_by_user IS NULL OR length(set_by_user) = 26),
    set_by_via  TEXT NOT NULL CHECK (set_by_via IN ('session', 'token', 'mcp', 'system')),
    set_at      TEXT NOT NULL CHECK (length(set_at) = 30 AND set_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    version     INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1)
) STRICT;

CREATE TABLE account_purpose_settings (
    purpose                TEXT PRIMARY KEY CHECK (purpose IN ('day_to_day', 'savings', 'emergency_fund', 'credit_card', 'loan', 'investment', 'other')),
    counts_toward_balance  INTEGER NOT NULL CHECK (counts_toward_balance IN (0, 1)),
    set_by_kind TEXT NOT NULL CHECK (set_by_kind IN ('user', 'token', 'system')),
    set_by_user TEXT CHECK (set_by_user IS NULL OR length(set_by_user) = 26),
    set_by_via  TEXT NOT NULL CHECK (set_by_via IN ('session', 'token', 'mcp', 'system')),
    set_at      TEXT NOT NULL CHECK (length(set_at) = 30 AND set_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    version     INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1)
) STRICT;
