-- A salary paid in parts (ADR-0126 point 10). Each part is an expected income of
-- its own, so its days, links and choices work as for every other; this row
-- holds them together. What the person entered is read from the parts, and the
-- total is what they add up to, so the two can never disagree.
CREATE TABLE expected_income_splits (
    id TEXT PRIMARY KEY CHECK (length(id) = 26 AND id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    created_at TEXT NOT NULL CHECK (length(created_at) = 30 AND created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    updated_at TEXT NOT NULL CHECK (length(updated_at) = 30 AND updated_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1)
) STRICT;

ALTER TABLE expected_incomes ADD COLUMN split_id TEXT REFERENCES expected_income_splits (id) ON DELETE CASCADE;
-- The place of the part in the salary. NULL with a split_id: a part the salary
-- no longer has; it has ended and keeps its past.
ALTER TABLE expected_incomes ADD COLUMN part INTEGER
    CHECK (part IS NULL OR (part BETWEEN 1 AND 4 AND split_id IS NOT NULL AND every = 1 AND schedule <> 'every_weeks'));
-- How the person gave its amount: the amount itself, a percentage of the total,
-- or the rest of it.
ALTER TABLE expected_incomes ADD COLUMN share TEXT
    CHECK ((share IS NULL) = (part IS NULL) AND (share IS NULL OR share IN ('amount', 'percent', 'rest')));
-- Greater than 0 and less than 100, with at most two decimals.
ALTER TABLE expected_incomes ADD COLUMN percent TEXT
    CHECK ((percent IS NOT NULL) = (share IS NOT NULL AND share = 'percent') AND (percent IS NULL OR (percent GLOB '[0-9]*' AND percent NOT GLOB '*[^0-9.]*'
        AND percent NOT GLOB '0[0-9]*' AND percent NOT GLOB '[0-9][0-9][0-9]*' AND percent NOT GLOB '*.*.*' AND percent NOT GLOB '*.'
        AND percent NOT GLOB '*.[0-9][0-9][0-9]*' AND replace(replace(percent, '0', ''), '.', '') <> '')));

CREATE UNIQUE INDEX expected_incomes_part ON expected_incomes (split_id, part);

-- What a day of a part was planned with, when that is not what the income says
-- now: before the day was answered (the part), or before the salary was changed
-- (all of them). What a day is expected with is worked out from it when read.
ALTER TABLE expected_income_days ADD COLUMN part_amount TEXT
    CHECK (part_amount IS NULL OR (length(part_amount) BETWEEN 1 AND 62 AND length(replace(replace(part_amount, '-', ''), '.', '')) BETWEEN 1 AND 60 AND part_amount NOT GLOB '*[^0-9.-]*' AND part_amount NOT GLOB '0[0-9]*' AND part_amount NOT GLOB '-0[0-9]*' AND replace(replace(part_amount, '0', ''), '.', '') <> '-' AND part_amount NOT GLOB '?*-*' AND part_amount NOT GLOB '*.*.*' AND part_amount NOT GLOB '*.' AND part_amount NOT GLOB '.*' AND part_amount NOT GLOB '-.*' AND part_amount GLOB '*[0-9]*' AND part_amount NOT GLOB '-*' AND replace(replace(part_amount, '0', ''), '.', '') <> ''));
ALTER TABLE expected_income_days ADD COLUMN part_currency TEXT
    CHECK ((part_currency IS NULL) = (part_amount IS NULL) AND (part_currency IS NULL OR (length(part_currency) = 3 AND part_currency GLOB '[A-Z][A-Z][A-Z]')));
ALTER TABLE expected_income_days ADD COLUMN whole_amount TEXT
    CHECK (whole_amount IS NULL OR (part_amount IS NOT NULL AND length(whole_amount) BETWEEN 1 AND 62 AND length(replace(replace(whole_amount, '-', ''), '.', '')) BETWEEN 1 AND 60 AND whole_amount NOT GLOB '*[^0-9.-]*' AND whole_amount NOT GLOB '0[0-9]*' AND whole_amount NOT GLOB '-0[0-9]*' AND replace(replace(whole_amount, '0', ''), '.', '') <> '-' AND whole_amount NOT GLOB '?*-*' AND whole_amount NOT GLOB '*.*.*' AND whole_amount NOT GLOB '*.' AND whole_amount NOT GLOB '.*' AND whole_amount NOT GLOB '-.*' AND whole_amount GLOB '*[0-9]*' AND whole_amount NOT GLOB '-*' AND replace(replace(whole_amount, '0', ''), '.', '') <> ''));
ALTER TABLE expected_income_days ADD COLUMN whole_currency TEXT
    CHECK ((whole_currency IS NULL) = (whole_amount IS NULL) AND (whole_currency IS NULL OR (length(whole_currency) = 3 AND whole_currency GLOB '[A-Z][A-Z][A-Z]')));
ALTER TABLE expected_income_days ADD COLUMN terms_at TEXT
    CHECK ((terms_at IS NULL) = (whole_amount IS NULL) AND (terms_at IS NULL OR (length(terms_at) = 30 AND terms_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')));

-- A part goes only with its salary: deleting the salary has already removed its
-- row when it reaches the parts.
CREATE TRIGGER expected_incomes_part_stays
BEFORE DELETE ON expected_incomes
WHEN OLD.split_id IS NOT NULL AND EXISTS (SELECT 1 FROM expected_income_splits s WHERE s.id = OLD.split_id)
BEGIN
    SELECT RAISE(ABORT, 'a part of a split salary is deleted with the salary');
END;

CREATE TRIGGER expected_incomes_split_fixed
BEFORE UPDATE OF split_id ON expected_incomes
WHEN NEW.split_id IS NOT OLD.split_id
BEGIN
    SELECT RAISE(ABORT, 'an expected income stays in its salary');
END;
