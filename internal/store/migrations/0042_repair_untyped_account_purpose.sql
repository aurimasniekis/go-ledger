-- Repair untyped accounts (task B8b fix, ADR-0093 point 10). An account whose
-- bank reported no type, or a code that cannot be parsed, now defaults to
-- 'day_to_day' so its money keeps counting in the outlook's balance. Rows an
-- import stored while the old rule was in force carry default_purpose 'other'
-- with a NULL provider_account_type; they become 'day_to_day' here instead of
-- waiting for the next import.
--
-- Untouched: an account with a present code (its default is the adapter's
-- mapping, 'other' for an unmapped one), an account whose default_purpose is
-- NULL (the type has not been read yet), and every person's choice, which is
-- kept in bank_account_purposes and never in this column.
UPDATE bank_accounts SET default_purpose = 'day_to_day'
 WHERE default_purpose = 'other' AND provider_account_type IS NULL;
