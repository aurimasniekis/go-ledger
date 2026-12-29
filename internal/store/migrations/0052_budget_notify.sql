-- A budget can be left out of the two budget alerts (ADR-0125): the switch in
-- the budget's editor. Every budget there is tells, as the alerts did before.
ALTER TABLE budgets ADD COLUMN notify INTEGER NOT NULL DEFAULT 1 CHECK (notify IN (0, 1));

-- An open alert follows its situation: its facts and its message may change while
-- it is open (an amount used, the days left). A model's wording of the message
-- that went is taken away with it. The rest is as in 0051.
DROP TRIGGER alerts_only_close;
CREATE TRIGGER alerts_only_close
BEFORE UPDATE ON alerts
WHEN (OLD.state <> 'open' AND (NEW.state IS NOT OLD.state OR NEW.closed_at IS NOT OLD.closed_at))
  OR NEW.id IS NOT OLD.id OR NEW.kind IS NOT OLD.kind OR NEW.object_type IS NOT OLD.object_type OR NEW.object_id IS NOT OLD.object_id
  OR NEW.dedupe_key IS NOT OLD.dedupe_key OR NEW.created_at IS NOT OLD.created_at
  OR ((NEW.facts IS NOT OLD.facts OR NEW.message IS NOT OLD.message) AND (OLD.state <> 'open' OR NEW.state <> 'open'))
  OR (OLD.model_text IS NOT NULL AND (NEW.model_text IS NOT OLD.model_text OR NEW.model_provider IS NOT OLD.model_provider OR NEW.model_name IS NOT OLD.model_name)
      AND (NEW.model_text IS NOT NULL OR NEW.message IS OLD.message))
BEGIN
    SELECT RAISE(ABORT, 'an alert keeps what it is about, and its text once it is closed');
END;
