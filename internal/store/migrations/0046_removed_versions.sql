-- The last version of a record that was removed and can be made again under the
-- same key (ADR-0011): a transfer mark, an account's purpose choice, a
-- purpose's counting setting and a merchant review. Without it the version of a
-- record made again restarted at 1, so a write holding the version of the
-- removed one (an Undo in an old notification) changed the new one.
--
-- Triggers keep it, so every way of removing a row writes it in the same
-- transaction, and a record made again continues from it. A record removed
-- before this migration has no row and starts at 1 once more. The row of a
-- transaction or an account goes with it, so none is left behind.
--
-- A later migration that rebuilds one of these tables must create its triggers
-- again, and must not copy rows through them.
CREATE TABLE removed_versions (
    kind         TEXT NOT NULL CHECK (kind IN ('transfer_mark', 'account_purpose', 'purpose_counting', 'merchant_review')),
    key          TEXT NOT NULL CHECK (key <> ''),
    last_version INTEGER NOT NULL CHECK (last_version >= 1),
    PRIMARY KEY (kind, key)
) STRICT;

CREATE TRIGGER transaction_transfer_marks_keep_version AFTER DELETE ON transaction_transfer_marks
BEGIN
    INSERT INTO removed_versions (kind, key, last_version) VALUES ('transfer_mark', OLD.transaction_id, OLD.version)
        ON CONFLICT (kind, key) DO UPDATE SET last_version = excluded.last_version;
END;

CREATE TRIGGER transaction_transfer_marks_continue_version AFTER INSERT ON transaction_transfer_marks
WHEN EXISTS (SELECT 1 FROM removed_versions WHERE kind = 'transfer_mark' AND key = NEW.transaction_id)
BEGIN
    UPDATE transaction_transfer_marks SET version = 1 + (SELECT last_version FROM removed_versions WHERE kind = 'transfer_mark' AND key = NEW.transaction_id)
        WHERE transaction_id = NEW.transaction_id;
END;

CREATE TRIGGER bank_account_purposes_keep_version AFTER DELETE ON bank_account_purposes
BEGIN
    INSERT INTO removed_versions (kind, key, last_version) VALUES ('account_purpose', OLD.account_id, OLD.version)
        ON CONFLICT (kind, key) DO UPDATE SET last_version = excluded.last_version;
END;

CREATE TRIGGER bank_account_purposes_continue_version AFTER INSERT ON bank_account_purposes
WHEN EXISTS (SELECT 1 FROM removed_versions WHERE kind = 'account_purpose' AND key = NEW.account_id)
BEGIN
    UPDATE bank_account_purposes SET version = 1 + (SELECT last_version FROM removed_versions WHERE kind = 'account_purpose' AND key = NEW.account_id)
        WHERE account_id = NEW.account_id;
END;

CREATE TRIGGER account_purpose_settings_keep_version AFTER DELETE ON account_purpose_settings
BEGIN
    INSERT INTO removed_versions (kind, key, last_version) VALUES ('purpose_counting', OLD.purpose, OLD.version)
        ON CONFLICT (kind, key) DO UPDATE SET last_version = excluded.last_version;
END;

CREATE TRIGGER account_purpose_settings_continue_version AFTER INSERT ON account_purpose_settings
WHEN EXISTS (SELECT 1 FROM removed_versions WHERE kind = 'purpose_counting' AND key = NEW.purpose)
BEGIN
    UPDATE account_purpose_settings SET version = 1 + (SELECT last_version FROM removed_versions WHERE kind = 'purpose_counting' AND key = NEW.purpose)
        WHERE purpose = NEW.purpose;
END;

CREATE TRIGGER merchant_reviews_keep_version AFTER DELETE ON merchant_reviews
BEGIN
    INSERT INTO removed_versions (kind, key, last_version) VALUES ('merchant_review', OLD.transaction_id, OLD.version)
        ON CONFLICT (kind, key) DO UPDATE SET last_version = excluded.last_version;
END;

CREATE TRIGGER merchant_reviews_continue_version AFTER INSERT ON merchant_reviews
WHEN EXISTS (SELECT 1 FROM removed_versions WHERE kind = 'merchant_review' AND key = NEW.transaction_id)
BEGIN
    UPDATE merchant_reviews SET version = 1 + (SELECT last_version FROM removed_versions WHERE kind = 'merchant_review' AND key = NEW.transaction_id)
        WHERE transaction_id = NEW.transaction_id;
END;

CREATE TRIGGER bank_transactions_forget_versions AFTER DELETE ON bank_transactions
BEGIN
    DELETE FROM removed_versions WHERE kind IN ('transfer_mark', 'merchant_review') AND key = OLD.id;
END;

CREATE TRIGGER bank_accounts_forget_versions AFTER DELETE ON bank_accounts
BEGIN
    DELETE FROM removed_versions WHERE kind = 'account_purpose' AND key = OLD.id;
END;
