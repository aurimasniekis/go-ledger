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
  /** What the options are called, in the same order; without it they show as the configuration writes them. */
  optionLabels?: string[]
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
    title: 'Currency and time zone',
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
    title: 'Bank refresh',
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
      { name: 'enabled', label: 'Fetch exchange rates', kind: 'bool', section: 'Fetching' },
      { name: 'base_url', label: 'Provider address', kind: 'url', section: 'Fetching', sensitive: true },
      { name: 'source', label: 'Rate source', kind: 'text', section: 'Fetching' },
      { name: 'timeout', label: 'Request timeout', kind: 'duration', section: 'Fetching' },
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
    name: 'assistant',
    prefix: 'assistant.',
    title: 'Assistant',
    grant: 'integrations',
    summary: 'Who names and sorts your transactions, and what it may do. It runs Claude Code on your server, with your own API key or token.',
    members: [
      { name: 'enabled', label: 'Use the assistant', kind: 'bool', section: 'Connection', sensitive: true, hint: 'Ledger fetches Claude Code when you switch this on. It still sends nothing before you agree above.' },
      { name: 'credential', label: 'Sign in with', kind: 'enum', options: ['api_key', 'oauth_token'], optionLabels: ['An API key', 'A token of my Claude account'], section: 'Connection', sensitive: true, hint: 'The API key is set below. A long-term token can only be set on the server, in its environment or a file.' },
      { name: 'api_key', label: 'Anthropic API key', kind: 'secret', section: 'Connection', sensitive: true, hint: 'Stored encrypted and never shown again.' },
      { name: 'model', label: 'Model', kind: 'text', section: 'Connection', sensitive: true },
      { name: 'schedule', label: 'When it runs', kind: 'enum', options: ['after_refresh', 'on_request'], optionLabels: ['After every bank refresh', 'Only when I start it'], section: 'Connection', sensitive: true, hint: 'New transactions are sorted together, not one by one.' },
      { name: 'allow.titles', label: 'Write a readable title', kind: 'bool', section: 'It may', sensitive: true, hint: 'With the branch. The bank’s text stays beside it.' },
      { name: 'allow.categories', label: 'Choose category and labels', kind: 'bool', section: 'It may', sensitive: true, hint: 'Your own choices and your rules always stay.' },
      { name: 'allow.new_labels', label: 'Create labels', kind: 'bool', section: 'It may', sensitive: true, hint: 'Undoing a run removes those nobody uses.' },
      { name: 'allow.merchants', label: 'Add merchants', kind: 'bool', section: 'It may', sensitive: true, hint: 'One brand for all its branches.' },
      { name: 'allow.commitments', label: 'Suggest commitments', kind: 'bool', section: 'It may', sensitive: true, hint: 'It only suggests: a payment is confirmed by you or by the checks that always applied.' },
      { name: 'send_counterparty', label: 'Send the other party’s name', kind: 'bool', section: 'What it is sent', sensitive: true, hint: 'With the end of the account number. Changing this asks for your agreement again.' },
      { name: 'skip_transfers', label: 'Leave transfers out', kind: 'bool', section: 'What it is sent', sensitive: true, hint: 'Transfers between your accounts, and payments where the bank names a party that Ledger does not know as a merchant, are never sent.' },
      { name: 'limits.daily', label: 'Transactions a day', kind: 'int', section: 'Limits', sensitive: true, hint: 'At the limit it stops and says so. Later rows then keep a shortened bank text.' },
      { name: 'limits.monthly_cost', label: 'Cost a month (US dollars)', kind: 'text', section: 'Limits', sensitive: true, hint: 'As Claude Code reports it. Your bill from Anthropic counts.' },
      { name: 'limits.session_cost', label: 'Cost of one session (US dollars)', kind: 'text', section: 'Limits', sensitive: true },
      { name: 'limits.batch', label: 'Transactions in one session', kind: 'int', section: 'Limits', sensitive: true },
      { name: 'limits.turns', label: 'Turns in one session', kind: 'int', section: 'Limits', sensitive: true },
      { name: 'limits.session_time', label: 'Longest session', kind: 'duration', section: 'Limits', sensitive: true },
    ],
  },
  {
    name: 'learning',
    prefix: 'learning.',
    title: 'Learning from your choices',
    grant: 'settings',
    summary: 'What Ledger does when you set a category on a payment of a known merchant.',
    members: [{ name: 'mode', label: 'After you set a category', kind: 'enum', options: ['automatic', 'ask', 'off'], optionLabels: ['Make a rule and tell me', 'Offer a rule', 'Change only that payment'] }],
  },
  {
    name: 'pulse',
    prefix: 'events.pulse.',
    title: 'Event publishing',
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
    title: 'MCP access',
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
    title: 'Sign-in',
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
    title: 'Where and how often',
    grant: 'settings',
    summary: 'Where a new alert is also sent, and how often Ledger checks. Each alert above has its own limit and switch.',
    members: [
      {
        name: 'channels',
        section: 'Delivery and checks',
        label: 'Also send new alerts to',
        kind: 'list',
        sensitive: true,
        hint: 'Empty keeps alerts in the app: nothing leaves this machine. The only channel is pulse, which needs Pulse publishing; it sends the kind and the object, never the message or an amount.',
      },
      { name: 'consent_horizon_days', label: 'Warn about a consent ending within (days)', kind: 'int', section: 'Delivery and checks', hint: 'A whole number from 1 to 365.' },
      { name: 'interval', label: 'Check for alerts every', kind: 'duration', section: 'Delivery and checks', hint: 'From 1m to 24h.' },
    ],
  },
  {
    name: 'jobs',
    prefix: 'jobs.',
    title: 'Job history',
    grant: 'settings',
    summary: 'How long Ledger keeps the runs of its background jobs. The newest runs of each job are always kept.',
    members: [{ name: 'retention', label: 'Keep runs for', kind: 'duration', section: 'Retention', hint: 'From 24h to 8760h.' }],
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
