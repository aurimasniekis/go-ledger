-- Optional user-defined matching rules (X2b, ADR-0072, decision D9).
--
-- A rule is an expr-lang expression that says whether a bank transaction
-- could pay a commitment occurrence. It is user-side configuration, kept apart
-- from bank facts: a bank refresh never touches this table. The expression is
-- compiled and checked against the sandbox policy when it is written (the
-- domain does that, internal/domain/rules); the database only bounds its size.
--
-- purpose is 'matching' only: ADR-0066 also names categorisation rules, but
-- nothing evaluates them yet, so the schema refuses to store one that would
-- be silently ignored. confirming marks a rule whose matches may be confirmed
-- automatically through the engine's safeguards. priority orders evaluation,
-- lowest first. name_key is the case-folded name; names are unique, archived
-- ones included, so renaming an archived rule frees its name. archived_at
-- keeps the rule and stops its evaluation.
CREATE TABLE matching_rules (
    id          TEXT PRIMARY KEY CHECK (length(id) = 26 AND id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    name        TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 480),
    name_key    TEXT NOT NULL CHECK (name_key <> '' AND length(name_key) <= 480) UNIQUE,
    expression  TEXT NOT NULL CHECK (length(expression) BETWEEN 1 AND 1000),
    purpose     TEXT NOT NULL DEFAULT 'matching' CHECK (purpose = 'matching'),
    confirming  INTEGER NOT NULL DEFAULT 0 CHECK (confirming IN (0, 1)),
    priority    INTEGER NOT NULL DEFAULT 100 CHECK (priority BETWEEN 0 AND 1000),
    enabled     INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    archived_at TEXT CHECK (archived_at IS NULL OR (length(archived_at) = 30 AND archived_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')),
    created_at  TEXT NOT NULL CHECK (length(created_at) = 30 AND created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    updated_at  TEXT NOT NULL CHECK (length(updated_at) = 30 AND updated_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    version     INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1)
) STRICT;

CREATE INDEX matching_rules_evaluated ON matching_rules (priority, id) WHERE enabled = 1 AND archived_at IS NULL;

-- Which rule created a payment match (a suggestion the engine made because a
-- rule matched). The row exists for every match a rule created; rule_id is
-- NULL once the rule is deleted, which the engine reads as unattributed: the
-- built-in rule applies to such a suggestion, so it can be confirmed when every
-- safeguard passes and is dropped when it is no longer a candidate. Deleting a
-- match removes its link.
CREATE TABLE payment_match_rules (
    match_id TEXT PRIMARY KEY REFERENCES payment_matches (id) ON DELETE CASCADE,
    rule_id  TEXT REFERENCES matching_rules (id) ON DELETE SET NULL
) STRICT;

CREATE INDEX payment_match_rules_rule ON payment_match_rules (rule_id) WHERE rule_id IS NOT NULL;
