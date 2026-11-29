// What the UI knows about each general settings group: titles, the members and how to edit them. The server owns the
// values, sources, validation and access; this table only says how to present them (internal/httpapi/openapi.yaml lists
// the same members, and the sensitive ones in x-ledger-sensitive-members).
export type Kind = 'bool' | 'text' | 'url' | 'duration' | 'int' | 'enum' | 'zone' | 'pem' | 'secret' | 'secret-multiline'

export interface MemberDef {
  /** The member's name in the representation and in a merge patch (dotted names are flat). */
  name: string
  label: string
  kind: Kind
  hint?: string
  /** A sensitive write: it asks for a recent sign-in (ADR-0066 point 19). */
  sensitive?: boolean
  options?: string[]
}

export interface GroupDef {
  name: string
  title: string
  /** The configuration key prefix of the members, which validation errors name (ADR-0066 point 9). */
  prefix: string
  /** The grant resource the group needs, for reading and for writing. */
  grant: 'settings' | 'integrations'
  summary: string
  /** A caution shown above the form. */
  caution?: string
  members: MemberDef[]
}

const DURATION = 'A duration with a unit, such as 30s, 15m or 6h.'

export const GROUPS: GroupDef[] = [
  {
    name: 'reporting',
    prefix: 'reporting.',
    title: 'Reporting',
    grant: 'settings',
    summary: 'The time zone that decides which day and month a due date belongs to, and the currency totals are converted to.',
    caution:
      'Changing the reporting zone reclassifies due dates and the monthly views. It needs your explicit confirmation, and it is recorded in the audit log.',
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
      { name: 'redirect_url', label: 'Redirect URL', kind: 'url', sensitive: true, hint: 'Where the bank sends you back after consent.' },
      { name: 'consent_ttl', label: 'Consent lifetime', kind: 'duration', hint: DURATION },
      { name: 'stale_after', label: 'Treat data as stale after', kind: 'duration', hint: DURATION },
      { name: 'refresh.enabled', label: 'Refresh automatically', kind: 'bool' },
      { name: 'refresh.interval', label: 'Refresh interval', kind: 'duration', hint: DURATION },
      { name: 'refresh.request_cooldown', label: 'Cool-down between refresh requests', kind: 'duration', hint: DURATION },
      { name: 'refresh.max_backoff', label: 'Longest wait after failures', kind: 'duration', hint: DURATION },
      { name: 'enable_banking.base_url', label: 'Enable Banking API address', kind: 'url', sensitive: true, hint: 'The default address of the Enable Banking API for every application.' },
    ],
  },
  {
    name: 'rates',
    prefix: 'rates.',
    title: 'Exchange rates',
    grant: 'settings',
    summary: 'The exchange-rate provider and how fresh its cached rates must be. A stale rate is never used in a converted total.',
    members: [
      { name: 'enabled', label: 'Fetch exchange rates', kind: 'bool' },
      { name: 'base_url', label: 'Provider address', kind: 'url', sensitive: true },
      { name: 'source', label: 'Rate source', kind: 'text' },
      { name: 'refresh_interval', label: 'Refresh interval', kind: 'duration', hint: DURATION },
      { name: 'stale_after', label: 'Treat rates as stale after', kind: 'duration', hint: DURATION },
      { name: 'timeout', label: 'Request timeout', kind: 'duration', hint: DURATION },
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
      { name: 'enabled', label: 'Ask the remote service', kind: 'bool', sensitive: true },
      { name: 'url', label: 'Service address', kind: 'url', sensitive: true },
      { name: 'api_key', label: 'API key', kind: 'secret', sensitive: true },
      { name: 'country', label: 'Country', kind: 'text', sensitive: true },
      { name: 'timeout', label: 'Request timeout', kind: 'duration', sensitive: true, hint: DURATION },
      { name: 'attribution', label: 'Attribution text', kind: 'text', sensitive: true },
      { name: 'store_logo_ref', label: 'Keep a reference to the merchant logo', kind: 'bool', sensitive: true },
      { name: 'retention', label: 'Keep answers for', kind: 'duration', sensitive: true, hint: DURATION },
    ],
  },
  {
    name: 'pulse',
    prefix: 'events.pulse.',
    title: 'Pulse events',
    grant: 'integrations',
    summary: 'Optional publishing of Ledger events to a Pulse server. Changing a connection setting reconnects at once.',
    members: [
      { name: 'enabled', label: 'Publish events', kind: 'bool', sensitive: true },
      { name: 'url', label: 'Pulse server address', kind: 'url', sensitive: true },
      { name: 'source', label: 'Event source', kind: 'text', sensitive: true },
      { name: 'name', label: 'Client name', kind: 'text', sensitive: true },
      { name: 'creds', label: 'Credentials (.creds content)', kind: 'secret-multiline', sensitive: true },
      { name: 'ca_pem', label: 'Extra CA certificate (PEM)', kind: 'pem', sensitive: true, hint: 'Optional. A public certificate to trust for the Pulse server.' },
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

export const groupDef = (name: string) => GROUPS.find((g) => g.name === name)
