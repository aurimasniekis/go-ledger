// Synthetic settings for the S10 mocks: the real groups and members, example values only.
import type { Source } from './ui'

export interface GroupState { group: string; updated?: string; pinned?: boolean; failed?: string; restart?: boolean }
/** What GET /settings returns per group: updated_at, pinned, apply_state. Nothing else is available to the index. */
export const GROUP_LIST: Record<string, GroupState> = {
  reporting: { group: 'reporting', updated: '2026-11-30' },
  banking: { group: 'banking', updated: '2026-12-14', pinned: true },
  rates: { group: 'rates', updated: '2026-12-02' },
  auth: { group: 'auth', updated: '2026-12-09' },
  oidc: { group: 'oidc', updated: '2026-12-09', pinned: true },
  merchant_enrichment: { group: 'merchant_enrichment' },
  pulse: { group: 'pulse', updated: '2026-12-18' },
  mcp: { group: 'mcp' },
  alerts: { group: 'alerts', updated: '2026-12-05' },
  logging: { group: 'logging' },
}

type V = string | number | boolean
/** Effective values and sources that differ from the built-in default. */
export const VALUES: Record<string, Record<string, [V, Source]>> = {
  reporting: { timezone: ['Europe/Vilnius', 'api'], currency: ['EUR', 'api'] },
  banking: {
    redirect_url: ['https://ledger.example.com/connections/callback', 'api'], consent_ttl: ['1h', 'default'], stale_after: ['24h', 'environment'],
    'refresh.enabled': [true, 'default'], 'refresh.interval': ['6h', 'api'], 'refresh.request_cooldown': ['5m', 'default'], 'refresh.max_backoff': ['6h', 'default'],
    'enable_banking.base_url': ['https://api.enablebanking.com', 'default'],
  },
  rates: { enabled: [true, 'api'], base_url: ['https://api.frankfurter.dev', 'default'], source: ['ECB', 'default'], refresh_interval: ['24h', 'default'], stale_after: ['120h', 'default'], timeout: ['15s', 'default'] },
  merchant_enrichment: { enabled: [false, 'default'], url: ['', 'default'], api_key: ['', 'default'], country: ['', 'default'], timeout: ['5s', 'default'], attribution: ['', 'default'], store_logo_ref: [false, 'default'], retention: ['2160h', 'default'] },
  pulse: { enabled: [true, 'api'], url: ['tls://pulse.example.com:4222', 'api'], source: ['ledger', 'default'], name: ['ledger', 'default'], creds: ['set', 'api'], ca_pem: ['', 'default'] },
  mcp: { enabled: [true, 'default'], requests_per_minute: [120, 'default'], burst: [30, 'default'], max_request_bytes: [262144, 'default'] },
  logging: { level: ['info', 'default'] },
  auth: {
    'password.enabled': [true, 'default'], 'password.min_length': [14, 'api'], require_2fa: [true, 'api'],
    'session.idle_timeout': ['30m', 'default'], 'session.absolute_timeout': ['12h', 'default'], 'session.reauth_window': ['10m', 'default'],
    'sign_in.account_max_failures': [10, 'default'], 'sign_in.address_max_failures': [30, 'default'], 'sign_in.window': ['15m', 'default'], 'sign_in.device_cookie_ttl': ['2160h', 'default'],
  },
  oidc: {
    enabled: [true, 'api'], name: ['Example ID', 'api'], issuer: ['https://id.example.com', 'yaml'], clock_skew: ['1m', 'default'],
    client_id: ['ledger-web', 'api'], client_secret: ['set', 'api'], redirect_url: ['https://ledger.example.com/api/v1/auth/oidc/callback', 'api'], scopes: ['openid, email, profile', 'default'],
    require_2fa: [false, 'default'], 'provisioning.enabled': [false, 'default'], 'provisioning.role': ['read-only', 'default'],
  },
  alerts: { channels: ['pulse', 'api'], consent_horizon_days: [14, 'default'], interval: ['1h', 'default'] },
}

/** Cards of a group page. A group without an entry is one card named after it. The registry gets a "section" per member. */
export const SECTIONS: Record<string, [string, string[]][]> = {
  banking: [
    ['Consent and freshness', ['redirect_url', 'consent_ttl', 'stale_after']],
    ['Automatic refresh', ['refresh.enabled', 'refresh.interval', 'refresh.request_cooldown', 'refresh.max_backoff']],
    ['Provider address', ['enable_banking.base_url']],
  ],
  rates: [['Provider', ['enabled', 'base_url', 'source', 'timeout']], ['Freshness', ['refresh_interval', 'stale_after']]],
  merchant_enrichment: [['Service', ['enabled', 'url', 'api_key', 'country', 'timeout']], ['Answers', ['attribution', 'store_logo_ref', 'retention']]],
  pulse: [['Publishing', ['enabled', 'source', 'name']], ['Connection', ['url', 'creds', 'ca_pem']]],
  auth: [
    ['Password and two-factor', ['password.enabled', 'password.min_length', 'require_2fa']],
    ['Sessions', ['session.idle_timeout', 'session.absolute_timeout', 'session.reauth_window']],
    ['Failed sign-ins', ['sign_in.account_max_failures', 'sign_in.address_max_failures', 'sign_in.window', 'sign_in.device_cookie_ttl']],
  ],
  oidc: [
    ['Provider', ['enabled', 'name', 'issuer', 'clock_skew']],
    ['Client credentials', ['client_id', 'client_secret', 'redirect_url', 'scopes']],
    ['After sign-in', ['require_2fa', 'provisioning.enabled', 'provisioning.role']],
  ],
}

/** GET /settings/deployment: configuration-only keys. undefined value = withheld, set says whether it has one. */
export const DEPLOYMENT: [string, [string, string | undefined, Source, boolean?][]][] = [
  ['HTTP server', [
    ['http.listen', '127.0.0.1:8080', 'default'], ['http.management_listen', '127.0.0.1:9090', 'default'], ['http.trusted_proxies', '127.0.0.1/32', 'yaml'], ['http.max_body_bytes', '1048576', 'default'],
    ['http.read_header_timeout', '10s', 'default'], ['http.read_timeout', '30s', 'default'], ['http.write_timeout', '60s', 'default'], ['http.idle_timeout', '120s', 'default'], ['http.shutdown_timeout', '15s', 'default'],
  ]],
  ['Database and logging', [['database.path', 'data/ledger.db', 'yaml'], ['database.busy_timeout', '5s', 'default'], ['log.format', 'json', 'default']]],
  ['Encryption key', [['kek.file', undefined, 'environment', true]]],
  ['Secret files and applications', [
    ['auth.oidc.client_secret_file', undefined, 'default', false], ['events.pulse.creds_file', undefined, 'default', false], ['events.pulse.ca_file', undefined, 'default', false],
    ['banking.enable_banking.developer.app_id', undefined, 'environment', true], ['banking.enable_banking.developer.private_key_file', undefined, 'environment', true],
    ['decisions.providers.openrouter.api_key_file', undefined, 'default', false],
  ]],
]
