import type { LucideIcon } from 'lucide-react'
import { ArrowLeftRight, CalendarDays, ChartColumn, House, Inbox, Landmark, Repeat, Settings, Tags, TrendingUp } from 'lucide-react'
import { holds } from '@/lib/auth'

// The information architecture of the shell (spec v2 1.1): one rail item per top-level area, the routes on which it is
// the current place, and the grants that show it. Pure data and functions, so every role's navigation is unit-tested.

export interface AreaPage {
  to: string
  /** A page that is a tab of another route's screen (Review › Alerts is /suggestions?tab=alerts). */
  search?: { tab: string }
  label: string
  /** Shown only when this returns true for the grants. */
  visible: (grants: readonly string[]) => boolean
}

export interface Area {
  key: 'home' | 'month' | 'outlook' | 'spending' | 'accounts' | 'transactions' | 'commitments' | 'review' | 'organise' | 'settings'
  /** The visible label; it is also the link's accessible name (WCAG 2.5.3) and the e2e selector. */
  label: string
  icon: LucideIcon
  /** The routes on which this area is current. Matched against the pathname, without a trailing slash. */
  active: RegExp
  /** The pages of the area, in order; the rail item links to the first one the grants allow. */
  pages: AreaPage[]
  /** The rail foot (Settings) instead of the main list. */
  foot?: boolean
}

const always = () => true
const can = (grant: string) => (grants: readonly string[]) => holds(grants, grant)

export const AREAS: Area[] = [
  { key: 'home', label: 'Home', icon: House, active: /^\/$/, pages: [{ to: '/', label: 'Home', visible: always }] },
  { key: 'month', label: 'Month', icon: CalendarDays, active: /^\/month$/, pages: [{ to: '/month', label: 'Month', visible: always }] },
  { key: 'outlook', label: 'Outlook', icon: TrendingUp, active: /^\/outlook$/, pages: [{ to: '/outlook', label: 'Outlook', visible: always }] },
  {
    key: 'spending',
    label: 'Spending',
    icon: ChartColumn,
    active: /^\/spending(\/.*)?$/,
    pages: [{ to: '/spending', label: 'Spending', visible: (g) => holds(g, 'connections:read') && holds(g, 'organisation:read') }],
  },
  {
    key: 'accounts',
    label: 'Accounts',
    icon: Landmark,
    active: /^\/(accounts(\/[^/]+)?|connections(\/callback)?)$/,
    pages: [{ to: '/accounts', label: 'Accounts', visible: can('connections:read') }],
  },
  {
    key: 'transactions',
    label: 'Transactions',
    icon: ArrowLeftRight,
    active: /^\/transactions(\/[^/]+)?$/,
    pages: [{ to: '/transactions', label: 'Transactions', visible: can('connections:read') }],
  },
  {
    key: 'commitments',
    label: 'Commitments',
    icon: Repeat,
    active: /^\/commitments(\/[^/]+(\/contract)?)?$/,
    pages: [{ to: '/commitments', label: 'Commitments', visible: can('commitments:read') }],
  },
  {
    key: 'review',
    label: 'Review',
    icon: Inbox,
    active: /^\/(assistant(\/rules)?|matches|suggestions)$/,
    pages: [
      { to: '/assistant', label: 'Assistant', visible: (g) => holds(g, 'sorting:read') && holds(g, 'banking:read') },
      { to: '/matches', label: 'Payment matches', visible: always },
      { to: '/suggestions', label: 'Suggestions', visible: can('decisions:read') },
      { to: '/suggestions', search: { tab: 'alerts' }, label: 'Alerts', visible: can('decisions:read') },
    ],
  },
  {
    key: 'organise',
    label: 'Organise',
    icon: Tags,
    active: /^\/(organisation|merchants(\/[^/]+)?|admin\/rules(\/.*)?)$/,
    pages: [
      { to: '/organisation', label: 'Categories & labels', visible: can('organisation:read') },
      { to: '/merchants', label: 'Merchants', visible: can('merchants:read') },
      { to: '/admin/rules', label: 'Matching rules', visible: can('rules:read') },
    ],
  },
  {
    key: 'settings',
    label: 'Settings',
    icon: Settings,
    foot: true,
    active: /^\/(admin\/settings(\/.*)?|settings\/decisions|admin\/bank-applications|rates|admin\/users|admin\/roles|admin\/tokens)$/,
    pages: [
      { to: '/admin/settings', label: 'Runtime settings', visible: (g) => holds(g, 'settings:read') || holds(g, 'integrations:read') },
      { to: '/admin/settings/purposes', label: 'Purposes', visible: can('connections:read') },
      { to: '/admin/bank-applications', label: 'Bank applications', visible: can('connections:read') },
      { to: '/rates', label: 'Exchange rates', visible: can('rates:read') },
      { to: '/settings/decisions', label: 'Decision settings', visible: can('integrations:read') },
      { to: '/admin/users', label: 'Users', visible: can('users:read') },
      { to: '/admin/roles', label: 'Roles', visible: can('users:read') },
      { to: '/admin/tokens', label: 'All API tokens', visible: can('tokens:read') },
    ],
  },
]

/** The account pages in the avatar menu (and the More sheet), open to every signed-in user. */
export const ACCOUNT_PAGES = [
  { to: '/account/security', label: 'Security' },
  { to: '/account/sessions', label: 'Sessions' },
  { to: '/account/tokens', label: 'Your API tokens' },
] as const

export interface VisibleArea extends Area {
  /** Where the rail item leads: the first page the grants allow. */
  to: string
  visiblePages: AreaPage[]
}

/** The areas the grants show, each with its visible pages. An area whose pages are all hidden is left out. */
export function visibleAreas(grants: readonly string[] | undefined): VisibleArea[] {
  const g = grants ?? []
  return AREAS.flatMap((a) => {
    const visiblePages = a.pages.filter((p) => p.visible(g))
    return visiblePages.length ? [{ ...a, to: visiblePages[0]!.to, visiblePages }] : []
  })
}

const clean = (pathname: string) => (pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname)

/** The area current on this pathname, if any. */
export function activeArea(pathname: string): Area['key'] | undefined {
  const p = clean(pathname)
  return AREAS.find((a) => a.active.test(p))?.key
}

/** The phone tabs: Home, Spending, Transactions, Month (ADR-0124), with Accounts, Outlook and Commitments filling a hidden slot. */
export function phoneTabs(areas: VisibleArea[]): VisibleArea[] {
  const byKey = new Map(areas.map((a) => [a.key, a]))
  const main = (['home', 'spending', 'transactions', 'month'] as const).flatMap((k) => (byKey.has(k) ? [byKey.get(k)!] : []))
  const fill = (['accounts', 'outlook', 'commitments'] as const).flatMap((k) => (byKey.has(k) ? [byKey.get(k)!] : []))
  const tabs = [...main, ...fill].slice(0, 4)
  // Keep the order (Home, Spending, Transactions, Month) and put any filler after it.
  return tabs
}

/** Everything the More sheet lists: the areas that are not tabs. */
export function moreAreas(areas: VisibleArea[]): VisibleArea[] {
  const tabs = new Set(phoneTabs(areas).map((a) => a.key))
  return areas.filter((a) => !tabs.has(a.key))
}

// The document title of each route ("<Page> - Ledger"), unique per route (spec v2 8, S2b). Dynamic routes name the kind
// of page, not the record, so no bank or personal text reaches the browser history or the tab strip.
const TITLES: [RegExp, string][] = [
  [/^\/$/, 'Home'],
  [/^\/month$/, 'Month'],
  [/^\/outlook$/, 'Outlook'],
  [/^\/spending$/, 'Spending'],
  [/^\/spending\/budgets$/, 'Budgets'],
  [/^\/spending\/recurring$/, 'Recurring costs'],
  [/^\/spending\/by$/, 'Spending breakdown'],
  [/^\/spending\/(category|label|merchant)\/[^/]+$/, 'Spending detail'],
  [/^\/accounts$/, 'Accounts'],
  [/^\/accounts\/[^/]+$/, 'Account'],
  [/^\/transactions$/, 'Transactions'],
  [/^\/transactions\/[^/]+$/, 'Transaction'],
  [/^\/connections$/, 'Bank connections'],
  [/^\/connections\/callback$/, 'Connecting a bank'],
  [/^\/commitments$/, 'Commitments'],
  [/^\/commitments\/new$/, 'New commitment'],
  [/^\/commitments\/[^/]+$/, 'Commitment'],
  [/^\/commitments\/[^/]+\/contract$/, 'Contract'],
  [/^\/matches$/, 'Payment matches'],
  [/^\/suggestions$/, 'Suggestions and alerts'],
  [/^\/organisation$/, 'Categories & labels'],
  [/^\/merchants$/, 'Merchants'],
  [/^\/merchants\/[^/]+$/, 'Merchant'],
  [/^\/admin\/rules$/, 'Matching rules'],
  [/^\/admin\/rules\/new$/, 'New matching rule'],
  [/^\/admin\/rules\/[^/]+$/, 'Matching rule'],
  [/^\/admin\/settings$/, 'Settings'],
  [/^\/admin\/settings\/deployment$/, 'Deployment settings'],
  [/^\/admin\/settings\/purposes$/, 'Account purposes'],
  [/^\/admin\/settings\/[^/]+$/, 'Settings group'],
  [/^\/settings\/decisions$/, 'Decision settings'],
  [/^\/admin\/bank-applications$/, 'Bank applications'],
  [/^\/rates$/, 'Exchange rates'],
  [/^\/admin\/users$/, 'Users'],
  [/^\/admin\/roles$/, 'Roles'],
  [/^\/admin\/tokens$/, 'All API tokens'],
  [/^\/account\/security$/, 'Account security'],
  [/^\/account\/sessions$/, 'Sessions'],
  [/^\/account\/tokens$/, 'Your API tokens'],
  [/^\/design$/, 'Design system'],
  [/^\/sign-in$/, 'Sign in'],
]

/** Every route pattern with a title, for the uniqueness test. */
export const ROUTE_TITLES: readonly (readonly [RegExp, string])[] = TITLES

/** "<Page> - Ledger" for the pathname; an address that matches no route is "Page not found". */
export function documentTitle(pathname: string): string {
  // Routes match whatever the letter case, so the titles do too.
  const p = clean(pathname).toLowerCase()
  const page = TITLES.find(([re]) => re.test(p))?.[1] ?? 'Page not found'
  return `${page} - Ledger`
}
