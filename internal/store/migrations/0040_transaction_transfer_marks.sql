-- Transfer marks (task B6a, ADR-0088): the person's decision that a booked
-- bank transaction moved money between two of their own accounts
-- (own_transfer), or that it did not (not_own_transfer). The cash flow
-- (GET /cash-flow) leaves a transaction marked own_transfer out of money in
-- and money out; one marked not_own_transfer counts and is never offered as a
-- possible transfer again.
--
-- A mark is a correction kept apart from the bank fact: it is never written
-- into bank_transactions, and removing it brings back what the bank reported.
-- One mark per transaction; who decided it is kept as in merchant_reviews
-- (decided_kind, decided_user, decided_via), and every change is audited
-- (transaction.transfer_mark_set and transaction.transfer_mark_cleared).
-- version is the optimistic-concurrency version of the mark (ADR-0011).
--
-- No counterparty account identifier is stored: the providers' counterparty
-- account fields are not imported, so own transfers are never recognised
-- automatically (ADR-0088 point 2).
CREATE TABLE transaction_transfer_marks (
    transaction_id TEXT PRIMARY KEY REFERENCES bank_transactions (id) ON DELETE RESTRICT,
    mark           TEXT NOT NULL CHECK (mark IN ('own_transfer', 'not_own_transfer')),
    decided_kind   TEXT NOT NULL CHECK (decided_kind IN ('user', 'token', 'system')),
    decided_user   TEXT CHECK (decided_user IS NULL OR length(decided_user) = 26),
    decided_via    TEXT NOT NULL CHECK (decided_via IN ('session', 'token', 'mcp', 'system')),
    decided_at     TEXT NOT NULL CHECK (length(decided_at) = 30 AND decided_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    version        INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1)
) STRICT;
