-- A person can change the expected amount of one due date, also when it has
-- payments (ADR-0129). occurrence_amount_changes is the history of those
-- changes: the new amount, the one it replaced and whether it is meant for
-- this date only. At most one row per occurrence is active. A "this date only"
-- row keeps a later edit of the commitment from rewriting the amount. An undo
-- marks the active row undone, restores previous_amount and makes previous_id
-- active again. A row is ended when an edit of the commitment rewrote the
-- amount, so nothing can restore a stale one. Concurrency is the occurrence's
-- version, which every change increases.
CREATE TABLE occurrence_amount_changes (
    id              TEXT PRIMARY KEY CHECK (length(id) = 26 AND id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    occurrence_id   TEXT NOT NULL REFERENCES commitment_occurrences (id) ON DELETE CASCADE CHECK (length(occurrence_id) = 26 AND occurrence_id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    amount          TEXT NOT NULL CHECK (length(amount) BETWEEN 1 AND 62 AND length(replace(replace(amount, '-', ''), '.', '')) BETWEEN 1 AND 60 AND amount NOT GLOB '*[^0-9.-]*' AND amount NOT GLOB '0[0-9]*' AND amount NOT GLOB '-0[0-9]*' AND replace(replace(amount, '0', ''), '.', '') <> '-' AND amount NOT GLOB '?*-*' AND amount NOT GLOB '*.*.*' AND amount NOT GLOB '*.' AND amount NOT GLOB '.*' AND amount NOT GLOB '-.*' AND amount GLOB '*[0-9]*' AND amount NOT GLOB '-*' AND replace(replace(amount, '0', ''), '.', '') <> ''),
    previous_amount TEXT NOT NULL CHECK (length(previous_amount) BETWEEN 1 AND 62 AND length(replace(replace(previous_amount, '-', ''), '.', '')) BETWEEN 1 AND 60 AND previous_amount NOT GLOB '*[^0-9.-]*' AND previous_amount NOT GLOB '0[0-9]*' AND previous_amount NOT GLOB '-0[0-9]*' AND replace(replace(previous_amount, '0', ''), '.', '') <> '-' AND previous_amount NOT GLOB '?*-*' AND previous_amount NOT GLOB '*.*.*' AND previous_amount NOT GLOB '*.' AND previous_amount NOT GLOB '.*' AND previous_amount NOT GLOB '-.*' AND previous_amount GLOB '*[0-9]*' AND previous_amount NOT GLOB '-*' AND replace(replace(previous_amount, '0', ''), '.', '') <> ''),
    currency        TEXT NOT NULL CHECK (length(currency) = 3 AND currency GLOB '[A-Z][A-Z][A-Z]'),
    previous_currency TEXT NOT NULL CHECK (length(previous_currency) = 3 AND previous_currency GLOB '[A-Z][A-Z][A-Z]' AND previous_currency = currency),
    this_date_only  INTEGER NOT NULL CHECK (this_date_only IN (0, 1)),
    previous_id     TEXT REFERENCES occurrence_amount_changes (id) ON DELETE CASCADE CHECK (previous_id IS NULL OR (length(previous_id) = 26 AND previous_id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]')),
    state           TEXT NOT NULL CHECK (state IN ('active', 'superseded', 'undone', 'ended')),
    set_at          TEXT NOT NULL CHECK (length(set_at) = 30 AND set_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    ended_at        TEXT CHECK (ended_at IS NULL OR (length(ended_at) = 30 AND ended_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')),
    CHECK ((state = 'active') = (ended_at IS NULL)),
    CHECK (previous_id IS NULL OR previous_id <> id)
) STRICT;

CREATE UNIQUE INDEX occurrence_amount_changes_active ON occurrence_amount_changes (occurrence_id) WHERE state = 'active';
CREATE INDEX occurrence_amount_changes_occurrence ON occurrence_amount_changes (occurrence_id, set_at);
CREATE INDEX occurrence_amount_changes_previous ON occurrence_amount_changes (previous_id);
