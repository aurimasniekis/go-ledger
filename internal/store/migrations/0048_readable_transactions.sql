-- ledger:foreign-keys-off
-- Readable transactions (task A, ADR-0121): how categories, labels, merchants
-- and transactions look. Nothing here is a bank fact and nothing here writes
-- one: bank_transactions keeps the bank's own text untouched.
--
-- color is a token of the design system's palette, never a CSS value. icon is
-- an Iconify name (set:name) or NULL; icon data is never stored. Rows that
-- exist get colours in turn, so none starts plain.
ALTER TABLE categories ADD COLUMN color TEXT NOT NULL DEFAULT 'slate' CHECK (color IN ('slate', 'red', 'orange', 'amber', 'lime', 'green', 'teal', 'cyan', 'blue', 'indigo', 'violet', 'pink'));
ALTER TABLE categories ADD COLUMN icon TEXT CHECK (icon IS NULL OR (length(icon) BETWEEN 3 AND 100 AND icon GLOB '[a-z0-9]*:[a-z0-9]*' AND icon NOT GLOB '*[^a-z0-9:-]*' AND icon NOT GLOB '*:*:*'));
UPDATE categories SET color = (SELECT CASE n % 12 WHEN 0 THEN 'slate' WHEN 1 THEN 'red' WHEN 2 THEN 'orange' WHEN 3 THEN 'amber' WHEN 4 THEN 'lime' WHEN 5 THEN 'green' WHEN 6 THEN 'teal' WHEN 7 THEN 'cyan' WHEN 8 THEN 'blue' WHEN 9 THEN 'indigo' WHEN 10 THEN 'violet' WHEN 11 THEN 'pink' END FROM (SELECT id AS i, row_number() OVER (ORDER BY id) AS n FROM categories) WHERE i = categories.id);
ALTER TABLE labels ADD COLUMN color TEXT NOT NULL DEFAULT 'slate' CHECK (color IN ('slate', 'red', 'orange', 'amber', 'lime', 'green', 'teal', 'cyan', 'blue', 'indigo', 'violet', 'pink'));
ALTER TABLE labels ADD COLUMN icon TEXT CHECK (icon IS NULL OR (length(icon) BETWEEN 3 AND 100 AND icon GLOB '[a-z0-9]*:[a-z0-9]*' AND icon NOT GLOB '*[^a-z0-9:-]*' AND icon NOT GLOB '*:*:*'));
UPDATE labels SET color = (SELECT CASE n % 12 WHEN 0 THEN 'slate' WHEN 1 THEN 'red' WHEN 2 THEN 'orange' WHEN 3 THEN 'amber' WHEN 4 THEN 'lime' WHEN 5 THEN 'green' WHEN 6 THEN 'teal' WHEN 7 THEN 'cyan' WHEN 8 THEN 'blue' WHEN 9 THEN 'indigo' WHEN 10 THEN 'violet' WHEN 11 THEN 'pink' END FROM (SELECT id AS i, row_number() OVER (ORDER BY id) AS n FROM labels) WHERE i = labels.id);

-- What Ledger shows instead of the bank's text, one row per field: title (the
-- readable name), branch (the shop's branch or city) and kind (what sort of
-- payment it is). origin and source mean what they mean on
-- category_assignments; a person's row is never replaced by an automatic one.
CREATE TABLE transaction_details (
    transaction_id TEXT NOT NULL REFERENCES bank_transactions (id) ON DELETE RESTRICT,
    field TEXT NOT NULL CHECK (field IN ('title', 'branch', 'kind')),
    value TEXT NOT NULL CHECK (length(value) BETWEEN 1 AND 120),
    set_by_kind TEXT NOT NULL CHECK (set_by_kind IN ('user', 'token', 'system')),
    set_by_user TEXT CHECK (set_by_user IS NULL OR length(set_by_user) = 26),
    set_by_via TEXT NOT NULL CHECK (set_by_via IN ('session', 'token', 'mcp', 'system')),
    set_at TEXT NOT NULL CHECK (length(set_at) = 30 AND set_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    origin TEXT NOT NULL CHECK (origin IN ('user', 'rule', 'model')),
    source TEXT NOT NULL DEFAULT '' CHECK (length(source) <= 200),
    CHECK ((origin = 'user') = (source = '')),
    CHECK (field <> 'kind' OR value IN ('purchase', 'refund', 'fee', 'cash', 'own_transfer', 'transfer', 'income', 'interest')),
    PRIMARY KEY (transaction_id, field)
) STRICT;

-- A bank fee and the payment it was charged for. payment_id NULL is a person's
-- "belongs to no payment", which automatic runs must not undo.
CREATE TABLE transaction_fee_links (
    fee_id TEXT PRIMARY KEY REFERENCES bank_transactions (id) ON DELETE RESTRICT,
    payment_id TEXT REFERENCES bank_transactions (id) ON DELETE RESTRICT,
    set_by_kind TEXT NOT NULL CHECK (set_by_kind IN ('user', 'token', 'system')),
    set_by_user TEXT CHECK (set_by_user IS NULL OR length(set_by_user) = 26),
    set_by_via TEXT NOT NULL CHECK (set_by_via IN ('session', 'token', 'mcp', 'system')),
    set_at TEXT NOT NULL CHECK (length(set_at) = 30 AND set_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    origin TEXT NOT NULL CHECK (origin IN ('user', 'rule', 'model')),
    source TEXT NOT NULL DEFAULT '' CHECK (length(source) <= 200),
    CHECK ((origin = 'user') = (source = '')),
    CHECK (payment_id IS NULL OR payment_id <> fee_id),
    CHECK (payment_id IS NOT NULL OR origin = 'user')
) STRICT;

CREATE INDEX transaction_fee_links_payment ON transaction_fee_links (payment_id);

-- The merchant's website, which is what a logo is looked up by.
ALTER TABLE merchants ADD COLUMN domain TEXT CHECK (domain IS NULL OR (length(domain) BETWEEN 4 AND 253 AND domain GLOB '[a-z0-9]*.[a-z0-9]*' AND domain NOT GLOB '*[^a-z0-9.-]*'));
ALTER TABLE merchants ADD COLUMN domain_origin TEXT CHECK (domain_origin IS NULL OR domain_origin IN ('user', 'model'));

-- One stored logo, or the remembered outcome of looking for one. The image is
-- decoded and encoded again as PNG by Ledger before it is stored.
CREATE TABLE merchant_logos (
    merchant_id TEXT PRIMARY KEY REFERENCES merchants (id) ON DELETE CASCADE,
    status TEXT NOT NULL CHECK (status IN ('stored', 'none', 'failed', 'removed')),
    domain TEXT NOT NULL CHECK (length(domain) BETWEEN 4 AND 253),
    source TEXT NOT NULL CHECK (length(source) BETWEEN 1 AND 64),
    image BLOB CHECK (image IS NULL OR length(image) BETWEEN 1 AND 262144),
    sha256 TEXT CHECK (sha256 IS NULL OR length(sha256) = 64),
    provider_etag TEXT CHECK (provider_etag IS NULL OR length(provider_etag) <= 200),
    checked_at TEXT NOT NULL CHECK (length(checked_at) = 30 AND checked_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    CHECK ((status = 'stored') = (image IS NOT NULL) AND (image IS NULL) = (sha256 IS NULL))
) STRICT;

-- The assistant may add a spelling, so an alias can say so.
CREATE TABLE merchant_aliases_v48 (
    id TEXT PRIMARY KEY CHECK (length(id) = 26 AND id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    merchant_id TEXT NOT NULL REFERENCES merchants (id) ON DELETE RESTRICT,
    alias_key TEXT NOT NULL UNIQUE CHECK (alias_key <> '' AND length(alias_key) <= 200),
    name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
    origin TEXT NOT NULL CHECK (origin IN ('user', 'decision', 'upgrade', 'assistant')),
    created_at TEXT NOT NULL CHECK (length(created_at) = 30 AND created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')
) STRICT;
INSERT INTO merchant_aliases_v48 (id, merchant_id, alias_key, name, origin, created_at)
SELECT id, merchant_id, alias_key, name, origin, created_at FROM merchant_aliases;
DROP TABLE merchant_aliases;
ALTER TABLE merchant_aliases_v48 RENAME TO merchant_aliases;
CREATE INDEX merchant_aliases_merchant ON merchant_aliases (merchant_id, alias_key);
