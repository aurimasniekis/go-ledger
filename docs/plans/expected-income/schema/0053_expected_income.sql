-- Expected income (ADR-0126) and the income a commitment is paid from (ADR-0127).
-- What a person expects, kept apart from bank facts: a day is what was expected,
-- an arrival is the link to the bank transaction that brought it.
CREATE TABLE expected_incomes (
    id TEXT PRIMARY KEY CHECK (length(id) = 26 AND id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
    amount TEXT NOT NULL CHECK ((length(amount) BETWEEN 1 AND 62 AND length(replace(replace(amount, '-', ''), '.', '')) BETWEEN 1 AND 60 AND amount NOT GLOB '*[^0-9.-]*' AND amount NOT GLOB '0[0-9]*' AND amount NOT GLOB '-0[0-9]*' AND replace(replace(amount, '0', ''), '.', '') <> '-' AND amount NOT GLOB '?*-*' AND amount NOT GLOB '*.*.*' AND amount NOT GLOB '*.' AND amount NOT GLOB '.*' AND amount NOT GLOB '-.*' AND amount GLOB '*[0-9]*' AND amount NOT GLOB '-*' AND replace(replace(amount, '0', ''), '.', '') <> '')),
    currency TEXT NOT NULL CHECK ((length(currency) = 3 AND currency GLOB '[A-Z][A-Z][A-Z]')),
    amount_kind TEXT NOT NULL CHECK (amount_kind IN ('exact', 'about')),
    -- Without an account the income is listed and never counted. Deleting a
    -- bank's data clears it first.
    account_id TEXT REFERENCES bank_accounts (id) ON DELETE RESTRICT,
    schedule TEXT NOT NULL CHECK (schedule IN ('day_of_month', 'last_working_day', 'every_weeks')),
    -- Months, or weeks for every_weeks.
    every INTEGER NOT NULL CHECK (every BETWEEN 1 AND 52),
    day INTEGER CHECK (day BETWEEN 1 AND 31),
    weekend TEXT NOT NULL CHECK (weekend IN ('same', 'before', 'after')),
    start_date TEXT NOT NULL CHECK (length(start_date) = 10 AND start_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date(start_date) = start_date),
    end_date TEXT CHECK (end_date IS NULL OR (length(end_date) = 10 AND end_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date(end_date) = end_date)),
    -- Who pays, in the form of a proposal's payee; NULL until it is known.
    payer_key TEXT CHECK (payer_key IS NULL OR length(payer_key) BETWEEN 1 AND 200),
    -- Whether its day starts a new stretch of the outlook.
    starts_stretch INTEGER NOT NULL DEFAULT 1 CHECK (starts_stretch IN (0, 1)),
    notes TEXT CHECK (notes IS NULL OR length(notes) BETWEEN 1 AND 2000),
    created_at TEXT NOT NULL CHECK (length(created_at) = 30 AND created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    updated_at TEXT NOT NULL CHECK (length(updated_at) = 30 AND updated_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
    CHECK (amount NOT LIKE '-%' AND replace(replace(amount, '0', ''), '.', '') <> ''),
    CHECK (schedule = 'every_weeks' OR every <= 12),
    CHECK ((schedule = 'day_of_month') = (day IS NOT NULL)),
    CHECK (end_date IS NULL OR end_date >= start_date)
) STRICT;

CREATE INDEX expected_incomes_account ON expected_incomes (account_id);

-- A day the income was expected on, stored once it is near or something was said
-- about it, so an edit never rewrites what was expected in the past.
CREATE TABLE expected_income_days (
    id TEXT PRIMARY KEY CHECK (length(id) = 26 AND id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    income_id TEXT NOT NULL REFERENCES expected_incomes (id) ON DELETE CASCADE,
    -- The day of the schedule, and the day after the weekend rule.
    scheduled_date TEXT NOT NULL CHECK (length(scheduled_date) = 10 AND scheduled_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date(scheduled_date) = scheduled_date),
    expected_date TEXT NOT NULL CHECK (length(expected_date) = 10 AND expected_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date(expected_date) = expected_date),
    amount TEXT NOT NULL CHECK ((length(amount) BETWEEN 1 AND 62 AND length(replace(replace(amount, '-', ''), '.', '')) BETWEEN 1 AND 60 AND amount NOT GLOB '*[^0-9.-]*' AND amount NOT GLOB '0[0-9]*' AND amount NOT GLOB '-0[0-9]*' AND replace(replace(amount, '0', ''), '.', '') <> '-' AND amount NOT GLOB '?*-*' AND amount NOT GLOB '*.*.*' AND amount NOT GLOB '*.' AND amount NOT GLOB '.*' AND amount NOT GLOB '-.*' AND amount GLOB '*[0-9]*' AND amount NOT GLOB '-*' AND replace(replace(amount, '0', ''), '.', '') <> '')),
    currency TEXT NOT NULL CHECK ((length(currency) = 3 AND currency GLOB '[A-Z][A-Z][A-Z]')),
    amount_kind TEXT NOT NULL CHECK (amount_kind IN ('exact', 'about')),
    -- The person's word: "that is all of it" or "it does not come this time".
    decision TEXT CHECK (decision IN ('complete', 'skipped')),
    created_at TEXT NOT NULL CHECK (length(created_at) = 30 AND created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    updated_at TEXT NOT NULL CHECK (length(updated_at) = 30 AND updated_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
    UNIQUE (income_id, scheduled_date)
) STRICT;

CREATE INDEX expected_income_days_expected ON expected_income_days (expected_date);

CREATE TABLE expected_income_arrivals (
    id TEXT PRIMARY KEY CHECK (length(id) = 26 AND id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    day_id TEXT NOT NULL REFERENCES expected_income_days (id) ON DELETE CASCADE,
    transaction_id TEXT REFERENCES bank_transactions (id) ON DELETE RESTRICT,
    state TEXT NOT NULL CHECK (state IN ('confirmed', 'rejected')),
    origin TEXT NOT NULL CHECK (origin IN ('auto', 'user')),
    -- What the bank said, kept when the bank's data is deleted (as ADR-0082).
    purged_amount TEXT CHECK (purged_amount IS NULL OR ((length(purged_amount) BETWEEN 1 AND 62 AND length(replace(replace(purged_amount, '-', ''), '.', '')) BETWEEN 1 AND 60 AND purged_amount NOT GLOB '*[^0-9.-]*' AND purged_amount NOT GLOB '0[0-9]*' AND purged_amount NOT GLOB '-0[0-9]*' AND replace(replace(purged_amount, '0', ''), '.', '') <> '-' AND purged_amount NOT GLOB '?*-*' AND purged_amount NOT GLOB '*.*.*' AND purged_amount NOT GLOB '*.' AND purged_amount NOT GLOB '.*' AND purged_amount NOT GLOB '-.*' AND purged_amount GLOB '*[0-9]*' AND purged_amount NOT GLOB '-*' AND replace(replace(purged_amount, '0', ''), '.', '') <> ''))),
    purged_currency TEXT CHECK (purged_currency IS NULL OR ((length(purged_currency) = 3 AND purged_currency GLOB '[A-Z][A-Z][A-Z]'))),
    purged_date TEXT CHECK (purged_date IS NULL OR (length(purged_date) = 10 AND purged_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date(purged_date) = purged_date)),
    created_at TEXT NOT NULL CHECK (length(created_at) = 30 AND created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    updated_at TEXT NOT NULL CHECK (length(updated_at) = 30 AND updated_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
    UNIQUE (day_id, transaction_id),
    CHECK ((purged_amount IS NULL) = (purged_currency IS NULL) AND (purged_amount IS NULL) = (purged_date IS NULL)),
    CHECK ((transaction_id IS NULL) = (purged_amount IS NOT NULL)),
    CHECK (state = 'confirmed' OR transaction_id IS NOT NULL),
    CHECK (state = 'confirmed' OR origin = 'user')
) STRICT;

CREATE INDEX expected_income_arrivals_transaction ON expected_income_arrivals (transaction_id);
-- One payment is one income: it is never counted for two days.
CREATE UNIQUE INDEX expected_income_arrivals_once ON expected_income_arrivals (transaction_id) WHERE state = 'confirmed';

CREATE TRIGGER expected_income_arrivals_credit_only
BEFORE INSERT ON expected_income_arrivals
WHEN NEW.transaction_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM bank_transactions t WHERE t.id = NEW.transaction_id AND t.booking_status = 'booked'
      AND t.source_amount NOT LIKE '-%' AND replace(replace(t.source_amount, '0', ''), '.', '') <> '')
BEGIN
    SELECT RAISE(ABORT, 'only a booked incoming transaction can be an expected income');
END;

-- A found series the person does not want offered again. The series itself is
-- worked out when read and never stored.
CREATE TABLE expected_income_dismissals (
    series_key TEXT PRIMARY KEY CHECK (length(series_key) BETWEEN 1 AND 200),
    created_at TEXT NOT NULL CHECK (length(created_at) = 30 AND created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')
) STRICT;

-- "Paid from this salary", every time: the income's last day on or before the
-- occurrence's date, or its first day after it. A grouping, never a payment.
CREATE TABLE commitment_paid_from (
    commitment_id TEXT PRIMARY KEY REFERENCES commitments (id) ON DELETE CASCADE,
    income_id TEXT NOT NULL REFERENCES expected_incomes (id) ON DELETE CASCADE,
    pick TEXT NOT NULL CHECK (pick IN ('on_or_before', 'after')),
    created_at TEXT NOT NULL CHECK (length(created_at) = 30 AND created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')
) STRICT;

CREATE INDEX commitment_paid_from_income ON commitment_paid_from (income_id);

-- The same for one occurrence only; without an income it says "by its date" and
-- overrides the commitment's.
CREATE TABLE occurrence_paid_from (
    occurrence_id TEXT PRIMARY KEY REFERENCES commitment_occurrences (id) ON DELETE CASCADE,
    income_id TEXT REFERENCES expected_incomes (id) ON DELETE CASCADE,
    scheduled_date TEXT CHECK (scheduled_date IS NULL OR (length(scheduled_date) = 10 AND scheduled_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date(scheduled_date) = scheduled_date)),
    created_at TEXT NOT NULL CHECK (length(created_at) = 30 AND created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    CHECK ((income_id IS NULL) = (scheduled_date IS NULL))
) STRICT;

CREATE INDEX occurrence_paid_from_income ON occurrence_paid_from (income_id);
