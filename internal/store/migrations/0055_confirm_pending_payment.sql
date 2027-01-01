-- ledger:foreign-keys-off
-- Confirm a payment that is still pending at the bank (C-PENDING-1 to 6,
-- ADR-0128). Existing matches keep every column: bank_state is NULL for all.
--
-- 1. payment_matches.bank_state records what the bank last did with a payment
--    a person confirmed while it was pending: 'pending', 'dropped',
--    'amount_changed' or 'already_paid'; NULL for every other match. What makes
--    a match payment evidence is the transaction's booking status, with one
--    exception: 'already_paid' (the payment came back after the occurrence was
--    paid otherwise) does not count until a person decides.
-- 2. payment_matches.evidence_pending is part of the purge's snapshot
--    (ADR-0082): the transaction was still pending when it was purged.
-- 3. A user or a token may confirm a pending transaction that is still
--    reported; automation may not (decision D8).
-- 4. When the bank books the payment as a new row, a match confirmed while
--    pending moves from the superseded row to that row, and only to it.
-- 5. payment_match_events is rebuilt to widen its action CHECK with what the
--    bank did. Rows keep their rowids, so the history order is unchanged
--    (ADR-0045 point 5).
-- 6. What tells whether a balance has the payment already:
--    bank_transactions.reported_since is when the bank reported a transaction
--    again after a balance without it (NULL: since imported_at).
--    payment_matches.booked_since is when the bank booked a payment confirmed
--    while it was pending: a balance from before that does not have the
--    booking. pending_since and pending_on are what reported_since and the
--    transaction's date were until then, for a balance that had the pending
--    payment; NULL when none can have.
ALTER TABLE payment_matches ADD COLUMN bank_state TEXT
    CHECK (bank_state IS NULL OR (bank_state IN ('pending', 'dropped', 'amount_changed', 'already_paid') AND state = 'confirmed' AND transaction_id IS NOT NULL));
ALTER TABLE payment_matches ADD COLUMN evidence_pending INTEGER
    CHECK (evidence_pending IS NULL OR (evidence_pending IN (0, 1) AND evidence_purged_at IS NOT NULL));
ALTER TABLE payment_matches ADD COLUMN booked_since TEXT
    CHECK (booked_since IS NULL OR (length(booked_since) = 30 AND booked_since GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'));
ALTER TABLE payment_matches ADD COLUMN pending_since TEXT
    CHECK (pending_since IS NULL OR (booked_since IS NOT NULL AND length(pending_since) = 30 AND pending_since GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'));
ALTER TABLE payment_matches ADD COLUMN pending_on TEXT
    CHECK ((pending_on IS NULL) = (pending_since IS NULL) AND (pending_on IS NULL OR (length(pending_on) = 10 AND pending_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]')));
ALTER TABLE bank_transactions ADD COLUMN reported_since TEXT
    CHECK (reported_since IS NULL OR (length(reported_since) = 30 AND reported_since GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'));

-- The import reads the few matches that wait for the bank on every window.
CREATE INDEX payment_matches_bank_state ON payment_matches (transaction_id) WHERE bank_state IS NOT NULL;
-- The outlook reads the payments confirmed while pending.
CREATE INDEX payment_matches_booked_since ON payment_matches (booked_since) WHERE booked_since IS NOT NULL;

DROP TRIGGER payment_matches_confirm_booked_insert;
CREATE TRIGGER payment_matches_confirm_booked_insert
BEFORE INSERT ON payment_matches
WHEN NEW.state = 'confirmed' AND NOT EXISTS (SELECT 1 FROM bank_transactions t WHERE t.id = NEW.transaction_id
    AND t.no_longer_reported_at IS NULL AND t.superseded_by IS NULL
    AND (t.booking_status = 'booked' OR (t.booking_status = 'pending' AND NEW.decided_by_kind IN ('user', 'token') AND NEW.bank_state IS 'pending')))
BEGIN
    SELECT RAISE(ABORT, 'only a booked, reported bank transaction can confirm a payment, or a pending one when a person confirms it');
END;

DROP TRIGGER payment_matches_confirm_booked_update;
CREATE TRIGGER payment_matches_confirm_booked_update
BEFORE UPDATE OF state ON payment_matches
WHEN NEW.state = 'confirmed' AND OLD.state <> 'confirmed' AND NOT EXISTS (SELECT 1 FROM bank_transactions t WHERE t.id = NEW.transaction_id
    AND t.no_longer_reported_at IS NULL AND t.superseded_by IS NULL
    AND (t.booking_status = 'booked' OR (t.booking_status = 'pending' AND NEW.decided_by_kind IN ('user', 'token') AND NEW.bank_state IS 'pending')))
BEGIN
    SELECT RAISE(ABORT, 'only a booked, reported bank transaction can confirm a payment, or a pending one when a person confirms it');
END;

DROP TRIGGER payment_matches_transaction_detach_only;
CREATE TRIGGER payment_matches_transaction_detach_only
BEFORE UPDATE OF transaction_id ON payment_matches
WHEN NOT (OLD.transaction_id IS NOT NULL AND NEW.transaction_id IS NULL AND OLD.evidence_purged_at IS NULL AND NEW.evidence_purged_at IS NOT NULL
    AND OLD.state <> 'suggested')
  AND NOT (OLD.state = 'confirmed' AND NEW.state = 'confirmed' AND OLD.bank_state IN ('pending', 'dropped', 'already_paid')
    AND EXISTS (SELECT 1 FROM bank_transactions p JOIN bank_transactions b ON b.id = p.superseded_by
        WHERE p.id = OLD.transaction_id AND b.id = NEW.transaction_id AND b.booking_status = 'booked'
          AND b.source_currency = NEW.currency AND b.source_amount GLOB '-*'))
BEGIN
    SELECT RAISE(ABORT, 'a payment match cannot change what it links, its currency or its origin');
END;

DROP TRIGGER payment_matches_purge_detaches_only;
CREATE TRIGGER payment_matches_purge_detaches_only
BEFORE UPDATE OF evidence_purged_at, evidence_amount, evidence_currency, evidence_booking_date, evidence_provider, evidence_counted, evidence_pending ON payment_matches
WHEN NOT (OLD.transaction_id IS NOT NULL AND NEW.transaction_id IS NULL AND OLD.evidence_purged_at IS NULL AND NEW.evidence_purged_at IS NOT NULL
    AND NEW.state IS OLD.state AND NEW.amount IS OLD.amount AND NEW.decided_by_kind IS OLD.decided_by_kind
    AND NEW.decided_by_user IS OLD.decided_by_user AND NEW.decided_by_via IS OLD.decided_by_via AND NEW.decided_at IS OLD.decided_at
    AND NEW.reason IS OLD.reason AND NEW.tolerance_amount IS OLD.tolerance_amount AND NEW.tolerance_currency IS OLD.tolerance_currency)
BEGIN
    SELECT RAISE(ABORT, 'a bank evidence snapshot is recorded only when the purge detaches a payment match');
END;

-- The transition trigger reads the history, so it goes before the rebuild.
DROP TRIGGER payment_matches_transitions;
CREATE TABLE payment_match_events_v55 (
    id          TEXT PRIMARY KEY CHECK (length(id) = 26 AND id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    match_id    TEXT NOT NULL REFERENCES payment_matches (id) ON DELETE CASCADE,
    action      TEXT NOT NULL CHECK (action IN ('suggested', 'confirmed', 'rejected', 'unmatched', 'corrected', 'reversed', 'unconfirmed', 'unrejected', 'booked', 'booking_changed', 'dropped', 'returned')),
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

INSERT INTO payment_match_events_v55 (rowid, id, match_id, action, state, amount, currency, actor_kind, actor_user, reason, at, actor_via, occurrence_version)
    SELECT rowid, id, match_id, action, state, amount, currency, actor_kind, actor_user, reason, at, actor_via, occurrence_version FROM payment_match_events ORDER BY rowid;

DROP TABLE payment_match_events;
ALTER TABLE payment_match_events_v55 RENAME TO payment_match_events;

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

-- The transition trigger, unchanged.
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
