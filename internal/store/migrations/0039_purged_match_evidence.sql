-- ledger:foreign-keys-off
-- Evidence snapshots of payment matches whose bank facts were purged
-- (decision D8, ADR-0082; the operator chose "evidence snapshot, then purge").
--
-- An explicit purge (ledger purge connection) deletes a disconnected
-- connection's bank facts. A payment match that refers to one of the purged
-- transactions and is kept (anything but a derived system suggestion) is
-- detached from it: transaction_id becomes NULL and the match keeps a minimal,
-- immutable snapshot of the evidence instead:
--
--   evidence_amount, evidence_currency  the transaction's signed source amount
--                                       and currency, exact text (ADR-0005)
--   evidence_booking_date               its booking date (else value date,
--                                       else transaction date: the evidence
--                                       date the payment state uses)
--   evidence_provider                   the provider that reported it
--   evidence_counted                    1 when the transaction counted as
--                                       money moved (booked, still reported,
--                                       not superseded) at the purge, so a
--                                       confirmed match keeps counting, or
--                                       not counting, exactly as before
--   evidence_purged_at                  when the bank evidence was purged
--
-- Descriptions, counterparties, provider identifiers and any other bank text
-- are not kept. A detached match never changes again: not its state, amount,
-- decision or snapshot. Its history entries stay as they were.
--
-- SQLite cannot make a column nullable in place, so payment_matches is
-- rebuilt (the 12-step procedure, foreign keys off: payment_match_events,
-- manual_payment_replacements and payment_match_rules refer to it by name and
-- keep their rows). Every trigger on the table is recreated: unchanged, except
--   - identity_immutable no longer covers transaction_id; the new
--     transaction_detach_only trigger allows exactly one change of it, to NULL
--     together with the snapshot;
--   - transitions lets that one update through on a rejected or reversed
--     match, whose state is otherwise final;
--   - new: a match is always created with a transaction and no snapshot, the
--     purge update changes nothing but the reference and the snapshot (and
--     version, updated_at), and a detached match is final.
CREATE TABLE payment_matches_v39 (
    id               TEXT PRIMARY KEY CHECK (length(id) = 26 AND id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    transaction_id   TEXT REFERENCES bank_transactions (id) ON DELETE RESTRICT,
    occurrence_id    TEXT NOT NULL REFERENCES commitment_occurrences (id) ON DELETE RESTRICT,
    amount           TEXT NOT NULL CHECK (length(amount) BETWEEN 1 AND 62 AND length(replace(replace(amount, '-', ''), '.', '')) BETWEEN 1 AND 60 AND amount NOT GLOB '*[^0-9.-]*' AND amount NOT GLOB '0[0-9]*' AND amount NOT GLOB '-0[0-9]*' AND replace(replace(amount, '0', ''), '.', '') <> '-' AND amount NOT GLOB '?*-*' AND amount NOT GLOB '*.*.*' AND amount NOT GLOB '*.' AND amount NOT GLOB '.*' AND amount NOT GLOB '-.*' AND amount GLOB '*[0-9]*' AND amount NOT GLOB '-*' AND replace(replace(amount, '0', ''), '.', '') <> ''),
    currency         TEXT NOT NULL CHECK (length(currency) = 3 AND currency GLOB '[A-Z][A-Z][A-Z]'),
    origin           TEXT NOT NULL CHECK (origin IN ('auto_rule', 'model_suggestion', 'user')),
    state            TEXT NOT NULL CHECK (state IN ('suggested', 'confirmed', 'rejected', 'reversed')),
    created_by_kind  TEXT NOT NULL CHECK (created_by_kind IN ('user', 'token', 'system')),
    created_by_user  TEXT CHECK (created_by_user IS NULL OR (length(created_by_user) = 26 AND created_by_user GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]')),
    decided_by_kind  TEXT CHECK (decided_by_kind IS NULL OR decided_by_kind IN ('user', 'token', 'system')),
    decided_by_user  TEXT CHECK (decided_by_user IS NULL OR (length(decided_by_user) = 26 AND decided_by_user GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]')),
    decided_at       TEXT CHECK (decided_at IS NULL OR (length(decided_at) = 30 AND decided_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')),
    reason           TEXT CHECK (reason IS NULL OR length(reason) BETWEEN 1 AND 500),
    created_at       TEXT NOT NULL CHECK (length(created_at) = 30 AND created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    updated_at       TEXT NOT NULL CHECK (length(updated_at) = 30 AND updated_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    version          INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
    tolerance_amount TEXT CHECK (tolerance_amount IS NULL OR (length(tolerance_amount) BETWEEN 1 AND 62 AND length(replace(replace(tolerance_amount, '-', ''), '.', '')) BETWEEN 1 AND 60 AND tolerance_amount NOT GLOB '*[^0-9.-]*' AND tolerance_amount NOT GLOB '0[0-9]*' AND tolerance_amount NOT GLOB '-0[0-9]*' AND replace(replace(tolerance_amount, '0', ''), '.', '') <> '-' AND tolerance_amount NOT GLOB '?*-*' AND tolerance_amount NOT GLOB '*.*.*' AND tolerance_amount NOT GLOB '*.' AND tolerance_amount NOT GLOB '.*' AND tolerance_amount NOT GLOB '-.*' AND tolerance_amount GLOB '*[0-9]*' AND tolerance_amount NOT GLOB '-*')),
    tolerance_currency TEXT CHECK (tolerance_currency IS NULL OR (length(tolerance_currency) = 3 AND tolerance_currency GLOB '[A-Z][A-Z][A-Z]')),
    created_by_via   TEXT CHECK (created_by_via IS NULL OR created_by_via IN ('session', 'token', 'mcp', 'system')),
    decided_by_via   TEXT CHECK (decided_by_via IS NULL OR decided_by_via IN ('session', 'token', 'mcp', 'system')),
    evidence_purged_at    TEXT CHECK (evidence_purged_at IS NULL OR (length(evidence_purged_at) = 30 AND evidence_purged_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')),
    evidence_amount       TEXT CHECK (evidence_amount IS NULL OR (length(evidence_amount) BETWEEN 1 AND 62 AND length(replace(replace(evidence_amount, '-', ''), '.', '')) BETWEEN 1 AND 60 AND evidence_amount NOT GLOB '*[^0-9.-]*' AND evidence_amount NOT GLOB '0[0-9]*' AND evidence_amount NOT GLOB '-0[0-9]*' AND replace(replace(evidence_amount, '0', ''), '.', '') <> '-' AND evidence_amount NOT GLOB '?*-*' AND evidence_amount NOT GLOB '*.*.*' AND evidence_amount NOT GLOB '*.' AND evidence_amount NOT GLOB '.*' AND evidence_amount NOT GLOB '-.*' AND evidence_amount GLOB '*[0-9]*')),
    evidence_currency     TEXT CHECK (evidence_currency IS NULL OR (length(evidence_currency) = 3 AND evidence_currency GLOB '[A-Z][A-Z][A-Z]')),
    evidence_booking_date TEXT CHECK (evidence_booking_date IS NULL OR (length(evidence_booking_date) = 10 AND evidence_booking_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date(evidence_booking_date) = evidence_booking_date)),
    evidence_provider     TEXT CHECK (evidence_provider IS NULL OR (evidence_provider <> '' AND length(evidence_provider) <= 64)),
    evidence_counted      INTEGER CHECK (evidence_counted IS NULL OR evidence_counted IN (0, 1)),
    CHECK ((decided_at IS NULL) = (decided_by_kind IS NULL)),
    CHECK (state = 'suggested' OR decided_at IS NOT NULL),
    CHECK ((transaction_id IS NULL) = (evidence_purged_at IS NOT NULL)),
    CHECK ((evidence_purged_at IS NULL) = (evidence_amount IS NULL)
       AND (evidence_purged_at IS NULL) = (evidence_currency IS NULL)
       AND (evidence_purged_at IS NULL) = (evidence_booking_date IS NULL)
       AND (evidence_purged_at IS NULL) = (evidence_provider IS NULL)
       AND (evidence_purged_at IS NULL) = (evidence_counted IS NULL)),
    CHECK (evidence_currency IS NULL OR evidence_currency = currency)
) STRICT;

INSERT INTO payment_matches_v39 (id, transaction_id, occurrence_id, amount, currency, origin, state, created_by_kind, created_by_user,
    decided_by_kind, decided_by_user, decided_at, reason, created_at, updated_at, version, tolerance_amount, tolerance_currency,
    created_by_via, decided_by_via)
SELECT id, transaction_id, occurrence_id, amount, currency, origin, state, created_by_kind, created_by_user,
    decided_by_kind, decided_by_user, decided_at, reason, created_at, updated_at, version, tolerance_amount, tolerance_currency,
    created_by_via, decided_by_via
FROM payment_matches ORDER BY rowid;

-- Triggers of other tables that name payment_matches are dropped first and
-- recreated unchanged after the rename (SQLite re-checks them on RENAME).
DROP TRIGGER commitment_occurrences_drop_open_suggestions;
DROP TRIGGER payment_match_events_currency;
DROP TRIGGER payment_match_events_history_kept;
DROP TRIGGER manual_payment_replacements_target;
DROP TRIGGER manual_payment_replacements_open_match;

DROP TABLE payment_matches;
ALTER TABLE payment_matches_v39 RENAME TO payment_matches;

CREATE TRIGGER commitment_occurrences_drop_open_suggestions
BEFORE DELETE ON commitment_occurrences
BEGIN
    DELETE FROM payment_matches WHERE occurrence_id = OLD.id AND state IN ('suggested', 'rejected');
END;

CREATE TRIGGER payment_match_events_currency
BEFORE INSERT ON payment_match_events
WHEN NEW.currency IS NOT (SELECT currency FROM payment_matches WHERE id = NEW.match_id)
BEGIN
    SELECT RAISE(ABORT, 'a payment match history entry must be in the currency of its match');
END;

CREATE TRIGGER payment_match_events_history_kept
BEFORE DELETE ON payment_match_events
WHEN (SELECT state FROM payment_matches WHERE id = OLD.match_id) IN ('confirmed', 'reversed')
BEGIN
    SELECT RAISE(ABORT, 'the history of a confirmed or reversed payment match is never deleted');
END;

CREATE TRIGGER manual_payment_replacements_target
BEFORE INSERT ON manual_payment_replacements
WHEN (SELECT occurrence_id FROM manual_payments WHERE id = NEW.manual_payment_id) IS NOT (SELECT occurrence_id FROM payment_matches WHERE id = NEW.match_id)
  OR (SELECT currency FROM manual_payments WHERE id = NEW.manual_payment_id) IS NOT (SELECT currency FROM payment_matches WHERE id = NEW.match_id)
  OR (SELECT deleted_at FROM manual_payments WHERE id = NEW.manual_payment_id) IS NOT NULL
BEGIN
    SELECT RAISE(ABORT, 'a manual payment is replaced only by a match of its occurrence, in its currency, while it is not deleted');
END;

CREATE TRIGGER manual_payment_replacements_open_match
BEFORE INSERT ON manual_payment_replacements
WHEN (SELECT state FROM payment_matches WHERE id = NEW.match_id) NOT IN ('suggested', 'confirmed')
BEGIN
    SELECT RAISE(ABORT, 'a manual payment is replaced only by an open payment match');
END;

CREATE INDEX payment_matches_transaction ON payment_matches (transaction_id, id);
CREATE INDEX payment_matches_occurrence ON payment_matches (occurrence_id, id);
CREATE UNIQUE INDEX payment_matches_open_pair ON payment_matches (transaction_id, occurrence_id) WHERE state IN ('suggested', 'confirmed');

-- What a link connects, its currency, origin and creation never change; a
-- different allocation target is a new link. The transaction reference is
-- guarded by payment_matches_transaction_detach_only below.
CREATE TRIGGER payment_matches_identity_immutable
BEFORE UPDATE OF id, occurrence_id, currency, origin, created_by_kind, created_by_user, created_at ON payment_matches
BEGIN
    SELECT RAISE(ABORT, 'a payment match cannot change what it links, its currency or its origin');
END;

-- The only change of the transaction reference: the purge detaching the match
-- from a purged transaction, recording the evidence snapshot in the same update.
CREATE TRIGGER payment_matches_transaction_detach_only
BEFORE UPDATE OF transaction_id ON payment_matches
WHEN NOT (OLD.transaction_id IS NOT NULL AND NEW.transaction_id IS NULL AND OLD.evidence_purged_at IS NULL AND NEW.evidence_purged_at IS NOT NULL
    AND OLD.state <> 'suggested')
BEGIN
    SELECT RAISE(ABORT, 'a payment match cannot change what it links, its currency or its origin');
END;

-- The purge's update records the snapshot and changes nothing else about the
-- match (its version and updated_at aside).
CREATE TRIGGER payment_matches_purge_detaches_only
BEFORE UPDATE OF evidence_purged_at, evidence_amount, evidence_currency, evidence_booking_date, evidence_provider, evidence_counted ON payment_matches
WHEN NOT (OLD.transaction_id IS NOT NULL AND NEW.transaction_id IS NULL AND OLD.evidence_purged_at IS NULL AND NEW.evidence_purged_at IS NOT NULL
    AND NEW.state IS OLD.state AND NEW.amount IS OLD.amount AND NEW.decided_by_kind IS OLD.decided_by_kind
    AND NEW.decided_by_user IS OLD.decided_by_user AND NEW.decided_by_via IS OLD.decided_by_via AND NEW.decided_at IS OLD.decided_at
    AND NEW.reason IS OLD.reason AND NEW.tolerance_amount IS OLD.tolerance_amount AND NEW.tolerance_currency IS OLD.tolerance_currency)
BEGIN
    SELECT RAISE(ABORT, 'a bank evidence snapshot is recorded only when the purge detaches a payment match');
END;

-- A match whose bank evidence was purged is final: its state, amount,
-- decision and snapshot never change.
CREATE TRIGGER payment_matches_evidence_purged_final
BEFORE UPDATE ON payment_matches
WHEN OLD.evidence_purged_at IS NOT NULL
BEGIN
    SELECT RAISE(ABORT, 'a payment match whose bank evidence was purged never changes');
END;

-- A new link always refers to a bank transaction and carries no snapshot.
CREATE TRIGGER payment_matches_insert_transaction
BEFORE INSERT ON payment_matches
WHEN NEW.transaction_id IS NULL OR NEW.evidence_purged_at IS NOT NULL
BEGIN
    SELECT RAISE(ABORT, 'a new payment match refers to a bank transaction');
END;

-- The allocation is in the transaction's and the occurrence's currency, and
-- only an outgoing (debit) transaction pays a commitment.
CREATE TRIGGER payment_matches_currency_insert
BEFORE INSERT ON payment_matches
WHEN NEW.currency IS NOT (SELECT source_currency FROM bank_transactions WHERE id = NEW.transaction_id)
  OR NEW.currency IS NOT (SELECT currency FROM commitment_occurrences WHERE id = NEW.occurrence_id)
BEGIN
    SELECT RAISE(ABORT, 'a payment match must be in the currency of its transaction and its occurrence');
END;

CREATE TRIGGER payment_matches_debit_only
BEFORE INSERT ON payment_matches
WHEN (SELECT source_amount FROM bank_transactions WHERE id = NEW.transaction_id) NOT GLOB '-*'
BEGIN
    SELECT RAISE(ABORT, 'only an outgoing bank transaction can pay an occurrence');
END;

-- A new link is a suggestion or a confirmation. A model suggestion is only
-- ever a suggestion (decision D9); a user's own match is a confirmation.
CREATE TRIGGER payment_matches_insert_state
BEFORE INSERT ON payment_matches
WHEN NEW.state NOT IN ('suggested', 'confirmed')
  OR (NEW.origin = 'model_suggestion' AND NEW.state <> 'suggested')
  OR (NEW.origin = 'user' AND NEW.state <> 'confirmed')
BEGIN
    SELECT RAISE(ABORT, 'a payment match starts as a suggestion or a confirmation its origin allows');
END;

-- Only a booked, still reported, not superseded transaction can confirm a
-- payment: a pending one only ever produces suggestions (decision D8).
CREATE TRIGGER payment_matches_confirm_booked_insert
BEFORE INSERT ON payment_matches
WHEN NEW.state = 'confirmed' AND NOT EXISTS (SELECT 1 FROM bank_transactions t WHERE t.id = NEW.transaction_id
    AND t.booking_status = 'booked' AND t.no_longer_reported_at IS NULL AND t.superseded_by IS NULL)
BEGIN
    SELECT RAISE(ABORT, 'only a booked, reported bank transaction can confirm a payment');
END;

CREATE TRIGGER payment_matches_confirm_booked_update
BEFORE UPDATE OF state ON payment_matches
WHEN NEW.state = 'confirmed' AND OLD.state <> 'confirmed' AND NOT EXISTS (SELECT 1 FROM bank_transactions t WHERE t.id = NEW.transaction_id
    AND t.booking_status = 'booked' AND t.no_longer_reported_at IS NULL AND t.superseded_by IS NULL)
BEGIN
    SELECT RAISE(ABORT, 'only a booked, reported bank transaction can confirm a payment');
END;

-- A suggestion can outlive a currency change of its unpaid occurrence (C2
-- rewrites unpaid occurrences); it can then no longer be confirmed.
CREATE TRIGGER payment_matches_currency_confirm
BEFORE UPDATE OF state ON payment_matches
WHEN NEW.state = 'confirmed' AND NEW.currency IS NOT (SELECT currency FROM commitment_occurrences WHERE id = NEW.occurrence_id)
BEGIN
    SELECT RAISE(ABORT, 'a payment match must be in the currency of its transaction and its occurrence');
END;

-- A confirmed or reversed link is payment history: it is never deleted.
CREATE TRIGGER payment_matches_history_kept
BEFORE DELETE ON payment_matches
WHEN OLD.state IN ('confirmed', 'reversed')
BEGIN
    SELECT RAISE(ABORT, 'a confirmed or reversed payment match is never deleted');
END;

CREATE TRIGGER payment_matches_not_on_cancelled
BEFORE INSERT ON payment_matches
WHEN (SELECT cancelled_at FROM commitment_occurrences WHERE id = NEW.occurrence_id) IS NOT NULL
BEGIN
    SELECT RAISE(ABORT, 'a cancelled occurrence takes no new payment match');
END;

CREATE TRIGGER payment_matches_tolerance_insert
BEFORE INSERT ON payment_matches
WHEN (NEW.tolerance_amount IS NULL) <> (NEW.tolerance_currency IS NULL) OR NEW.tolerance_currency <> NEW.currency
BEGIN
    SELECT RAISE(ABORT, 'a recorded tolerance has an amount and the match''s currency');
END;

CREATE TRIGGER payment_matches_tolerance_update
BEFORE UPDATE OF currency, tolerance_amount, tolerance_currency ON payment_matches
WHEN (NEW.tolerance_amount IS NULL) <> (NEW.tolerance_currency IS NULL) OR NEW.tolerance_currency <> NEW.currency
BEGIN
    SELECT RAISE(ABORT, 'a recorded tolerance has an amount and the match''s currency');
END;

CREATE TRIGGER payment_matches_created_via_immutable
BEFORE UPDATE OF created_by_via ON payment_matches
WHEN NEW.created_by_via IS NOT OLD.created_by_via
BEGIN
    SELECT RAISE(ABORT, 'a payment match cannot change how it was created');
END;

-- State changes: suggested -> confirmed or rejected; confirmed -> rejected
-- (unmatched), reversed or suggested (unconfirmed, ADR-0045). Rejected and
-- reversed are final, except for the purge detaching the match (ADR-0082).
CREATE TRIGGER payment_matches_transitions
BEFORE UPDATE ON payment_matches
WHEN (OLD.state IN ('rejected', 'reversed') AND NOT (OLD.transaction_id IS NOT NULL AND NEW.transaction_id IS NULL AND OLD.evidence_purged_at IS NULL AND NEW.evidence_purged_at IS NOT NULL AND NEW.state = OLD.state))
  OR NOT (NEW.state = OLD.state
       OR (OLD.state = 'suggested' AND NEW.state IN ('confirmed', 'rejected'))
       OR (OLD.state = 'confirmed' AND NEW.state IN ('rejected', 'reversed', 'suggested')))
BEGIN
    SELECT RAISE(ABORT, 'payment match state change not allowed');
END;

CREATE TRIGGER payment_matches_suggested_undecided
BEFORE UPDATE OF state ON payment_matches
WHEN NEW.state = 'suggested' AND OLD.state <> 'suggested'
  AND (NEW.decided_at IS NOT NULL OR NEW.decided_by_via IS NOT NULL OR NEW.tolerance_amount IS NOT NULL)
BEGIN
    SELECT RAISE(ABORT, 'an unconfirmed payment match carries no decision and no tolerance');
END;
