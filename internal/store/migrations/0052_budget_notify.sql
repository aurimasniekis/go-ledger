-- A budget can be left out of the two budget alerts (ADR-0125): the switch in
-- the budget's editor. Every budget there is tells, as the alerts did before.
ALTER TABLE budgets ADD COLUMN notify INTEGER NOT NULL DEFAULT 1 CHECK (notify IN (0, 1));
