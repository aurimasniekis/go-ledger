-- Account kind (task B8a). Two things, kept apart:
--
--   bank facts, on bank_accounts, written by every import like product:
--     provider_account_type  the provider's account-type code as reported
--                            (Enable Banking cash_account_type, an ISO 20022
--                            code such as CACC), upper-cased; NULL when the
--                            provider reported none
--     provider_kind          what the adapter maps that code to; 'other' for a
--                            code it does not know and for none. Rows that
--                            exist now read 'other' with no code until their
--                            next refresh.
--
--   the person's correction, in bank_account_kinds: one row per account the
--   person re-classified, last-write-wins like the other per-object choices
--   (the audit log keeps the history). An import never touches it, and it
--   follows the account across a reconnect because the account keeps its row.
--
-- Neither changes a total: which kinds the outlook counts is a separate decision.
ALTER TABLE bank_accounts ADD COLUMN provider_account_type TEXT
    CHECK (provider_account_type IS NULL OR (length(provider_account_type) BETWEEN 1 AND 35 AND provider_account_type NOT GLOB '*[^A-Z0-9]*'));
ALTER TABLE bank_accounts ADD COLUMN provider_kind TEXT NOT NULL DEFAULT 'other'
    CHECK (provider_kind IN ('current', 'savings', 'credit', 'loan', 'other'));

CREATE TABLE bank_account_kinds (
    account_id  TEXT PRIMARY KEY REFERENCES bank_accounts (id) ON DELETE RESTRICT,
    kind        TEXT NOT NULL CHECK (kind IN ('current', 'savings', 'credit', 'loan', 'other')),
    set_by_kind TEXT NOT NULL CHECK (set_by_kind IN ('user', 'token', 'system')),
    set_by_user TEXT CHECK (set_by_user IS NULL OR length(set_by_user) = 26),
    set_by_via  TEXT NOT NULL CHECK (set_by_via IN ('session', 'token', 'mcp', 'system')),
    set_at      TEXT NOT NULL CHECK (length(set_at) = 30 AND set_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')
) STRICT;
