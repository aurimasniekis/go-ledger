-- Spending (task C, ADR-0124): budgets, a commitment as a contract with an
-- end, and proposals of commitments seen in the transactions.

-- A budget is a monthly amount in one currency for one category (its children
-- included) or one label. It is a limit the person set, never money set aside.
CREATE TABLE budgets (
    id TEXT PRIMARY KEY CHECK (length(id) = 26 AND id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    category_id TEXT REFERENCES categories (id) ON DELETE RESTRICT,
    label_id TEXT REFERENCES labels (id) ON DELETE RESTRICT,
    currency TEXT NOT NULL CHECK ((length(currency) = 3 AND currency GLOB '[A-Z][A-Z][A-Z]')),
    created_at TEXT NOT NULL CHECK (length(created_at) = 30 AND created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    updated_at TEXT NOT NULL CHECK (length(updated_at) = 30 AND updated_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
    CHECK ((category_id IS NULL) <> (label_id IS NULL))
) STRICT;

CREATE UNIQUE INDEX budgets_category ON budgets (category_id, currency) WHERE category_id IS NOT NULL;
CREATE UNIQUE INDEX budgets_label ON budgets (label_id, currency) WHERE label_id IS NOT NULL;

-- The amount from a month on, until the next row; NULL ends the budget. A past
-- month is always judged by the amount that applied then.
CREATE TABLE budget_amounts (
    budget_id TEXT NOT NULL REFERENCES budgets (id) ON DELETE CASCADE,
    from_month TEXT NOT NULL CHECK ((length(from_month) = 7 AND from_month GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]' AND substr(from_month, 6, 2) BETWEEN '01' AND '12')),
    amount TEXT CHECK (amount IS NULL OR (length(amount) BETWEEN 1 AND 62 AND length(replace(replace(amount, '-', ''), '.', '')) BETWEEN 1 AND 60 AND amount NOT GLOB '*[^0-9.-]*' AND amount NOT GLOB '0[0-9]*' AND amount NOT GLOB '-0[0-9]*' AND replace(replace(amount, '0', ''), '.', '') <> '-' AND amount NOT GLOB '?*-*' AND amount NOT GLOB '*.*.*' AND amount NOT GLOB '*.' AND amount NOT GLOB '.*' AND amount NOT GLOB '-.*' AND amount GLOB '*[0-9]*' AND amount NOT GLOB '-*' AND replace(replace(amount, '0', ''), '.', '') <> '')),
    currency TEXT CHECK (currency IS NULL OR (length(currency) = 3 AND currency GLOB '[A-Z][A-Z][A-Z]')),
    PRIMARY KEY (budget_id, from_month),
    CHECK ((amount IS NULL) = (currency IS NULL))
) STRICT;

-- What a contract adds to a commitment. Its end is the commitment's end_date;
-- nothing here changes an occurrence or a payment.
CREATE TABLE commitment_contracts (
    commitment_id TEXT PRIMARY KEY REFERENCES commitments (id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('lease', 'loan', 'installments', 'fixed_term')),
    signed_on TEXT CHECK (signed_on IS NULL OR (length(signed_on) = 10 AND signed_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date(signed_on) = signed_on)),
    paid_before_count INTEGER CHECK (paid_before_count IS NULL OR paid_before_count >= 1),
    created_at TEXT NOT NULL CHECK (length(created_at) = 30 AND created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    updated_at TEXT NOT NULL CHECK (length(updated_at) = 30 AND updated_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1)
) STRICT;

-- The amounts the person knows of a contract: the total to pay, the deposit
-- paid at the start, the final (buy-out) payment, and what was paid before
-- Ledger had the transactions. They change only with their contract's version.
CREATE TABLE commitment_contract_amounts (
    commitment_id TEXT NOT NULL REFERENCES commitment_contracts (commitment_id) ON DELETE CASCADE,
    what TEXT NOT NULL CHECK (what IN ('total', 'deposit', 'final', 'paid_before')),
    amount TEXT NOT NULL CHECK ((length(amount) BETWEEN 1 AND 62 AND length(replace(replace(amount, '-', ''), '.', '')) BETWEEN 1 AND 60 AND amount NOT GLOB '*[^0-9.-]*' AND amount NOT GLOB '0[0-9]*' AND amount NOT GLOB '-0[0-9]*' AND replace(replace(amount, '0', ''), '.', '') <> '-' AND amount NOT GLOB '?*-*' AND amount NOT GLOB '*.*.*' AND amount NOT GLOB '*.' AND amount NOT GLOB '.*' AND amount NOT GLOB '-.*' AND amount GLOB '*[0-9]*' AND amount NOT GLOB '-*' AND replace(replace(amount, '0', ''), '.', '') <> '')),
    currency TEXT NOT NULL CHECK ((length(currency) = 3 AND currency GLOB '[A-Z][A-Z][A-Z]')),
    PRIMARY KEY (commitment_id, what)
) STRICT;

-- A series of payments that looks like a commitment. Only a person makes a
-- commitment of it. series_key keeps a dismissed series from coming back.
CREATE TABLE commitment_proposals (
    id TEXT PRIMARY KEY CHECK (length(id) = 26 AND id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    series_key TEXT NOT NULL UNIQUE CHECK (length(series_key) BETWEEN 1 AND 200),
    name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
    merchant_id TEXT REFERENCES merchants (id) ON DELETE SET NULL,
    amount TEXT NOT NULL CHECK ((length(amount) BETWEEN 1 AND 62 AND length(replace(replace(amount, '-', ''), '.', '')) BETWEEN 1 AND 60 AND amount NOT GLOB '*[^0-9.-]*' AND amount NOT GLOB '0[0-9]*' AND amount NOT GLOB '-0[0-9]*' AND replace(replace(amount, '0', ''), '.', '') <> '-' AND amount NOT GLOB '?*-*' AND amount NOT GLOB '*.*.*' AND amount NOT GLOB '*.' AND amount NOT GLOB '.*' AND amount NOT GLOB '-.*' AND amount GLOB '*[0-9]*' AND amount NOT GLOB '-*' AND replace(replace(amount, '0', ''), '.', '') <> '')),
    currency TEXT NOT NULL CHECK ((length(currency) = 3 AND currency GLOB '[A-Z][A-Z][A-Z]')),
    every_months INTEGER NOT NULL CHECK (every_months BETWEEN 1 AND 12),
    looks_like TEXT NOT NULL CHECK (looks_like IN ('subscription', 'service', 'contract')),
    origin TEXT NOT NULL CHECK (origin IN ('rule', 'model')),
    state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'accepted', 'dismissed')),
    commitment_id TEXT REFERENCES commitments (id) ON DELETE SET NULL,
    created_at TEXT NOT NULL CHECK (length(created_at) = 30 AND created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    updated_at TEXT NOT NULL CHECK (length(updated_at) = 30 AND updated_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
    CHECK (commitment_id IS NULL OR state = 'accepted')
) STRICT;

CREATE INDEX commitment_proposals_merchant ON commitment_proposals (merchant_id);
CREATE INDEX commitment_proposals_commitment ON commitment_proposals (commitment_id);

CREATE TABLE commitment_proposal_transactions (
    proposal_id TEXT NOT NULL REFERENCES commitment_proposals (id) ON DELETE CASCADE,
    transaction_id TEXT NOT NULL REFERENCES bank_transactions (id) ON DELETE RESTRICT,
    PRIMARY KEY (proposal_id, transaction_id)
) STRICT;

CREATE INDEX commitment_proposal_transactions_transaction ON commitment_proposal_transactions (transaction_id);
