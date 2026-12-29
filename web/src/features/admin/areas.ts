import type { GrantVocabulary } from '@/lib/types'

/**
 * The areas of the grant vocabulary in words, in the order the Roles matrix and the token form show them. Which areas exist
 * and what each role may do always comes from GET /grants; an area this build has no words for keeps its API name and the
 * server's description, after the others.
 */
const WORDS: Record<string, { title: string; text: string }> = {
  commitments: { title: 'Commitments', text: 'Recurring commitments: amount, schedule, dates and notes' },
  organisation: { title: 'Organisation', text: 'Categories, labels and buckets, and where they are used' },
  connections: { title: 'Bank connections', text: 'Connect, refresh and disconnect banks; accounts, balances and freshness' },
  banking: { title: 'Bank text', text: 'Raw transaction descriptions and counterparty names' },
  merchants: { title: 'Merchants', text: 'Which merchant a transaction belongs to' },
  rules: { title: 'Rules', text: 'Matching rules, which may hold bank text' },
  decisions: { title: 'Suggestions and alerts', text: 'Accept, correct, reject or revert a suggestion; dismiss an alert' },
  rates: { title: 'Exchange rates', text: 'Cached rates, and asking for fresh ones' },
  jobs: { title: 'Background jobs', text: 'What ran and its log, and starting a job by hand' },
  settings: { title: 'Settings', text: 'Runtime settings and where each value comes from' },
  integrations: { title: 'Integrations', text: 'Integration settings and secrets, which are write-only' },
  users: { title: 'Users', text: 'Accounts, their roles and whether they are disabled' },
  tokens: { title: 'All API tokens', text: 'List and revoke every user’s tokens, never the tokens themselves' },
  audit: { title: 'Audit log', text: 'Security-relevant changes and corrections' },
}
const ORDER = Object.keys(WORDS)

export interface Area {
  /** The API name, as in a grant ("commitments:read"). */
  name: string
  title: string
  text: string
  /** Whether this build has words for it; otherwise title is the API name. */
  known: boolean
  actions: ('read' | 'write')[]
}

export function areasOf(v: GrantVocabulary): Area[] {
  const rank = (n: string) => (ORDER.includes(n) ? ORDER.indexOf(n) : ORDER.length)
  return v.resources
    .map((r) => ({ name: r.name, title: WORDS[r.name]?.title ?? r.name, text: WORDS[r.name]?.text ?? r.description, known: r.name in WORDS, actions: r.actions }))
    .sort((a, b) => rank(a.name) - rank(b.name))
}

const ROLE_NAMES: Record<string, string> = { administrator: 'Administrator', 'read-only': 'Read-only' }
export const roleName = (role: string) => ROLE_NAMES[role] ?? role
