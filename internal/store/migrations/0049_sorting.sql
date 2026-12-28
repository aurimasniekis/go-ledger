-- Sorting (task B, ADR-0122 and ADR-0123): the person's rules, the runs that
-- change many transactions, what each run changed (so it can be undone), and
-- the assistant's consent, sessions and answers.

-- One learned rule. It matches a merchant or a text, optionally one direction
-- and an amount range in one currency: amount_from is included, amount_below
-- is not, so two rules can meet at a limit without a gap or an overlap.
CREATE TABLE sorting_rules (
    id TEXT PRIMARY KEY CHECK (length(id) = 26 AND id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    match_kind TEXT NOT NULL CHECK (match_kind IN ('merchant', 'text')),
    merchant_id TEXT REFERENCES merchants (id) ON DELETE RESTRICT,
    text_key TEXT CHECK (text_key IS NULL OR length(text_key) BETWEEN 3 AND 200),
    direction TEXT CHECK (direction IS NULL OR direction IN ('in', 'out')),
    currency TEXT CHECK (currency IS NULL OR (length(currency) = 3 AND currency GLOB '[A-Z][A-Z][A-Z]')),
    amount_from TEXT CHECK (amount_from IS NULL OR (length(amount_from) BETWEEN 1 AND 62 AND length(replace(replace(amount_from, '-', ''), '.', '')) BETWEEN 1 AND 60 AND amount_from NOT GLOB '*[^0-9.-]*' AND amount_from NOT GLOB '0[0-9]*' AND amount_from NOT GLOB '-0[0-9]*' AND replace(replace(amount_from, '0', ''), '.', '') <> '-' AND amount_from NOT GLOB '?*-*' AND amount_from NOT GLOB '*.*.*' AND amount_from NOT GLOB '*.' AND amount_from NOT GLOB '.*' AND amount_from NOT GLOB '-.*' AND amount_from GLOB '*[0-9]*' AND amount_from NOT GLOB '-*')),
    amount_below TEXT CHECK (amount_below IS NULL OR (length(amount_below) BETWEEN 1 AND 62 AND length(replace(replace(amount_below, '-', ''), '.', '')) BETWEEN 1 AND 60 AND amount_below NOT GLOB '*[^0-9.-]*' AND amount_below NOT GLOB '0[0-9]*' AND amount_below NOT GLOB '-0[0-9]*' AND replace(replace(amount_below, '0', ''), '.', '') <> '-' AND amount_below NOT GLOB '?*-*' AND amount_below NOT GLOB '*.*.*' AND amount_below NOT GLOB '*.' AND amount_below NOT GLOB '.*' AND amount_below NOT GLOB '-.*' AND amount_below GLOB '*[0-9]*' AND amount_below NOT GLOB '-*' AND replace(replace(amount_below, '0', ''), '.', '') <> '')),
    set_category_id TEXT REFERENCES categories (id) ON DELETE RESTRICT,
    set_merchant_id TEXT REFERENCES merchants (id) ON DELETE RESTRICT,
    set_title TEXT CHECK (set_title IS NULL OR length(set_title) BETWEEN 1 AND 120),
    made_by TEXT NOT NULL CHECK (made_by IN ('person', 'learned')),
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    created_at TEXT NOT NULL CHECK (length(created_at) = 30 AND created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    updated_at TEXT NOT NULL CHECK (length(updated_at) = 30 AND updated_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
    CHECK ((match_kind = 'merchant') = (merchant_id IS NOT NULL) AND (match_kind = 'text') = (text_key IS NOT NULL)),
    CHECK (match_kind = 'text' OR set_merchant_id IS NULL),
    CHECK ((currency IS NULL) = (amount_from IS NULL AND amount_below IS NULL))
) STRICT;

CREATE INDEX sorting_rules_merchant ON sorting_rules (merchant_id);
CREATE INDEX sorting_rules_set_merchant ON sorting_rules (set_merchant_id);
CREATE INDEX sorting_rules_set_category ON sorting_rules (set_category_id);

CREATE TABLE sorting_rule_labels (
    rule_id TEXT NOT NULL REFERENCES sorting_rules (id) ON DELETE CASCADE,
    label_id TEXT NOT NULL REFERENCES labels (id) ON DELETE RESTRICT,
    PRIMARY KEY (rule_id, label_id)
) STRICT;

CREATE INDEX sorting_rule_labels_label ON sorting_rule_labels (label_id);

-- One pass over transactions, by the rules or by the assistant.
CREATE TABLE sorting_runs (
    id TEXT PRIMARY KEY CHECK (length(id) = 26 AND id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    kind TEXT NOT NULL CHECK (kind IN ('rules', 'assistant')),
    trigger TEXT NOT NULL CHECK (trigger IN ('refresh', 'person')),
    state TEXT NOT NULL CHECK (state IN ('running', 'finished', 'stopped', 'failed', 'interrupted')),
    reason TEXT CHECK (reason IS NULL OR length(reason) BETWEEN 1 AND 64),
    planned INTEGER NOT NULL CHECK (planned >= 0),
    done INTEGER NOT NULL DEFAULT 0 CHECK (done >= 0),
    changed INTEGER NOT NULL DEFAULT 0 CHECK (changed >= 0),
    started_by_kind TEXT NOT NULL CHECK (started_by_kind IN ('user', 'token', 'system')),
    started_by_user TEXT CHECK (started_by_user IS NULL OR length(started_by_user) = 26),
    started_by_via TEXT NOT NULL CHECK (started_by_via IN ('session', 'token', 'mcp', 'system')),
    started_at TEXT NOT NULL CHECK (length(started_at) = 30 AND started_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    ended_at TEXT CHECK (ended_at IS NULL OR (length(ended_at) = 30 AND ended_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')),
    undone_at TEXT CHECK (undone_at IS NULL OR (length(undone_at) = 30 AND undone_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')),
    CHECK ((state = 'running') = (ended_at IS NULL))
) STRICT;

CREATE INDEX sorting_runs_started ON sorting_runs (started_at);
CREATE UNIQUE INDEX sorting_runs_one_running ON sorting_runs (kind) WHERE state = 'running';

-- What a run changed, field by field. An undo writes before_value back only
-- where the field still holds after_value with this run's origin and source.
-- The values are ids or Ledger's own short texts, as JSON, never bank text.
CREATE TABLE sorting_changes (
    run_id TEXT NOT NULL REFERENCES sorting_runs (id) ON DELETE RESTRICT,
    transaction_id TEXT NOT NULL REFERENCES bank_transactions (id) ON DELETE RESTRICT,
    field TEXT NOT NULL CHECK (field IN ('title', 'branch', 'kind', 'merchant', 'category', 'labels', 'fee_of')),
    before_value TEXT CHECK (before_value IS NULL OR json_valid(before_value)),
    after_value TEXT NOT NULL CHECK (json_valid(after_value)),
    source TEXT NOT NULL CHECK (length(source) BETWEEN 1 AND 200),
    undone INTEGER NOT NULL DEFAULT 0 CHECK (undone IN (0, 1)),
    PRIMARY KEY (run_id, transaction_id, field)
) STRICT;

CREATE INDEX sorting_changes_transaction ON sorting_changes (transaction_id);

-- What a run made or added beside the values in sorting_changes, so its undo
-- can take it back too. merchant_domain names the merchant it was set on.
CREATE TABLE sorting_created (
    run_id TEXT NOT NULL REFERENCES sorting_runs (id) ON DELETE RESTRICT,
    object_type TEXT NOT NULL CHECK (object_type IN ('label', 'merchant', 'merchant_alias', 'merchant_domain')),
    object_id TEXT NOT NULL CHECK (length(object_id) = 26),
    undone INTEGER NOT NULL DEFAULT 0 CHECK (undone IN (0, 1)),
    PRIMARY KEY (run_id, object_type, object_id)
) STRICT;

-- Consent to send transaction texts to the assistant. fields is the exact list
-- shown to the person; a longer list needs a new consent.
CREATE TABLE assistant_consents (
    id TEXT PRIMARY KEY CHECK (length(id) = 26 AND id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    fields TEXT NOT NULL CHECK (json_valid(fields) AND json_type(fields) = 'array'),
    text_version INTEGER NOT NULL CHECK (text_version >= 1),
    granted_by_kind TEXT NOT NULL CHECK (granted_by_kind IN ('user', 'token', 'system')),
    granted_by_user TEXT CHECK (granted_by_user IS NULL OR length(granted_by_user) = 26),
    granted_by_via TEXT NOT NULL CHECK (granted_by_via IN ('session', 'token', 'mcp', 'system')),
    granted_at TEXT NOT NULL CHECK (length(granted_at) = 30 AND granted_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    revoked_at TEXT CHECK (revoked_at IS NULL OR (length(revoked_at) = 30 AND revoked_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')),
    revoked_by_kind TEXT CHECK (revoked_by_kind IS NULL OR revoked_by_kind IN ('user', 'token', 'system')),
    revoked_by_user TEXT CHECK (revoked_by_user IS NULL OR length(revoked_by_user) = 26),
    revoked_by_via TEXT CHECK (revoked_by_via IS NULL OR revoked_by_via IN ('session', 'token', 'mcp', 'system')),
    CHECK ((revoked_at IS NULL) = (revoked_by_kind IS NULL) AND (revoked_at IS NULL) = (revoked_by_via IS NULL)),
    CHECK (revoked_at IS NOT NULL OR revoked_by_user IS NULL)
) STRICT;

CREATE UNIQUE INDEX assistant_consents_one_active ON assistant_consents ((1)) WHERE revoked_at IS NULL;

-- A consent is only ever revoked, once: what was agreed to, by whom and when
-- stays as it was.
CREATE TRIGGER assistant_consents_only_revoke
BEFORE UPDATE ON assistant_consents
WHEN OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
  OR NEW.id IS NOT OLD.id OR NEW.fields IS NOT OLD.fields OR NEW.text_version IS NOT OLD.text_version
  OR NEW.granted_by_kind IS NOT OLD.granted_by_kind OR NEW.granted_by_user IS NOT OLD.granted_by_user
  OR NEW.granted_by_via IS NOT OLD.granted_by_via OR NEW.granted_at IS NOT OLD.granted_at
BEGIN
    SELECT RAISE(ABORT, 'an assistant consent only changes by being revoked');
END;

CREATE TRIGGER assistant_consents_no_delete
BEFORE DELETE ON assistant_consents
BEGIN
    SELECT RAISE(ABORT, 'an assistant consent is revoked, never deleted');
END;

-- One start of Claude Code. The cost is what the program reports, in millionths
-- of a US dollar; with a subscription token it is an estimate, not a bill.
CREATE TABLE assistant_sessions (
    id TEXT PRIMARY KEY CHECK (length(id) = 26 AND id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    run_id TEXT NOT NULL REFERENCES sorting_runs (id) ON DELETE RESTRICT,
    model TEXT NOT NULL CHECK (length(model) BETWEEN 1 AND 200),
    program_version TEXT NOT NULL CHECK (length(program_version) BETWEEN 1 AND 40),
    asked INTEGER NOT NULL CHECK (asked >= 1),
    answered INTEGER NOT NULL DEFAULT 0 CHECK (answered >= 0),
    turns INTEGER NOT NULL DEFAULT 0 CHECK (turns >= 0),
    input_tokens INTEGER NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
    cached_tokens INTEGER NOT NULL DEFAULT 0 CHECK (cached_tokens >= 0),
    output_tokens INTEGER NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
    cost_micro_usd INTEGER NOT NULL DEFAULT 0 CHECK (cost_micro_usd >= 0),
    error_code TEXT CHECK (error_code IS NULL OR length(error_code) BETWEEN 1 AND 64),
    started_at TEXT NOT NULL CHECK (length(started_at) = 30 AND started_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    ended_at TEXT CHECK (ended_at IS NULL OR (length(ended_at) = 30 AND ended_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'))
) STRICT;

CREATE INDEX assistant_sessions_run ON assistant_sessions (run_id);
CREATE INDEX assistant_sessions_started ON assistant_sessions (started_at);

-- Whether the assistant has read a transaction. No row: it is waiting.
CREATE TABLE assistant_answers (
    transaction_id TEXT PRIMARY KEY REFERENCES bank_transactions (id) ON DELETE RESTRICT,
    outcome TEXT NOT NULL CHECK (outcome IN ('read', 'unsure', 'failed', 'asked')),
    attempts INTEGER NOT NULL DEFAULT 1 CHECK (attempts >= 1),
    session_id TEXT REFERENCES assistant_sessions (id) ON DELETE RESTRICT,
    -- A question to the person and the choices it offers: 2 to 4 objects, each
    -- with category_id, label_id, kind or text. Go checks their shape. An
    -- answered question keeps its text; resolved_at says that it is closed.
    question TEXT CHECK (question IS NULL OR length(question) BETWEEN 1 AND 200),
    options TEXT CHECK (options IS NULL OR (json_valid(options) AND json_type(options) = 'array')),
    asked_at TEXT CHECK (asked_at IS NULL OR (length(asked_at) = 30 AND asked_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')),
    resolved_at TEXT CHECK (resolved_at IS NULL OR (length(resolved_at) = 30 AND resolved_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')),
    answered_at TEXT NOT NULL CHECK (length(answered_at) = 30 AND answered_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    CHECK ((outcome = 'asked') = (question IS NOT NULL)),
    CHECK ((question IS NULL) = (options IS NULL) AND (question IS NULL) = (asked_at IS NULL)),
    CHECK (resolved_at IS NULL OR asked_at IS NOT NULL)
) STRICT;

CREATE INDEX assistant_answers_session ON assistant_answers (session_id);
