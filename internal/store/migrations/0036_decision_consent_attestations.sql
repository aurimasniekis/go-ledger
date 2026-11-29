-- Decision consent attestations (ADR-0066 point 23, task S9): what the person
-- attested when granting a consent, for example that OpenRouter is used with
-- zero-data-retention routing only. attestations is a JSON array of attestation
-- codes (the vocabulary lives in internal/domain/decisions, per provider), kept
-- sorted and distinct; consents granted before this migration attested nothing,
-- which is exactly the empty array, not "unknown".
--
-- A consent is still revoked, never edited: the trigger that allowed only a
-- revocation is dropped and created again so that attestations are frozen like
-- every other granted member. Adding the column fires no trigger and rewrites
-- no existing row. The active-consent unique index, the no-delete trigger and
-- the rowid order the consent list relies on are untouched.
ALTER TABLE decision_consents ADD COLUMN attestations TEXT NOT NULL DEFAULT '[]'
    CHECK (json_valid(attestations) AND json_type(attestations) = 'array');

DROP TRIGGER decision_consents_only_revoked;

CREATE TRIGGER decision_consents_only_revoked
BEFORE UPDATE ON decision_consents
WHEN OLD.revoked_at IS NOT NULL
  OR NEW.id IS NOT OLD.id OR NEW.provider IS NOT OLD.provider OR NEW.purpose IS NOT OLD.purpose OR NEW.terms IS NOT OLD.terms OR NEW.fields IS NOT OLD.fields
  OR NEW.attestations IS NOT OLD.attestations
  OR NEW.granted_by_kind IS NOT OLD.granted_by_kind OR NEW.granted_by_user IS NOT OLD.granted_by_user OR NEW.granted_at IS NOT OLD.granted_at
  OR NEW.revoked_at IS NULL OR NEW.revoked_by_kind IS NULL
BEGIN
    SELECT RAISE(ABORT, 'a decision consent can only be revoked, once');
END;
