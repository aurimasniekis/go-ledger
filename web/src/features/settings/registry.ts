// What the UI knows about each general settings group: titles, the members and how to edit them. The server owns the
// values, sources, validation and access; this table only says how to present them (internal/httpapi/openapi.yaml lists
// the same members, and the sensitive ones in x-ledger-sensitive-members).
export type Kind = 'bool' | 'text' | 'url' | 'duration' | 'int' | 'enum' | 'zone' | 'pem' | 'list' | 'secret' | 'secret-multiline'

export interface MemberDef {
  /** The member's name in the representation and in a merge patch (dotted names are flat). */
  name: string
  label: string
  kind: Kind
  hint?: string
  /** A sensitive write: it asks for a recent sign-in (ADR-0066 point 19). */
  sensitive?: boolean
  options?: string[]
  /** The card of the group page the member sits in (ADR-0108). Members of one card follow each other; without one, the card is named after the group. */
  section?: string
  /** A single sign-on client credential: while password sign-in is off the server refuses a change (409 passwords_required_for_credential_change, ADR-0066 point 19a). */
  credential?: boolean
}

export interface GroupDef {
  name: string
  /** The page's title and the name of its row on the Settings screen: never with the word "settings". */
  title: string
  /** The configuration key prefix of the members, which validation errors name (ADR-0066 point 9). */
  prefix: string
  /** The grant resource the group needs, for reading and for writing. */
  grant: 'settings' | 'integrations'
  summary: string
  /** A caution shown above the form. */
  caution?: string
  members: MemberDef[]
  /** The group takes part in the sign-in lock-out guard (ADR-0066 point 19a) and shows its guidance. */
  signIn?: boolean
}

export const GROUPS: GroupDef[] = [
  {
    name: 'reporting',
    prefix: 'reporting.',
    title: 'Reporting',
    grant: 'settings',
    summary: 'The time zone that decides which day and month a due date belongs to, and the currency totals are converted to.',
    caution:
      'Changing the reporting zone reclassifies due dates and the monthly views. Ledger asks you to confirm it, and records it in the audit log.',
    members: [
      {
        name: 'timezone',
        label: 'Reporting time zone',
        kind: 'zone',
        hint: 'An IANA zone name such as Europe/Vilnius. Applies from the next request.',
      },
      { name: 'currency', label: 'Reporting currency', kind: 'text', hint: 'A three-letter currency code such as EUR. Applies from the next request and the next rate refresh.' },
    ],
  },
  {
    name: 'banking',
    prefix: 'banking.',
    title: 'Banking',
    grant: 'settings',
    summary: 'Consent, refresh and freshness settings shared by every bank connection. Bank applications and their keys are managed elsewhere.',
    members: [
      { name: 'redirect_url', label: 'Redirect URL', kind: 'url', section: 'Consent and freshness', sensitive: true, hint: 'Where the bank sends you back after consent.' },
      { name: 'consent_ttl', label: 'Consent lifetime', kind: 'duration', section: 'Consent and freshness' },
      { name: 'stale_after', label: 'Treat data as stale after', kind: 'duration', section: 'Consent and freshness' },
      { name: 'refresh.enabled', label: 'Refresh automatically', kind: 'bool', section: 'Automatic refresh' },
      { name: 'refresh.interval', label: 'Refresh interval', kind: 'duration', section: 'Automatic refresh' },
      { name: 'refresh.request_cooldown', label: 'Cool-down between refresh requests', kind: 'duration', section: 'Automatic refresh' },
      { name: 'refresh.max_backoff', label: 'Longest wait after failures', kind: 'duration', section: 'Automatic refresh' },
      { name: 'enable_banking.base_url', label: 'Enable Banking API address', kind: 'url', section: 'Provider address', sensitive: true, hint: 'The default address of the Enable Banking API for every application.' },
    ],
  },
  {
    name: 'rates',
    prefix: 'rates.',
    title: 'Exchange-rate provider',
    grant: 'settings',
    summary: 'The exchange-rate provider and how fresh its cached rates must be. A stale rate is never used in a converted total.',
    members: [
      { name: 'enabled', label: 'Fetch exchange rates', kind: 'bool', section: 'Provider' },
      { name: 'base_url', label: 'Provider address', kind: 'url', section: 'Provider', sensitive: true },
      { name: 'source', label: 'Rate source', kind: 'text', section: 'Provider' },
      { name: 'timeout', label: 'Request timeout', kind: 'duration', section: 'Provider' },
      { name: 'refresh_interval', label: 'Refresh interval', kind: 'duration', section: 'Freshness' },
      { name: 'stale_after', label: 'Treat rates as stale after', kind: 'duration', section: 'Freshness' },
    ],
  },
  {
    name: 'merchant_enrichment',
    prefix: 'merchants.enrichment.remote.',
    title: 'Merchant enrichment',
    grant: 'integrations',
    summary: 'An optional remote service that identifies merchants the local mapping and your confirmations cannot.',
    caution: 'Turning this on sends one cleaned merchant string per transaction to the configured service. No service is approved by default.',
    members: [
      { name: 'enabled', label: 'Ask the remote service', kind: 'bool', section: 'Service', sensitive: true },
      { name: 'url', label: 'Service address', kind: 'url', section: 'Service', sensitive: true },
      { name: 'api_key', label: 'API key', kind: 'secret', section: 'Service', sensitive: true },
      { name: 'country', label: 'Country', kind: 'text', section: 'Service', sensitive: true },
      { name: 'timeout', label: 'Request timeout', kind: 'duration', section: 'Service', sensitive: true },
      { name: 'attribution', label: 'Attribution text', kind: 'text', section: 'Answers', sensitive: true },
      { name: 'store_logo_ref', label: 'Keep a reference to the merchant logo', kind: 'bool', section: 'Answers', sensitive: true },
      { name: 'retention', label: 'Keep answers for', kind: 'duration', section: 'Answers', sensitive: true },
    ],
  },
  {
    name: 'pulse',
    prefix: 'events.pulse.',
    title: 'Pulse events',
    grant: 'integrations',
    summary: 'Optional publishing of Ledger events to a Pulse server. Changing a connection setting reconnects at once.',
    members: [
      { name: 'enabled', label: 'Publish events', kind: 'bool', section: 'Publishing', sensitive: true },
      { name: 'source', label: 'Event source', kind: 'text', section: 'Publishing', sensitive: true },
      { name: 'name', label: 'Client name', kind: 'text', section: 'Publishing', sensitive: true },
      { name: 'url', label: 'Pulse server address', kind: 'url', section: 'Connection', sensitive: true },
      { name: 'creds', label: 'Credentials (.creds content)', kind: 'secret-multiline', section: 'Connection', sensitive: true },
      { name: 'ca_pem', label: 'Extra CA certificate (PEM)', kind: 'pem', section: 'Connection', sensitive: true, hint: 'Optional. A public certificate to trust for the Pulse server.' },
    ],
  },
  {
    name: 'mcp',
    prefix: 'mcp.',
    title: 'MCP server',
    grant: 'settings',
    summary: 'The MCP server and its request limits.',
    members: [
      { name: 'enabled', label: 'MCP server enabled', kind: 'bool' },
      { name: 'requests_per_minute', label: 'Requests per minute', kind: 'int' },
      { name: 'burst', label: 'Burst size', kind: 'int' },
      { name: 'max_request_bytes', label: 'Largest request (bytes)', kind: 'int' },
    ],
  },
  {
    name: 'logging',
    prefix: 'log.',
    title: 'Logging',
    grant: 'settings',
    summary: 'How much Ledger logs. The log format is a deployment setting.',
    members: [{ name: 'level', label: 'Log level', kind: 'enum', options: ['debug', 'info', 'warn', 'error'] }],
  },
]

const COUNT = 'A whole number.'

GROUPS.push(
  {
    name: 'auth',
    prefix: 'auth.',
    title: 'Sign-in and sessions',
    grant: 'settings',
    signIn: true,
    summary: 'Password rules, session lifetimes, sign-in limits and required two-factor authentication.',
    members: [
      { name: 'password.enabled', label: 'Password sign-in', kind: 'bool', section: 'Password and two-factor', sensitive: true, hint: 'Turning it off is checked: single sign-on must be usable by you, or the save is refused so nobody is locked out.' },
      { name: 'password.min_length', label: 'Shortest password', kind: 'int', section: 'Password and two-factor', sensitive: true, hint: COUNT },
      { name: 'require_2fa', label: 'Require two-factor authentication', kind: 'bool', section: 'Password and two-factor', sensitive: true },
      { name: 'session.idle_timeout', label: 'Sign out after idle for', kind: 'duration', section: 'Sessions', sensitive: true },
      { name: 'session.absolute_timeout', label: 'Longest session', kind: 'duration', section: 'Sessions', sensitive: true },
      { name: 'session.reauth_window', label: 'How long a sign-in counts as recent', kind: 'duration', section: 'Sessions', sensitive: true },
      { name: 'sign_in.account_max_failures', label: 'Failed sign-ins per account', kind: 'int', section: 'Failed sign-ins', sensitive: true, hint: COUNT },
      { name: 'sign_in.address_max_failures', label: 'Failed sign-ins per address', kind: 'int', section: 'Failed sign-ins', sensitive: true, hint: COUNT },
      { name: 'sign_in.window', label: 'Window for counting failures', kind: 'duration', section: 'Failed sign-ins', sensitive: true },
      { name: 'sign_in.device_cookie_ttl', label: 'Remember a device for', kind: 'duration', section: 'Failed sign-ins', sensitive: true },
    ],
  },
  {
    name: 'oidc',
    prefix: 'auth.oidc.',
    title: 'Single sign-on',
    grant: 'settings',
    signIn: true,
    summary: 'An optional OpenID Connect identity provider. The client secret is write-only.',
    caution: 'These settings decide who can sign in. Read the four steps under Client credentials before you change them.',
    members: [
      { name: 'enabled', label: 'Single sign-on enabled', kind: 'bool', section: 'Provider', sensitive: true },
      { name: 'name', label: 'Provider name shown on the sign-in page', kind: 'text', section: 'Provider', sensitive: true },
      { name: 'issuer', label: 'Issuer address', kind: 'url', section: 'Provider', sensitive: true },
      { name: 'clock_skew', label: 'Allowed clock difference', kind: 'duration', section: 'Provider', sensitive: true },
      { name: 'client_id', label: 'Client ID', kind: 'text', section: 'Client credentials', sensitive: true, credential: true },
      { name: 'client_secret', label: 'Client secret', kind: 'secret', section: 'Client credentials', sensitive: true, credential: true },
      { name: 'redirect_url', label: 'Redirect URL', kind: 'url', section: 'Client credentials', sensitive: true, credential: true },
      { name: 'scopes', label: 'Scopes', kind: 'list', section: 'Client credentials', sensitive: true, credential: true, hint: 'Separated by commas or spaces.' },
      { name: 'require_2fa', label: 'Require two-factor authentication after single sign-on', kind: 'bool', section: 'After sign-in', sensitive: true },
      { name: 'provisioning.enabled', label: 'Create an account for an unknown identity', kind: 'bool', section: 'After sign-in', sensitive: true, hint: 'A new identity gets a new read-only account. It does not give an existing administrator a way in.' },
      { name: 'provisioning.role', label: 'Role of a new account', kind: 'text', section: 'After sign-in', sensitive: true },
    ],
  },
  {
    name: 'alerts',
    prefix: 'alerts.',
    title: 'Alerts',
    grant: 'settings',
    summary: 'When Ledger raises alerts for expiring consents and overdue commitments, and where a new alert is also sent.',
    members: [
      {
        name: 'channels',
        label: 'Also send new alerts to',
        kind: 'list',
        sensitive: true,
        hint: 'Empty keeps alerts in the app: nothing leaves this machine. The only channel is pulse, which needs Pulse publishing; it sends the kind and the object, never the message or an amount.',
      },
      { name: 'consent_horizon_days', label: 'Warn about a consent ending within (days)', kind: 'int', hint: 'A whole number from 1 to 365.' },
      { name: 'interval', label: 'Check for alerts every', kind: 'duration', hint: 'From 1m to 24h.' },
    ],
  },
)

GROUPS.push(
  {
    name: 'appearance',
    prefix: 'appearance.',
    title: 'Appearance',
    grant: 'settings',
    summary: 'How categories and labels look. Every category and label keeps its colour whatever is chosen here.',
    members: [
      {
        name: 'icons',
        label: 'Show icons from Iconify',
        kind: 'bool',
        hint: 'The browser fetches the drawings from api.iconify.design and sends only their names. Off, a letter stands on the colour. Applies from the next page load.',
      },
    ],
  },
  {
    name: 'logos',
    prefix: 'merchants.logos.',
    title: 'Company logos',
    grant: 'integrations',
    summary: 'Logos of merchants that have a website, from logo.dev. Ledger asks for each once, keeps the picture and serves it itself.',
    caution: 'Turning this on sends the website of each merchant (such as shop.example) to logo.dev, never a transaction or an amount. The browser never contacts it.',
    members: [
      { name: 'enabled', label: 'Get logos from logo.dev', kind: 'bool', sensitive: true },
      { name: 'api_key', label: 'Secret key', kind: 'secret', sensitive: true, hint: 'From your logo.dev account; it starts with sk_.' },
    ],
  },
)

export const groupDef = (name: string) => GROUPS.find((g) => g.name === name)
