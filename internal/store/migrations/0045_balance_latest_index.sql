-- The newest balance snapshot of each type of an account, without reading the
-- account's history: the connection views (and so the month summary) read it on
-- every request, and snapshots are append-only, so the history only grows.
CREATE INDEX bank_balance_snapshots_latest ON bank_balance_snapshots (account_id, balance_type, obtained_at);
