-- Each matching rule's outcome in the latest matching run that evaluated it
-- (ADR-0105). One row per rule, replaced by every run that has the rule
-- among its active rules; removed with the rule. It is run state, not
-- configuration: writing it never changes the rule's version, and it is not
-- audited (the run itself is, when a person requests it).
--
-- outcome: complete (evaluated on every eligible pair), incomplete (some pairs
-- were not judged; reasons say why: evaluation_budget, time_limit, cancelled,
-- evaluation_errors) or failed (not evaluated, or the run ended with an
-- error: not_compiled, run_failed). A failed row has no counts. The counts
-- are of candidate pairs only; no amount, bank text or expression is kept.
-- rule_version is the rule's version the run evaluated.
CREATE TABLE matching_rule_runs (
    rule_id      TEXT PRIMARY KEY REFERENCES matching_rules (id) ON DELETE CASCADE,
    rule_version INTEGER NOT NULL CHECK (rule_version >= 1),
    ran_at       TEXT NOT NULL CHECK (length(ran_at) = 30 AND ran_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    outcome      TEXT NOT NULL CHECK (outcome IN ('complete', 'incomplete', 'failed')),
    evaluated    INTEGER CHECK (evaluated >= 0),
    matched      INTEGER CHECK (matched >= 0 AND matched <= evaluated),
    errors       INTEGER CHECK (errors >= 0 AND errors <= evaluated),
    reasons      TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(reasons) AND json_type(reasons) = 'array' AND length(reasons) <= 400),
    CHECK ((outcome = 'failed') = (evaluated IS NULL)),
    CHECK ((evaluated IS NULL) = (matched IS NULL) AND (evaluated IS NULL) = (errors IS NULL)),
    CHECK ((outcome = 'complete') = (json_array_length(reasons) = 0))
) STRICT;
