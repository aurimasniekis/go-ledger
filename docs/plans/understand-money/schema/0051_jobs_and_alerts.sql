-- Jobs and alerts (task D, ADR-0125): a stored history of background work, and
-- alerts whose kinds the code decides, so a new kind needs no migration.

CREATE TABLE job_runs (
    id TEXT PRIMARY KEY CHECK (length(id) = 26 AND id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    job TEXT NOT NULL CHECK (length(job) BETWEEN 1 AND 64 AND job GLOB '[a-z]*' AND job NOT GLOB '*[^a-z0-9_]*'),
    -- What the run was about when a job runs per object: for a bank refresh the
    -- connection's Ledger id. NULL for a job that runs as one.
    subject TEXT CHECK (subject IS NULL OR length(subject) = 26),
    trigger TEXT NOT NULL CHECK (trigger IN ('schedule', 'refresh', 'startup', 'person')),
    state TEXT NOT NULL CHECK (state IN ('running', 'succeeded', 'partial', 'failed', 'stopped', 'interrupted')),
    counts TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(counts) AND json_type(counts) = 'object'),
    error_code TEXT CHECK (error_code IS NULL OR length(error_code) BETWEEN 1 AND 64),
    started_by_kind TEXT NOT NULL CHECK (started_by_kind IN ('user', 'token', 'system')),
    started_by_user TEXT CHECK (started_by_user IS NULL OR length(started_by_user) = 26),
    started_by_via TEXT NOT NULL CHECK (started_by_via IN ('session', 'token', 'mcp', 'system')),
    started_at TEXT NOT NULL CHECK (length(started_at) = 30 AND started_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    ended_at TEXT CHECK (ended_at IS NULL OR (length(ended_at) = 30 AND ended_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')),
    CHECK ((state = 'running') = (ended_at IS NULL))
) STRICT;

CREATE INDEX job_runs_job ON job_runs (job, subject, started_at);
CREATE INDEX job_runs_started ON job_runs (started_at);

-- The log lines of a run, after the log redactor. At most 500 a run.
CREATE TABLE job_run_lines (
    run_id TEXT NOT NULL REFERENCES job_runs (id) ON DELETE CASCADE,
    seq INTEGER NOT NULL CHECK (seq BETWEEN 1 AND 500),
    level TEXT NOT NULL CHECK (level IN ('debug', 'info', 'warn', 'error')),
    message TEXT NOT NULL CHECK (length(message) <= 500),
    attrs TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(attrs) AND length(attrs) <= 4000),
    logged_at TEXT NOT NULL CHECK (length(logged_at) = 30 AND logged_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    PRIMARY KEY (run_id, seq)
) STRICT;

-- The same table as before without the closed lists of kinds and object types.
-- No table refers to alerts, so foreign keys stay on. The triggers go with the
-- old table and are made again after the copy.
CREATE TABLE alerts_v51 (
    id             TEXT PRIMARY KEY CHECK (length(id) = 26 AND id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    kind TEXT NOT NULL CHECK (length(kind) BETWEEN 1 AND 64 AND kind GLOB '[a-z]*' AND kind NOT GLOB '*[^a-z0-9_]*'),
    object_type TEXT NOT NULL CHECK (length(object_type) BETWEEN 1 AND 64 AND object_type GLOB '[a-z]*' AND object_type NOT GLOB '*[^a-z0-9_]*'),
    object_id      TEXT NOT NULL CHECK (length(object_id) BETWEEN 1 AND 200),
    dedupe_key     TEXT NOT NULL CHECK (length(dedupe_key) BETWEEN 1 AND 300),
    facts          TEXT NOT NULL CHECK (json_valid(facts) AND json_type(facts) = 'object'),
    message        TEXT NOT NULL CHECK (length(message) BETWEEN 1 AND 500),
    model_text     TEXT CHECK (model_text IS NULL OR length(model_text) BETWEEN 1 AND 280),
    model_provider TEXT CHECK (model_provider IS NULL OR model_provider IN ('openrouter', 'openai', 'anthropic', 'typesafe')),
    model_name     TEXT CHECK (model_name IS NULL OR length(model_name) BETWEEN 1 AND 200),
    state          TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'dismissed', 'resolved')),
    created_at     TEXT NOT NULL CHECK (length(created_at) = 30 AND created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    closed_at      TEXT CHECK (closed_at IS NULL OR (length(closed_at) = 30 AND closed_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')),
    version        INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
    CHECK ((state = 'open') = (closed_at IS NULL)),
    CHECK ((model_text IS NULL) = (model_provider IS NULL) AND (model_text IS NULL) = (model_name IS NULL))
) STRICT;
INSERT INTO alerts_v51 (id, kind, object_type, object_id, dedupe_key, facts, message, model_text, model_provider, model_name, state, created_at, closed_at, version)
SELECT id, kind, object_type, object_id, dedupe_key, facts, message, model_text, model_provider, model_name, state, created_at, closed_at, version FROM alerts;
DROP TABLE alerts;
ALTER TABLE alerts_v51 RENAME TO alerts;

CREATE UNIQUE INDEX alerts_one_open_per_key ON alerts (dedupe_key) WHERE state = 'open';
CREATE INDEX alerts_state ON alerts (state, created_at);

CREATE TRIGGER alerts_only_close
BEFORE UPDATE ON alerts
WHEN (OLD.state <> 'open' AND (NEW.state IS NOT OLD.state OR NEW.closed_at IS NOT OLD.closed_at))
  OR NEW.id IS NOT OLD.id OR NEW.kind IS NOT OLD.kind OR NEW.object_type IS NOT OLD.object_type OR NEW.object_id IS NOT OLD.object_id
  OR NEW.dedupe_key IS NOT OLD.dedupe_key OR NEW.facts IS NOT OLD.facts OR NEW.message IS NOT OLD.message OR NEW.created_at IS NOT OLD.created_at
  OR (OLD.model_text IS NOT NULL AND (NEW.model_text IS NOT OLD.model_text OR NEW.model_provider IS NOT OLD.model_provider OR NEW.model_name IS NOT OLD.model_name))
BEGIN
    SELECT RAISE(ABORT, 'an alert only changes by being closed (and its model wording added once)');
END;

CREATE TRIGGER alerts_no_delete
BEFORE DELETE ON alerts
BEGIN
    SELECT RAISE(ABORT, 'alerts are closed, never deleted');
END;
