-- Indexes for the foreign key columns SQLite searches once for every bank
-- transaction a purge deletes (ADR-0082). Without them each deleted row read a
-- whole table, so the time of a deletion grew with the square of its size.
--
-- Partial: only the rows that refer to a transaction are in them, so a
-- transaction imported without them costs nothing.
CREATE INDEX bank_transactions_superseded_by ON bank_transactions (superseded_by) WHERE superseded_by IS NOT NULL;
CREATE INDEX category_assignments_transaction ON category_assignments (transaction_id) WHERE transaction_id IS NOT NULL;
CREATE INDEX label_assignments_transaction ON label_assignments (transaction_id) WHERE transaction_id IS NOT NULL;
