-- Fixture: a database at schema version 55: the version 54 fixture with
-- migration 0055 (confirm_pending_payment) applied verbatim. Upgrading it must
-- apply migration 0056 (occurrence_amount_changes): every occurrence keeps its
-- amount and version, and no amount was changed by hand.
PRAGMA foreign_keys=OFF;
CREATE TABLE schema_migrations (
    version    INTEGER PRIMARY KEY CHECK (version > 0),
    name       TEXT NOT NULL CHECK (name <> ''),
    checksum   TEXT NOT NULL CHECK (length(checksum) = 64),
    applied_at TEXT NOT NULL CHECK (length(applied_at) = 30 AND applied_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')
) STRICT;
INSERT INTO schema_migrations VALUES(1,'schema_migrations','25048313703a8dafc7f42d4f2c330ed308d20076538c0b8879f6c0f271bed0e7','2026-01-02T03:04:05.000000000Z');
INSERT INTO schema_migrations VALUES(2,'settings','1c6f00996da58a0eb4c77a4a0997e1016feb5809f3c8bd704de707704b0b5fde','2026-01-03T03:04:05.000000000Z');
INSERT INTO schema_migrations VALUES(3,'outbox','9c9ebc162255cd5655e73eed989b07300edb5dc1a5402235b679d02d7f6be7fb','2026-01-04T03:04:05.000000000Z');
INSERT INTO schema_migrations VALUES(4,'bank_facts','03b8d666f3a3c02bec5f07e98680a825c59844869e32ca9b1d8cc9e400140e91','2026-01-05T03:04:05.000000000Z');
INSERT INTO schema_migrations VALUES(5,'bank_refresh','b59078d9fc18ced1c8e4d60893d39c251701b88d0a22d7d7edc74a58e062a041','2026-01-06T03:04:05.000000000Z');
INSERT INTO schema_migrations VALUES(6,'users','e80355d8b6692e71df243b1ed470a462259ad17f253f5850194cec4084404b91','2026-01-09T03:04:05.000000000Z');
INSERT INTO schema_migrations VALUES(7,'fx_rates','aa96ad39b3c724e1101381b03b879329435785083a8b7918e66016fe50832dc9','2026-01-11T03:04:05.000000000Z');
INSERT INTO schema_migrations VALUES(8,'audit_log','f0d3774ff897e1e85e2d9dcf1f74bdb80165cc70e67f935d30746af42e1a1a52','2026-01-12T03:04:05.000000000Z');
INSERT INTO schema_migrations VALUES(9,'commitments','b17255944e1ce602779e41686d1b55517be18a6f56bdc386895b9b3bbdff0338','2026-01-13T03:04:05.000000000Z');
INSERT INTO schema_migrations VALUES(10,'auth_sessions','d32d6546afacbe798638643401c7f8a34ce6f66116c5619bc2b247988beebb25','2026-01-14T03:04:05.000000000Z');
INSERT INTO schema_migrations VALUES(11,'commitment_occurrences','e6ac2f78a35aa6f59db95ef2bb345e362fe38bc5310561c367120e3f4c470b6c','2026-01-15T03:04:05.000000000Z');
INSERT INTO schema_migrations VALUES(12,'api_tokens','9273c12d90e8c934be988f3ed646b82f729a2c60fe86c6463ae057b594622dcf','2026-01-15T03:04:05.000000000Z');
INSERT INTO schema_migrations VALUES(13,'totp','3fca5b1d67e9bb9664d8b4a2633b0c0aa8c6322451d1d63e9e29f461210b0cb2','2026-01-16T03:04:05.000000000Z');
INSERT INTO schema_migrations VALUES(14,'payment_state','90d35392cfc52b69987b18ffbbd27cbf333a65aad9af0a0e76fc61e811c235b7','2026-01-17T03:04:05.000000000Z');
INSERT INTO schema_migrations VALUES(15,'oidc','8116d65cca9164158de661cf7a9daab1c83b6dab1bc3b6eede9d7c65a28045a4','2026-01-18T03:04:05.000000000Z');
INSERT INTO schema_migrations VALUES(16,'device_cookies','ca9bc9cdb936268e913c3643acf9d607b45fed829d779c7a7cccfa91b5a641bd','2026-01-19T03:04:05.000000000Z');
INSERT INTO schema_migrations VALUES(17,'payment_matches','4e63825de5c1bd9078ab96ff7280aa98468fdd06b058230a8841c7f2a1d7940f','2026-01-20T03:04:05.000000000Z');
INSERT INTO schema_migrations VALUES(18,'token_parents','a6577ff7eaadeb17f4c509141616da7bffdaf751c0a879e9b14e2882b34182f0','2026-01-21T03:04:05.000000000Z');
INSERT INTO schema_migrations VALUES(19,'manual_payment_soft_delete','0960ea2d0e6195cf08570177022ddece82a1847e74622c0ef60b78661805ea42','2026-01-22T03:04:05.000000000Z');
INSERT INTO schema_migrations VALUES(20,'commitment_match_tolerance','ed585e685d2a012a303fc7a4a59de3ccc741e96c3c9e8994a6ae1a34eb2fce98','2026-01-23T03:04:05.000000000Z');
INSERT INTO schema_migrations VALUES(21,'match_confirmed_tolerance','229bd318c3f54da5fa23e16b8dd617d04276f6e68a9d1038129254f31fcfb5d8','2026-01-24T03:04:05.000000000Z');
INSERT INTO schema_migrations VALUES(22,'bank_consent_origin','d12f7d3b431c95dfa6ef40414dcfaa084c04031662642997601cf38af32e6971','2026-01-25T03:04:05.000000000Z');
INSERT INTO schema_migrations VALUES(23,'match_unconfirm_provenance','9dd8ee4b481440b5c18f57803fab5a37704cc25fdf904ec2083236150a1eeb87','2026-01-26T03:04:05.000000000Z');
INSERT INTO schema_migrations VALUES(24,'manual_payment_replacements','b6607f614d2339d611dbe7239d49981a02ff4a4c6eaf0424b71a660053432a81','2026-01-27T03:04:05.000000000Z');
INSERT INTO schema_migrations VALUES(25,'deferral_plans','3e2701053fbfc027830110036f3a6cae23a5e1d54e59e6fe4e9b4d2833e1d32d','2026-01-28T03:04:05.000000000Z');
INSERT INTO schema_migrations VALUES(26,'merchants','620dc4063667ab53f34ca7b5007f6b03767314153382691e8c0e023bc1a4e8b5','2026-01-29T03:04:05.000000000Z');
INSERT INTO schema_migrations VALUES(27,'commitment_leeway','a6b7eaf5369f434d8357cd2a26edbc2a2f8fe810503bab303c7b09753bb0427d','2026-01-30T03:04:05.000000000Z');
INSERT INTO schema_migrations VALUES(28,'organisation','acf155fdb1388015e9b23242e631c32819b9ed073e8be7bb84c582428481eb18','2026-01-31T03:04:05.000000000Z');
INSERT INTO schema_migrations VALUES(29,'deferral_fee_paid','e7f77758369835051625761e928004b340bbf1f80893ff36ee690e3cde9d9e9e','2026-02-01T03:04:05.000000000Z');
INSERT INTO schema_migrations VALUES(30,'merchant_records','2fb9735bc57c35b068d80143220fb6812b38da79e9673168a666112356d00b57','2026-02-02T03:04:05.000000000Z');
INSERT INTO schema_migrations VALUES(31,'decision_providers','05bfc900a4b71b9c5f1dccb6804e7801494800541057a2c0b4168d25108a858a','2026-02-03T03:04:05.000000000Z');
INSERT INTO schema_migrations VALUES(32,'decision_tasks','b35c4fa572587bf4f9de286ab3b2fbfbc1bd1e8f3bf65dedd010203907b92edc','2026-02-04T03:04:05.000000000Z');
INSERT INTO schema_migrations VALUES(33,'setting_groups','004ee45bdb3724a7a52aeae2c1efcb84f4b6dac4a71399328d82e4d9ecede405','2026-02-04T03:04:05.000000000Z');
INSERT INTO schema_migrations VALUES(34,'integration_secrets','480667ba9d65e4b8a7fc6c0f55640cf8c2ce8d0b6bb473fa408ea3c25b15fd0d','2026-02-05T03:04:05.000000000Z');
INSERT INTO schema_migrations VALUES(35,'session_auth_method','cd3fb0c92ffdc7f22e24954f952946753a1971efc190d596a3c2d173a844e4f0','2026-02-06T03:04:05.000000000Z');
INSERT INTO schema_migrations VALUES(36,'decision_consent_attestations','aeb515da2e4bdacf8e6f366cc023aab930778b38b1a0a55ff45c9dcce3d6e6ea','2026-02-07T03:04:05.000000000Z');
INSERT INTO schema_migrations VALUES(37,'bank_applications','c0d890bcd0b1e11b6765db49b3fcad4c9e24ac0c4034182c63f6d813fe0c3b60','2026-02-08T03:04:05.000000000Z');
INSERT INTO schema_migrations VALUES(38,'matching_rules','73b8cb08a973b2ea134b4288b0f62697852f1a94208a19ed78b16a5079667070','2026-02-09T03:04:05.000000000Z');
INSERT INTO schema_migrations VALUES(39,'purged_match_evidence','d24d62436f381fcf2c5d1a4bbf26574bab98c547c9ef86563b73b7223f7481f5','2026-02-10T03:04:05.000000000Z');
INSERT INTO schema_migrations VALUES(40,'transaction_transfer_marks','da193bfd5ccd47adc24b030511736302f75eb4636891222772e46982cf05dc9e','2026-11-30T12:43:32.933283831Z');
INSERT INTO schema_migrations VALUES(41,'account_purpose','40f6475b861435263c1acbe885818548708816326c6dfe661c9e2ee657acddb9','2026-11-30T13:00:00.000000000Z');
INSERT INTO schema_migrations VALUES(42,'repair_untyped_account_purpose','4b876fced8438a762cb1eb3ad2b966c96e392faad65d7c17ac8ad7ebfb02c009','2026-12-01T12:00:00.000000000Z');
CREATE TABLE settings (
    key        TEXT PRIMARY KEY CHECK (key <> ''),
    value      TEXT NOT NULL,
    updated_at TEXT NOT NULL CHECK (length(updated_at) = 30 AND updated_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')
) STRICT;
INSERT INTO settings VALUES('reporting.timezone','Europe/Vilnius','2026-01-03T03:04:05.000000000Z');
CREATE TABLE outbox (
    seq             INTEGER PRIMARY KEY AUTOINCREMENT,
    id              TEXT NOT NULL UNIQUE CHECK (length(id) = 26),
    subject         TEXT NOT NULL CHECK (length(subject) <= 256 AND subject GLOB 'evt.ledger.*.*'),
    type            TEXT NOT NULL CHECK (type GLOB 'ledger.*.*.v[1-9]*'),
    source          TEXT NOT NULL CHECK (source <> ''),
    occurred_at     TEXT NOT NULL CHECK (length(occurred_at) = 30 AND occurred_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    payload         TEXT NOT NULL CHECK (json_valid(payload) AND json_type(payload) = 'object'),
    state           TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'published', 'failed')),
    attempts        INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    next_attempt_at TEXT NOT NULL CHECK (length(next_attempt_at) = 30 AND next_attempt_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    published_at    TEXT CHECK (published_at IS NULL OR (length(published_at) = 30 AND published_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')),
    failed_at       TEXT CHECK (failed_at IS NULL OR (length(failed_at) = 30 AND failed_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')),
    last_error      TEXT NOT NULL DEFAULT '',
    created_at      TEXT NOT NULL CHECK (length(created_at) = 30 AND created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    CHECK ((state = 'published') = (published_at IS NOT NULL)),
    CHECK ((state = 'failed') = (failed_at IS NOT NULL))
) STRICT;
INSERT INTO outbox VALUES(1,'01JZ0000000000000000000001','evt.ledger.example.created','ledger.example.created.v1','ledger','2026-01-04T04:00:00.000000000Z','{"n":1}','published',1,'2026-01-04T04:00:00.000000000Z','2026-01-04T04:00:01.000000000Z',NULL,'','2026-01-04T04:00:00.000000000Z');
INSERT INTO outbox VALUES(2,'01JZ0000000000000000000002','evt.ledger.example.updated','ledger.example.updated.v1','ledger','2026-01-04T05:00:00.000000000Z','{"n":2}','pending',0,'2026-01-04T05:00:00.000000000Z',NULL,NULL,'','2026-01-04T05:00:00.000000000Z');
CREATE TABLE bank_connections (
    id                  TEXT PRIMARY KEY CHECK (length(id) = 26 AND id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    provider            TEXT NOT NULL CHECK (provider <> '' AND provider NOT GLOB '*[^a-z0-9_]*'),
    application         TEXT NOT NULL CHECK (application <> ''),
    mode                TEXT NOT NULL CHECK (mode IN ('app', 'developer')),
    environment         TEXT NOT NULL CHECK (environment IN ('production', 'sandbox')),
    account_access      TEXT NOT NULL CHECK (account_access IN ('all', 'linked_only')),
    institution_id      TEXT NOT NULL CHECK (institution_id <> ''),
    institution_name    TEXT NOT NULL,
    institution_country TEXT NOT NULL CHECK (length(institution_country) = 2 AND institution_country GLOB '[A-Z][A-Z]'),
    status              TEXT NOT NULL CHECK (status IN ('pending', 'active', 'reconnect_required', 'failed', 'disconnected')),
    consent_state       TEXT UNIQUE CHECK (consent_state IS NULL OR consent_state <> ''),
    session_reference   TEXT CHECK (session_reference IS NULL OR session_reference <> ''),
    consent_expires_at  TEXT CHECK (consent_expires_at IS NULL OR (length(consent_expires_at) = 30 AND consent_expires_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')),
    consent_granted_at  TEXT CHECK (consent_granted_at IS NULL OR (length(consent_granted_at) = 30 AND consent_granted_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')),
    last_error_kind     TEXT NOT NULL DEFAULT '' CHECK (last_error_kind IN ('', 'reconnect_required', 'rate_limited', 'retryable', 'permanent', 'canceled')),
    last_error_code     TEXT NOT NULL DEFAULT '',
    created_at          TEXT NOT NULL CHECK (length(created_at) = 30 AND created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    updated_at          TEXT NOT NULL CHECK (length(updated_at) = 30 AND updated_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    version             INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1), consent_started_at TEXT CHECK (consent_started_at IS NULL OR (length(consent_started_at) = 30 AND consent_started_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')), consent_initiator TEXT NOT NULL DEFAULT '',
    CHECK (status <> 'active' OR (session_reference IS NOT NULL AND consent_expires_at IS NOT NULL))
) STRICT;
INSERT INTO bank_connections VALUES('01JZ0000000000000000000010','fake','fake-app','app','sandbox','all','Fake Bank','Fake Bank','FI','active',NULL,'fake-session-1','2026-07-01T00:00:00.000000000Z','2026-01-05T03:04:05.000000000Z','','','2026-01-05T03:04:05.000000000Z','2026-01-05T03:04:05.000000000Z',2,NULL,'');
INSERT INTO bank_connections VALUES('01JZ0000000000000000000090','fake','fake-app','app','sandbox','all','Fake Bank','Fake Bank','FI','pending','waiting-state',NULL,NULL,NULL,'','','2026-01-22T03:04:05.000000000Z','2026-01-22T04:00:00.000000000Z',1,'2026-01-22T04:00:00.000000000Z','');
CREATE TABLE bank_accounts (
    id                    TEXT PRIMARY KEY CHECK (length(id) = 26 AND id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    connection_id         TEXT NOT NULL REFERENCES bank_connections (id) ON DELETE RESTRICT,
    provider              TEXT NOT NULL CHECK (provider <> ''),
    external_id           TEXT NOT NULL CHECK (external_id <> ''),
    provider_handle       TEXT,
    iban                  TEXT,
    bban                  TEXT,
    masked_pan            TEXT,
    other_identifier      TEXT,
    name                  TEXT NOT NULL DEFAULT '',
    product               TEXT NOT NULL DEFAULT '',
    currency              TEXT NOT NULL CHECK (length(currency) = 3 AND currency GLOB '[A-Z][A-Z][A-Z]'),
    first_seen_at         TEXT NOT NULL CHECK (length(first_seen_at) = 30 AND first_seen_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    last_seen_at          TEXT NOT NULL CHECK (length(last_seen_at) = 30 AND last_seen_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    no_longer_reported_at TEXT CHECK (no_longer_reported_at IS NULL OR (length(no_longer_reported_at) = 30 AND no_longer_reported_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')), provider_account_type TEXT
    CHECK (provider_account_type IS NULL OR (length(provider_account_type) BETWEEN 1 AND 35 AND provider_account_type NOT GLOB '*[^A-Z0-9]*')), default_purpose TEXT
    CHECK (default_purpose IS NULL OR default_purpose IN ('day_to_day', 'savings', 'emergency_fund', 'credit_card', 'loan', 'investment', 'other')),
    UNIQUE (provider, external_id)
) STRICT;
INSERT INTO bank_accounts VALUES('01JZ0000000000000000000011','01JZ0000000000000000000010','fake','fake-hash-eur-0001','fake-session-1-acct-1','XX00FAKE0000000000000001',NULL,NULL,NULL,'Everyday','Current account','EUR','2026-01-05T03:04:05.000000000Z','2026-01-05T03:04:05.000000000Z',NULL,NULL,NULL);
INSERT INTO bank_accounts VALUES('01JZ0000000000000000000012','01JZ0000000000000000000010','fake','fake-hash-eur-0002',NULL,NULL,NULL,NULL,NULL,'Untyped','','EUR','2026-11-30T13:00:00.000000000Z','2026-11-30T13:00:00.000000000Z',NULL,NULL,'day_to_day');
INSERT INTO bank_accounts VALUES('01JZ0000000000000000000013','01JZ0000000000000000000010','fake','fake-hash-eur-0003',NULL,NULL,NULL,NULL,NULL,'Transacting','','EUR','2026-11-30T13:00:00.000000000Z','2026-11-30T13:00:00.000000000Z',NULL,'TRAN','other');
INSERT INTO bank_accounts VALUES('01JZ0000000000000000000014','01JZ0000000000000000000010','fake','fake-hash-eur-0004',NULL,NULL,NULL,NULL,NULL,'Untyped with a choice','','EUR','2026-11-30T13:00:00.000000000Z','2026-11-30T13:00:00.000000000Z',NULL,NULL,'other');
INSERT INTO bank_accounts VALUES('01JZ0000000000000000000015','01JZ0000000000000000000010','fake','fake-hash-eur-0005',NULL,NULL,NULL,NULL,NULL,'Current','','EUR','2026-11-30T13:00:00.000000000Z','2026-11-30T13:00:00.000000000Z',NULL,'CACC','day_to_day');
CREATE TABLE bank_balance_snapshots (
    id             TEXT PRIMARY KEY CHECK (length(id) = 26 AND id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    account_id     TEXT NOT NULL REFERENCES bank_accounts (id) ON DELETE RESTRICT,
    balance_type   TEXT NOT NULL CHECK (balance_type IN ('booked', 'available', 'expected', 'other')),
    provider_type  TEXT NOT NULL CHECK (provider_type <> ''),
    amount         TEXT NOT NULL CHECK (length(amount) BETWEEN 1 AND 62 AND length(replace(replace(amount, '-', ''), '.', '')) BETWEEN 1 AND 60 AND amount NOT GLOB '*[^0-9.-]*' AND amount NOT GLOB '0[0-9]*' AND amount NOT GLOB '-0[0-9]*' AND replace(replace(amount, '0', ''), '.', '') <> '-' AND amount NOT GLOB '?*-*' AND amount NOT GLOB '*.*.*' AND amount NOT GLOB '*.' AND amount NOT GLOB '.*' AND amount NOT GLOB '-.*' AND amount GLOB '*[0-9]*'),
    currency       TEXT NOT NULL CHECK (length(currency) = 3 AND currency GLOB '[A-Z][A-Z][A-Z]'),
    reference_date TEXT CHECK (reference_date IS NULL OR (length(reference_date) = 10 AND reference_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date(reference_date) = reference_date)),
    obtained_at    TEXT NOT NULL CHECK (length(obtained_at) = 30 AND obtained_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')
) STRICT;
INSERT INTO bank_balance_snapshots VALUES('01JZ0000000000000000000012','01JZ0000000000000000000011','booked','CLBD','1250.40','EUR','2026-01-04','2026-01-05T03:04:05.000000000Z');
CREATE TABLE bank_transactions (
    id                      TEXT PRIMARY KEY CHECK (length(id) = 26 AND id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    account_id              TEXT NOT NULL REFERENCES bank_accounts (id) ON DELETE RESTRICT,
    provider                TEXT NOT NULL CHECK (provider <> ''),
    dedupe_key              TEXT NOT NULL CHECK (dedupe_key GLOB 'ref:?*#[1-9]*' OR dedupe_key GLOB 'fb:?*#[1-9]*'),
    key_kind                TEXT NOT NULL CHECK (key_kind IN ('entry_reference', 'fallback')),
    entry_reference         TEXT CHECK (entry_reference IS NULL OR entry_reference <> ''),
    provider_transaction_id TEXT,
    booking_status          TEXT NOT NULL CHECK (booking_status IN ('booked', 'pending', 'cancelled', 'other')),
    provider_status         TEXT NOT NULL CHECK (provider_status <> ''),
    source_amount           TEXT NOT NULL CHECK (length(source_amount) BETWEEN 1 AND 62 AND length(replace(replace(source_amount, '-', ''), '.', '')) BETWEEN 1 AND 60 AND source_amount NOT GLOB '*[^0-9.-]*' AND source_amount NOT GLOB '0[0-9]*' AND source_amount NOT GLOB '-0[0-9]*' AND replace(replace(source_amount, '0', ''), '.', '') <> '-' AND source_amount NOT GLOB '?*-*' AND source_amount NOT GLOB '*.*.*' AND source_amount NOT GLOB '*.' AND source_amount NOT GLOB '.*' AND source_amount NOT GLOB '-.*' AND source_amount GLOB '*[0-9]*'),
    source_currency         TEXT NOT NULL CHECK (length(source_currency) = 3 AND source_currency GLOB '[A-Z][A-Z][A-Z]'),
    instructed_amount       TEXT CHECK (instructed_amount IS NULL OR (length(instructed_amount) BETWEEN 1 AND 62 AND length(replace(replace(instructed_amount, '-', ''), '.', '')) BETWEEN 1 AND 60 AND instructed_amount NOT GLOB '*[^0-9.-]*' AND instructed_amount NOT GLOB '0[0-9]*' AND instructed_amount NOT GLOB '-0[0-9]*' AND replace(replace(instructed_amount, '0', ''), '.', '') <> '-' AND instructed_amount NOT GLOB '?*-*' AND instructed_amount NOT GLOB '*.*.*' AND instructed_amount NOT GLOB '*.' AND instructed_amount NOT GLOB '.*' AND instructed_amount NOT GLOB '-.*' AND instructed_amount GLOB '*[0-9]*')),
    instructed_currency     TEXT CHECK (instructed_currency IS NULL OR (length(instructed_currency) = 3 AND instructed_currency GLOB '[A-Z][A-Z][A-Z]')),
    booking_date            TEXT CHECK (booking_date IS NULL OR (length(booking_date) = 10 AND booking_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date(booking_date) = booking_date)),
    value_date              TEXT CHECK (value_date IS NULL OR (length(value_date) = 10 AND value_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date(value_date) = value_date)),
    transaction_date        TEXT CHECK (transaction_date IS NULL OR (length(transaction_date) = 10 AND transaction_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date(transaction_date) = transaction_date)),
    raw_description         TEXT NOT NULL DEFAULT '',
    counterparty_name       TEXT NOT NULL DEFAULT '',
    imported_at             TEXT NOT NULL CHECK (length(imported_at) = 30 AND imported_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    last_seen_at            TEXT NOT NULL CHECK (length(last_seen_at) = 30 AND last_seen_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    no_longer_reported_at   TEXT CHECK (no_longer_reported_at IS NULL OR (length(no_longer_reported_at) = 30 AND no_longer_reported_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')),
    superseded_by           TEXT REFERENCES bank_transactions (id) ON DELETE RESTRICT,
    UNIQUE (account_id, dedupe_key),
    CHECK ((key_kind = 'entry_reference') = (entry_reference IS NOT NULL)),
    CHECK ((key_kind = 'entry_reference') = (dedupe_key GLOB 'ref:*')),
    CHECK ((instructed_amount IS NULL) = (instructed_currency IS NULL)),
    CHECK (coalesce(booking_date, value_date, transaction_date) IS NOT NULL),
    CHECK (superseded_by IS NULL OR superseded_by <> id)
) STRICT;
INSERT INTO bank_transactions VALUES('01JZ0000000000000000000013','01JZ0000000000000000000011','fake','ref:00000000000000000000000000000001#1','entry_reference','fake-ref-rent',NULL,'booked','BOOK','-800.00','EUR',NULL,NULL,'2026-01-02','2026-01-02',NULL,'RENT','','2026-01-05T03:04:05.000000000Z','2026-01-05T03:04:05.000000000Z',NULL,NULL);
INSERT INTO bank_transactions VALUES('01JZ0000000000000000000014','01JZ0000000000000000000011','fake','fb:00000000000000000000000000000002#1','fallback',NULL,NULL,'pending','PDNG','-70.00','EUR',NULL,NULL,NULL,NULL,'2026-01-04','HOTEL HOLD','','2026-01-05T03:04:05.000000000Z','2026-01-05T03:04:05.000000000Z',NULL,NULL);
INSERT INTO bank_transactions VALUES('01JZ0000000000000000000015','01JZ0000000000000000000011','fake','fb:00000000000000000000000000000015#1','fallback',NULL,NULL,'booked','BOOK','-12.30','EUR',NULL,NULL,NULL,NULL,'2026-01-20','CARD PURCHASE LIDL 1523 VILNIUS','LIDL 1523','2026-02-01T05:00:00.000000000Z','2026-02-01T05:00:00.000000000Z',NULL,NULL);
INSERT INTO bank_transactions VALUES('01JZ0000000000000000000016','01JZ0000000000000000000011','fake','fb:00000000000000000000000000000016#1','fallback',NULL,NULL,'booked','BOOK','-12.30','EUR',NULL,NULL,NULL,NULL,'2026-01-20','CARD PURCHASE LIDL 0042 KAUNAS','Lidl 0042','2026-02-01T05:00:00.000000000Z','2026-02-01T05:00:00.000000000Z',NULL,NULL);
INSERT INTO bank_transactions VALUES('01JZ0000000000000000000017','01JZ0000000000000000000011','fake','fb:00000000000000000000000000000017#1','fallback',NULL,NULL,'booked','BOOK','-12.30','EUR',NULL,NULL,NULL,NULL,'2026-01-20','CAFE EXAMPLE 77','','2026-02-01T05:00:00.000000000Z','2026-02-01T05:00:00.000000000Z',NULL,NULL);
INSERT INTO bank_transactions VALUES('01JZ0000000000000000000018','01JZ0000000000000000000011','fake','fb:00000000000000000000000000000018#1','fallback',NULL,NULL,'booked','BOOK','-12.30','EUR',NULL,NULL,NULL,NULL,'2026-01-20','UNKNOWN 1234','','2026-02-01T05:00:00.000000000Z','2026-02-01T05:00:00.000000000Z',NULL,NULL);
CREATE TABLE bank_refresh_runs (
    id                              TEXT PRIMARY KEY CHECK (length(id) = 26 AND id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    connection_id                   TEXT NOT NULL REFERENCES bank_connections (id) ON DELETE RESTRICT,
    started_at                      TEXT NOT NULL CHECK (length(started_at) = 30 AND started_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    finished_at                     TEXT CHECK (finished_at IS NULL OR (length(finished_at) = 30 AND finished_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')),
    outcome                         TEXT NOT NULL CHECK (outcome IN ('running', 'succeeded', 'partial', 'failed', 'interrupted')),
    error_kind                      TEXT NOT NULL DEFAULT '' CHECK (error_kind IN ('', 'reconnect_required', 'rate_limited', 'retryable', 'permanent', 'canceled')),
    error_code                      TEXT NOT NULL DEFAULT '',
    accounts_reported               INTEGER NOT NULL DEFAULT 0 CHECK (accounts_reported >= 0),
    accounts_succeeded              INTEGER NOT NULL DEFAULT 0 CHECK (accounts_succeeded >= 0),
    accounts_failed                 INTEGER NOT NULL DEFAULT 0 CHECK (accounts_failed >= 0),
    accounts_no_longer_reported     INTEGER NOT NULL DEFAULT 0 CHECK (accounts_no_longer_reported >= 0),
    balances_added                  INTEGER NOT NULL DEFAULT 0 CHECK (balances_added >= 0),
    balances_rejected               INTEGER NOT NULL DEFAULT 0 CHECK (balances_rejected >= 0),
    transactions_inserted           INTEGER NOT NULL DEFAULT 0 CHECK (transactions_inserted >= 0),
    transactions_updated            INTEGER NOT NULL DEFAULT 0 CHECK (transactions_updated >= 0),
    transactions_unchanged          INTEGER NOT NULL DEFAULT 0 CHECK (transactions_unchanged >= 0),
    transactions_kept_booked        INTEGER NOT NULL DEFAULT 0 CHECK (transactions_kept_booked >= 0),
    transactions_no_longer_reported INTEGER NOT NULL DEFAULT 0 CHECK (transactions_no_longer_reported >= 0),
    transactions_superseded         INTEGER NOT NULL DEFAULT 0 CHECK (transactions_superseded >= 0),
    transactions_rejected           INTEGER NOT NULL DEFAULT 0 CHECK (transactions_rejected >= 0),
    CHECK ((outcome = 'running') = (finished_at IS NULL)),
    CHECK (finished_at IS NULL OR finished_at >= started_at),
    CHECK (outcome NOT IN ('running', 'succeeded') OR (error_kind = '' AND error_code = ''))
) STRICT;
INSERT INTO bank_refresh_runs VALUES('01JZ0000000000000000000020','01JZ0000000000000000000010','2026-01-06T04:00:00.000000000Z','2026-01-06T04:00:05.000000000Z','succeeded','','',1,1,0,0,1,0,2,0,0,0,0,0,0);
INSERT INTO bank_refresh_runs VALUES('01JZ0000000000000000000021','01JZ0000000000000000000010','2026-01-07T04:00:00.000000000Z','2026-01-07T04:00:02.000000000Z','failed','rate_limited','fake-rate-limit',1,0,1,0,0,0,0,0,0,0,0,0,0);
CREATE TABLE bank_account_sync (
    account_id           TEXT PRIMARY KEY REFERENCES bank_accounts (id) ON DELETE RESTRICT,
    last_attempt_at      TEXT NOT NULL CHECK (length(last_attempt_at) = 30 AND last_attempt_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    last_success_at      TEXT CHECK (last_success_at IS NULL OR (length(last_success_at) = 30 AND last_success_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')),
    last_error_kind      TEXT NOT NULL DEFAULT '' CHECK (last_error_kind IN ('', 'reconnect_required', 'rate_limited', 'retryable', 'permanent', 'canceled')),
    last_error_code      TEXT NOT NULL DEFAULT '',
    last_notice_code     TEXT NOT NULL DEFAULT '',
    transactions_through TEXT CHECK (transactions_through IS NULL OR (length(transactions_through) = 10 AND transactions_through GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date(transactions_through) = transactions_through)),
    CHECK (last_error_kind <> '' OR last_error_code = '')
) STRICT;
INSERT INTO bank_account_sync VALUES('01JZ0000000000000000000011','2026-01-07T04:00:02.000000000Z','2026-01-06T04:00:05.000000000Z','rate_limited','fake-rate-limit','','2026-01-05');
CREATE TABLE users (
    id           TEXT PRIMARY KEY CHECK (length(id) = 26 AND id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    username     TEXT NOT NULL UNIQUE CHECK (length(username) BETWEEN 1 AND 64 AND username NOT GLOB '*[^a-z0-9._-]*' AND substr(username, 1, 1) GLOB '[a-z0-9]'),
    display_name TEXT CHECK (display_name IS NULL OR length(display_name) BETWEEN 1 AND 100),
    role         TEXT NOT NULL CHECK (role IN ('administrator', 'read-only')),
    disabled     INTEGER NOT NULL DEFAULT 0 CHECK (disabled IN (0, 1)),
    disabled_at  TEXT CHECK (disabled_at IS NULL OR (length(disabled_at) = 30 AND disabled_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')),
    created_at   TEXT NOT NULL CHECK (length(created_at) = 30 AND created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    updated_at   TEXT NOT NULL CHECK (length(updated_at) = 30 AND updated_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    version      INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
    CHECK ((disabled = 1) = (disabled_at IS NOT NULL))
) STRICT;
INSERT INTO users VALUES('01JZ0000000000000000000030','owner','Owner','administrator',0,NULL,'2026-01-09T03:04:05.000000000Z','2026-01-09T03:04:05.000000000Z',1);
INSERT INTO users VALUES('01JZ0000000000000000000031','viewer',NULL,'read-only',1,'2026-01-10T03:04:05.000000000Z','2026-01-09T03:04:05.000000000Z','2026-01-10T03:04:05.000000000Z',2);
CREATE TABLE fx_rates (
    provider           TEXT NOT NULL CHECK (provider <> '' AND provider NOT GLOB '*[^a-z0-9_]*'),
    source             TEXT NOT NULL DEFAULT '',
    base_currency      TEXT NOT NULL CHECK (length(base_currency) = 3 AND base_currency GLOB '[A-Z][A-Z][A-Z]'),
    quote_currency     TEXT NOT NULL CHECK (length(quote_currency) = 3 AND quote_currency GLOB '[A-Z][A-Z][A-Z]'),
    rate               TEXT NOT NULL CHECK (length(rate) BETWEEN 1 AND 62 AND length(replace(replace(rate, '-', ''), '.', '')) BETWEEN 1 AND 60 AND rate NOT GLOB '*[^0-9.-]*' AND rate NOT GLOB '0[0-9]*' AND rate NOT GLOB '-0[0-9]*' AND replace(replace(rate, '0', ''), '.', '') <> '-' AND rate NOT GLOB '?*-*' AND rate NOT GLOB '*.*.*' AND rate NOT GLOB '*.' AND rate NOT GLOB '.*' AND rate NOT GLOB '-.*' AND rate GLOB '*[0-9]*' AND rate NOT GLOB '-*' AND replace(replace(rate, '0', ''), '.', '') <> ''),
    rate_date          TEXT NOT NULL CHECK (length(rate_date) = 10 AND rate_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date(rate_date) = rate_date),
    first_retrieved_at TEXT NOT NULL CHECK (length(first_retrieved_at) = 30 AND first_retrieved_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    retrieved_at       TEXT NOT NULL CHECK (length(retrieved_at) = 30 AND retrieved_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    confirmed_through  TEXT NOT NULL CHECK (length(confirmed_through) = 10 AND confirmed_through GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date(confirmed_through) = confirmed_through),
    previous_rate      TEXT CHECK (previous_rate IS NULL OR (length(previous_rate) BETWEEN 1 AND 62 AND length(replace(replace(previous_rate, '-', ''), '.', '')) BETWEEN 1 AND 60 AND previous_rate NOT GLOB '*[^0-9.-]*' AND previous_rate NOT GLOB '0[0-9]*' AND previous_rate NOT GLOB '-0[0-9]*' AND replace(replace(previous_rate, '0', ''), '.', '') <> '-' AND previous_rate NOT GLOB '?*-*' AND previous_rate NOT GLOB '*.*.*' AND previous_rate NOT GLOB '*.' AND previous_rate NOT GLOB '.*' AND previous_rate NOT GLOB '-.*' AND previous_rate GLOB '*[0-9]*' AND previous_rate NOT GLOB '-*' AND replace(replace(previous_rate, '0', ''), '.', '') <> '')),
    revised_at         TEXT CHECK (revised_at IS NULL OR (length(revised_at) = 30 AND revised_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')),
    CHECK (base_currency <> quote_currency),
    CHECK (confirmed_through >= rate_date),
    CHECK ((previous_rate IS NULL) = (revised_at IS NULL)),
    CHECK (first_retrieved_at <= retrieved_at),
    PRIMARY KEY (provider, source, base_currency, quote_currency, rate_date)
) STRICT, WITHOUT ROWID;
INSERT INTO fx_rates VALUES('fake','','EUR','USD','1.0842','2026-01-09','2026-01-10T07:00:00.000000000Z','2026-01-11T07:00:00.000000000Z','2026-01-10',NULL,NULL);
INSERT INTO fx_rates VALUES('fake','ecb','EUR','GBP','0.8571','2026-01-09','2026-01-11T07:00:00.000000000Z','2026-01-11T07:00:00.000000000Z','2026-01-09','0.8569','2026-01-11T07:00:00.000000000Z');
CREATE TABLE audit_log (
    seq            INTEGER PRIMARY KEY AUTOINCREMENT,
    id             TEXT NOT NULL UNIQUE CHECK (length(id) = 26),
    action         TEXT NOT NULL CHECK (length(action) BETWEEN 3 AND 64 AND action GLOB '[a-z]*' AND action NOT GLOB '*[^a-z0-9._]*'),
    actor_kind     TEXT NOT NULL CHECK (actor_kind IN ('user', 'token', 'system', 'anonymous')),
    actor_user_id  TEXT NOT NULL DEFAULT '' CHECK (actor_user_id = '' OR length(actor_user_id) = 26),
    actor_token_id TEXT NOT NULL DEFAULT '' CHECK (actor_token_id = '' OR length(actor_token_id) = 26),
    target_type    TEXT NOT NULL DEFAULT '' CHECK (length(target_type) <= 32),
    target_id      TEXT NOT NULL DEFAULT '' CHECK (length(target_id) <= 64),
    occurred_at    TEXT NOT NULL CHECK (length(occurred_at) = 30 AND occurred_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    details        TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(details) AND json_type(details) = 'object' AND length(details) <= 4096),
    CHECK ((actor_kind IN ('user', 'token')) = (actor_user_id <> '')),
    CHECK ((actor_kind = 'token') = (actor_token_id <> ''))
) STRICT;
INSERT INTO audit_log VALUES(1,'01JZ0000000000000000000040','user.created','system','','','user','01JZ0000000000000000000030','2026-01-12T03:04:05.000000000Z','{"username":"owner","role":"administrator"}');
INSERT INTO audit_log VALUES(2,'01JZ0000000000000000000041','auth.signin_failed','anonymous','','','user','','2026-01-12T04:00:00.000000000Z','{"method":"password","reason":"invalid_credentials"}');
CREATE TABLE commitments (
    id         TEXT PRIMARY KEY CHECK (length(id) = 26 AND id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    name       TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
    kind       TEXT NOT NULL CHECK (kind IN ('service', 'server', 'domain', 'subscription', 'debt_repayment')),
    amount     TEXT NOT NULL CHECK (length(amount) BETWEEN 1 AND 62 AND length(replace(replace(amount, '-', ''), '.', '')) BETWEEN 1 AND 60 AND amount NOT GLOB '*[^0-9.-]*' AND amount NOT GLOB '0[0-9]*' AND amount NOT GLOB '-0[0-9]*' AND replace(replace(amount, '0', ''), '.', '') <> '-' AND amount NOT GLOB '?*-*' AND amount NOT GLOB '*.*.*' AND amount NOT GLOB '*.' AND amount NOT GLOB '.*' AND amount NOT GLOB '-.*' AND amount GLOB '*[0-9]*' AND amount NOT GLOB '-*' AND replace(replace(amount, '0', ''), '.', '') <> ''),
    currency   TEXT NOT NULL CHECK (length(currency) = 3 AND currency GLOB '[A-Z][A-Z][A-Z]'),
    schedule   TEXT NOT NULL CHECK (json_valid(schedule) AND json_type(schedule) = 'object' AND coalesce(json_type(schedule, '$.version'), '') = 'integer' AND json_extract(schedule, '$.version') >= 1),
    start_date TEXT NOT NULL CHECK (length(start_date) = 10 AND start_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date(start_date) = start_date),
    end_date   TEXT CHECK (end_date IS NULL OR (length(end_date) = 10 AND end_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date(end_date) = end_date)),
    priority   TEXT CHECK (priority IS NULL OR priority IN ('essential', 'important', 'flexible')),
    notes      TEXT CHECK (notes IS NULL OR length(notes) BETWEEN 1 AND 2000),
    created_at TEXT NOT NULL CHECK (length(created_at) = 30 AND created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    updated_at TEXT NOT NULL CHECK (length(updated_at) = 30 AND updated_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    version    INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1), deleted_at TEXT CHECK (deleted_at IS NULL OR (length(deleted_at) = 30 AND deleted_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')), match_tolerance_amount TEXT CHECK (match_tolerance_amount IS NULL OR (length(match_tolerance_amount) BETWEEN 1 AND 62 AND length(replace(replace(match_tolerance_amount, '-', ''), '.', '')) BETWEEN 1 AND 60 AND match_tolerance_amount NOT GLOB '*[^0-9.-]*' AND match_tolerance_amount NOT GLOB '0[0-9]*' AND match_tolerance_amount NOT GLOB '-0[0-9]*' AND replace(replace(match_tolerance_amount, '0', ''), '.', '') <> '-' AND match_tolerance_amount NOT GLOB '?*-*' AND match_tolerance_amount NOT GLOB '*.*.*' AND match_tolerance_amount NOT GLOB '*.' AND match_tolerance_amount NOT GLOB '.*' AND match_tolerance_amount NOT GLOB '-.*' AND match_tolerance_amount GLOB '*[0-9]*' AND match_tolerance_amount NOT GLOB '-*')), match_tolerance_currency TEXT CHECK (match_tolerance_currency IS NULL OR (length(match_tolerance_currency) = 3 AND match_tolerance_currency GLOB '[A-Z][A-Z][A-Z]')), leeway_kind TEXT CHECK (leeway_kind IS NULL OR leeway_kind IN ('unknown', 'none', 'period', 'deadline')), leeway_days INTEGER CHECK (leeway_days IS NULL OR leeway_days BETWEEN 1 AND 365), leeway_until TEXT CHECK (leeway_until IS NULL OR (length(leeway_until) = 10 AND leeway_until GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date(leeway_until) = leeway_until)), leeway_conditions TEXT CHECK (leeway_conditions IS NULL OR length(leeway_conditions) BETWEEN 1 AND 500), leeway_consequences TEXT CHECK (leeway_consequences IS NULL OR length(leeway_consequences) BETWEEN 1 AND 500), leeway_source TEXT CHECK (leeway_source IS NULL OR length(leeway_source) BETWEEN 1 AND 200),
    CHECK (end_date IS NULL OR end_date >= start_date)
) STRICT;
INSERT INTO commitments VALUES('01JZ0000000000000000000050','VPS','server','12.50','EUR','{"version":1,"frequency":"monthly","interval":1,"day":31}','2026-01-31',NULL,'essential',NULL,'2026-01-13T03:04:05.000000000Z','2026-01-13T03:04:05.000000000Z',1,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL);
INSERT INTO commitments VALUES('01JZ0000000000000000000051','example.com','domain','15.000','USD','{"version":1,"frequency":"annual","month":2,"day":29}','2024-02-29','2030-12-31',NULL,'auto-renew off','2026-01-13T04:05:06.000000000Z','2026-01-13T04:05:06.000000000Z',2,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL);
CREATE TABLE user_passwords (
    user_id    TEXT PRIMARY KEY REFERENCES users (id),
    hash       TEXT NOT NULL CHECK (length(hash) BETWEEN 40 AND 512 AND substr(hash, 1, 10) = '$argon2id$'),
    changed_at TEXT NOT NULL CHECK (length(changed_at) = 30 AND changed_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')
) STRICT;
INSERT INTO user_passwords VALUES('01JZ0000000000000000000030','$argon2id$v=19$m=65536,t=3,p=4$c3ludGhldGljc2FsdA$c3ludGhldGljdGFnc3ludGhldGljdGFn','2026-01-14T04:00:00.000000000Z');
CREATE TABLE sessions (
    id               TEXT PRIMARY KEY CHECK (length(id) = 26 AND id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    user_id          TEXT NOT NULL REFERENCES users (id),
    token_hash       TEXT NOT NULL UNIQUE CHECK (length(token_hash) = 64 AND token_hash NOT GLOB '*[^0-9a-f]*'),
    created_at       TEXT NOT NULL CHECK (length(created_at) = 30 AND created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    last_seen_at     TEXT NOT NULL CHECK (length(last_seen_at) = 30 AND last_seen_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    authenticated_at TEXT NOT NULL CHECK (length(authenticated_at) = 30 AND authenticated_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    expires_at       TEXT NOT NULL CHECK (length(expires_at) = 30 AND expires_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    user_agent       TEXT NOT NULL DEFAULT '' CHECK (length(user_agent) <= 256),
    address          TEXT NOT NULL DEFAULT '' CHECK (length(address) <= 64)
, method TEXT NOT NULL DEFAULT 'password' CHECK (method IN ('password', 'oidc', 'recovery')), authenticated_method TEXT NOT NULL DEFAULT 'password' CHECK (authenticated_method IN ('password', 'oidc', 'recovery'))) STRICT;
INSERT INTO sessions VALUES('01JZ0000000000000000000100','01JZ0000000000000000000030','0000000000000000000000000000000000000000000000000000000000000001','2026-01-14T04:00:00.000000000Z','2026-01-14T04:10:00.000000000Z','2026-01-14T04:00:00.000000000Z','2026-01-14T16:00:00.000000000Z','fixture','192.0.2.10','password','password');
INSERT INTO sessions VALUES('01JZ0000000000000000000101','01JZ0000000000000000000030','0000000000000000000000000000000000000000000000000000000000000002','2026-01-14T05:00:00.000000000Z','2026-01-14T05:10:00.000000000Z','2026-01-14T05:00:00.000000000Z','2026-01-14T17:00:00.000000000Z','fixture','192.0.2.11','oidc','oidc');
CREATE TABLE commitment_occurrences (
    id            TEXT PRIMARY KEY CHECK (length(id) = 26 AND id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    commitment_id TEXT NOT NULL REFERENCES commitments (id) ON DELETE RESTRICT CHECK (length(commitment_id) = 26 AND commitment_id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    month         TEXT NOT NULL CHECK (length(month) = 7 AND month GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]' AND substr(month, 6, 2) BETWEEN '01' AND '12' AND month >= '0001-01'),
    due_date      TEXT NOT NULL CHECK (length(due_date) = 10 AND due_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date(due_date) = due_date),
    amount        TEXT NOT NULL CHECK (length(amount) BETWEEN 1 AND 62 AND length(replace(replace(amount, '-', ''), '.', '')) BETWEEN 1 AND 60 AND amount NOT GLOB '*[^0-9.-]*' AND amount NOT GLOB '0[0-9]*' AND amount NOT GLOB '-0[0-9]*' AND replace(replace(amount, '0', ''), '.', '') <> '-' AND amount NOT GLOB '?*-*' AND amount NOT GLOB '*.*.*' AND amount NOT GLOB '*.' AND amount NOT GLOB '.*' AND amount NOT GLOB '-.*' AND amount GLOB '*[0-9]*' AND amount NOT GLOB '-*' AND replace(replace(amount, '0', ''), '.', '') <> ''),
    currency      TEXT NOT NULL CHECK (length(currency) = 3 AND currency GLOB '[A-Z][A-Z][A-Z]'),
    created_at    TEXT NOT NULL CHECK (length(created_at) = 30 AND created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    updated_at    TEXT NOT NULL CHECK (length(updated_at) = 30 AND updated_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    version       INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1), cancelled_at TEXT CHECK (cancelled_at IS NULL OR (length(cancelled_at) = 30 AND cancelled_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')), cancelled_reason TEXT CHECK (cancelled_reason IS NULL OR cancelled_reason IN ('out_of_range', 'terms_change', 'commitment_deleted')),
    CHECK (substr(due_date, 1, 7) = month),
    UNIQUE (commitment_id, month)
) STRICT;
INSERT INTO commitment_occurrences VALUES('01JZ0000000000000000000110','01JZ0000000000000000000050','2026-01','2026-01-31','12.50','EUR','2026-01-15T04:00:00.000000000Z','2026-01-15T04:00:00.000000000Z',1,NULL,NULL);
CREATE TABLE commitment_occurrence_horizons (
    commitment_id     TEXT PRIMARY KEY REFERENCES commitments (id) ON DELETE CASCADE,
    generated_through TEXT NOT NULL CHECK (length(generated_through) = 7 AND generated_through GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]' AND substr(generated_through, 6, 2) BETWEEN '01' AND '12' AND generated_through >= '0001-01'),
    pending_effective_from TEXT CHECK (pending_effective_from IS NULL OR (length(pending_effective_from) = 10 AND pending_effective_from GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date(pending_effective_from) = pending_effective_from)),
    updated_at        TEXT NOT NULL CHECK (length(updated_at) = 30 AND updated_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')
) STRICT;
INSERT INTO commitment_occurrence_horizons VALUES('01JZ0000000000000000000050','2026-01',NULL,'2026-01-15T04:00:00.000000000Z');
CREATE TABLE api_tokens (
    id             TEXT PRIMARY KEY CHECK (length(id) = 26 AND id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    owner_id       TEXT NOT NULL REFERENCES users (id),
    name           TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
    token_hash     TEXT NOT NULL UNIQUE CHECK (length(token_hash) = 64 AND token_hash NOT GLOB '*[^0-9a-f]*'),
    display_prefix TEXT NOT NULL CHECK (length(display_prefix) = 9 AND substr(display_prefix, 1, 5) = 'ldgr_' AND substr(display_prefix, 6) NOT GLOB '*[^0-9A-Za-z]*'),
    last_chars     TEXT NOT NULL CHECK (length(last_chars) = 4 AND last_chars NOT GLOB '*[^0-9A-Za-z]*'),
    root           INTEGER NOT NULL CHECK (root IN (0, 1)),
    grants         TEXT NOT NULL CHECK (length(grants) <= 4096 AND grants NOT GLOB '*[^a-z0-9_:,]*'),
    created_at     TEXT NOT NULL CHECK (length(created_at) = 30 AND created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    expires_at     TEXT CHECK (expires_at IS NULL OR (length(expires_at) = 30 AND expires_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')),
    last_used_at   TEXT CHECK (last_used_at IS NULL OR (length(last_used_at) = 30 AND last_used_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')),
    revoked_at     TEXT CHECK (revoked_at IS NULL OR (length(revoked_at) = 30 AND revoked_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')), parent_token_id TEXT REFERENCES api_tokens (id),
    CHECK ((root = 1) = (grants = ''))
) STRICT;
INSERT INTO api_tokens VALUES('01JZ0000000000000000000120','01JZ0000000000000000000030','backup script','00000000000000000000000000000000000000000000000000000000000000a2','ldgr_Fx12','Zz09',0,'commitments:read','2026-01-15T04:00:00.000000000Z',NULL,'2026-01-15T05:00:00.000000000Z',NULL,NULL);
INSERT INTO api_tokens VALUES('01JZ0000000000000000000180','01JZ0000000000000000000030','child script','00000000000000000000000000000000000000000000000000000000000000a3','ldgr_Gh34','Yy98',0,'commitments:read','2026-01-21T04:00:00.000000000Z',NULL,NULL,NULL,'01JZ0000000000000000000120');
CREATE TABLE user_totp (
    user_id        TEXT PRIMARY KEY REFERENCES users (id),
    secret         TEXT CHECK (secret IS NULL OR (length(secret) BETWEEN 40 AND 512 AND substr(secret, 1, 3) = 'v1.' AND substr(secret, 4) NOT GLOB '*[^A-Za-z0-9_-]*')),
    enabled_at     TEXT CHECK (enabled_at IS NULL OR (length(enabled_at) = 30 AND enabled_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')),
    last_step      INTEGER NOT NULL DEFAULT 0 CHECK (last_step >= 0),
    pending_secret TEXT CHECK (pending_secret IS NULL OR (length(pending_secret) BETWEEN 40 AND 512 AND substr(pending_secret, 1, 3) = 'v1.' AND substr(pending_secret, 4) NOT GLOB '*[^A-Za-z0-9_-]*')),
    pending_at     TEXT CHECK (pending_at IS NULL OR (length(pending_at) = 30 AND pending_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')),
    CHECK ((secret IS NULL) = (enabled_at IS NULL)),
    CHECK ((pending_secret IS NULL) = (pending_at IS NULL)),
    CHECK (secret IS NOT NULL OR pending_secret IS NOT NULL)
) STRICT;
CREATE TABLE user_recovery_codes (
    user_id    TEXT NOT NULL REFERENCES users (id),
    code_hash  TEXT NOT NULL CHECK (length(code_hash) = 64 AND code_hash NOT GLOB '*[^0-9a-f]*'),
    created_at TEXT NOT NULL CHECK (length(created_at) = 30 AND created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    PRIMARY KEY (user_id, code_hash)
) STRICT;
CREATE TABLE manual_payments (
    id            TEXT PRIMARY KEY CHECK (length(id) = 26 AND id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    occurrence_id TEXT NOT NULL REFERENCES commitment_occurrences (id) ON DELETE RESTRICT CHECK (length(occurrence_id) = 26 AND occurrence_id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    amount        TEXT NOT NULL CHECK (length(amount) BETWEEN 1 AND 62 AND length(replace(replace(amount, '-', ''), '.', '')) BETWEEN 1 AND 60 AND amount NOT GLOB '*[^0-9.-]*' AND amount NOT GLOB '0[0-9]*' AND amount NOT GLOB '-0[0-9]*' AND replace(replace(amount, '0', ''), '.', '') <> '-' AND amount NOT GLOB '?*-*' AND amount NOT GLOB '*.*.*' AND amount NOT GLOB '*.' AND amount NOT GLOB '.*' AND amount NOT GLOB '-.*' AND amount GLOB '*[0-9]*' AND amount NOT GLOB '-*' AND replace(replace(amount, '0', ''), '.', '') <> ''),
    currency      TEXT NOT NULL CHECK (length(currency) = 3 AND currency GLOB '[A-Z][A-Z][A-Z]'),
    paid_on       TEXT NOT NULL CHECK (length(paid_on) = 10 AND paid_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date(paid_on) = paid_on),
    note          TEXT CHECK (note IS NULL OR length(note) BETWEEN 1 AND 2000),
    created_at    TEXT NOT NULL CHECK (length(created_at) = 30 AND created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    updated_at    TEXT NOT NULL CHECK (length(updated_at) = 30 AND updated_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    version       INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1)
, deleted_at TEXT CHECK (deleted_at IS NULL OR (length(deleted_at) = 30 AND deleted_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')), deleted_by TEXT CHECK (deleted_by IS NULL OR length(deleted_by) BETWEEN 1 AND 100)) STRICT;
INSERT INTO manual_payments VALUES('01JZ0000000000000000000180','01JZ0000000000000000000110','5.00','EUR','2026-01-20',NULL,'2026-01-26T04:00:00.000000000Z','2026-01-26T04:00:00.000000000Z',1,NULL,NULL);
CREATE TABLE occurrence_status_overrides (
    id            TEXT PRIMARY KEY CHECK (length(id) = 26 AND id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    occurrence_id TEXT NOT NULL REFERENCES commitment_occurrences (id) ON DELETE CASCADE CHECK (length(occurrence_id) = 26 AND occurrence_id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    status        TEXT NOT NULL CHECK (status IN ('paid', 'unpaid')),
    reason        TEXT NOT NULL CHECK (length(reason) BETWEEN 1 AND 500),
    previous_id   TEXT REFERENCES occurrence_status_overrides (id) ON DELETE CASCADE CHECK (previous_id IS NULL OR (length(previous_id) = 26 AND previous_id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]')),
    state         TEXT NOT NULL CHECK (state IN ('active', 'superseded', 'undone')),
    set_at        TEXT NOT NULL CHECK (length(set_at) = 30 AND set_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    ended_at      TEXT CHECK (ended_at IS NULL OR (length(ended_at) = 30 AND ended_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')),
    CHECK ((state = 'active') = (ended_at IS NULL)),
    CHECK (previous_id IS NULL OR previous_id <> id)
) STRICT;
CREATE TABLE oidc_links (
    id           TEXT PRIMARY KEY CHECK (length(id) = 26 AND id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    user_id      TEXT NOT NULL UNIQUE REFERENCES users (id),
    issuer       TEXT NOT NULL CHECK (length(issuer) BETWEEN 1 AND 2048),
    subject      TEXT NOT NULL CHECK (length(CAST(subject AS BLOB)) BETWEEN 1 AND 255),
    email        TEXT NOT NULL DEFAULT '' CHECK (length(email) <= 254),
    created_at   TEXT NOT NULL CHECK (length(created_at) = 30 AND created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    last_used_at TEXT CHECK (last_used_at IS NULL OR (length(last_used_at) = 30 AND last_used_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')),
    UNIQUE (issuer, subject)
) STRICT;
INSERT INTO oidc_links VALUES('01JZ0000000000000000000150','01JZ0000000000000000000030','https://idp.example.com','subject-0001','owner@example.com','2026-01-18T03:04:05.000000000Z',NULL);
CREATE TABLE recovery_sign_ins (
    user_id    TEXT PRIMARY KEY REFERENCES users (id),
    token_hash TEXT NOT NULL UNIQUE CHECK (length(token_hash) = 64 AND token_hash NOT GLOB '*[^0-9a-f]*'),
    created_at TEXT NOT NULL CHECK (length(created_at) = 30 AND created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    expires_at TEXT NOT NULL CHECK (length(expires_at) = 30 AND expires_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')
) STRICT;
CREATE TABLE device_cookies (
    id         TEXT PRIMARY KEY CHECK (length(id) = 26 AND id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    user_id    TEXT NOT NULL REFERENCES users (id),
    token_hash TEXT NOT NULL UNIQUE CHECK (length(token_hash) = 64 AND token_hash NOT GLOB '*[^0-9a-f]*'),
    created_at TEXT NOT NULL CHECK (length(created_at) = 30 AND created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    expires_at TEXT NOT NULL CHECK (length(expires_at) = 30 AND expires_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    CHECK (expires_at > created_at)
) STRICT;
INSERT INTO device_cookies VALUES('01JZ0000000000000000000160','01JZ0000000000000000000030','dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd','2026-01-19T03:04:05.000000000Z','2026-04-19T03:04:05.000000000Z');
CREATE TABLE IF NOT EXISTS "payment_match_events" (
    id          TEXT PRIMARY KEY CHECK (length(id) = 26 AND id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    match_id    TEXT NOT NULL REFERENCES payment_matches (id) ON DELETE CASCADE,
    action      TEXT NOT NULL CHECK (action IN ('suggested', 'confirmed', 'rejected', 'unmatched', 'corrected', 'reversed', 'unconfirmed')),
    state       TEXT NOT NULL CHECK (state IN ('suggested', 'confirmed', 'rejected', 'reversed')),
    amount      TEXT NOT NULL CHECK (length(amount) BETWEEN 1 AND 62 AND length(replace(replace(amount, '-', ''), '.', '')) BETWEEN 1 AND 60 AND amount NOT GLOB '*[^0-9.-]*' AND amount NOT GLOB '0[0-9]*' AND amount NOT GLOB '-0[0-9]*' AND replace(replace(amount, '0', ''), '.', '') <> '-' AND amount NOT GLOB '?*-*' AND amount NOT GLOB '*.*.*' AND amount NOT GLOB '*.' AND amount NOT GLOB '.*' AND amount NOT GLOB '-.*' AND amount GLOB '*[0-9]*' AND amount NOT GLOB '-*' AND replace(replace(amount, '0', ''), '.', '') <> ''),
    currency    TEXT NOT NULL CHECK (length(currency) = 3 AND currency GLOB '[A-Z][A-Z][A-Z]'),
    actor_kind  TEXT NOT NULL CHECK (actor_kind IN ('user', 'token', 'system')),
    actor_user  TEXT CHECK (actor_user IS NULL OR (length(actor_user) = 26 AND actor_user GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]')),
    reason      TEXT CHECK (reason IS NULL OR length(reason) BETWEEN 1 AND 500),
    at          TEXT NOT NULL CHECK (length(at) = 30 AND at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    actor_via   TEXT CHECK (actor_via IS NULL OR actor_via IN ('session', 'token', 'mcp', 'system')),
    occurrence_version INTEGER CHECK (occurrence_version IS NULL OR occurrence_version >= 1),
    CHECK (actor_via IS NULL OR (actor_via = 'session' AND actor_kind = 'user') OR (actor_via IN ('token', 'mcp') AND actor_kind = 'token') OR (actor_via = 'system' AND actor_kind = 'system'))
) STRICT;
INSERT INTO payment_match_events VALUES('01JZ0000000000000000000171','01JZ0000000000000000000170','confirmed','confirmed','12.50','EUR','user','01JZ0000000000000000000030',NULL,'2026-01-20T04:00:00.000000000Z',NULL,NULL);
INSERT INTO payment_match_events VALUES('01JZ0000000000000000000174','01JZ0000000000000000000172','suggested','suggested','70.00','EUR','system',NULL,NULL,'2026-01-25T04:00:00.000000000Z',NULL,NULL);
INSERT INTO payment_match_events VALUES('01JZ0000000000000000000173','01JZ0000000000000000000172','corrected','suggested','12.00','EUR','user','01JZ0000000000000000000030','corrected by hand','2026-01-25T05:00:00.000000000Z',NULL,NULL);
INSERT INTO payment_match_events VALUES('01JZ0000000000000000000176','01JZ0000000000000000000175','suggested','suggested','12.30','EUR','system',NULL,'similar description (a hint only)','2026-01-26T04:00:00.000000000Z','system',1);
INSERT INTO payment_match_events VALUES('01JZ0000000000000000000177','01JZ0000000000000000000175','rejected','rejected','12.30','EUR','user','01JZ0000000000000000000030','not this one','2026-01-26T05:00:00.000000000Z','session',1);
CREATE TABLE manual_payment_replacements (
    id                TEXT PRIMARY KEY CHECK (length(id) = 26 AND id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    manual_payment_id TEXT NOT NULL REFERENCES manual_payments (id) ON DELETE RESTRICT CHECK (length(manual_payment_id) = 26 AND manual_payment_id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    match_id          TEXT NOT NULL REFERENCES payment_matches (id) ON DELETE RESTRICT CHECK (length(match_id) = 26 AND match_id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    replaced_event_id TEXT NOT NULL REFERENCES payment_match_events (id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED CHECK (length(replaced_event_id) = 26 AND replaced_event_id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    replaced_at       TEXT NOT NULL CHECK (length(replaced_at) = 30 AND replaced_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    restored_event_id TEXT REFERENCES payment_match_events (id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED CHECK (restored_event_id IS NULL OR (length(restored_event_id) = 26 AND restored_event_id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]')),
    restored_at       TEXT CHECK (restored_at IS NULL OR (length(restored_at) = 30 AND restored_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')),
    CHECK ((restored_at IS NULL) = (restored_event_id IS NULL))
) STRICT;
CREATE TABLE deferral_plans (
    id                 TEXT PRIMARY KEY CHECK (length(id) = 26 AND id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    occurrence_id      TEXT NOT NULL REFERENCES commitment_occurrences (id) ON DELETE RESTRICT CHECK (length(occurrence_id) = 26 AND occurrence_id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    plan_type          TEXT NOT NULL CHECK (plan_type IN ('personal', 'creditor_agreed', 'documented_grace')),
    planned_date       TEXT NOT NULL CHECK (length(planned_date) = 10 AND planned_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date(planned_date) = planned_date),
    reason             TEXT CHECK (reason IS NULL OR length(reason) BETWEEN 1 AND 500),
    original_due_date  TEXT NOT NULL CHECK (length(original_due_date) = 10 AND original_due_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date(original_due_date) = original_due_date),
    original_amount    TEXT NOT NULL CHECK (length(original_amount) BETWEEN 1 AND 62 AND length(replace(replace(original_amount, '-', ''), '.', '')) BETWEEN 1 AND 60 AND original_amount NOT GLOB '*[^0-9.-]*' AND original_amount NOT GLOB '0[0-9]*' AND original_amount NOT GLOB '-0[0-9]*' AND replace(replace(original_amount, '0', ''), '.', '') <> '-' AND original_amount NOT GLOB '?*-*' AND original_amount NOT GLOB '*.*.*' AND original_amount NOT GLOB '*.' AND original_amount NOT GLOB '.*' AND original_amount NOT GLOB '-.*' AND original_amount GLOB '*[0-9]*' AND original_amount NOT GLOB '-*' AND replace(replace(original_amount, '0', ''), '.', '') <> ''),
    original_currency  TEXT NOT NULL CHECK (length(original_currency) = 3 AND original_currency GLOB '[A-Z][A-Z][A-Z]'),
    outstanding_amount   TEXT NOT NULL CHECK (length(outstanding_amount) BETWEEN 1 AND 62 AND length(replace(replace(outstanding_amount, '-', ''), '.', '')) BETWEEN 1 AND 60 AND outstanding_amount NOT GLOB '*[^0-9.-]*' AND outstanding_amount NOT GLOB '0[0-9]*' AND outstanding_amount NOT GLOB '-0[0-9]*' AND replace(replace(outstanding_amount, '0', ''), '.', '') <> '-' AND outstanding_amount NOT GLOB '?*-*' AND outstanding_amount NOT GLOB '*.*.*' AND outstanding_amount NOT GLOB '*.' AND outstanding_amount NOT GLOB '.*' AND outstanding_amount NOT GLOB '-.*' AND outstanding_amount GLOB '*[0-9]*' AND outstanding_amount NOT GLOB '-*' AND replace(replace(outstanding_amount, '0', ''), '.', '') <> ''),
    outstanding_currency TEXT NOT NULL CHECK (length(outstanding_currency) = 3 AND outstanding_currency GLOB '[A-Z][A-Z][A-Z]'),
    created_at         TEXT NOT NULL CHECK (length(created_at) = 30 AND created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    updated_at         TEXT NOT NULL CHECK (length(updated_at) = 30 AND updated_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    undone_at          TEXT CHECK (undone_at IS NULL OR (length(undone_at) = 30 AND undone_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')),
    version            INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
    CHECK (outstanding_currency = original_currency)
) STRICT;
INSERT INTO deferral_plans VALUES('01JZ0000000000000000000130','01JZ0000000000000000000110','personal','2026-02-10',NULL,'2026-01-31','12.50','EUR','12.50','EUR','2026-01-20T04:00:00.000000000Z','2026-01-21T04:00:00.000000000Z',NULL,4);
CREATE TABLE deferral_plan_adjustments (
    id          TEXT PRIMARY KEY CHECK (length(id) = 26 AND id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    plan_id     TEXT NOT NULL REFERENCES deferral_plans (id) ON DELETE RESTRICT CHECK (length(plan_id) = 26 AND plan_id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    kind        TEXT NOT NULL CHECK (kind IN ('fee', 'interest', 'other')),
    amount      TEXT NOT NULL CHECK (length(amount) BETWEEN 1 AND 62 AND length(replace(replace(amount, '-', ''), '.', '')) BETWEEN 1 AND 60 AND amount NOT GLOB '*[^0-9.-]*' AND amount NOT GLOB '0[0-9]*' AND amount NOT GLOB '-0[0-9]*' AND replace(replace(amount, '0', ''), '.', '') <> '-' AND amount NOT GLOB '?*-*' AND amount NOT GLOB '*.*.*' AND amount NOT GLOB '*.' AND amount NOT GLOB '.*' AND amount NOT GLOB '-.*' AND amount GLOB '*[0-9]*' AND amount NOT GLOB '-*' AND replace(replace(amount, '0', ''), '.', '') <> ''),
    currency    TEXT NOT NULL CHECK (length(currency) = 3 AND currency GLOB '[A-Z][A-Z][A-Z]'),
    note        TEXT CHECK (note IS NULL OR length(note) BETWEEN 1 AND 500),
    created_at  TEXT NOT NULL CHECK (length(created_at) = 30 AND created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    removed_at  TEXT CHECK (removed_at IS NULL OR (length(removed_at) = 30 AND removed_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'))
, paid_at TEXT CHECK (paid_at IS NULL OR (length(paid_at) = 30 AND paid_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')), paid_actor_kind TEXT CHECK (paid_actor_kind IS NULL OR paid_actor_kind IN ('user', 'token', 'system')), paid_actor_user TEXT CHECK (paid_actor_user IS NULL OR (length(paid_actor_user) = 26 AND paid_actor_user GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]')), paid_via TEXT CHECK (paid_via IS NULL OR paid_via IN ('session', 'token', 'mcp', 'system'))) STRICT;
INSERT INTO deferral_plan_adjustments VALUES('01JZ0000000000000000000131','01JZ0000000000000000000130','fee','2.500','EUR',NULL,'2026-01-20T04:00:00.000000000Z',NULL,NULL,NULL,NULL,NULL);
INSERT INTO deferral_plan_adjustments VALUES('01JZ0000000000000000000132','01JZ0000000000000000000130','interest','1.00','EUR','removed again','2026-01-20T04:00:00.000000000Z','2026-01-21T04:00:00.000000000Z',NULL,NULL,NULL,NULL);
CREATE TABLE categories (
    id          TEXT PRIMARY KEY CHECK (length(id) = 26 AND id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    name        TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 320),
    name_key    TEXT NOT NULL CHECK (name_key <> '' AND length(name_key) <= 320),
    parent_id   TEXT REFERENCES categories (id) ON DELETE RESTRICT,
    archived_at TEXT CHECK (archived_at IS NULL OR (length(archived_at) = 30 AND archived_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')),
    created_at TEXT NOT NULL CHECK (length(created_at) = 30 AND created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    updated_at TEXT NOT NULL CHECK (length(updated_at) = 30 AND updated_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    version     INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
    CHECK (parent_id IS NULL OR parent_id <> id)
) STRICT;
INSERT INTO categories VALUES('01JZ0000000000000000000300','Groceries','groceries',NULL,NULL,'2026-02-01T07:00:00.000000000Z','2026-02-01T07:00:00.000000000Z',1);
INSERT INTO categories VALUES('01JZ0000000000000000000301','Eating out','eating out',NULL,NULL,'2026-02-01T07:00:00.000000000Z','2026-02-01T07:00:00.000000000Z',1);
CREATE TABLE labels (
    id          TEXT PRIMARY KEY CHECK (length(id) = 26 AND id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    name        TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 320),
    name_key    TEXT NOT NULL CHECK (name_key <> '' AND length(name_key) <= 320),
    archived_at TEXT CHECK (archived_at IS NULL OR (length(archived_at) = 30 AND archived_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')),
    created_at TEXT NOT NULL CHECK (length(created_at) = 30 AND created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    updated_at TEXT NOT NULL CHECK (length(updated_at) = 30 AND updated_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    version     INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1)
) STRICT;
INSERT INTO labels VALUES('01JZ0000000000000000000310','Weekly','weekly',NULL,'2026-02-01T07:00:00.000000000Z','2026-02-01T07:00:00.000000000Z',1);
CREATE TABLE buckets (
    id          TEXT PRIMARY KEY CHECK (length(id) = 26 AND id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    name        TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 320),
    name_key    TEXT NOT NULL CHECK (name_key <> '' AND length(name_key) <= 320),
    archived_at TEXT CHECK (archived_at IS NULL OR (length(archived_at) = 30 AND archived_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')),
    created_at TEXT NOT NULL CHECK (length(created_at) = 30 AND created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    updated_at TEXT NOT NULL CHECK (length(updated_at) = 30 AND updated_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    version     INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1)
) STRICT;
CREATE TABLE bucket_members (
    bucket_id      TEXT NOT NULL REFERENCES buckets (id) ON DELETE RESTRICT,
    object_type    TEXT NOT NULL CHECK (object_type IN ('commitment', 'account')),
    object_id      TEXT NOT NULL CHECK (length(object_id) BETWEEN 1 AND 200),
    commitment_id  TEXT REFERENCES commitments (id) ON DELETE CASCADE,
    account_id     TEXT REFERENCES bank_accounts (id) ON DELETE RESTRICT,
    added_by_kind  TEXT NOT NULL CHECK (added_by_kind IN ('user', 'token', 'system')),
    added_by_user  TEXT CHECK (added_by_user IS NULL OR length(added_by_user) = 26),
    added_by_via   TEXT NOT NULL CHECK (added_by_via IN ('session', 'token', 'mcp', 'system')),
    added_at TEXT NOT NULL CHECK (length(added_at) = 30 AND added_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    PRIMARY KEY (bucket_id, object_type, object_id),
    CHECK ((object_type = 'commitment') = (commitment_id IS NOT NULL)
       AND (object_type = 'account') = (account_id IS NOT NULL)
       AND object_id = coalesce(commitment_id, account_id))
) STRICT;
CREATE TABLE IF NOT EXISTS "deferral_plan_events" (
    id            TEXT PRIMARY KEY CHECK (length(id) = 26 AND id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    plan_id       TEXT NOT NULL REFERENCES deferral_plans (id) ON DELETE RESTRICT CHECK (length(plan_id) = 26 AND plan_id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    plan_version  INTEGER NOT NULL CHECK (plan_version >= 1),
    action        TEXT NOT NULL CHECK (action IN ('created', 'revised', 'undone', 'adjustment_added', 'adjustment_removed', 'adjustment_paid', 'adjustment_unpaid')),
    plan_type     TEXT NOT NULL CHECK (plan_type IN ('personal', 'creditor_agreed', 'documented_grace')),
    planned_date  TEXT NOT NULL CHECK (length(planned_date) = 10 AND planned_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date(planned_date) = planned_date),
    reason        TEXT CHECK (reason IS NULL OR length(reason) BETWEEN 1 AND 500),
    adjustment_id TEXT REFERENCES deferral_plan_adjustments (id) ON DELETE RESTRICT CHECK (adjustment_id IS NULL OR (length(adjustment_id) = 26 AND adjustment_id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]')),
    actor_kind  TEXT NOT NULL CHECK (actor_kind IN ('user', 'token', 'system')),
    actor_user  TEXT CHECK (actor_user IS NULL OR (length(actor_user) = 26 AND actor_user GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]')),
    actor_via   TEXT CHECK (actor_via IS NULL OR actor_via IN ('session', 'token', 'mcp', 'system')),
    at            TEXT NOT NULL CHECK (length(at) = 30 AND at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    CHECK ((adjustment_id IS NOT NULL) = (action IN ('adjustment_added', 'adjustment_removed', 'adjustment_paid', 'adjustment_unpaid'))),
    CHECK (actor_via IS NULL OR (actor_via = 'session' AND actor_kind = 'user') OR (actor_via IN ('token', 'mcp') AND actor_kind = 'token') OR (actor_via = 'system' AND actor_kind = 'system'))
) STRICT;
INSERT INTO deferral_plan_events VALUES('01JZ0000000000000000000140','01JZ0000000000000000000130',1,'created','personal','2026-02-10',NULL,NULL,'system',NULL,'system','2026-01-20T04:00:00.000000000Z');
INSERT INTO deferral_plan_events VALUES('01JZ0000000000000000000141','01JZ0000000000000000000130',2,'adjustment_added','personal','2026-02-10',NULL,'01JZ0000000000000000000131','system',NULL,'system','2026-01-20T04:00:00.000000000Z');
INSERT INTO deferral_plan_events VALUES('01JZ0000000000000000000142','01JZ0000000000000000000130',3,'adjustment_added','personal','2026-02-10',NULL,'01JZ0000000000000000000132','system',NULL,'system','2026-01-20T04:00:00.000000000Z');
INSERT INTO deferral_plan_events VALUES('01JZ0000000000000000000143','01JZ0000000000000000000130',4,'adjustment_removed','personal','2026-02-10',NULL,'01JZ0000000000000000000132','system',NULL,'system','2026-01-20T04:00:00.000000000Z');
CREATE TABLE merchants (
    id             TEXT PRIMARY KEY CHECK (length(id) = 26 AND id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    display_name   TEXT NOT NULL CHECK (length(display_name) BETWEEN 1 AND 200),
    merged_into_id TEXT REFERENCES merchants (id) ON DELETE RESTRICT,
    archived_at    TEXT CHECK (archived_at IS NULL OR (length(archived_at) = 30 AND archived_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')),
    created_at     TEXT NOT NULL CHECK (length(created_at) = 30 AND created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    updated_at     TEXT NOT NULL CHECK (length(updated_at) = 30 AND updated_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    version        INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
    CHECK (merged_into_id IS NULL OR (merged_into_id <> id AND archived_at IS NOT NULL))
) STRICT;
INSERT INTO merchants VALUES('0000000000M000000000000001','acme shop',NULL,NULL,'2026-02-05T11:00:00.000000000Z','2026-02-05T14:00:00.000000000Z',1);
INSERT INTO merchants VALUES('0000000000M000000000000002','Café Example',NULL,NULL,'2026-02-04T10:00:00.000000000Z','2026-02-05T10:00:00.000000000Z',1);
INSERT INTO merchants VALUES('0000000000M000000000000003','LIDL',NULL,NULL,'2026-02-02T10:00:00.000000000Z','2026-02-05T13:00:00.000000000Z',1);
CREATE TABLE merchant_aliases (
    id          TEXT PRIMARY KEY CHECK (length(id) = 26 AND id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    merchant_id TEXT NOT NULL REFERENCES merchants (id) ON DELETE RESTRICT,
    alias_key   TEXT NOT NULL UNIQUE CHECK (alias_key <> '' AND length(alias_key) <= 200),
    name        TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
    origin      TEXT NOT NULL CHECK (origin IN ('user', 'decision', 'upgrade')),
    created_at  TEXT NOT NULL CHECK (length(created_at) = 30 AND created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')
) STRICT;
INSERT INTO merchant_aliases VALUES('0000000000A000000000000001','0000000000M000000000000001','acme shop','acme shop','upgrade','2026-02-05T11:00:00.000000000Z');
INSERT INTO merchant_aliases VALUES('0000000000A000000000000002','0000000000M000000000000002','café example','Café Example','upgrade','2026-02-04T10:00:00.000000000Z');
INSERT INTO merchant_aliases VALUES('0000000000A000000000000003','0000000000M000000000000003','lidl','LIDL','upgrade','2026-02-02T10:00:00.000000000Z');
CREATE TABLE IF NOT EXISTS "merchant_reviews" (
    transaction_id  TEXT PRIMARY KEY REFERENCES bank_transactions (id) ON DELETE RESTRICT,
    decision        TEXT NOT NULL CHECK (decision IN ('confirmed', 'corrected', 'rejected')),
    name            TEXT NOT NULL DEFAULT '' CHECK (length(name) <= 200),
    decided_kind    TEXT NOT NULL CHECK (decided_kind IN ('user', 'token', 'system')),
    decided_user    TEXT CHECK (decided_user IS NULL OR length(decided_user) = 26),
    decided_via     TEXT NOT NULL CHECK (decided_via IN ('session', 'token', 'mcp', 'system')),
    decided_at      TEXT NOT NULL CHECK (length(decided_at) = 30 AND decided_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    version         INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
    merchant_id     TEXT REFERENCES merchants (id) ON DELETE RESTRICT,
    CHECK ((decision = 'rejected') = (name = '')),
    CHECK ((decision = 'rejected') = (merchant_id IS NULL))
) STRICT;
INSERT INTO merchant_reviews VALUES('01JZ0000000000000000000015','confirmed','Lidl','user','01JZ0000000000000000000030','session','2026-02-02T10:00:00.000000000Z',1,'0000000000M000000000000003');
INSERT INTO merchant_reviews VALUES('01JZ0000000000000000000016','corrected','LIDL','token','01JZ0000000000000000000030','mcp','2026-02-03T10:00:00.000000000Z',2,'0000000000M000000000000003');
INSERT INTO merchant_reviews VALUES('01JZ0000000000000000000017','corrected','Café Example','user','01JZ0000000000000000000030','session','2026-02-04T10:00:00.000000000Z',1,'0000000000M000000000000002');
INSERT INTO merchant_reviews VALUES('01JZ0000000000000000000013','rejected','','user','01JZ0000000000000000000030','session','2026-02-04T11:00:00.000000000Z',1,NULL);
CREATE TABLE IF NOT EXISTS "merchant_enrichments" (
    transaction_id TEXT PRIMARY KEY REFERENCES bank_transactions (id) ON DELETE RESTRICT,
    status         TEXT NOT NULL CHECK (status IN ('identified', 'ambiguous', 'none', 'unavailable')),
    name           TEXT NOT NULL DEFAULT '' CHECK (length(name) <= 200),
    logo_ref       TEXT NOT NULL DEFAULT '' CHECK (length(logo_ref) <= 500),
    source         TEXT NOT NULL CHECK (source <> '' AND length(source) <= 64 AND source NOT GLOB '*[^a-z0-9_.-]*'),
    confidence     INTEGER CHECK (confidence IS NULL OR confidence BETWEEN 0 AND 1000),
    candidates     TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(candidates) AND json_type(candidates) = 'array'),
    retrieved_at   TEXT CHECK (retrieved_at IS NULL OR (length(retrieved_at) = 30 AND retrieved_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')),
    last_failed_at TEXT CHECK (last_failed_at IS NULL OR (length(last_failed_at) = 30 AND last_failed_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')),
    merchant_id    TEXT REFERENCES merchants (id) ON DELETE SET NULL,
    recheck        INTEGER NOT NULL DEFAULT 0 CHECK (recheck IN (0, 1)),
    CHECK (status <> 'identified' OR (name <> '' AND confidence IS NOT NULL AND retrieved_at IS NOT NULL AND candidates = '[]')),
    CHECK (status <> 'ambiguous' OR (name = '' AND logo_ref = '' AND retrieved_at IS NOT NULL AND json_array_length(candidates) >= 2)),
    CHECK (status <> 'none' OR (name = '' AND logo_ref = '' AND retrieved_at IS NOT NULL AND candidates = '[]')),
    CHECK (status <> 'unavailable' OR (name = '' AND logo_ref = '' AND confidence IS NULL AND retrieved_at IS NULL AND last_failed_at IS NOT NULL AND candidates = '[]')),
    CHECK (status = 'identified' OR confidence IS NULL),
    CHECK (status = 'identified' OR merchant_id IS NULL)
) STRICT;
INSERT INTO merchant_enrichments VALUES('01JZ0000000000000000000015','identified','Lidl','','curated',950,'[]','2026-02-01T06:00:00.000000000Z',NULL,'0000000000M000000000000003',0);
INSERT INTO merchant_enrichments VALUES('01JZ0000000000000000000016','identified','Lidl','','local_mapping',700,'[]','2026-02-01T06:00:00.000000000Z',NULL,'0000000000M000000000000003',0);
INSERT INTO merchant_enrichments VALUES('01JZ0000000000000000000014','identified','Hotel Example','','curated',850,'[]','2026-02-01T06:00:00.000000000Z',NULL,NULL,0);
INSERT INTO merchant_enrichments VALUES('01JZ0000000000000000000017','ambiguous','','','curated',NULL,'["Cafe A","Cafe B"]','2026-02-01T06:00:00.000000000Z',NULL,NULL,0);
INSERT INTO merchant_enrichments VALUES('01JZ0000000000000000000018','none','','','local',NULL,'[]','2026-02-01T06:00:00.000000000Z',NULL,NULL,0);
INSERT INTO merchant_enrichments VALUES('01JZ0000000000000000000013','unavailable','','','remote',NULL,'[]',NULL,'2026-02-01T06:00:00.000000000Z',NULL,0);
CREATE TABLE IF NOT EXISTS "category_assignments" (
    object_type    TEXT NOT NULL CHECK (object_type IN ('transaction', 'commitment', 'account', 'merchant')),
    object_id      TEXT NOT NULL CHECK (length(object_id) BETWEEN 1 AND 200),
    transaction_id TEXT REFERENCES bank_transactions (id) ON DELETE RESTRICT,
    commitment_id  TEXT REFERENCES commitments (id) ON DELETE CASCADE,
    account_id     TEXT REFERENCES bank_accounts (id) ON DELETE RESTRICT,
    merchant_id    TEXT REFERENCES merchants (id) ON DELETE RESTRICT,
    category_id    TEXT REFERENCES categories (id) ON DELETE RESTRICT,
    origin         TEXT NOT NULL CHECK (origin IN ('user', 'rule', 'model')),
    source         TEXT NOT NULL DEFAULT '' CHECK (length(source) <= 200),
    set_by_kind  TEXT NOT NULL CHECK (set_by_kind IN ('user', 'token', 'system')),
    set_by_user  TEXT CHECK (set_by_user IS NULL OR length(set_by_user) = 26),
    set_by_via   TEXT NOT NULL CHECK (set_by_via IN ('session', 'token', 'mcp', 'system')),
    set_at TEXT NOT NULL CHECK (length(set_at) = 30 AND set_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    PRIMARY KEY (object_type, object_id),
    CHECK ((object_type = 'transaction') = (transaction_id IS NOT NULL)
       AND (object_type = 'commitment') = (commitment_id IS NOT NULL)
       AND (object_type = 'account') = (account_id IS NOT NULL)
       AND (object_type = 'merchant') = (merchant_id IS NOT NULL)
       AND object_id = coalesce(transaction_id, commitment_id, account_id, merchant_id)),
    CHECK (category_id IS NOT NULL OR origin = 'user'),
    CHECK (origin <> 'user' OR source = ''),
    CHECK (origin = 'user' OR source <> '')
) STRICT;
INSERT INTO category_assignments VALUES('merchant','0000000000M000000000000003',NULL,NULL,NULL,'0000000000M000000000000003','01JZ0000000000000000000300','user','','user','01JZ0000000000000000000030','session','2026-02-05T09:00:00.000000000Z');
INSERT INTO category_assignments VALUES('merchant','0000000000M000000000000002',NULL,NULL,NULL,'0000000000M000000000000002','01JZ0000000000000000000301','rule','rule-cafes','system',NULL,'system','2026-02-05T10:00:00.000000000Z');
INSERT INTO category_assignments VALUES('merchant','0000000000M000000000000001',NULL,NULL,NULL,'0000000000M000000000000001',NULL,'user','','user','01JZ0000000000000000000030','session','2026-02-05T11:00:00.000000000Z');
INSERT INTO category_assignments VALUES('transaction','01JZ0000000000000000000018','01JZ0000000000000000000018',NULL,NULL,NULL,'01JZ0000000000000000000300','user','','user','01JZ0000000000000000000030','session','2026-02-05T12:00:00.000000000Z');
CREATE TABLE IF NOT EXISTS "label_assignments" (
    object_type    TEXT NOT NULL CHECK (object_type IN ('transaction', 'commitment', 'account', 'merchant')),
    object_id      TEXT NOT NULL CHECK (length(object_id) BETWEEN 1 AND 200),
    transaction_id TEXT REFERENCES bank_transactions (id) ON DELETE RESTRICT,
    commitment_id  TEXT REFERENCES commitments (id) ON DELETE CASCADE,
    account_id     TEXT REFERENCES bank_accounts (id) ON DELETE RESTRICT,
    merchant_id    TEXT REFERENCES merchants (id) ON DELETE RESTRICT,
    label_id       TEXT NOT NULL REFERENCES labels (id) ON DELETE RESTRICT,
    removed        INTEGER NOT NULL DEFAULT 0 CHECK (removed IN (0, 1)),
    origin         TEXT NOT NULL CHECK (origin IN ('user', 'rule', 'model')),
    source         TEXT NOT NULL DEFAULT '' CHECK (length(source) <= 200),
    set_by_kind  TEXT NOT NULL CHECK (set_by_kind IN ('user', 'token', 'system')),
    set_by_user  TEXT CHECK (set_by_user IS NULL OR length(set_by_user) = 26),
    set_by_via   TEXT NOT NULL CHECK (set_by_via IN ('session', 'token', 'mcp', 'system')),
    set_at TEXT NOT NULL CHECK (length(set_at) = 30 AND set_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    PRIMARY KEY (object_type, object_id, label_id),
    CHECK ((object_type = 'transaction') = (transaction_id IS NOT NULL)
       AND (object_type = 'commitment') = (commitment_id IS NOT NULL)
       AND (object_type = 'account') = (account_id IS NOT NULL)
       AND (object_type = 'merchant') = (merchant_id IS NOT NULL)
       AND object_id = coalesce(transaction_id, commitment_id, account_id, merchant_id)),
    CHECK (removed = 0 OR origin = 'user'),
    CHECK (origin <> 'user' OR source = ''),
    CHECK (origin = 'user' OR source <> '')
) STRICT;
INSERT INTO label_assignments VALUES('merchant','0000000000M000000000000003',NULL,NULL,NULL,'0000000000M000000000000003','01JZ0000000000000000000310',0,'rule','rule-weekly','system',NULL,'system','2026-02-05T13:00:00.000000000Z');
INSERT INTO label_assignments VALUES('merchant','0000000000M000000000000001',NULL,NULL,NULL,'0000000000M000000000000001','01JZ0000000000000000000310',1,'user','','user','01JZ0000000000000000000030','session','2026-02-05T14:00:00.000000000Z');
CREATE TABLE decision_consents (
    id              TEXT PRIMARY KEY CHECK (length(id) = 26 AND id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    provider        TEXT NOT NULL CHECK (provider IN ('openrouter', 'openai', 'anthropic', 'typesafe')),
    purpose         TEXT NOT NULL CHECK (purpose IN ('categorisation', 'label_suggestion', 'alerts', 'payment_matching')),
    terms           TEXT NOT NULL CHECK (length(terms) BETWEEN 1 AND 200),
    fields          TEXT NOT NULL CHECK (json_valid(fields) AND json_type(fields) = 'array' AND json_array_length(fields) > 0),
    granted_by_kind TEXT NOT NULL CHECK (granted_by_kind IN ('user', 'token', 'system')),
    granted_by_user TEXT CHECK (granted_by_user IS NULL OR (length(granted_by_user) = 26 AND granted_by_user GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]')),
    granted_at      TEXT NOT NULL CHECK (length(granted_at) = 30 AND granted_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    revoked_by_kind TEXT CHECK (revoked_by_kind IS NULL OR revoked_by_kind IN ('user', 'token', 'system')),
    revoked_by_user TEXT CHECK (revoked_by_user IS NULL OR (length(revoked_by_user) = 26 AND revoked_by_user GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]')),
    revoked_at      TEXT CHECK (revoked_at IS NULL OR (length(revoked_at) = 30 AND revoked_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')),
    version         INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1), attestations TEXT NOT NULL DEFAULT '[]'
    CHECK (json_valid(attestations) AND json_type(attestations) = 'array'),
    CHECK ((revoked_at IS NULL) = (revoked_by_kind IS NULL)),
    CHECK (revoked_at IS NOT NULL OR revoked_by_user IS NULL)
) STRICT;
INSERT INTO decision_consents VALUES('01JD3Y4C8V9M2Q7W5R6T0XZC01','openai','categorisation','terms-v1','["description","merchant_name","candidate_names"]','user',NULL,'2026-02-03T03:04:05.000000000Z',NULL,NULL,NULL,1,'[]');
INSERT INTO decision_consents VALUES('01JD3Y4C8V9M2Q7W5R6T0XZC0C','typesafe','payment_matching','typesafe-matching-v1','["description","candidate_names"]','user','01JD3Y4C8V9M2Q7W5R6T0XZBNA','2026-02-04T03:04:05.000000000Z','user','01JD3Y4C8V9M2Q7W5R6T0XZBNA','2026-02-05T01:00:00.000000000Z',2,'[]');
INSERT INTO decision_consents VALUES('01JD3Y4C8V9M2Q7W5R6T0XZC0E','anthropic','alerts','terms-v1','["description"]','user','01JD3Y4C8V9M2Q7W5R6T0XZBNA','2026-02-05T03:04:05.000000000Z',NULL,NULL,NULL,1,'[]');
INSERT INTO decision_consents VALUES('01JD3Y4C8V9M2Q7W5R6T0XZC0D','openrouter','label_suggestion','terms-v1','["description","merchant_name"]','user','01JD3Y4C8V9M2Q7W5R6T0XZBNA','2026-02-05T03:04:05.000000000Z',NULL,NULL,NULL,1,'[]');
INSERT INTO decision_consents VALUES('01JD3Y4C8V9M2Q7W5R6T0XZC0F','openrouter','alerts','terms-v1','["description"]','user','01JD3Y4C8V9M2Q7W5R6T0XZBNA','2026-02-06T03:04:05.000000000Z',NULL,NULL,NULL,1,'["zdr_only"]');
CREATE TABLE decision_usage (
    task       TEXT NOT NULL CHECK (task IN ('categorisation', 'label_suggestion', 'alerts', 'payment_matching')),
    period     TEXT NOT NULL CHECK (length(period) = 7 AND period GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]'),
    attempts   INTEGER NOT NULL CHECK (attempts >= 0),
    updated_at TEXT NOT NULL CHECK (length(updated_at) = 30 AND updated_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    PRIMARY KEY (task, period)
) STRICT;
INSERT INTO decision_usage VALUES('categorisation','2026-02',3,'2026-02-03T03:04:05.000000000Z');
INSERT INTO decision_usage VALUES('label_suggestion','2026-02',1,'2026-02-03T03:04:05.000000000Z');
CREATE TABLE decision_suggestions (
    id          TEXT PRIMARY KEY CHECK (length(id) = 26 AND id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    task        TEXT NOT NULL CHECK (task IN ('categorisation', 'label_suggestion', 'alerts', 'payment_matching')),
    provider    TEXT NOT NULL CHECK (provider IN ('openrouter', 'openai', 'anthropic', 'typesafe')),
    model       TEXT NOT NULL CHECK (length(model) BETWEEN 1 AND 200),
    response_id TEXT CHECK (response_id IS NULL OR length(response_id) BETWEEN 1 AND 200),
    object_type TEXT NOT NULL CHECK (length(object_type) BETWEEN 1 AND 32 AND object_type NOT GLOB '*[^a-z_]*'),
    object_id   TEXT NOT NULL CHECK (length(object_id) BETWEEN 1 AND 200),
    decision    TEXT NOT NULL CHECK (json_valid(decision) AND json_type(decision) = 'object'),
    auto_apply  INTEGER NOT NULL CHECK (auto_apply IN (0, 1)),
    state       TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'accepted', 'rejected', 'superseded')),
    created_at  TEXT NOT NULL CHECK (length(created_at) = 30 AND created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    decided_at  TEXT CHECK (decided_at IS NULL OR (length(decided_at) = 30 AND decided_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')),
    version     INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
    CHECK (auto_apply = 0 OR task = 'categorisation'),
    CHECK ((state = 'pending') = (decided_at IS NULL))
) STRICT;
INSERT INTO decision_suggestions VALUES('01JD3Y4C8V9M2Q7W5R6T0XZC02','categorisation','openai','m1',NULL,'transaction','01JD3Y4C8V9M2Q7W5R6T0XZC03','{"choice":"01JD3Y4C8V9M2Q7W5R6T0XZC04","confidence":"0.8"}',1,'accepted','2026-02-03T03:04:05.000000000Z','2026-02-03T03:05:05.000000000Z',2);
INSERT INTO decision_suggestions VALUES('01JD3Y4C8V9M2Q7W5R6T0XZC05','categorisation','openai','m1','resp-1','transaction','01JD3Y4C8V9M2Q7W5R6T0XZC06','{"choice":null,"confidence":"0.2"}',0,'rejected','2026-02-03T03:04:05.000000000Z','2026-02-03T04:04:05.000000000Z',2);
INSERT INTO decision_suggestions VALUES('01JD3Y4C8V9M2Q7W5R6T0XZC07','label_suggestion','openai','m1',NULL,'transaction','01JD3Y4C8V9M2Q7W5R6T0XZC03','{"choices":["01JD3Y4C8V9M2Q7W5R6T0XZC08"],"confidence":"0.6"}',0,'pending','2026-02-03T03:04:05.000000000Z',NULL,1);
CREATE TABLE decision_suggestion_reversals (
    suggestion_id TEXT PRIMARY KEY REFERENCES decision_suggestions (id) ON DELETE RESTRICT CHECK (length(suggestion_id) = 26 AND suggestion_id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    reverted_by_kind TEXT NOT NULL CHECK (reverted_by_kind IN ('user', 'token', 'system')),
    reverted_by_user TEXT CHECK (reverted_by_user IS NULL OR (length(reverted_by_user) = 26 AND reverted_by_user GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]')),
    reverted_at   TEXT NOT NULL CHECK (length(reverted_at) = 30 AND reverted_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')
) STRICT;
INSERT INTO decision_suggestion_reversals VALUES('01JD3Y4C8V9M2Q7W5R6T0XZC02','system',NULL,'2026-02-04T03:04:05.000000000Z');
CREATE TABLE alerts (
    id             TEXT PRIMARY KEY CHECK (length(id) = 26 AND id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    kind           TEXT NOT NULL CHECK (kind IN ('consent_expiring', 'commitment_amount_changed', 'unmatched_overdue')),
    object_type    TEXT NOT NULL CHECK (object_type IN ('bank_connection', 'commitment', 'occurrence')),
    object_id      TEXT NOT NULL CHECK (length(object_id) BETWEEN 1 AND 200),
    dedupe_key     TEXT NOT NULL CHECK (length(dedupe_key) BETWEEN 1 AND 300),
    facts          TEXT NOT NULL CHECK (json_valid(facts) AND json_type(facts) = 'object'),
    message        TEXT NOT NULL CHECK (length(message) BETWEEN 1 AND 500),
    model_text     TEXT CHECK (model_text IS NULL OR length(model_text) BETWEEN 1 AND 280),
    model_provider TEXT CHECK (model_provider IS NULL OR model_provider IN ('openrouter', 'openai', 'anthropic', 'typesafe')),
    model_name     TEXT CHECK (model_name IS NULL OR length(model_name) BETWEEN 1 AND 200),
    state          TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'dismissed', 'resolved')),
    created_at     TEXT NOT NULL CHECK (length(created_at) = 30 AND created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    closed_at      TEXT CHECK (closed_at IS NULL OR (length(closed_at) = 30 AND closed_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')),
    version        INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
    CHECK ((state = 'open') = (closed_at IS NULL)),
    CHECK ((model_text IS NULL) = (model_provider IS NULL) AND (model_text IS NULL) = (model_name IS NULL))
) STRICT;
INSERT INTO alerts VALUES('01JD3Y4C8V9M2Q7W5R6T0XZC09','unmatched_overdue','occurrence','01JD3Y4C8V9M2Q7W5R6T0XZC0A','unmatched_overdue:01JD3Y4C8V9M2Q7W5R6T0XZC0A','{"due_date":"2026-02-01"}','A commitment is overdue with no matching payment.',NULL,NULL,NULL,'open','2026-02-04T03:04:05.000000000Z',NULL,1);
CREATE TABLE setting_groups (
    id         TEXT PRIMARY KEY CHECK (length(id) = 26 AND id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    name       TEXT NOT NULL UNIQUE CHECK (length(name) BETWEEN 1 AND 127 AND name GLOB '[a-z]*' AND name NOT GLOB '*[^a-z0-9_.]*'
        AND name NOT GLOB '*.*.*' AND name NOT GLOB '*.' AND name NOT GLOB '*.[^a-z]*'),
    stored     TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(stored) AND json_type(stored) = 'object'),
    version    INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
    created_at TEXT NOT NULL CHECK (length(created_at) = 30 AND created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    updated_at TEXT NOT NULL CHECK (length(updated_at) = 30 AND updated_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')
) STRICT;
INSERT INTO setting_groups VALUES('01JD3Y4C8V9M2Q7W5R6T0XZC0B','logging','{"level":"warn"}',2,'2026-02-04T03:04:05.000000000Z','2026-02-04T03:04:05.000000000Z');
CREATE TABLE integration_secrets (
    owner_type   TEXT NOT NULL CHECK (owner_type IN ('setting_group', 'decision_provider', 'bank_application')),
    owner_key    TEXT NOT NULL CHECK (length(owner_key) BETWEEN 1 AND 127 AND owner_key NOT GLOB '*[^A-Za-z0-9_.-]*'),
    secret_name  TEXT NOT NULL CHECK (length(secret_name) BETWEEN 1 AND 63 AND secret_name GLOB '[a-z]*' AND secret_name NOT GLOB '*[^a-z0-9_]*'),
    sealed       TEXT NOT NULL CHECK (length(sealed) > 3 AND substr(sealed, 1, 3) = 'v1.'),
    set_at       TEXT NOT NULL CHECK (length(set_at) = 30 AND set_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    set_by_kind  TEXT NOT NULL CHECK (set_by_kind IN ('user', 'token', 'system')),
    set_by_user  TEXT CHECK (set_by_user IS NULL OR (length(set_by_user) = 26 AND set_by_user GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]')),
    set_by_token TEXT CHECK (set_by_token IS NULL OR (length(set_by_token) = 26 AND set_by_token GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]')),
    PRIMARY KEY (owner_type, owner_key, secret_name),
    CHECK ((set_by_kind = 'system') = (set_by_user IS NULL)),
    CHECK ((set_by_kind = 'token') = (set_by_token IS NOT NULL))
) STRICT;
CREATE TABLE bank_applications (
    id                TEXT PRIMARY KEY CHECK (length(id) = 26 AND id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    name              TEXT NOT NULL UNIQUE CHECK (length(name) BETWEEN 1 AND 64 AND name GLOB '[a-z0-9]*' AND name NOT GLOB '*[^a-z0-9_-]*'),
    provider          TEXT NOT NULL CHECK (provider IN ('enablebanking')),
    mode              TEXT NOT NULL CHECK (mode IN ('app', 'developer')),
    environment       TEXT NOT NULL CHECK (environment IN ('production', 'sandbox')),
    app_id            TEXT NOT NULL CHECK (length(app_id) = 36),
    base_url          TEXT CHECK (base_url IS NULL OR length(base_url) BETWEEN 1 AND 2048),
    enabled           INTEGER NOT NULL CHECK (enabled IN (0, 1)),
    public_key_sha256 TEXT NOT NULL CHECK (length(public_key_sha256) = 64 AND public_key_sha256 NOT GLOB '*[^0-9a-f]*'),
    version           INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
    created_at TEXT NOT NULL CHECK (length(created_at) = 30 AND created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    updated_at TEXT NOT NULL CHECK (length(updated_at) = 30 AND updated_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')
) STRICT;
INSERT INTO bank_applications VALUES('01JD3Y4C8V9M2Q7W5R6T0XZC0G','sandbox-app','enablebanking','developer','sandbox','00000000-0000-4000-8000-000000000001',NULL,1,'abababababababababababababababababababababababababababababababab',1,'2026-02-07T03:04:05.000000000Z','2026-02-07T03:04:05.000000000Z');
CREATE TABLE matching_rules (
    id          TEXT PRIMARY KEY CHECK (length(id) = 26 AND id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    name        TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 480),
    name_key    TEXT NOT NULL CHECK (name_key <> '' AND length(name_key) <= 480) UNIQUE,
    expression  TEXT NOT NULL CHECK (length(expression) BETWEEN 1 AND 1000),
    purpose     TEXT NOT NULL DEFAULT 'matching' CHECK (purpose = 'matching'),
    confirming  INTEGER NOT NULL DEFAULT 0 CHECK (confirming IN (0, 1)),
    priority    INTEGER NOT NULL DEFAULT 100 CHECK (priority BETWEEN 0 AND 1000),
    enabled     INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    archived_at TEXT CHECK (archived_at IS NULL OR (length(archived_at) = 30 AND archived_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')),
    created_at  TEXT NOT NULL CHECK (length(created_at) = 30 AND created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    updated_at  TEXT NOT NULL CHECK (length(updated_at) = 30 AND updated_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    version     INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1)
) STRICT;
INSERT INTO matching_rules VALUES('01JZ0000000000000000000180','Rent','rent','occurrence.amount == transaction.amount','matching',0,100,1,NULL,'2026-02-09T03:00:00.000000000Z','2026-02-09T03:00:00.000000000Z',1);
CREATE TABLE payment_match_rules (
    match_id TEXT PRIMARY KEY REFERENCES payment_matches (id) ON DELETE CASCADE,
    rule_id  TEXT REFERENCES matching_rules (id) ON DELETE SET NULL
) STRICT;
INSERT INTO payment_match_rules VALUES('01JZ0000000000000000000172','01JZ0000000000000000000180');
CREATE TABLE IF NOT EXISTS "payment_matches" (
    id               TEXT PRIMARY KEY CHECK (length(id) = 26 AND id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    transaction_id   TEXT REFERENCES bank_transactions (id) ON DELETE RESTRICT,
    occurrence_id    TEXT NOT NULL REFERENCES commitment_occurrences (id) ON DELETE RESTRICT,
    amount           TEXT NOT NULL CHECK (length(amount) BETWEEN 1 AND 62 AND length(replace(replace(amount, '-', ''), '.', '')) BETWEEN 1 AND 60 AND amount NOT GLOB '*[^0-9.-]*' AND amount NOT GLOB '0[0-9]*' AND amount NOT GLOB '-0[0-9]*' AND replace(replace(amount, '0', ''), '.', '') <> '-' AND amount NOT GLOB '?*-*' AND amount NOT GLOB '*.*.*' AND amount NOT GLOB '*.' AND amount NOT GLOB '.*' AND amount NOT GLOB '-.*' AND amount GLOB '*[0-9]*' AND amount NOT GLOB '-*' AND replace(replace(amount, '0', ''), '.', '') <> ''),
    currency         TEXT NOT NULL CHECK (length(currency) = 3 AND currency GLOB '[A-Z][A-Z][A-Z]'),
    origin           TEXT NOT NULL CHECK (origin IN ('auto_rule', 'model_suggestion', 'user')),
    state            TEXT NOT NULL CHECK (state IN ('suggested', 'confirmed', 'rejected', 'reversed')),
    created_by_kind  TEXT NOT NULL CHECK (created_by_kind IN ('user', 'token', 'system')),
    created_by_user  TEXT CHECK (created_by_user IS NULL OR (length(created_by_user) = 26 AND created_by_user GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]')),
    decided_by_kind  TEXT CHECK (decided_by_kind IS NULL OR decided_by_kind IN ('user', 'token', 'system')),
    decided_by_user  TEXT CHECK (decided_by_user IS NULL OR (length(decided_by_user) = 26 AND decided_by_user GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]')),
    decided_at       TEXT CHECK (decided_at IS NULL OR (length(decided_at) = 30 AND decided_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')),
    reason           TEXT CHECK (reason IS NULL OR length(reason) BETWEEN 1 AND 500),
    created_at       TEXT NOT NULL CHECK (length(created_at) = 30 AND created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    updated_at       TEXT NOT NULL CHECK (length(updated_at) = 30 AND updated_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    version          INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
    tolerance_amount TEXT CHECK (tolerance_amount IS NULL OR (length(tolerance_amount) BETWEEN 1 AND 62 AND length(replace(replace(tolerance_amount, '-', ''), '.', '')) BETWEEN 1 AND 60 AND tolerance_amount NOT GLOB '*[^0-9.-]*' AND tolerance_amount NOT GLOB '0[0-9]*' AND tolerance_amount NOT GLOB '-0[0-9]*' AND replace(replace(tolerance_amount, '0', ''), '.', '') <> '-' AND tolerance_amount NOT GLOB '?*-*' AND tolerance_amount NOT GLOB '*.*.*' AND tolerance_amount NOT GLOB '*.' AND tolerance_amount NOT GLOB '.*' AND tolerance_amount NOT GLOB '-.*' AND tolerance_amount GLOB '*[0-9]*' AND tolerance_amount NOT GLOB '-*')),
    tolerance_currency TEXT CHECK (tolerance_currency IS NULL OR (length(tolerance_currency) = 3 AND tolerance_currency GLOB '[A-Z][A-Z][A-Z]')),
    created_by_via   TEXT CHECK (created_by_via IS NULL OR created_by_via IN ('session', 'token', 'mcp', 'system')),
    decided_by_via   TEXT CHECK (decided_by_via IS NULL OR decided_by_via IN ('session', 'token', 'mcp', 'system')),
    evidence_purged_at    TEXT CHECK (evidence_purged_at IS NULL OR (length(evidence_purged_at) = 30 AND evidence_purged_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')),
    evidence_amount       TEXT CHECK (evidence_amount IS NULL OR (length(evidence_amount) BETWEEN 1 AND 62 AND length(replace(replace(evidence_amount, '-', ''), '.', '')) BETWEEN 1 AND 60 AND evidence_amount NOT GLOB '*[^0-9.-]*' AND evidence_amount NOT GLOB '0[0-9]*' AND evidence_amount NOT GLOB '-0[0-9]*' AND replace(replace(evidence_amount, '0', ''), '.', '') <> '-' AND evidence_amount NOT GLOB '?*-*' AND evidence_amount NOT GLOB '*.*.*' AND evidence_amount NOT GLOB '*.' AND evidence_amount NOT GLOB '.*' AND evidence_amount NOT GLOB '-.*' AND evidence_amount GLOB '*[0-9]*')),
    evidence_currency     TEXT CHECK (evidence_currency IS NULL OR (length(evidence_currency) = 3 AND evidence_currency GLOB '[A-Z][A-Z][A-Z]')),
    evidence_booking_date TEXT CHECK (evidence_booking_date IS NULL OR (length(evidence_booking_date) = 10 AND evidence_booking_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date(evidence_booking_date) = evidence_booking_date)),
    evidence_provider     TEXT CHECK (evidence_provider IS NULL OR (evidence_provider <> '' AND length(evidence_provider) <= 64)),
    evidence_counted      INTEGER CHECK (evidence_counted IS NULL OR evidence_counted IN (0, 1)),
    CHECK ((decided_at IS NULL) = (decided_by_kind IS NULL)),
    CHECK (state = 'suggested' OR decided_at IS NOT NULL),
    CHECK ((transaction_id IS NULL) = (evidence_purged_at IS NOT NULL)),
    CHECK ((evidence_purged_at IS NULL) = (evidence_amount IS NULL)
       AND (evidence_purged_at IS NULL) = (evidence_currency IS NULL)
       AND (evidence_purged_at IS NULL) = (evidence_booking_date IS NULL)
       AND (evidence_purged_at IS NULL) = (evidence_provider IS NULL)
       AND (evidence_purged_at IS NULL) = (evidence_counted IS NULL)),
    CHECK (evidence_currency IS NULL OR evidence_currency = currency)
) STRICT;
INSERT INTO payment_matches VALUES('01JZ0000000000000000000170','01JZ0000000000000000000013','01JZ0000000000000000000110','12.50','EUR','user','confirmed','user','01JZ0000000000000000000030','user','01JZ0000000000000000000030','2026-01-20T04:00:00.000000000Z',NULL,'2026-01-20T04:00:00.000000000Z','2026-01-20T04:00:00.000000000Z',1,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL);
INSERT INTO payment_matches VALUES('01JZ0000000000000000000172','01JZ0000000000000000000014','01JZ0000000000000000000110','12.00','EUR','auto_rule','suggested','system',NULL,NULL,NULL,NULL,'corrected by hand','2026-01-25T04:00:00.000000000Z','2026-01-25T05:00:00.000000000Z',2,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL);
INSERT INTO payment_matches VALUES('01JZ0000000000000000000175','01JZ0000000000000000000015','01JZ0000000000000000000110','12.30','EUR','auto_rule','rejected','system',NULL,'user','01JZ0000000000000000000030','2026-01-26T05:00:00.000000000Z','not this one','2026-01-26T04:00:00.000000000Z','2026-01-26T05:00:00.000000000Z',2,NULL,NULL,'system','session',NULL,NULL,NULL,NULL,NULL,NULL);
CREATE TABLE transaction_transfer_marks (
    transaction_id TEXT PRIMARY KEY REFERENCES bank_transactions (id) ON DELETE RESTRICT,
    mark           TEXT NOT NULL CHECK (mark IN ('own_transfer', 'not_own_transfer')),
    decided_kind   TEXT NOT NULL CHECK (decided_kind IN ('user', 'token', 'system')),
    decided_user   TEXT CHECK (decided_user IS NULL OR length(decided_user) = 26),
    decided_via    TEXT NOT NULL CHECK (decided_via IN ('session', 'token', 'mcp', 'system')),
    decided_at     TEXT NOT NULL CHECK (length(decided_at) = 30 AND decided_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    version        INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1)
) STRICT;
CREATE TABLE bank_account_purposes (
    account_id  TEXT PRIMARY KEY REFERENCES bank_accounts (id) ON DELETE RESTRICT,
    purpose     TEXT NOT NULL CHECK (purpose IN ('day_to_day', 'savings', 'emergency_fund', 'credit_card', 'loan', 'investment', 'other')),
    set_by_kind TEXT NOT NULL CHECK (set_by_kind IN ('user', 'token', 'system')),
    set_by_user TEXT CHECK (set_by_user IS NULL OR length(set_by_user) = 26),
    set_by_via  TEXT NOT NULL CHECK (set_by_via IN ('session', 'token', 'mcp', 'system')),
    set_at      TEXT NOT NULL CHECK (length(set_at) = 30 AND set_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    version     INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1)
) STRICT;
INSERT INTO bank_account_purposes VALUES('01JZ0000000000000000000014','other','user',NULL,'session','2026-11-30T13:00:00.000000000Z',1);
CREATE TABLE account_purpose_settings (
    purpose                TEXT PRIMARY KEY CHECK (purpose IN ('day_to_day', 'savings', 'emergency_fund', 'credit_card', 'loan', 'investment', 'other')),
    counts_toward_balance  INTEGER NOT NULL CHECK (counts_toward_balance IN (0, 1)),
    set_by_kind TEXT NOT NULL CHECK (set_by_kind IN ('user', 'token', 'system')),
    set_by_user TEXT CHECK (set_by_user IS NULL OR length(set_by_user) = 26),
    set_by_via  TEXT NOT NULL CHECK (set_by_via IN ('session', 'token', 'mcp', 'system')),
    set_at      TEXT NOT NULL CHECK (length(set_at) = 30 AND set_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    version     INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1)
) STRICT;
PRAGMA writable_schema=ON;
CREATE TABLE IF NOT EXISTS sqlite_sequence(name,seq);
DELETE FROM sqlite_sequence;
INSERT INTO sqlite_sequence VALUES('outbox',2);
INSERT INTO sqlite_sequence VALUES('audit_log',2);
CREATE TRIGGER outbox_envelope_immutable
BEFORE UPDATE OF seq, id, subject, type, source, occurred_at, payload, created_at ON outbox
BEGIN
    SELECT RAISE(ABORT, 'outbox envelope columns are immutable');
END;
CREATE TRIGGER outbox_terminal_is_final
BEFORE UPDATE ON outbox
WHEN OLD.state <> 'pending'
BEGIN
    SELECT RAISE(ABORT, 'a published or failed outbox row is final');
END;
CREATE TRIGGER outbox_keep_pending
BEFORE DELETE ON outbox
WHEN OLD.state = 'pending'
BEGIN
    SELECT RAISE(ABORT, 'a pending outbox row cannot be deleted');
END;
CREATE TRIGGER bank_accounts_provider_immutable
BEFORE UPDATE OF provider ON bank_accounts
BEGIN
    SELECT RAISE(ABORT, 'a bank account cannot change provider');
END;
CREATE TRIGGER bank_balance_snapshots_append_only
BEFORE UPDATE ON bank_balance_snapshots
BEGIN
    SELECT RAISE(ABORT, 'balance snapshots are append-only');
END;
CREATE TRIGGER bank_transactions_identity_immutable
BEFORE UPDATE OF id, account_id, provider, dedupe_key, key_kind, entry_reference, source_amount, source_currency, imported_at ON bank_transactions
BEGIN
    SELECT RAISE(ABORT, 'bank transaction identity, source amount and imported_at are immutable');
END;
CREATE TRIGGER bank_transactions_booked_is_final
BEFORE UPDATE OF booking_status ON bank_transactions
WHEN OLD.booking_status = 'booked' AND NEW.booking_status <> 'booked'
BEGIN
    SELECT RAISE(ABORT, 'a booked bank transaction cannot change status');
END;
CREATE TRIGGER bank_transactions_provider_matches_account
BEFORE INSERT ON bank_transactions
WHEN NEW.provider IS NOT (SELECT provider FROM bank_accounts WHERE id = NEW.account_id)
BEGIN
    SELECT RAISE(ABORT, 'bank transaction provider must match its account');
END;
CREATE TRIGGER bank_transactions_superseded_same_account_insert
BEFORE INSERT ON bank_transactions
WHEN NEW.superseded_by IS NOT NULL AND NEW.account_id IS NOT (SELECT account_id FROM bank_transactions WHERE id = NEW.superseded_by)
BEGIN
    SELECT RAISE(ABORT, 'superseded_by must refer to a transaction of the same account');
END;
CREATE TRIGGER bank_transactions_superseded_same_account_update
BEFORE UPDATE OF superseded_by ON bank_transactions
WHEN NEW.superseded_by IS NOT NULL AND NEW.account_id IS NOT (SELECT account_id FROM bank_transactions WHERE id = NEW.superseded_by)
BEGIN
    SELECT RAISE(ABORT, 'superseded_by must refer to a transaction of the same account');
END;
CREATE TRIGGER bank_refresh_runs_finished_is_final
BEFORE UPDATE ON bank_refresh_runs
WHEN OLD.outcome <> 'running'
BEGIN
    SELECT RAISE(ABORT, 'a finished refresh run cannot change');
END;
CREATE TRIGGER audit_log_no_update
BEFORE UPDATE ON audit_log
BEGIN
    SELECT RAISE(ABORT, 'audit_log is append-only');
END;
CREATE TRIGGER audit_log_no_delete
BEFORE DELETE ON audit_log
BEGIN
    SELECT RAISE(ABORT, 'audit_log is append-only');
END;
CREATE TRIGGER manual_payments_deleted_pair
BEFORE UPDATE ON manual_payments
WHEN (NEW.deleted_at IS NULL) <> (NEW.deleted_by IS NULL) OR (OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NOT OLD.deleted_at)
BEGIN
    SELECT RAISE(ABORT, 'a manual payment is deleted with both deleted_at and deleted_by, and stays deleted');
END;
CREATE TRIGGER manual_payments_kept
BEFORE DELETE ON manual_payments
BEGIN
    SELECT RAISE(ABORT, 'a manual payment is never removed, only marked deleted');
END;
CREATE TRIGGER commitment_occurrences_cancelled_pair
BEFORE UPDATE OF cancelled_at, cancelled_reason ON commitment_occurrences
WHEN (NEW.cancelled_at IS NULL) <> (NEW.cancelled_reason IS NULL)
BEGIN
    SELECT RAISE(ABORT, 'an occurrence is cancelled with both cancelled_at and cancelled_reason');
END;
CREATE TRIGGER manual_payments_not_on_cancelled
BEFORE INSERT ON manual_payments
WHEN (SELECT cancelled_at FROM commitment_occurrences WHERE id = NEW.occurrence_id) IS NOT NULL
BEGIN
    SELECT RAISE(ABORT, 'a cancelled occurrence takes no new payment');
END;
CREATE TRIGGER commitments_match_tolerance_insert
BEFORE INSERT ON commitments
WHEN (NEW.match_tolerance_amount IS NULL) <> (NEW.match_tolerance_currency IS NULL) OR NEW.match_tolerance_currency <> NEW.currency
BEGIN
    SELECT RAISE(ABORT, 'a match tolerance has an amount and the commitment''s currency');
END;
CREATE TRIGGER commitments_match_tolerance_update
BEFORE UPDATE OF currency, match_tolerance_amount, match_tolerance_currency ON commitments
WHEN (NEW.match_tolerance_amount IS NULL) <> (NEW.match_tolerance_currency IS NULL) OR NEW.match_tolerance_currency <> NEW.currency
BEGIN
    SELECT RAISE(ABORT, 'a match tolerance has an amount and the commitment''s currency');
END;
CREATE TRIGGER payment_match_events_append_only
BEFORE UPDATE ON payment_match_events
BEGIN
    SELECT RAISE(ABORT, 'payment match history is append-only');
END;
CREATE TRIGGER manual_payment_replacements_restore_only
BEFORE UPDATE ON manual_payment_replacements
WHEN OLD.restored_at IS NOT NULL
  OR NEW.restored_at IS NULL
  OR NEW.id IS NOT OLD.id OR NEW.manual_payment_id IS NOT OLD.manual_payment_id OR NEW.match_id IS NOT OLD.match_id
  OR NEW.replaced_event_id IS NOT OLD.replaced_event_id OR NEW.replaced_at IS NOT OLD.replaced_at
BEGIN
    SELECT RAISE(ABORT, 'a manual payment replacement only gains its restoration, once');
END;
CREATE TRIGGER manual_payment_replacements_kept
BEFORE DELETE ON manual_payment_replacements
BEGIN
    SELECT RAISE(ABORT, 'a manual payment replacement is history and is never deleted');
END;
CREATE TRIGGER deferral_plans_identity_immutable
BEFORE UPDATE OF id, occurrence_id, original_due_date, original_amount, original_currency, outstanding_amount, outstanding_currency, created_at ON deferral_plans
BEGIN
    SELECT RAISE(ABORT, 'a deferral plan cannot change its occurrence or what was owed when it was made');
END;
CREATE TRIGGER deferral_plans_undone_final
BEFORE UPDATE ON deferral_plans
WHEN OLD.undone_at IS NOT NULL
BEGIN
    SELECT RAISE(ABORT, 'an undone deferral plan cannot change');
END;
CREATE TRIGGER deferral_plans_currency
BEFORE INSERT ON deferral_plans
WHEN NEW.original_currency IS NOT (SELECT currency FROM commitment_occurrences WHERE id = NEW.occurrence_id)
BEGIN
    SELECT RAISE(ABORT, 'a deferral plan must be in the currency of its occurrence');
END;
CREATE TRIGGER deferral_plans_kept
BEFORE DELETE ON deferral_plans
BEGIN
    SELECT RAISE(ABORT, 'a deferral plan is never deleted; undo it instead');
END;
CREATE TRIGGER deferral_plan_adjustments_currency
BEFORE INSERT ON deferral_plan_adjustments
WHEN NEW.currency IS NOT (SELECT original_currency FROM deferral_plans WHERE id = NEW.plan_id)
BEGIN
    SELECT RAISE(ABORT, 'a deferral plan adjustment must be in the currency of its plan');
END;
CREATE TRIGGER deferral_plan_adjustments_kept
BEFORE DELETE ON deferral_plan_adjustments
BEGIN
    SELECT RAISE(ABORT, 'a deferral plan adjustment is never deleted');
END;
CREATE TRIGGER commitments_leeway_insert
BEFORE INSERT ON commitments
WHEN (NEW.leeway_kind IS NULL AND (NEW.leeway_days IS NOT NULL OR NEW.leeway_until IS NOT NULL OR NEW.leeway_conditions IS NOT NULL OR NEW.leeway_consequences IS NOT NULL OR NEW.leeway_source IS NOT NULL))
  OR (NEW.leeway_kind = 'period') <> (NEW.leeway_days IS NOT NULL)
  OR (NEW.leeway_kind = 'deadline') <> (NEW.leeway_until IS NOT NULL)
BEGIN
    SELECT RAISE(ABORT, 'leeway members must match the leeway kind');
END;
CREATE TRIGGER commitments_leeway_update
BEFORE UPDATE OF leeway_kind, leeway_days, leeway_until, leeway_conditions, leeway_consequences, leeway_source ON commitments
WHEN (NEW.leeway_kind IS NULL AND (NEW.leeway_days IS NOT NULL OR NEW.leeway_until IS NOT NULL OR NEW.leeway_conditions IS NOT NULL OR NEW.leeway_consequences IS NOT NULL OR NEW.leeway_source IS NOT NULL))
  OR (NEW.leeway_kind = 'period') <> (NEW.leeway_days IS NOT NULL)
  OR (NEW.leeway_kind = 'deadline') <> (NEW.leeway_until IS NOT NULL)
BEGIN
    SELECT RAISE(ABORT, 'leeway members must match the leeway kind');
END;
CREATE TRIGGER categories_two_levels_insert
BEFORE INSERT ON categories
WHEN NEW.parent_id IS NOT NULL AND (SELECT parent_id FROM categories WHERE id = NEW.parent_id) IS NOT NULL
BEGIN
    SELECT RAISE(ABORT, 'categories have two levels: a parent cannot have a parent');
END;
CREATE TRIGGER categories_two_levels_update
BEFORE UPDATE OF parent_id ON categories
WHEN NEW.parent_id IS NOT NULL AND (
    (SELECT parent_id FROM categories WHERE id = NEW.parent_id) IS NOT NULL
    OR EXISTS (SELECT 1 FROM categories WHERE parent_id = NEW.id))
BEGIN
    SELECT RAISE(ABORT, 'categories have two levels: a parent cannot have a parent');
END;
CREATE TRIGGER deferral_plan_adjustments_paid_insert
BEFORE INSERT ON deferral_plan_adjustments
WHEN NEW.paid_at IS NOT NULL OR NEW.paid_actor_kind IS NOT NULL OR NEW.paid_actor_user IS NOT NULL OR NEW.paid_via IS NOT NULL
BEGIN
    SELECT RAISE(ABORT, 'a deferral plan adjustment starts unpaid');
END;
CREATE TRIGGER deferral_plan_adjustments_only_removed_or_paid
BEFORE UPDATE ON deferral_plan_adjustments
WHEN OLD.removed_at IS NOT NULL
  OR NEW.id IS NOT OLD.id OR NEW.plan_id IS NOT OLD.plan_id OR NEW.kind IS NOT OLD.kind OR NEW.amount IS NOT OLD.amount
  OR NEW.currency IS NOT OLD.currency OR NEW.note IS NOT OLD.note OR NEW.created_at IS NOT OLD.created_at
  OR (NEW.removed_at IS NOT OLD.removed_at AND (NEW.removed_at IS NULL OR NEW.paid_at IS NOT OLD.paid_at OR NEW.paid_actor_kind IS NOT OLD.paid_actor_kind
      OR NEW.paid_actor_user IS NOT OLD.paid_actor_user OR NEW.paid_via IS NOT OLD.paid_via))
  OR (NEW.paid_at IS NULL) IS NOT (NEW.paid_actor_kind IS NULL)
  OR (NEW.paid_at IS NULL AND (NEW.paid_actor_user IS NOT NULL OR NEW.paid_via IS NOT NULL))
  OR (NEW.paid_via IS NOT NULL AND NOT ((NEW.paid_via = 'session' AND NEW.paid_actor_kind = 'user') OR (NEW.paid_via IN ('token', 'mcp') AND NEW.paid_actor_kind = 'token') OR (NEW.paid_via = 'system' AND NEW.paid_actor_kind = 'system')))
BEGIN
    SELECT RAISE(ABORT, 'a deferral plan adjustment can only be removed once or marked paid or unpaid while it is not removed');
END;
CREATE TRIGGER deferral_plan_events_append_only
BEFORE UPDATE ON deferral_plan_events
BEGIN
    SELECT RAISE(ABORT, 'deferral plan history is append-only');
END;
CREATE TRIGGER deferral_plan_events_kept
BEFORE DELETE ON deferral_plan_events
BEGIN
    SELECT RAISE(ABORT, 'deferral plan history is never deleted');
END;
CREATE TRIGGER decision_consents_no_delete
BEFORE DELETE ON decision_consents
BEGIN
    SELECT RAISE(ABORT, 'decision consents are revoked, never deleted');
END;
CREATE TRIGGER decision_suggestions_insert_pending
BEFORE INSERT ON decision_suggestions
WHEN NEW.state <> 'pending'
BEGIN
    SELECT RAISE(ABORT, 'a decision suggestion starts pending');
END;
CREATE TRIGGER decision_suggestions_only_state
BEFORE UPDATE ON decision_suggestions
WHEN OLD.state <> 'pending'
  OR NEW.id IS NOT OLD.id OR NEW.task IS NOT OLD.task OR NEW.provider IS NOT OLD.provider OR NEW.model IS NOT OLD.model
  OR NEW.response_id IS NOT OLD.response_id OR NEW.object_type IS NOT OLD.object_type OR NEW.object_id IS NOT OLD.object_id
  OR NEW.decision IS NOT OLD.decision OR NEW.auto_apply IS NOT OLD.auto_apply OR NEW.created_at IS NOT OLD.created_at
BEGIN
    SELECT RAISE(ABORT, 'only a pending decision suggestion can change, and only its state');
END;
CREATE TRIGGER decision_suggestion_reversals_immutable_update
BEFORE UPDATE ON decision_suggestion_reversals
BEGIN
    SELECT RAISE(ABORT, 'a decision suggestion reversal is never edited');
END;
CREATE TRIGGER decision_suggestion_reversals_immutable_delete
BEFORE DELETE ON decision_suggestion_reversals
BEGIN
    SELECT RAISE(ABORT, 'a decision suggestion reversal is never deleted');
END;
CREATE TRIGGER alerts_only_close
BEFORE UPDATE ON alerts
WHEN (OLD.state <> 'open' AND (NEW.state IS NOT OLD.state OR NEW.closed_at IS NOT OLD.closed_at))
  OR NEW.id IS NOT OLD.id OR NEW.kind IS NOT OLD.kind OR NEW.object_type IS NOT OLD.object_type OR NEW.object_id IS NOT OLD.object_id
  OR NEW.dedupe_key IS NOT OLD.dedupe_key OR NEW.facts IS NOT OLD.facts OR NEW.message IS NOT OLD.message OR NEW.created_at IS NOT OLD.created_at
  OR (OLD.model_text IS NOT NULL AND (NEW.model_text IS NOT OLD.model_text OR NEW.model_provider IS NOT OLD.model_provider OR NEW.model_name IS NOT OLD.model_name))
BEGIN
    SELECT RAISE(ABORT, 'an alert only changes by being closed (and its model wording added once)');
END;
CREATE TRIGGER alerts_no_delete
BEFORE DELETE ON alerts
BEGIN
    SELECT RAISE(ABORT, 'alerts are closed, never deleted');
END;
CREATE TRIGGER decision_consents_only_revoked
BEFORE UPDATE ON decision_consents
WHEN OLD.revoked_at IS NOT NULL
  OR NEW.id IS NOT OLD.id OR NEW.provider IS NOT OLD.provider OR NEW.purpose IS NOT OLD.purpose OR NEW.terms IS NOT OLD.terms OR NEW.fields IS NOT OLD.fields
  OR NEW.attestations IS NOT OLD.attestations
  OR NEW.granted_by_kind IS NOT OLD.granted_by_kind OR NEW.granted_by_user IS NOT OLD.granted_by_user OR NEW.granted_at IS NOT OLD.granted_at
  OR NEW.revoked_at IS NULL OR NEW.revoked_by_kind IS NULL
BEGIN
    SELECT RAISE(ABORT, 'a decision consent can only be revoked, once');
END;
CREATE TRIGGER commitment_occurrences_drop_open_suggestions
BEFORE DELETE ON commitment_occurrences
BEGIN
    DELETE FROM payment_matches WHERE occurrence_id = OLD.id AND state IN ('suggested', 'rejected');
END;
CREATE TRIGGER payment_match_events_currency
BEFORE INSERT ON payment_match_events
WHEN NEW.currency IS NOT (SELECT currency FROM payment_matches WHERE id = NEW.match_id)
BEGIN
    SELECT RAISE(ABORT, 'a payment match history entry must be in the currency of its match');
END;
CREATE TRIGGER payment_match_events_history_kept
BEFORE DELETE ON payment_match_events
WHEN (SELECT state FROM payment_matches WHERE id = OLD.match_id) IN ('confirmed', 'reversed')
BEGIN
    SELECT RAISE(ABORT, 'the history of a confirmed or reversed payment match is never deleted');
END;
CREATE TRIGGER manual_payment_replacements_target
BEFORE INSERT ON manual_payment_replacements
WHEN (SELECT occurrence_id FROM manual_payments WHERE id = NEW.manual_payment_id) IS NOT (SELECT occurrence_id FROM payment_matches WHERE id = NEW.match_id)
  OR (SELECT currency FROM manual_payments WHERE id = NEW.manual_payment_id) IS NOT (SELECT currency FROM payment_matches WHERE id = NEW.match_id)
  OR (SELECT deleted_at FROM manual_payments WHERE id = NEW.manual_payment_id) IS NOT NULL
BEGIN
    SELECT RAISE(ABORT, 'a manual payment is replaced only by a match of its occurrence, in its currency, while it is not deleted');
END;
CREATE TRIGGER manual_payment_replacements_open_match
BEFORE INSERT ON manual_payment_replacements
WHEN (SELECT state FROM payment_matches WHERE id = NEW.match_id) NOT IN ('suggested', 'confirmed')
BEGIN
    SELECT RAISE(ABORT, 'a manual payment is replaced only by an open payment match');
END;
CREATE TRIGGER payment_matches_identity_immutable
BEFORE UPDATE OF id, occurrence_id, currency, origin, created_by_kind, created_by_user, created_at ON payment_matches
BEGIN
    SELECT RAISE(ABORT, 'a payment match cannot change what it links, its currency or its origin');
END;
CREATE TRIGGER payment_matches_transaction_detach_only
BEFORE UPDATE OF transaction_id ON payment_matches
WHEN NOT (OLD.transaction_id IS NOT NULL AND NEW.transaction_id IS NULL AND OLD.evidence_purged_at IS NULL AND NEW.evidence_purged_at IS NOT NULL
    AND OLD.state <> 'suggested')
BEGIN
    SELECT RAISE(ABORT, 'a payment match cannot change what it links, its currency or its origin');
END;
CREATE TRIGGER payment_matches_purge_detaches_only
BEFORE UPDATE OF evidence_purged_at, evidence_amount, evidence_currency, evidence_booking_date, evidence_provider, evidence_counted ON payment_matches
WHEN NOT (OLD.transaction_id IS NOT NULL AND NEW.transaction_id IS NULL AND OLD.evidence_purged_at IS NULL AND NEW.evidence_purged_at IS NOT NULL
    AND NEW.state IS OLD.state AND NEW.amount IS OLD.amount AND NEW.decided_by_kind IS OLD.decided_by_kind
    AND NEW.decided_by_user IS OLD.decided_by_user AND NEW.decided_by_via IS OLD.decided_by_via AND NEW.decided_at IS OLD.decided_at
    AND NEW.reason IS OLD.reason AND NEW.tolerance_amount IS OLD.tolerance_amount AND NEW.tolerance_currency IS OLD.tolerance_currency)
BEGIN
    SELECT RAISE(ABORT, 'a bank evidence snapshot is recorded only when the purge detaches a payment match');
END;
CREATE TRIGGER payment_matches_evidence_purged_final
BEFORE UPDATE ON payment_matches
WHEN OLD.evidence_purged_at IS NOT NULL
BEGIN
    SELECT RAISE(ABORT, 'a payment match whose bank evidence was purged never changes');
END;
CREATE TRIGGER payment_matches_insert_transaction
BEFORE INSERT ON payment_matches
WHEN NEW.transaction_id IS NULL OR NEW.evidence_purged_at IS NOT NULL
BEGIN
    SELECT RAISE(ABORT, 'a new payment match refers to a bank transaction');
END;
CREATE TRIGGER payment_matches_currency_insert
BEFORE INSERT ON payment_matches
WHEN NEW.currency IS NOT (SELECT source_currency FROM bank_transactions WHERE id = NEW.transaction_id)
  OR NEW.currency IS NOT (SELECT currency FROM commitment_occurrences WHERE id = NEW.occurrence_id)
BEGIN
    SELECT RAISE(ABORT, 'a payment match must be in the currency of its transaction and its occurrence');
END;
CREATE TRIGGER payment_matches_debit_only
BEFORE INSERT ON payment_matches
WHEN (SELECT source_amount FROM bank_transactions WHERE id = NEW.transaction_id) NOT GLOB '-*'
BEGIN
    SELECT RAISE(ABORT, 'only an outgoing bank transaction can pay an occurrence');
END;
CREATE TRIGGER payment_matches_insert_state
BEFORE INSERT ON payment_matches
WHEN NEW.state NOT IN ('suggested', 'confirmed')
  OR (NEW.origin = 'model_suggestion' AND NEW.state <> 'suggested')
  OR (NEW.origin = 'user' AND NEW.state <> 'confirmed')
BEGIN
    SELECT RAISE(ABORT, 'a payment match starts as a suggestion or a confirmation its origin allows');
END;
CREATE TRIGGER payment_matches_confirm_booked_insert
BEFORE INSERT ON payment_matches
WHEN NEW.state = 'confirmed' AND NOT EXISTS (SELECT 1 FROM bank_transactions t WHERE t.id = NEW.transaction_id
    AND t.booking_status = 'booked' AND t.no_longer_reported_at IS NULL AND t.superseded_by IS NULL)
BEGIN
    SELECT RAISE(ABORT, 'only a booked, reported bank transaction can confirm a payment');
END;
CREATE TRIGGER payment_matches_confirm_booked_update
BEFORE UPDATE OF state ON payment_matches
WHEN NEW.state = 'confirmed' AND OLD.state <> 'confirmed' AND NOT EXISTS (SELECT 1 FROM bank_transactions t WHERE t.id = NEW.transaction_id
    AND t.booking_status = 'booked' AND t.no_longer_reported_at IS NULL AND t.superseded_by IS NULL)
BEGIN
    SELECT RAISE(ABORT, 'only a booked, reported bank transaction can confirm a payment');
END;
CREATE TRIGGER payment_matches_currency_confirm
BEFORE UPDATE OF state ON payment_matches
WHEN NEW.state = 'confirmed' AND NEW.currency IS NOT (SELECT currency FROM commitment_occurrences WHERE id = NEW.occurrence_id)
BEGIN
    SELECT RAISE(ABORT, 'a payment match must be in the currency of its transaction and its occurrence');
END;
CREATE TRIGGER payment_matches_history_kept
BEFORE DELETE ON payment_matches
WHEN OLD.state IN ('confirmed', 'reversed')
BEGIN
    SELECT RAISE(ABORT, 'a confirmed or reversed payment match is never deleted');
END;
CREATE TRIGGER payment_matches_not_on_cancelled
BEFORE INSERT ON payment_matches
WHEN (SELECT cancelled_at FROM commitment_occurrences WHERE id = NEW.occurrence_id) IS NOT NULL
BEGIN
    SELECT RAISE(ABORT, 'a cancelled occurrence takes no new payment match');
END;
CREATE TRIGGER payment_matches_tolerance_insert
BEFORE INSERT ON payment_matches
WHEN (NEW.tolerance_amount IS NULL) <> (NEW.tolerance_currency IS NULL) OR NEW.tolerance_currency <> NEW.currency
BEGIN
    SELECT RAISE(ABORT, 'a recorded tolerance has an amount and the match''s currency');
END;
CREATE TRIGGER payment_matches_tolerance_update
BEFORE UPDATE OF currency, tolerance_amount, tolerance_currency ON payment_matches
WHEN (NEW.tolerance_amount IS NULL) <> (NEW.tolerance_currency IS NULL) OR NEW.tolerance_currency <> NEW.currency
BEGIN
    SELECT RAISE(ABORT, 'a recorded tolerance has an amount and the match''s currency');
END;
CREATE TRIGGER payment_matches_created_via_immutable
BEFORE UPDATE OF created_by_via ON payment_matches
WHEN NEW.created_by_via IS NOT OLD.created_by_via
BEGIN
    SELECT RAISE(ABORT, 'a payment match cannot change how it was created');
END;
CREATE TRIGGER payment_matches_transitions
BEFORE UPDATE ON payment_matches
WHEN (OLD.state IN ('rejected', 'reversed') AND NOT (OLD.transaction_id IS NOT NULL AND NEW.transaction_id IS NULL AND OLD.evidence_purged_at IS NULL AND NEW.evidence_purged_at IS NOT NULL AND NEW.state = OLD.state))
  OR NOT (NEW.state = OLD.state
       OR (OLD.state = 'suggested' AND NEW.state IN ('confirmed', 'rejected'))
       OR (OLD.state = 'confirmed' AND NEW.state IN ('rejected', 'reversed', 'suggested')))
BEGIN
    SELECT RAISE(ABORT, 'payment match state change not allowed');
END;
CREATE TRIGGER payment_matches_suggested_undecided
BEFORE UPDATE OF state ON payment_matches
WHEN NEW.state = 'suggested' AND OLD.state <> 'suggested'
  AND (NEW.decided_at IS NOT NULL OR NEW.decided_by_via IS NOT NULL OR NEW.tolerance_amount IS NOT NULL)
BEGIN
    SELECT RAISE(ABORT, 'an unconfirmed payment match carries no decision and no tolerance');
END;
CREATE INDEX outbox_due ON outbox (next_attempt_at, seq) WHERE state = 'pending';
CREATE INDEX outbox_published_at ON outbox (published_at) WHERE state = 'published';
CREATE INDEX outbox_failed_at ON outbox (failed_at) WHERE state = 'failed';
CREATE INDEX bank_accounts_connection ON bank_accounts (connection_id);
CREATE INDEX bank_balance_snapshots_account ON bank_balance_snapshots (account_id, obtained_at);
CREATE INDEX bank_transactions_account_date ON bank_transactions (account_id, coalesce(booking_date, value_date, transaction_date));
CREATE INDEX bank_transactions_entry_reference ON bank_transactions (account_id, entry_reference) WHERE entry_reference IS NOT NULL;
CREATE INDEX bank_refresh_runs_connection ON bank_refresh_runs (connection_id, started_at);
CREATE UNIQUE INDEX bank_refresh_runs_one_running ON bank_refresh_runs (connection_id) WHERE outcome = 'running';
CREATE INDEX audit_log_action ON audit_log (action, seq);
CREATE INDEX audit_log_actor_user ON audit_log (actor_user_id, seq) WHERE actor_user_id <> '';
CREATE INDEX audit_log_actor_token ON audit_log (actor_token_id, seq) WHERE actor_token_id <> '';
CREATE INDEX audit_log_target ON audit_log (target_type, target_id, seq);
CREATE INDEX audit_log_occurred_at ON audit_log (occurred_at);
CREATE INDEX commitments_kind ON commitments (kind, id);
CREATE INDEX sessions_user ON sessions (user_id, created_at);
CREATE INDEX sessions_expires_at ON sessions (expires_at);
CREATE INDEX sessions_last_seen_at ON sessions (last_seen_at);
CREATE INDEX commitment_occurrences_month ON commitment_occurrences (month, due_date, id);
CREATE INDEX api_tokens_owner ON api_tokens (owner_id, id);
CREATE INDEX manual_payments_occurrence ON manual_payments (occurrence_id, id);
CREATE UNIQUE INDEX occurrence_status_overrides_active ON occurrence_status_overrides (occurrence_id) WHERE state = 'active';
CREATE INDEX occurrence_status_overrides_occurrence ON occurrence_status_overrides (occurrence_id, set_at);
CREATE INDEX device_cookies_user ON device_cookies (user_id, created_at);
CREATE INDEX api_tokens_parent ON api_tokens (parent_token_id) WHERE parent_token_id IS NOT NULL;
CREATE INDEX payment_match_events_match ON payment_match_events (match_id, at, id);
CREATE UNIQUE INDEX manual_payment_replacements_active ON manual_payment_replacements (manual_payment_id) WHERE restored_at IS NULL;
CREATE INDEX manual_payment_replacements_match ON manual_payment_replacements (match_id, restored_at);
CREATE INDEX deferral_plans_occurrence ON deferral_plans (occurrence_id, id);
CREATE INDEX deferral_plans_planned ON deferral_plans (planned_date, id) WHERE undone_at IS NULL;
CREATE UNIQUE INDEX deferral_plans_one_active ON deferral_plans (occurrence_id) WHERE undone_at IS NULL;
CREATE INDEX deferral_plan_adjustments_plan ON deferral_plan_adjustments (plan_id, created_at, id);
CREATE UNIQUE INDEX categories_sibling_name ON categories (coalesce(parent_id, ''), name_key);
CREATE INDEX categories_parent ON categories (parent_id, id);
CREATE UNIQUE INDEX labels_name ON labels (name_key);
CREATE UNIQUE INDEX buckets_name ON buckets (name_key);
CREATE UNIQUE INDEX deferral_plan_events_order ON deferral_plan_events (plan_id, plan_version);
CREATE INDEX merchants_merged_into ON merchants (merged_into_id);
CREATE INDEX merchant_aliases_merchant ON merchant_aliases (merchant_id, alias_key);
CREATE INDEX merchant_reviews_merchant ON merchant_reviews (merchant_id);
CREATE INDEX merchant_enrichments_merchant ON merchant_enrichments (merchant_id);
CREATE INDEX category_assignments_category ON category_assignments (category_id);
CREATE INDEX category_assignments_merchant ON category_assignments (merchant_id);
CREATE INDEX label_assignments_label ON label_assignments (label_id);
CREATE INDEX label_assignments_merchant ON label_assignments (merchant_id);
CREATE UNIQUE INDEX decision_consents_active ON decision_consents (provider, purpose) WHERE revoked_at IS NULL;
CREATE UNIQUE INDEX decision_suggestions_one_pending ON decision_suggestions (task, object_type, object_id) WHERE state = 'pending';
CREATE INDEX decision_suggestions_object ON decision_suggestions (object_type, object_id, created_at);
CREATE UNIQUE INDEX alerts_one_open_per_key ON alerts (dedupe_key) WHERE state = 'open';
CREATE INDEX alerts_state ON alerts (state, created_at);
CREATE INDEX matching_rules_evaluated ON matching_rules (priority, id) WHERE enabled = 1 AND archived_at IS NULL;
CREATE INDEX payment_match_rules_rule ON payment_match_rules (rule_id) WHERE rule_id IS NOT NULL;
CREATE INDEX payment_matches_transaction ON payment_matches (transaction_id, id);
CREATE INDEX payment_matches_occurrence ON payment_matches (occurrence_id, id);
CREATE UNIQUE INDEX payment_matches_open_pair ON payment_matches (transaction_id, occurrence_id) WHERE state IN ('suggested', 'confirmed');
PRAGMA writable_schema=OFF;
PRAGMA foreign_keys=OFF;
-- Un-reject a payment match (decision D-REJECT-UNDO, ADR-0045 amendment,
-- ADR-0035 point 5 as amended).
--
-- 1. A rejected match may go back to suggested ("unrejected"), only for the
--    person who rejected it and only inside the undo window the store checks,
--    as for an unconfirm (ADR-0045). The transition trigger is recreated to
--    allow rejected -> suggested, and only while the match's newest history
--    entry (rowid order) is the rejection: an unmatched confirmation is also
--    stored as rejected, but its newest entry is 'unmatched', so it stays
--    final here as in the store. The store updates the row before it writes
--    the 'unrejected' entry, so the rejection is still the newest entry when
--    the trigger runs. Reversed stays final. The purge's detach of a closed
--    match (ADR-0082) is still allowed.
-- 2. payment_match_events is rebuilt to widen its action CHECK with
--    'unrejected'. Rows are copied with their rowids, so the history order
--    (rowid order, ADR-0045 point 5) is unchanged; the index and triggers are
--    recreated as they were.
CREATE TABLE payment_match_events_v43 (
    id          TEXT PRIMARY KEY CHECK (length(id) = 26 AND id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    match_id    TEXT NOT NULL REFERENCES payment_matches (id) ON DELETE CASCADE,
    action      TEXT NOT NULL CHECK (action IN ('suggested', 'confirmed', 'rejected', 'unmatched', 'corrected', 'reversed', 'unconfirmed', 'unrejected')),
    state       TEXT NOT NULL CHECK (state IN ('suggested', 'confirmed', 'rejected', 'reversed')),
    amount      TEXT NOT NULL CHECK (length(amount) BETWEEN 1 AND 62 AND length(replace(replace(amount, '-', ''), '.', '')) BETWEEN 1 AND 60 AND amount NOT GLOB '*[^0-9.-]*' AND amount NOT GLOB '0[0-9]*' AND amount NOT GLOB '-0[0-9]*' AND replace(replace(amount, '0', ''), '.', '') <> '-' AND amount NOT GLOB '?*-*' AND amount NOT GLOB '*.*.*' AND amount NOT GLOB '*.' AND amount NOT GLOB '.*' AND amount NOT GLOB '-.*' AND amount GLOB '*[0-9]*' AND amount NOT GLOB '-*' AND replace(replace(amount, '0', ''), '.', '') <> ''),
    currency    TEXT NOT NULL CHECK (length(currency) = 3 AND currency GLOB '[A-Z][A-Z][A-Z]'),
    actor_kind  TEXT NOT NULL CHECK (actor_kind IN ('user', 'token', 'system')),
    actor_user  TEXT CHECK (actor_user IS NULL OR (length(actor_user) = 26 AND actor_user GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]')),
    reason      TEXT CHECK (reason IS NULL OR length(reason) BETWEEN 1 AND 500),
    at          TEXT NOT NULL CHECK (length(at) = 30 AND at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    actor_via   TEXT CHECK (actor_via IS NULL OR actor_via IN ('session', 'token', 'mcp', 'system')),
    occurrence_version INTEGER CHECK (occurrence_version IS NULL OR occurrence_version >= 1),
    CHECK (actor_via IS NULL OR (actor_via = 'session' AND actor_kind = 'user') OR (actor_via IN ('token', 'mcp') AND actor_kind = 'token') OR (actor_via = 'system' AND actor_kind = 'system'))
) STRICT;

INSERT INTO payment_match_events_v43 (rowid, id, match_id, action, state, amount, currency, actor_kind, actor_user, reason, at, actor_via, occurrence_version)
    SELECT rowid, id, match_id, action, state, amount, currency, actor_kind, actor_user, reason, at, actor_via, occurrence_version FROM payment_match_events ORDER BY rowid;

DROP TABLE payment_match_events;
ALTER TABLE payment_match_events_v43 RENAME TO payment_match_events;

CREATE INDEX payment_match_events_match ON payment_match_events (match_id, at, id);

-- A history entry is in its match's currency.
CREATE TRIGGER payment_match_events_currency
BEFORE INSERT ON payment_match_events
WHEN NEW.currency IS NOT (SELECT currency FROM payment_matches WHERE id = NEW.match_id)
BEGIN
    SELECT RAISE(ABORT, 'a payment match history entry must be in the currency of its match');
END;

-- The history of a confirmed or reversed match is payment history too: it is
-- never deleted on its own.
CREATE TRIGGER payment_match_events_history_kept
BEFORE DELETE ON payment_match_events
WHEN (SELECT state FROM payment_matches WHERE id = OLD.match_id) IN ('confirmed', 'reversed')
BEGIN
    SELECT RAISE(ABORT, 'the history of a confirmed or reversed payment match is never deleted');
END;

CREATE TRIGGER payment_match_events_append_only
BEFORE UPDATE ON payment_match_events
BEGIN
    SELECT RAISE(ABORT, 'payment match history is append-only');
END;

-- The transition trigger reads the rebuilt history table, so it is recreated
-- after the rebuild.
DROP TRIGGER payment_matches_transitions;
CREATE TRIGGER payment_matches_transitions
BEFORE UPDATE ON payment_matches
WHEN (OLD.state = 'reversed' AND NOT (OLD.transaction_id IS NOT NULL AND NEW.transaction_id IS NULL AND OLD.evidence_purged_at IS NULL AND NEW.evidence_purged_at IS NOT NULL AND NEW.state = OLD.state))
  OR (OLD.state = 'rejected'
      AND NOT (OLD.transaction_id IS NOT NULL AND NEW.transaction_id IS NULL AND OLD.evidence_purged_at IS NULL AND NEW.evidence_purged_at IS NOT NULL AND NEW.state = OLD.state)
      AND NOT (NEW.state = 'suggested' AND OLD.transaction_id IS NOT NULL AND NEW.transaction_id IS OLD.transaction_id AND NEW.evidence_purged_at IS NULL
               AND (SELECT action FROM payment_match_events WHERE match_id = OLD.id ORDER BY rowid DESC LIMIT 1) IS 'rejected'))
  OR NOT (NEW.state = OLD.state
       OR (OLD.state = 'suggested' AND NEW.state IN ('confirmed', 'rejected'))
       OR (OLD.state = 'confirmed' AND NEW.state IN ('rejected', 'reversed', 'suggested'))
       OR (OLD.state = 'rejected' AND NEW.state = 'suggested'))
BEGIN
    SELECT RAISE(ABORT, 'payment match state change not allowed');
END;

INSERT INTO schema_migrations VALUES(43,'match_unreject','9cd1ca6697b6f533f2e8f84674e3a4f08f8fb0dbdfba6e80d884527993f925d9','2026-12-02T03:00:00.000000000Z');

-- Each matching rule's outcome in the latest matching run that evaluated it
-- (ADR-0106). One row per rule, replaced by every run that has the rule
-- among its active rules; removed with the rule. It is run state, not
-- configuration: writing it never changes the rule's version, and it is not
-- audited (the run itself is, when a person requests it).
--
-- outcome: complete (evaluated on every eligible pair), incomplete (some pairs
-- were not judged; reasons say why: evaluation_budget, time_limit, cancelled,
-- evaluation_errors) or failed (not evaluated, or the run ended with an
-- error: not_compiled, run_failed). A failed row has no counts. The counts
-- are of candidate pairs only; no amount, bank text or expression is kept.
-- rule_version is the rule's version the run evaluated.
CREATE TABLE matching_rule_runs (
    rule_id      TEXT PRIMARY KEY REFERENCES matching_rules (id) ON DELETE CASCADE,
    rule_version INTEGER NOT NULL CHECK (rule_version >= 1),
    ran_at       TEXT NOT NULL CHECK (length(ran_at) = 30 AND ran_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    outcome      TEXT NOT NULL CHECK (outcome IN ('complete', 'incomplete', 'failed')),
    evaluated    INTEGER CHECK (evaluated >= 0),
    matched      INTEGER CHECK (matched >= 0 AND matched <= evaluated),
    errors       INTEGER CHECK (errors >= 0 AND errors <= evaluated),
    reasons      TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(reasons) AND json_type(reasons) = 'array' AND length(reasons) <= 400),
    CHECK ((outcome = 'failed') = (evaluated IS NULL)),
    CHECK ((evaluated IS NULL) = (matched IS NULL) AND (evaluated IS NULL) = (errors IS NULL)),
    CHECK ((outcome = 'complete') = (json_array_length(reasons) = 0))
) STRICT;

INSERT INTO matching_rule_runs (rule_id, rule_version, ran_at, outcome, evaluated, matched, errors) VALUES ('01JZ0000000000000000000180', 1, '2026-12-03T03:00:00.000000000Z', 'complete', 1, 1, 0);
INSERT INTO schema_migrations VALUES(44,'matching_rule_runs','1927df571e7b6c1ac17a92978171fd3713c0a8760875ce14cd4ad8e6350ad645','2026-12-03T02:00:00.000000000Z');
-- The newest balance snapshot of each type of an account, without reading the
-- account's history: the connection views (and so the month summary) read it on
-- every request, and snapshots are append-only, so the history only grows.
CREATE INDEX bank_balance_snapshots_latest ON bank_balance_snapshots (account_id, balance_type, obtained_at);

INSERT INTO schema_migrations VALUES(45,'balance_latest_index','3a45b5dc2d3333a1c7e6ce02d44cf28b7478dfbd4816a6312d75b632e991e78d','2026-12-04T02:00:00.000000000Z');
INSERT INTO transaction_transfer_marks VALUES('01JZ0000000000000000000013','own_transfer','user','01JZ0000000000000000000030','session','2026-12-04T03:00:00.000000000Z',2);
-- The last version of a record that was removed and can be made again under the
-- same key (ADR-0011): a transfer mark, an account's purpose choice, a
-- purpose's counting setting and a merchant review. Without it the version of a
-- record made again restarted at 1, so a write holding the version of the
-- removed one (an Undo in an old notification) changed the new one.
--
-- Triggers keep it, so every way of removing a row writes it in the same
-- transaction, and a record made again continues from it. A record removed
-- before this migration has no row and starts at 1 once more. The row of a
-- transaction or an account goes with it, so none is left behind.
--
-- A later migration that rebuilds one of these tables must create its triggers
-- again, and must not copy rows through them.
CREATE TABLE removed_versions (
    kind         TEXT NOT NULL CHECK (kind IN ('transfer_mark', 'account_purpose', 'purpose_counting', 'merchant_review')),
    key          TEXT NOT NULL CHECK (key <> ''),
    last_version INTEGER NOT NULL CHECK (last_version >= 1),
    PRIMARY KEY (kind, key)
) STRICT;

CREATE TRIGGER transaction_transfer_marks_keep_version AFTER DELETE ON transaction_transfer_marks
BEGIN
    INSERT INTO removed_versions (kind, key, last_version) VALUES ('transfer_mark', OLD.transaction_id, OLD.version)
        ON CONFLICT (kind, key) DO UPDATE SET last_version = excluded.last_version;
END;

CREATE TRIGGER transaction_transfer_marks_continue_version AFTER INSERT ON transaction_transfer_marks
WHEN EXISTS (SELECT 1 FROM removed_versions WHERE kind = 'transfer_mark' AND key = NEW.transaction_id)
BEGIN
    UPDATE transaction_transfer_marks SET version = 1 + (SELECT last_version FROM removed_versions WHERE kind = 'transfer_mark' AND key = NEW.transaction_id)
        WHERE transaction_id = NEW.transaction_id;
END;

CREATE TRIGGER bank_account_purposes_keep_version AFTER DELETE ON bank_account_purposes
BEGIN
    INSERT INTO removed_versions (kind, key, last_version) VALUES ('account_purpose', OLD.account_id, OLD.version)
        ON CONFLICT (kind, key) DO UPDATE SET last_version = excluded.last_version;
END;

CREATE TRIGGER bank_account_purposes_continue_version AFTER INSERT ON bank_account_purposes
WHEN EXISTS (SELECT 1 FROM removed_versions WHERE kind = 'account_purpose' AND key = NEW.account_id)
BEGIN
    UPDATE bank_account_purposes SET version = 1 + (SELECT last_version FROM removed_versions WHERE kind = 'account_purpose' AND key = NEW.account_id)
        WHERE account_id = NEW.account_id;
END;

CREATE TRIGGER account_purpose_settings_keep_version AFTER DELETE ON account_purpose_settings
BEGIN
    INSERT INTO removed_versions (kind, key, last_version) VALUES ('purpose_counting', OLD.purpose, OLD.version)
        ON CONFLICT (kind, key) DO UPDATE SET last_version = excluded.last_version;
END;

CREATE TRIGGER account_purpose_settings_continue_version AFTER INSERT ON account_purpose_settings
WHEN EXISTS (SELECT 1 FROM removed_versions WHERE kind = 'purpose_counting' AND key = NEW.purpose)
BEGIN
    UPDATE account_purpose_settings SET version = 1 + (SELECT last_version FROM removed_versions WHERE kind = 'purpose_counting' AND key = NEW.purpose)
        WHERE purpose = NEW.purpose;
END;

CREATE TRIGGER merchant_reviews_keep_version AFTER DELETE ON merchant_reviews
BEGIN
    INSERT INTO removed_versions (kind, key, last_version) VALUES ('merchant_review', OLD.transaction_id, OLD.version)
        ON CONFLICT (kind, key) DO UPDATE SET last_version = excluded.last_version;
END;

CREATE TRIGGER merchant_reviews_continue_version AFTER INSERT ON merchant_reviews
WHEN EXISTS (SELECT 1 FROM removed_versions WHERE kind = 'merchant_review' AND key = NEW.transaction_id)
BEGIN
    UPDATE merchant_reviews SET version = 1 + (SELECT last_version FROM removed_versions WHERE kind = 'merchant_review' AND key = NEW.transaction_id)
        WHERE transaction_id = NEW.transaction_id;
END;

CREATE TRIGGER bank_transactions_forget_versions AFTER DELETE ON bank_transactions
BEGIN
    DELETE FROM removed_versions WHERE kind IN ('transfer_mark', 'merchant_review') AND key = OLD.id;
END;

CREATE TRIGGER bank_accounts_forget_versions AFTER DELETE ON bank_accounts
BEGIN
    DELETE FROM removed_versions WHERE kind = 'account_purpose' AND key = OLD.id;
END;

INSERT INTO schema_migrations VALUES(46,'removed_versions','88a7b0248176eeeb067cf47299e551eeaa7891ad932de29c98ee33b97cd9f25d','2026-12-05T02:00:00.000000000Z');
INSERT INTO removed_versions VALUES('purpose_counting','savings',7);
-- Indexes for the foreign key columns SQLite searches once for every bank
-- transaction a purge deletes (ADR-0082). Without them each deleted row read a
-- whole table, so the time of a deletion grew with the square of its size.
--
-- Partial: only the rows that refer to a transaction are in them, so a
-- transaction imported without them costs nothing.
CREATE INDEX bank_transactions_superseded_by ON bank_transactions (superseded_by) WHERE superseded_by IS NOT NULL;
CREATE INDEX category_assignments_transaction ON category_assignments (transaction_id) WHERE transaction_id IS NOT NULL;
CREATE INDEX label_assignments_transaction ON label_assignments (transaction_id) WHERE transaction_id IS NOT NULL;
INSERT INTO schema_migrations VALUES(47,'purge_reference_indexes','045c4c8bb65a2d280a08dca0ea2203112b9566d936fc674b742b16103e7e4d7a','2026-12-28T20:00:00.000000000Z');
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
INSERT INTO schema_migrations VALUES(48,'readable_transactions','397e626a57ce2269745ccff7ac777acdcf090a5227db922fa511aca284c3d538','2026-12-28T20:00:00.000000000Z');
UPDATE categories SET icon = 'mdi:basket' WHERE id = '01JZ0000000000000000000300';
INSERT INTO transaction_details VALUES('01JZ0000000000000000000015','title','Fresh Market','user','01JZ0000000000000000000030','session','2026-12-28T20:00:00.000000000Z','user','');
INSERT INTO transaction_details VALUES('01JZ0000000000000000000015','kind','purchase','system',NULL,'system','2026-12-28T20:00:00.000000000Z','model','assistant:fixture');
INSERT INTO transaction_fee_links VALUES('01JZ0000000000000000000017','01JZ0000000000000000000016','system',NULL,'system','2026-12-28T20:00:00.000000000Z','model','assistant:fixture');
INSERT INTO transaction_fee_links VALUES('01JZ0000000000000000000018',NULL,'user','01JZ0000000000000000000030','session','2026-12-28T20:00:00.000000000Z','user','');
UPDATE merchants SET domain = 'shop.example', domain_origin = 'user' WHERE id = '0000000000M000000000000003';
INSERT INTO merchant_logos (merchant_id, status, domain, source, checked_at) VALUES('0000000000M000000000000003','none','shop.example','logo.dev','2026-12-28T20:00:00.000000000Z');
-- Sorting (task B, ADR-0122 and ADR-0123): the person's rules, the runs that
-- change many transactions, what each run changed (so it can be undone), and
-- the assistant's consent, sessions and answers.

-- One learned rule. It matches a merchant or a text, optionally one direction
-- and an amount range in one currency: amount_from is included, amount_below
-- is not, so two rules can meet at a limit without a gap or an overlap.
CREATE TABLE sorting_rules (
    id TEXT PRIMARY KEY CHECK (length(id) = 26 AND id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    match_kind TEXT NOT NULL CHECK (match_kind IN ('merchant', 'text')),
    merchant_id TEXT REFERENCES merchants (id) ON DELETE RESTRICT,
    text_key TEXT CHECK (text_key IS NULL OR length(text_key) BETWEEN 3 AND 200),
    direction TEXT CHECK (direction IS NULL OR direction IN ('in', 'out')),
    currency TEXT CHECK (currency IS NULL OR (length(currency) = 3 AND currency GLOB '[A-Z][A-Z][A-Z]')),
    amount_from TEXT CHECK (amount_from IS NULL OR (length(amount_from) BETWEEN 1 AND 62 AND length(replace(replace(amount_from, '-', ''), '.', '')) BETWEEN 1 AND 60 AND amount_from NOT GLOB '*[^0-9.-]*' AND amount_from NOT GLOB '0[0-9]*' AND amount_from NOT GLOB '-0[0-9]*' AND replace(replace(amount_from, '0', ''), '.', '') <> '-' AND amount_from NOT GLOB '?*-*' AND amount_from NOT GLOB '*.*.*' AND amount_from NOT GLOB '*.' AND amount_from NOT GLOB '.*' AND amount_from NOT GLOB '-.*' AND amount_from GLOB '*[0-9]*' AND amount_from NOT GLOB '-*')),
    amount_below TEXT CHECK (amount_below IS NULL OR (length(amount_below) BETWEEN 1 AND 62 AND length(replace(replace(amount_below, '-', ''), '.', '')) BETWEEN 1 AND 60 AND amount_below NOT GLOB '*[^0-9.-]*' AND amount_below NOT GLOB '0[0-9]*' AND amount_below NOT GLOB '-0[0-9]*' AND replace(replace(amount_below, '0', ''), '.', '') <> '-' AND amount_below NOT GLOB '?*-*' AND amount_below NOT GLOB '*.*.*' AND amount_below NOT GLOB '*.' AND amount_below NOT GLOB '.*' AND amount_below NOT GLOB '-.*' AND amount_below GLOB '*[0-9]*' AND amount_below NOT GLOB '-*' AND replace(replace(amount_below, '0', ''), '.', '') <> '')),
    set_category_id TEXT REFERENCES categories (id) ON DELETE RESTRICT,
    set_merchant_id TEXT REFERENCES merchants (id) ON DELETE RESTRICT,
    set_title TEXT CHECK (set_title IS NULL OR length(set_title) BETWEEN 1 AND 120),
    made_by TEXT NOT NULL CHECK (made_by IN ('person', 'learned')),
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    created_at TEXT NOT NULL CHECK (length(created_at) = 30 AND created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    updated_at TEXT NOT NULL CHECK (length(updated_at) = 30 AND updated_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
    CHECK ((match_kind = 'merchant') = (merchant_id IS NOT NULL) AND (match_kind = 'text') = (text_key IS NOT NULL)),
    CHECK (match_kind = 'text' OR set_merchant_id IS NULL),
    CHECK ((currency IS NULL) = (amount_from IS NULL AND amount_below IS NULL))
) STRICT;

CREATE INDEX sorting_rules_merchant ON sorting_rules (merchant_id);
CREATE INDEX sorting_rules_set_merchant ON sorting_rules (set_merchant_id);
CREATE INDEX sorting_rules_set_category ON sorting_rules (set_category_id);

CREATE TABLE sorting_rule_labels (
    rule_id TEXT NOT NULL REFERENCES sorting_rules (id) ON DELETE CASCADE,
    label_id TEXT NOT NULL REFERENCES labels (id) ON DELETE RESTRICT,
    PRIMARY KEY (rule_id, label_id)
) STRICT;

CREATE INDEX sorting_rule_labels_label ON sorting_rule_labels (label_id);

-- One pass over transactions, by the rules or by the assistant.
CREATE TABLE sorting_runs (
    id TEXT PRIMARY KEY CHECK (length(id) = 26 AND id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    kind TEXT NOT NULL CHECK (kind IN ('rules', 'assistant')),
    trigger TEXT NOT NULL CHECK (trigger IN ('refresh', 'person')),
    state TEXT NOT NULL CHECK (state IN ('running', 'finished', 'stopped', 'failed', 'interrupted')),
    reason TEXT CHECK (reason IS NULL OR length(reason) BETWEEN 1 AND 64),
    planned INTEGER NOT NULL CHECK (planned >= 0),
    done INTEGER NOT NULL DEFAULT 0 CHECK (done >= 0),
    changed INTEGER NOT NULL DEFAULT 0 CHECK (changed >= 0),
    started_by_kind TEXT NOT NULL CHECK (started_by_kind IN ('user', 'token', 'system')),
    started_by_user TEXT CHECK (started_by_user IS NULL OR length(started_by_user) = 26),
    started_by_via TEXT NOT NULL CHECK (started_by_via IN ('session', 'token', 'mcp', 'system')),
    started_at TEXT NOT NULL CHECK (length(started_at) = 30 AND started_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    ended_at TEXT CHECK (ended_at IS NULL OR (length(ended_at) = 30 AND ended_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')),
    undone_at TEXT CHECK (undone_at IS NULL OR (length(undone_at) = 30 AND undone_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')),
    CHECK ((state = 'running') = (ended_at IS NULL))
) STRICT;

CREATE INDEX sorting_runs_started ON sorting_runs (started_at);
CREATE UNIQUE INDEX sorting_runs_one_running ON sorting_runs (kind) WHERE state = 'running';

-- What a run changed, field by field. An undo writes before_value back only
-- where the field still holds after_value with this run's origin and source.
-- The values are ids or Ledger's own short texts, as JSON, never bank text.
CREATE TABLE sorting_changes (
    run_id TEXT NOT NULL REFERENCES sorting_runs (id) ON DELETE RESTRICT,
    transaction_id TEXT NOT NULL REFERENCES bank_transactions (id) ON DELETE RESTRICT,
    field TEXT NOT NULL CHECK (field IN ('title', 'branch', 'kind', 'merchant', 'category', 'labels', 'fee_of')),
    before_value TEXT CHECK (before_value IS NULL OR json_valid(before_value)),
    after_value TEXT NOT NULL CHECK (json_valid(after_value)),
    source TEXT NOT NULL CHECK (length(source) BETWEEN 1 AND 200),
    undone INTEGER NOT NULL DEFAULT 0 CHECK (undone IN (0, 1)),
    PRIMARY KEY (run_id, transaction_id, field)
) STRICT;

CREATE INDEX sorting_changes_transaction ON sorting_changes (transaction_id);

-- What a run made or added beside the values in sorting_changes, so its undo
-- can take it back too. merchant_domain names the merchant it was set on.
CREATE TABLE sorting_created (
    run_id TEXT NOT NULL REFERENCES sorting_runs (id) ON DELETE RESTRICT,
    object_type TEXT NOT NULL CHECK (object_type IN ('label', 'merchant', 'merchant_alias', 'merchant_domain')),
    object_id TEXT NOT NULL CHECK (length(object_id) = 26),
    undone INTEGER NOT NULL DEFAULT 0 CHECK (undone IN (0, 1)),
    PRIMARY KEY (run_id, object_type, object_id)
) STRICT;

-- Consent to send transaction texts to the assistant. fields is the exact list
-- shown to the person; a longer list needs a new consent.
CREATE TABLE assistant_consents (
    id TEXT PRIMARY KEY CHECK (length(id) = 26 AND id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    fields TEXT NOT NULL CHECK (json_valid(fields) AND json_type(fields) = 'array'),
    text_version INTEGER NOT NULL CHECK (text_version >= 1),
    granted_by_kind TEXT NOT NULL CHECK (granted_by_kind IN ('user', 'token', 'system')),
    granted_by_user TEXT CHECK (granted_by_user IS NULL OR length(granted_by_user) = 26),
    granted_by_via TEXT NOT NULL CHECK (granted_by_via IN ('session', 'token', 'mcp', 'system')),
    granted_at TEXT NOT NULL CHECK (length(granted_at) = 30 AND granted_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    revoked_at TEXT CHECK (revoked_at IS NULL OR (length(revoked_at) = 30 AND revoked_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')),
    revoked_by_kind TEXT CHECK (revoked_by_kind IS NULL OR revoked_by_kind IN ('user', 'token', 'system')),
    revoked_by_user TEXT CHECK (revoked_by_user IS NULL OR length(revoked_by_user) = 26),
    revoked_by_via TEXT CHECK (revoked_by_via IS NULL OR revoked_by_via IN ('session', 'token', 'mcp', 'system')),
    CHECK ((revoked_at IS NULL) = (revoked_by_kind IS NULL) AND (revoked_at IS NULL) = (revoked_by_via IS NULL)),
    CHECK (revoked_at IS NOT NULL OR revoked_by_user IS NULL)
) STRICT;

CREATE UNIQUE INDEX assistant_consents_one_active ON assistant_consents ((1)) WHERE revoked_at IS NULL;

-- A consent is only ever revoked, once: what was agreed to, by whom and when
-- stays as it was.
CREATE TRIGGER assistant_consents_only_revoke
BEFORE UPDATE ON assistant_consents
WHEN OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
  OR NEW.id IS NOT OLD.id OR NEW.fields IS NOT OLD.fields OR NEW.text_version IS NOT OLD.text_version
  OR NEW.granted_by_kind IS NOT OLD.granted_by_kind OR NEW.granted_by_user IS NOT OLD.granted_by_user
  OR NEW.granted_by_via IS NOT OLD.granted_by_via OR NEW.granted_at IS NOT OLD.granted_at
BEGIN
    SELECT RAISE(ABORT, 'an assistant consent only changes by being revoked');
END;

CREATE TRIGGER assistant_consents_no_delete
BEFORE DELETE ON assistant_consents
BEGIN
    SELECT RAISE(ABORT, 'an assistant consent is revoked, never deleted');
END;

-- One start of Claude Code. The cost is what the program reports, in millionths
-- of a US dollar; with a subscription token it is an estimate, not a bill.
CREATE TABLE assistant_sessions (
    id TEXT PRIMARY KEY CHECK (length(id) = 26 AND id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    run_id TEXT NOT NULL REFERENCES sorting_runs (id) ON DELETE RESTRICT,
    model TEXT NOT NULL CHECK (length(model) BETWEEN 1 AND 200),
    program_version TEXT NOT NULL CHECK (length(program_version) BETWEEN 1 AND 40),
    asked INTEGER NOT NULL CHECK (asked >= 1),
    answered INTEGER NOT NULL DEFAULT 0 CHECK (answered >= 0),
    turns INTEGER NOT NULL DEFAULT 0 CHECK (turns >= 0),
    input_tokens INTEGER NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
    cached_tokens INTEGER NOT NULL DEFAULT 0 CHECK (cached_tokens >= 0),
    output_tokens INTEGER NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
    cost_micro_usd INTEGER NOT NULL DEFAULT 0 CHECK (cost_micro_usd >= 0),
    error_code TEXT CHECK (error_code IS NULL OR length(error_code) BETWEEN 1 AND 64),
    started_at TEXT NOT NULL CHECK (length(started_at) = 30 AND started_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    ended_at TEXT CHECK (ended_at IS NULL OR (length(ended_at) = 30 AND ended_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'))
) STRICT;

CREATE INDEX assistant_sessions_run ON assistant_sessions (run_id);
CREATE INDEX assistant_sessions_started ON assistant_sessions (started_at);

-- Whether the assistant has read a transaction. No row: it is waiting.
CREATE TABLE assistant_answers (
    transaction_id TEXT PRIMARY KEY REFERENCES bank_transactions (id) ON DELETE RESTRICT,
    outcome TEXT NOT NULL CHECK (outcome IN ('read', 'unsure', 'failed', 'asked')),
    attempts INTEGER NOT NULL DEFAULT 1 CHECK (attempts >= 1),
    session_id TEXT REFERENCES assistant_sessions (id) ON DELETE RESTRICT,
    -- A question to the person and the choices it offers: 2 to 4 objects, each
    -- with category_id, label_id, kind or text. Go checks their shape. An
    -- answered question keeps its text; resolved_at says that it is closed.
    question TEXT CHECK (question IS NULL OR length(question) BETWEEN 1 AND 200),
    options TEXT CHECK (options IS NULL OR (json_valid(options) AND json_type(options) = 'array')),
    asked_at TEXT CHECK (asked_at IS NULL OR (length(asked_at) = 30 AND asked_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')),
    resolved_at TEXT CHECK (resolved_at IS NULL OR (length(resolved_at) = 30 AND resolved_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')),
    answered_at TEXT NOT NULL CHECK (length(answered_at) = 30 AND answered_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    CHECK ((outcome = 'asked') = (question IS NOT NULL)),
    CHECK ((question IS NULL) = (options IS NULL) AND (question IS NULL) = (asked_at IS NULL)),
    CHECK (resolved_at IS NULL OR asked_at IS NOT NULL)
) STRICT;

CREATE INDEX assistant_answers_session ON assistant_answers (session_id);
INSERT INTO schema_migrations VALUES(49,'sorting','be5fa754f7b53c6c3fbc96ca9970821104af6dcd2c529e5aeb8da8a1efb01425','2026-12-28T20:00:00.000000000Z');
INSERT INTO sorting_rules (id, match_kind, merchant_id, direction, currency, amount_from, amount_below, set_category_id, made_by, created_at, updated_at) VALUES('01JZ0000000000000000000420','merchant','0000000000M000000000000003','out','EUR','0','30','01JZ0000000000000000000300','learned','2026-12-28T20:00:00.000000000Z','2026-12-28T20:00:00.000000000Z');
INSERT INTO sorting_rules (id, match_kind, text_key, set_merchant_id, set_title, made_by, enabled, created_at, updated_at) VALUES('01JZ0000000000000000000421','text','example cafe','0000000000M000000000000002','Example Cafe','person',0,'2026-12-28T20:00:00.000000000Z','2026-12-28T20:00:00.000000000Z');
INSERT INTO sorting_rule_labels VALUES('01JZ0000000000000000000420','01JZ0000000000000000000310');
INSERT INTO sorting_runs (id, kind, trigger, state, planned, done, changed, started_by_kind, started_by_via, started_at, ended_at) VALUES('01JZ0000000000000000000430','assistant','refresh','finished',1,1,1,'system','system','2026-12-28T20:00:00.000000000Z','2026-12-28T20:00:00.000000000Z');
INSERT INTO sorting_changes VALUES('01JZ0000000000000000000430','01JZ0000000000000000000015','kind',NULL,'"purchase"','assistant:fixture',0);
INSERT INTO sorting_created VALUES('01JZ0000000000000000000430','merchant_domain','0000000000M000000000000003',0);
INSERT INTO assistant_consents (id, fields, text_version, granted_by_kind, granted_by_user, granted_by_via, granted_at) VALUES('01JZ0000000000000000000440','["text","amount"]',1,'user','01JZ0000000000000000000030','session','2026-12-28T20:00:00.000000000Z');
INSERT INTO assistant_sessions (id, run_id, model, program_version, asked, answered, started_at, ended_at) VALUES('01JZ0000000000000000000450','01JZ0000000000000000000430','fixture-model','1.0.0',1,1,'2026-12-28T20:00:00.000000000Z','2026-12-28T20:00:00.000000000Z');
INSERT INTO assistant_answers (transaction_id, outcome, session_id, answered_at) VALUES('01JZ0000000000000000000015','read','01JZ0000000000000000000450','2026-12-28T20:00:00.000000000Z');
INSERT INTO assistant_answers (transaction_id, outcome, session_id, question, options, asked_at, answered_at) VALUES('01JZ0000000000000000000016','asked','01JZ0000000000000000000450','Is this a shared meal?','[{"category_id":"01JZ0000000000000000000301"},{"text":"Private"}]','2026-12-28T20:00:00.000000000Z','2026-12-28T20:00:00.000000000Z');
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
INSERT INTO schema_migrations VALUES(50,'spending','7d5a959e54931a6bd1655e513be86fe494db9c62d4e13282698d08f95585c57f','2026-12-28T20:00:00.000000000Z');
INSERT INTO budgets (id, category_id, currency, created_at, updated_at) VALUES('01JZ0000000000000000000400','01JZ0000000000000000000300','EUR','2026-12-28T20:00:00.000000000Z','2026-12-28T20:00:00.000000000Z');
INSERT INTO budget_amounts VALUES('01JZ0000000000000000000400','2026-12','350.00','EUR');
INSERT INTO commitment_contracts (commitment_id, kind, signed_on, created_at, updated_at) VALUES('01JZ0000000000000000000051','fixed_term','2024-02-29','2026-12-28T20:00:00.000000000Z','2026-12-28T20:00:00.000000000Z');
INSERT INTO commitment_contract_amounts VALUES('01JZ0000000000000000000051','total','105.00','USD');
INSERT INTO commitment_proposals (id, series_key, name, merchant_id, amount, currency, every_months, looks_like, origin, created_at, updated_at) VALUES('01JZ0000000000000000000410','fixture-series','Example Cafe','0000000000M000000000000002','12.30','EUR',1,'subscription','rule','2026-12-28T20:00:00.000000000Z','2026-12-28T20:00:00.000000000Z');
INSERT INTO commitment_proposal_transactions VALUES('01JZ0000000000000000000410','01JZ0000000000000000000017');
-- Jobs and alerts (task D, ADR-0125): a stored history of background work, and
-- alerts whose kinds the code decides, so a new kind needs no migration.

CREATE TABLE job_runs (
    id TEXT PRIMARY KEY CHECK (length(id) = 26 AND id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    job TEXT NOT NULL CHECK (length(job) BETWEEN 1 AND 64 AND job GLOB '[a-z]*' AND job NOT GLOB '*[^a-z0-9_]*'),
    -- What the run was about when a job runs per object: for a bank refresh the
    -- connection's Ledger id. NULL for a job that runs as one.
    subject TEXT CHECK (subject IS NULL OR length(subject) = 26),
    trigger TEXT NOT NULL CHECK (trigger IN ('schedule', 'refresh', 'startup', 'person')),
    state TEXT NOT NULL CHECK (state IN ('running', 'succeeded', 'partial', 'failed', 'stopped', 'interrupted')),
    counts TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(counts) AND json_type(counts) = 'object'),
    error_code TEXT CHECK (error_code IS NULL OR length(error_code) BETWEEN 1 AND 64),
    started_by_kind TEXT NOT NULL CHECK (started_by_kind IN ('user', 'token', 'system')),
    started_by_user TEXT CHECK (started_by_user IS NULL OR length(started_by_user) = 26),
    started_by_via TEXT NOT NULL CHECK (started_by_via IN ('session', 'token', 'mcp', 'system')),
    started_at TEXT NOT NULL CHECK (length(started_at) = 30 AND started_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    ended_at TEXT CHECK (ended_at IS NULL OR (length(ended_at) = 30 AND ended_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')),
    CHECK ((state = 'running') = (ended_at IS NULL))
) STRICT;

CREATE INDEX job_runs_job ON job_runs (job, subject, started_at);
CREATE INDEX job_runs_started ON job_runs (started_at);

-- The log lines of a run, after the log redactor. At most 500 a run.
CREATE TABLE job_run_lines (
    run_id TEXT NOT NULL REFERENCES job_runs (id) ON DELETE CASCADE,
    seq INTEGER NOT NULL CHECK (seq BETWEEN 1 AND 500),
    level TEXT NOT NULL CHECK (level IN ('debug', 'info', 'warn', 'error')),
    message TEXT NOT NULL CHECK (length(message) <= 500),
    attrs TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(attrs) AND length(attrs) <= 4000),
    logged_at TEXT NOT NULL CHECK (length(logged_at) = 30 AND logged_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    PRIMARY KEY (run_id, seq)
) STRICT;

-- The same table as before without the closed lists of kinds and object types.
-- No table refers to alerts, so foreign keys stay on. The triggers go with the
-- old table and are made again after the copy.
CREATE TABLE alerts_v51 (
    id             TEXT PRIMARY KEY CHECK (length(id) = 26 AND id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    kind TEXT NOT NULL CHECK (length(kind) BETWEEN 1 AND 64 AND kind GLOB '[a-z]*' AND kind NOT GLOB '*[^a-z0-9_]*'),
    object_type TEXT NOT NULL CHECK (length(object_type) BETWEEN 1 AND 64 AND object_type GLOB '[a-z]*' AND object_type NOT GLOB '*[^a-z0-9_]*'),
    object_id      TEXT NOT NULL CHECK (length(object_id) BETWEEN 1 AND 200),
    dedupe_key     TEXT NOT NULL CHECK (length(dedupe_key) BETWEEN 1 AND 300),
    facts          TEXT NOT NULL CHECK (json_valid(facts) AND json_type(facts) = 'object'),
    message        TEXT NOT NULL CHECK (length(message) BETWEEN 1 AND 500),
    model_text     TEXT CHECK (model_text IS NULL OR length(model_text) BETWEEN 1 AND 280),
    model_provider TEXT CHECK (model_provider IS NULL OR model_provider IN ('openrouter', 'openai', 'anthropic', 'typesafe')),
    model_name     TEXT CHECK (model_name IS NULL OR length(model_name) BETWEEN 1 AND 200),
    state          TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'dismissed', 'resolved')),
    created_at     TEXT NOT NULL CHECK (length(created_at) = 30 AND created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    closed_at      TEXT CHECK (closed_at IS NULL OR (length(closed_at) = 30 AND closed_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z')),
    version        INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
    CHECK ((state = 'open') = (closed_at IS NULL)),
    CHECK ((model_text IS NULL) = (model_provider IS NULL) AND (model_text IS NULL) = (model_name IS NULL))
) STRICT;
INSERT INTO alerts_v51 (id, kind, object_type, object_id, dedupe_key, facts, message, model_text, model_provider, model_name, state, created_at, closed_at, version)
SELECT id, kind, object_type, object_id, dedupe_key, facts, message, model_text, model_provider, model_name, state, created_at, closed_at, version FROM alerts;
DROP TABLE alerts;
ALTER TABLE alerts_v51 RENAME TO alerts;

CREATE UNIQUE INDEX alerts_one_open_per_key ON alerts (dedupe_key) WHERE state = 'open';
CREATE INDEX alerts_state ON alerts (state, created_at);

CREATE TRIGGER alerts_only_close
BEFORE UPDATE ON alerts
WHEN (OLD.state <> 'open' AND (NEW.state IS NOT OLD.state OR NEW.closed_at IS NOT OLD.closed_at))
  OR NEW.id IS NOT OLD.id OR NEW.kind IS NOT OLD.kind OR NEW.object_type IS NOT OLD.object_type OR NEW.object_id IS NOT OLD.object_id
  OR NEW.dedupe_key IS NOT OLD.dedupe_key OR NEW.facts IS NOT OLD.facts OR NEW.message IS NOT OLD.message OR NEW.created_at IS NOT OLD.created_at
  OR (OLD.model_text IS NOT NULL AND (NEW.model_text IS NOT OLD.model_text OR NEW.model_provider IS NOT OLD.model_provider OR NEW.model_name IS NOT OLD.model_name))
BEGIN
    SELECT RAISE(ABORT, 'an alert only changes by being closed (and its model wording added once)');
END;

CREATE TRIGGER alerts_no_delete
BEFORE DELETE ON alerts
BEGIN
    SELECT RAISE(ABORT, 'alerts are closed, never deleted');
END;
INSERT INTO schema_migrations VALUES(51,'jobs_and_alerts','2a55b5df0776c86de4016959ac7fa1f3eb746d3d96c2e174d61d77140a8ec9fe','2026-12-29T00:00:00.000000000Z');
INSERT INTO job_runs (id, job, trigger, state, counts, started_by_kind, started_by_via, started_at, ended_at) VALUES('01JZ0000000000000000000500','alerts','schedule','succeeded','{"raised":1}','system','system','2026-12-29T00:00:00.000000000Z','2026-12-29T00:00:01.000000000Z');
INSERT INTO job_run_lines VALUES('01JZ0000000000000000000500',1,'info','checked','{}','2026-12-29T00:00:00.500000000Z');
INSERT INTO alerts (id, kind, object_type, object_id, dedupe_key, facts, message, state, created_at) VALUES('01JD3Y4C8V9M2Q7W5R6T0XZC0B','job_failing','job','alerts','job_failing:alerts','{}','A job keeps failing.','open','2026-12-29T00:00:00.000000000Z');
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
INSERT INTO schema_migrations VALUES(52,'budget_notify','ca0e310ff993558b0cf5687dbe3be9c88fb534e52876b31ec18741ea051d06ff','2026-12-30T00:00:00.000000000Z');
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
INSERT INTO schema_migrations VALUES(53,'expected_income','dd8e2ff903d283f6d4967bf2210a3358558d162f97da52281a6c4045a4e2d8bf','2027-01-02T00:00:00.000000000Z');
INSERT INTO bank_transactions VALUES('01JZ0000000000000000000600','01JZ0000000000000000000011','fake','ref:00000000000000000000000000000600#1','entry_reference','fake-ref-salary',NULL,'booked','BOOK','1100.00','EUR',NULL,NULL,'2027-01-15','2027-01-15',NULL,'SALARY','ACME LTD','2027-01-02T00:00:00.000000000Z','2027-01-02T00:00:00.000000000Z',NULL,NULL);
INSERT INTO expected_incomes VALUES('01JZ0000000000000000000601','Salary','1100.00','EUR','exact','01JZ0000000000000000000011','day_of_month',1,15,'before','2027-01-01',NULL,'acme',1,NULL,'2027-01-02T00:00:00.000000000Z','2027-01-02T00:00:00.000000000Z',2);
INSERT INTO expected_income_days VALUES('01JZ0000000000000000000602','01JZ0000000000000000000601','2027-01-15','2027-01-15','1100.00','EUR','exact',NULL,'2027-01-02T00:00:00.000000000Z','2027-01-02T00:00:00.000000000Z',2);
INSERT INTO expected_income_arrivals VALUES('01JZ0000000000000000000603','01JZ0000000000000000000602','01JZ0000000000000000000600','confirmed','auto',NULL,NULL,NULL,'2027-01-02T00:00:00.000000000Z','2027-01-02T00:00:00.000000000Z',1);
INSERT INTO expected_income_dismissals VALUES('000000000000000000000000-m1-15','2027-01-02T00:00:00.000000000Z');
INSERT INTO commitment_paid_from VALUES('01JZ0000000000000000000050','01JZ0000000000000000000601','on_or_before','2027-01-02T00:00:00.000000000Z');
INSERT INTO occurrence_paid_from VALUES('01JZ0000000000000000000110','01JZ0000000000000000000601','2027-01-15','2027-01-02T00:00:00.000000000Z');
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
INSERT INTO schema_migrations VALUES(54,'split_salary','ee530e893ab6754eb07e934575c1d1102e21add08ee2b2bc679543a667ca16fb','2027-01-02T00:00:00.000000000Z');
INSERT INTO expected_income_splits VALUES('01JZ0000000000000000000610','2027-01-02T00:00:00.000000000Z','2027-01-02T00:00:00.000000000Z',1);
INSERT INTO bank_transactions VALUES('01JZ0000000000000000000612','01JZ0000000000000000000011','fake','ref:00000000000000000000000000000612#1','entry_reference','fake-ref-card',NULL,'booked','BOOK','-12.50','EUR',NULL,NULL,'2027-01-05','2027-01-05',NULL,'CARD PURCHASE','','2027-01-02T00:00:00.000000000Z','2027-01-02T00:00:00.000000000Z',NULL,NULL);
INSERT INTO bank_transactions VALUES('01JZ0000000000000000000611','01JZ0000000000000000000011','fake','ref:00000000000000000000000000000611#1','entry_reference','fake-ref-card',NULL,'pending','PDNG','-12.50','EUR',NULL,NULL,NULL,NULL,'2027-01-04','CARD PURCHASE','','2027-01-02T00:00:00.000000000Z','2027-01-02T00:00:00.000000000Z','2027-01-02T00:00:00.000000000Z','01JZ0000000000000000000612');
-- Confirm a payment that is still pending at the bank (C-PENDING-1 to 6,
-- ADR-0128). Existing matches keep every column: bank_state is NULL for all.
--
-- 1. payment_matches.bank_state records what the bank last did with a payment
--    a person confirmed while it was pending: 'pending', 'dropped',
--    'amount_changed' or 'already_paid'; NULL for every other match. What makes
--    a match payment evidence is the transaction's booking status, with one
--    exception: 'already_paid' (the payment came back after the occurrence was
--    paid otherwise) does not count until a person decides.
-- 2. payment_matches.evidence_pending is part of the purge's snapshot
--    (ADR-0082): the transaction was still pending when it was purged.
-- 3. A user or a token may confirm a pending transaction that is still
--    reported; automation may not (decision D8).
-- 4. When the bank books the payment as a new row, a match confirmed while
--    pending moves from the superseded row to that row, and only to it.
-- 5. payment_match_events is rebuilt to widen its action CHECK with what the
--    bank did. Rows keep their rowids, so the history order is unchanged
--    (ADR-0045 point 5).
-- 6. What tells whether a balance has the payment already:
--    bank_transactions.reported_since is when the bank reported a transaction
--    again after a balance without it (NULL: since imported_at).
--    payment_matches.booked_since is when the bank booked a payment confirmed
--    while it was pending: a balance from before that does not have the
--    booking. pending_since and pending_on are what reported_since and the
--    transaction's date were until then, for a balance that had the pending
--    payment; NULL when none can have.
ALTER TABLE payment_matches ADD COLUMN bank_state TEXT
    CHECK (bank_state IS NULL OR (bank_state IN ('pending', 'dropped', 'amount_changed', 'already_paid') AND state = 'confirmed' AND transaction_id IS NOT NULL));
ALTER TABLE payment_matches ADD COLUMN evidence_pending INTEGER
    CHECK (evidence_pending IS NULL OR (evidence_pending IN (0, 1) AND evidence_purged_at IS NOT NULL));
ALTER TABLE payment_matches ADD COLUMN booked_since TEXT
    CHECK (booked_since IS NULL OR (length(booked_since) = 30 AND booked_since GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'));
ALTER TABLE payment_matches ADD COLUMN pending_since TEXT
    CHECK (pending_since IS NULL OR (booked_since IS NOT NULL AND length(pending_since) = 30 AND pending_since GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'));
ALTER TABLE payment_matches ADD COLUMN pending_on TEXT
    CHECK ((pending_on IS NULL) = (pending_since IS NULL) AND (pending_on IS NULL OR (length(pending_on) = 10 AND pending_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]')));
ALTER TABLE bank_transactions ADD COLUMN reported_since TEXT
    CHECK (reported_since IS NULL OR (length(reported_since) = 30 AND reported_since GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'));

-- The import reads the few matches that wait for the bank on every window.
CREATE INDEX payment_matches_bank_state ON payment_matches (transaction_id) WHERE bank_state IS NOT NULL;
-- The outlook reads the payments confirmed while pending.
CREATE INDEX payment_matches_booked_since ON payment_matches (booked_since) WHERE booked_since IS NOT NULL;

DROP TRIGGER payment_matches_confirm_booked_insert;
CREATE TRIGGER payment_matches_confirm_booked_insert
BEFORE INSERT ON payment_matches
WHEN NEW.state = 'confirmed' AND NOT EXISTS (SELECT 1 FROM bank_transactions t WHERE t.id = NEW.transaction_id
    AND t.no_longer_reported_at IS NULL AND t.superseded_by IS NULL
    AND (t.booking_status = 'booked' OR (t.booking_status = 'pending' AND NEW.decided_by_kind IN ('user', 'token') AND NEW.bank_state IS 'pending')))
BEGIN
    SELECT RAISE(ABORT, 'only a booked, reported bank transaction can confirm a payment, or a pending one when a person confirms it');
END;

DROP TRIGGER payment_matches_confirm_booked_update;
CREATE TRIGGER payment_matches_confirm_booked_update
BEFORE UPDATE OF state ON payment_matches
WHEN NEW.state = 'confirmed' AND OLD.state <> 'confirmed' AND NOT EXISTS (SELECT 1 FROM bank_transactions t WHERE t.id = NEW.transaction_id
    AND t.no_longer_reported_at IS NULL AND t.superseded_by IS NULL
    AND (t.booking_status = 'booked' OR (t.booking_status = 'pending' AND NEW.decided_by_kind IN ('user', 'token') AND NEW.bank_state IS 'pending')))
BEGIN
    SELECT RAISE(ABORT, 'only a booked, reported bank transaction can confirm a payment, or a pending one when a person confirms it');
END;

DROP TRIGGER payment_matches_transaction_detach_only;
CREATE TRIGGER payment_matches_transaction_detach_only
BEFORE UPDATE OF transaction_id ON payment_matches
WHEN NOT (OLD.transaction_id IS NOT NULL AND NEW.transaction_id IS NULL AND OLD.evidence_purged_at IS NULL AND NEW.evidence_purged_at IS NOT NULL
    AND OLD.state <> 'suggested')
  AND NOT (OLD.state = 'confirmed' AND NEW.state = 'confirmed' AND OLD.bank_state IN ('pending', 'dropped', 'already_paid')
    AND EXISTS (SELECT 1 FROM bank_transactions p JOIN bank_transactions b ON b.id = p.superseded_by
        WHERE p.id = OLD.transaction_id AND b.id = NEW.transaction_id AND b.booking_status = 'booked'
          AND b.source_currency = NEW.currency AND b.source_amount GLOB '-*'))
BEGIN
    SELECT RAISE(ABORT, 'a payment match cannot change what it links, its currency or its origin');
END;

DROP TRIGGER payment_matches_purge_detaches_only;
CREATE TRIGGER payment_matches_purge_detaches_only
BEFORE UPDATE OF evidence_purged_at, evidence_amount, evidence_currency, evidence_booking_date, evidence_provider, evidence_counted, evidence_pending ON payment_matches
WHEN NOT (OLD.transaction_id IS NOT NULL AND NEW.transaction_id IS NULL AND OLD.evidence_purged_at IS NULL AND NEW.evidence_purged_at IS NOT NULL
    AND NEW.state IS OLD.state AND NEW.amount IS OLD.amount AND NEW.decided_by_kind IS OLD.decided_by_kind
    AND NEW.decided_by_user IS OLD.decided_by_user AND NEW.decided_by_via IS OLD.decided_by_via AND NEW.decided_at IS OLD.decided_at
    AND NEW.reason IS OLD.reason AND NEW.tolerance_amount IS OLD.tolerance_amount AND NEW.tolerance_currency IS OLD.tolerance_currency)
BEGIN
    SELECT RAISE(ABORT, 'a bank evidence snapshot is recorded only when the purge detaches a payment match');
END;

-- The transition trigger reads the history, so it goes before the rebuild.
DROP TRIGGER payment_matches_transitions;
CREATE TABLE payment_match_events_v55 (
    id          TEXT PRIMARY KEY CHECK (length(id) = 26 AND id GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]'),
    match_id    TEXT NOT NULL REFERENCES payment_matches (id) ON DELETE CASCADE,
    action      TEXT NOT NULL CHECK (action IN ('suggested', 'confirmed', 'rejected', 'unmatched', 'corrected', 'reversed', 'unconfirmed', 'unrejected', 'booked', 'booking_changed', 'dropped', 'returned')),
    state       TEXT NOT NULL CHECK (state IN ('suggested', 'confirmed', 'rejected', 'reversed')),
    amount      TEXT NOT NULL CHECK (length(amount) BETWEEN 1 AND 62 AND length(replace(replace(amount, '-', ''), '.', '')) BETWEEN 1 AND 60 AND amount NOT GLOB '*[^0-9.-]*' AND amount NOT GLOB '0[0-9]*' AND amount NOT GLOB '-0[0-9]*' AND replace(replace(amount, '0', ''), '.', '') <> '-' AND amount NOT GLOB '?*-*' AND amount NOT GLOB '*.*.*' AND amount NOT GLOB '*.' AND amount NOT GLOB '.*' AND amount NOT GLOB '-.*' AND amount GLOB '*[0-9]*' AND amount NOT GLOB '-*' AND replace(replace(amount, '0', ''), '.', '') <> ''),
    currency    TEXT NOT NULL CHECK (length(currency) = 3 AND currency GLOB '[A-Z][A-Z][A-Z]'),
    actor_kind  TEXT NOT NULL CHECK (actor_kind IN ('user', 'token', 'system')),
    actor_user  TEXT CHECK (actor_user IS NULL OR (length(actor_user) = 26 AND actor_user GLOB '[0-7][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z][0-9A-HJKMNP-TV-Z]')),
    reason      TEXT CHECK (reason IS NULL OR length(reason) BETWEEN 1 AND 500),
    at          TEXT NOT NULL CHECK (length(at) = 30 AND at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]Z'),
    actor_via   TEXT CHECK (actor_via IS NULL OR actor_via IN ('session', 'token', 'mcp', 'system')),
    occurrence_version INTEGER CHECK (occurrence_version IS NULL OR occurrence_version >= 1),
    CHECK (actor_via IS NULL OR (actor_via = 'session' AND actor_kind = 'user') OR (actor_via IN ('token', 'mcp') AND actor_kind = 'token') OR (actor_via = 'system' AND actor_kind = 'system'))
) STRICT;

INSERT INTO payment_match_events_v55 (rowid, id, match_id, action, state, amount, currency, actor_kind, actor_user, reason, at, actor_via, occurrence_version)
    SELECT rowid, id, match_id, action, state, amount, currency, actor_kind, actor_user, reason, at, actor_via, occurrence_version FROM payment_match_events ORDER BY rowid;

DROP TABLE payment_match_events;
ALTER TABLE payment_match_events_v55 RENAME TO payment_match_events;

CREATE INDEX payment_match_events_match ON payment_match_events (match_id, at, id);

-- A history entry is in its match's currency.
CREATE TRIGGER payment_match_events_currency
BEFORE INSERT ON payment_match_events
WHEN NEW.currency IS NOT (SELECT currency FROM payment_matches WHERE id = NEW.match_id)
BEGIN
    SELECT RAISE(ABORT, 'a payment match history entry must be in the currency of its match');
END;

-- The history of a confirmed or reversed match is payment history too: it is
-- never deleted on its own.
CREATE TRIGGER payment_match_events_history_kept
BEFORE DELETE ON payment_match_events
WHEN (SELECT state FROM payment_matches WHERE id = OLD.match_id) IN ('confirmed', 'reversed')
BEGIN
    SELECT RAISE(ABORT, 'the history of a confirmed or reversed payment match is never deleted');
END;

CREATE TRIGGER payment_match_events_append_only
BEFORE UPDATE ON payment_match_events
BEGIN
    SELECT RAISE(ABORT, 'payment match history is append-only');
END;

-- The transition trigger, unchanged.
CREATE TRIGGER payment_matches_transitions
BEFORE UPDATE ON payment_matches
WHEN (OLD.state = 'reversed' AND NOT (OLD.transaction_id IS NOT NULL AND NEW.transaction_id IS NULL AND OLD.evidence_purged_at IS NULL AND NEW.evidence_purged_at IS NOT NULL AND NEW.state = OLD.state))
  OR (OLD.state = 'rejected'
      AND NOT (OLD.transaction_id IS NOT NULL AND NEW.transaction_id IS NULL AND OLD.evidence_purged_at IS NULL AND NEW.evidence_purged_at IS NOT NULL AND NEW.state = OLD.state)
      AND NOT (NEW.state = 'suggested' AND OLD.transaction_id IS NOT NULL AND NEW.transaction_id IS OLD.transaction_id AND NEW.evidence_purged_at IS NULL
               AND (SELECT action FROM payment_match_events WHERE match_id = OLD.id ORDER BY rowid DESC LIMIT 1) IS 'rejected'))
  OR NOT (NEW.state = OLD.state
       OR (OLD.state = 'suggested' AND NEW.state IN ('confirmed', 'rejected'))
       OR (OLD.state = 'confirmed' AND NEW.state IN ('rejected', 'reversed', 'suggested'))
       OR (OLD.state = 'rejected' AND NEW.state = 'suggested'))
BEGIN
    SELECT RAISE(ABORT, 'payment match state change not allowed');
END;
INSERT INTO schema_migrations VALUES(55,'confirm_pending_payment','f0f259f0b115ea66d5f835e045f5ae76d65ffdfbed8096929df2a578d3109f33','2027-01-02T00:00:00.000000000Z');
PRAGMA foreign_keys=ON;
