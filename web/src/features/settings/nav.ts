import type { LucideIcon } from 'lucide-react'
import {
  Bell, Bot, CalendarClock, Coins, Fingerprint, KeyRound, Landmark, ListChecks, LogIn, Plug, Radio, ScrollText, Server, ShieldCheck, Store, Target, Ticket, Users, WandSparkles,
} from 'lucide-react'
import { holds } from '@/lib/auth'

// Settings is one list in groups (ADR-0125, point 1). This is the only table of its pages: the side list, the phone's
// page, the command palette and the redirects from the old addresses all read it.

export interface SettingsPage {
  to: string
  label: string
  icon: LucideIcon
  /** Shown when the person holds any of these. */
  grants: string[]
  /** The runtime settings groups the page holds, for what the list says about them (failed, restart, pinned). */
  groups?: string[]
  /** A form: its column does not stretch over the whole width. */
  narrow?: boolean
  /** Other words a person may type for it. */
  words: string[]
  /** What it is about, where the phone's list has no present value to show. */
  text: string
  /** The addresses it had before ADR-0125. */
  old?: string[]
}

export const SETTINGS_GROUPS: { title: string; pages: SettingsPage[] }[] = [
  {
    title: 'Money and banks',
    pages: [
      { to: '/settings/currency', label: 'Currency and time zone', icon: CalendarClock, grants: ['settings:read'], groups: ['reporting'], narrow: true, words: ['reporting', 'zone', 'totals'], text: 'Time zone and currency of every total', old: ['/admin/settings/reporting'] },
      { to: '/settings/account-purposes', label: 'Account purposes', icon: Target, grants: ['connections:read'], words: ['purposes', 'balance', 'accounts'], text: 'Which accounts count in Balance', old: ['/admin/settings/purposes'] },
      { to: '/settings/bank-refresh', label: 'Bank refresh', icon: Landmark, grants: ['settings:read'], groups: ['banking'], narrow: true, words: ['banking', 'consent', 'stale'], text: 'Consent, refresh and freshness', old: ['/admin/settings/banking'] },
      { to: '/settings/bank-applications', label: 'Bank applications', icon: KeyRound, grants: ['connections:read'], words: ['enable banking', 'keys'], text: 'Enable Banking applications and keys', old: ['/admin/bank-applications'] },
      { to: '/settings/exchange-rates', label: 'Exchange rates', icon: Coins, grants: ['rates:read', 'settings:read'], groups: ['rates'], words: ['currency', 'conversion', 'frankfurter'], text: 'Cached rates and where they come from', old: ['/rates', '/admin/settings/rates'] },
    ],
  },
  {
    title: 'Sorting',
    pages: [
      { to: '/settings/assistant', label: 'Assistant', icon: WandSparkles, grants: ['integrations:read', 'settings:read'], groups: ['assistant', 'learning'], narrow: true, words: ['claude', 'sorting', 'consent', 'learning', 'categories'], text: 'Who sorts your transactions, and its limits', old: ['/admin/settings/assistant', '/admin/settings/learning'] },
      { to: '/settings/merchants', label: 'Merchants and logos', icon: Store, grants: ['integrations:read', 'settings:read'], groups: ['merchant_enrichment', 'logos', 'appearance'], narrow: true, words: ['enrichment', 'icons', 'logos', 'appearance'], text: 'Where names and logos come from', old: ['/admin/settings/merchant_enrichment', '/admin/settings/logos', '/admin/settings/appearance'] },
      { to: '/settings/model-providers', label: 'Other model providers', icon: Bot, grants: ['integrations:read'], words: ['decision', 'suggestions', 'consent', 'model'], text: 'Optional model suggestions and consent', old: ['/settings/decisions'] },
    ],
  },
  {
    title: 'What Ledger does',
    pages: [
      { to: '/settings/jobs', label: 'Background jobs', icon: ListChecks, grants: ['jobs:read'], groups: ['jobs'], words: ['jobs', 'runs', 'log', 'schedule'], text: 'What ran, its log and when it runs next' },
      { to: '/settings/alerts', label: 'Alerts', icon: Bell, grants: ['settings:read'], groups: ['alerts'], words: ['warnings', 'notifications'], text: 'When Ledger tells you something, and where', old: ['/admin/settings/alerts'] },
      { to: '/settings/events', label: 'Event publishing', icon: Radio, grants: ['integrations:read'], groups: ['pulse'], narrow: true, words: ['pulse', 'nats'], text: 'Publishing events to a Pulse server', old: ['/admin/settings/pulse'] },
    ],
  },
  {
    title: 'People and access',
    pages: [
      { to: '/settings/users', label: 'Users', icon: Users, grants: ['users:read'], words: ['accounts', 'people'], text: 'Who can sign in, and as what', old: ['/admin/users'] },
      { to: '/settings/roles', label: 'Roles', icon: ShieldCheck, grants: ['users:read'], words: ['grants', 'permissions'], text: 'What each role may read and change', old: ['/admin/roles'] },
      { to: '/settings/sign-in', label: 'Sign-in', icon: LogIn, grants: ['settings:read'], groups: ['auth'], narrow: true, words: ['password', 'two-factor', 'sessions'], text: 'Passwords, two-factor, session length', old: ['/admin/settings/auth'] },
      { to: '/settings/sso', label: 'Single sign-on', icon: Fingerprint, grants: ['settings:read'], groups: ['oidc'], narrow: true, words: ['oidc', 'openid'], text: 'An optional OpenID Connect provider', old: ['/admin/settings/oidc'] },
      { to: '/settings/api-tokens', label: 'API tokens', icon: Ticket, grants: ['tokens:read'], words: ['all tokens'], text: 'Every user’s tokens', old: ['/admin/tokens'] },
      { to: '/settings/mcp', label: 'MCP access', icon: Plug, grants: ['settings:read'], groups: ['mcp'], narrow: true, words: ['assistant', 'model context protocol'], text: 'Access for assistants, and its limits', old: ['/admin/settings/mcp'] },
    ],
  },
  {
    title: 'This installation',
    pages: [
      { to: '/settings/logging', label: 'Logging', icon: ScrollText, grants: ['settings:read'], groups: ['logging'], narrow: true, words: ['log level'], text: 'How much Ledger logs', old: ['/admin/settings/logging'] },
      { to: '/settings/deployment', label: 'Deployment', icon: Server, grants: ['settings:read'], words: ['configuration', 'listen', 'database'], text: 'Read-only: what only your configuration changes', old: ['/admin/settings/deployment'] },
    ],
  },
]

export const SETTINGS_PAGES = SETTINGS_GROUPS.flatMap((g) => g.pages)

export const maySee = (page: Pick<SettingsPage, 'grants'>, grants: readonly string[] | undefined) => page.grants.some((g) => holds(grants, g))

/** The groups the grants show, each with its visible pages. */
export const visibleSettings = (grants: readonly string[] | undefined) =>
  SETTINGS_GROUPS.map((g) => ({ ...g, pages: g.pages.filter((p) => maySee(p, grants)) })).filter((g) => g.pages.length > 0)
