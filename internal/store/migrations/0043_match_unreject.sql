-- ledger:foreign-keys-off
-- Un-reject a payment match (decision D-REJECT-UNDO, ADR-0045 amendment,
-- ADR-0035 point 5 as amended).
--
-- 1. A rejected match may go back to suggested ("unrejected"), only for the
--    person who rejected it and only inside the undo window the store checks,
--    as for an unconfirm (ADR-0045). The transition trigger is recreated to
--    allow rejected -> suggested, and only while the match's newest history
--    entry (rowid order) is the rejection: an unmatched confirmation is also
--    stored as rejected, but its newest entry is 'unmatched', so it stays
--    final here as in the store. The store updates the row before it writes
--    the 'unrejected' entry, so the rejection is still the newest entry when
--    the trigger runs. Reversed stays final. The purge's detach of a closed
--    match (ADR-0082) is still allowed.
-- 2. payment_match_events is rebuilt to widen its action CHECK with
--    'unrejected'. Rows are copied with their rowids, so the history order
--    (rowid order, ADR-0045 point 5) is unchanged; the index and triggers are
--    recreated as they were.
CREATE TABLE payment_match_events_v43 (
    id          TEXT PRIMARY KEY CHECK (length(id) = 26 AND id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    match_id    TEXT NOT NULL REFERENCES payment_matches (id) ON DELETE CASCADE,
    action      TEXT NOT NULL CHECK (action IN ('suggested', 'confirmed', 'rejected', 'unmatched', 'corrected', 'reversed', 'unconfirmed', 'unrejected')),
    state       TEXT NOT NULL CHECK (state IN ('suggested', 'confirmed', 'rejected', 'reversed')),
    amount      TEXT NOT NULL CHECK (length(amount) BETWEEN 1 AND 62 AND length(replace(replace(amount, '-', ''), '.', '')) BETWEEN 1 AND 60 AND amount NOT GLOB '*[^0-9.-]*' AND amount NOT GLOB '0[0-9]*' AND amount NOT GLOB '-0[0-9]*' AND replace(replace(amount, '0', ''), '.', '') <> '-' AND amount NOT GLOB '?*-*' AND amount NOT GLOB '*.*.*' AND amount NOT GLOB '*.' AND amount NOT GLOB '.*' AND amount NOT GLOB '-.*' AND amount GLOB '*[0-9]*' AND amount NOT GLOB '-*' AND replace(replace(amount, '0', ''), '.', '') <> ''),
    currency    TEXT NOT NULL CHECK (length(currency) = 3 AND currency GLOB '[A-Z][A-Z][A-Z]'),
    actor_kind  TEXT NOT NULL CHECK (actor_kind IN ('user', 'token', 'system')),
    actor_user  TEXT CHECK (actor_user IS NULL OR (length(actor_user) = 26 AND actor_user GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]')),
    reason      TEXT CHECK (reason IS NULL OR length(reason) BETWEEN 1 AND 500),
    at          TEXT NOT NULL CHECK (length(at) = 30 AND at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    actor_via   TEXT CHECK (actor_via IS NULL OR actor_via IN ('session', 'token', 'mcp', 'system')),
    occurrence_version INTEGER CHECK (occurrence_version IS NULL OR occurrence_version >= 1),
    CHECK (actor_via IS NULL OR (actor_via = 'session' AND actor_kind = 'user') OR (actor_via IN ('token', 'mcp') AND actor_kind = 'token') OR (actor_via = 'system' AND actor_kind = 'system'))
) STRICT;

INSERT INTO payment_match_events_v43 (rowid, id, match_id, action, state, amount, currency, actor_kind, actor_user, reason, at, actor_via, occurrence_version)
    SELECT rowid, id, match_id, action, state, amount, currency, actor_kind, actor_user, reason, at, actor_via, occurrence_version FROM payment_match_events ORDER BY rowid;

DROP TABLE payment_match_events;
ALTER TABLE payment_match_events_v43 RENAME TO payment_match_events;

CREATE INDEX payment_match_events_match ON payment_match_events (match_id, at, id);

-- A history entry is in its match's currency.
CREATE TRIGGER payment_match_events_currency
BEFORE INSERT ON payment_match_events
WHEN NEW.currency IS NOT (SELECT currency FROM payment_matches WHERE id = NEW.match_id)
BEGIN
    SELECT RAISE(ABORT, 'a payment match history entry must be in the currency of its match');
END;

-- The history of a confirmed or reversed match is payment history too: it is
-- never deleted on its own.
CREATE TRIGGER payment_match_events_history_kept
BEFORE DELETE ON payment_match_events
WHEN (SELECT state FROM payment_matches WHERE id = OLD.match_id) IN ('confirmed', 'reversed')
BEGIN
    SELECT RAISE(ABORT, 'the history of a confirmed or reversed payment match is never deleted');
END;

CREATE TRIGGER payment_match_events_append_only
BEFORE UPDATE ON payment_match_events
BEGIN
    SELECT RAISE(ABORT, 'payment match history is append-only');
END;

-- The transition trigger reads the rebuilt history table, so it is recreated
-- after the rebuild.
DROP TRIGGER payment_matches_transitions;
CREATE TRIGGER payment_matches_transitions
BEFORE UPDATE ON payment_matches
WHEN (OLD.state = 'reversed' AND NOT (OLD.transaction_id IS NOT NULL AND NEW.transaction_id IS NULL AND OLD.evidence_purged_at IS NULL AND NEW.evidence_purged_at IS NOT NULL AND NEW.state = OLD.state))
  OR (OLD.state = 'rejected'
      AND NOT (OLD.transaction_id IS NOT NULL AND NEW.transaction_id IS NULL AND OLD.evidence_purged_at IS NULL AND NEW.evidence_purged_at IS NOT NULL AND NEW.state = OLD.state)
      AND NOT (NEW.state = 'suggested' AND OLD.transaction_id IS NOT NULL AND NEW.transaction_id IS OLD.transaction_id AND NEW.evidence_purged_at IS NULL
               AND (SELECT action FROM payment_match_events WHERE match_id = OLD.id ORDER BY rowid DESC LIMIT 1) IS 'rejected'))
  OR NOT (NEW.state = OLD.state
       OR (OLD.state = 'suggested' AND NEW.state IN ('confirmed', 'rejected'))
       OR (OLD.state = 'confirmed' AND NEW.state IN ('rejected', 'reversed', 'suggested'))
       OR (OLD.state = 'rejected' AND NEW.state = 'suggested'))
BEGIN
    SELECT RAISE(ABORT, 'payment match state change not allowed');
END;
