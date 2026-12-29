import type { LucideIcon } from 'lucide-react'
import { Building2, Eye, EyeOff, FileCog, FolderPlus, Keyboard, KeyRound, LogOut, Monitor, Moon, Plug, Plus, ReceiptText, RefreshCw, ShieldCheck, Store, Sun, Tag, UserPlus, WalletCards } from 'lucide-react'
import { holds } from '@/lib/auth'
import type { ThemePreference } from '@/lib/theme'
import { ACCOUNT_PAGES, visibleAreas } from './nav-model'

// What the command palette and the letter shortcuts offer (ADR-0091, point 11): the pages of the shell's own navigation
// and the actions the session's grants allow. Pure data and functions, unit-tested per role.

export interface Command {
  id: string
  kind: 'page' | 'action'
  label: string
  icon: LucideIcon
  /** The area a page belongs to, when its label is not the area's own. */
  area?: string
  /** Other words a person may type for it. */
  words?: string[]
  /** The keys that do the same: ['G', 'H'] is G, then H. */
  keys?: string[]
  /** In the first two groups when nothing is typed. */
  main?: boolean
  to?: string
  search?: { tab?: string; kind?: string }
  /** The page has a button for it (`data-command` with this name), which is pressed there: see press.ts. */
  press?: string
  /** Needs the network, exactly as its button does. */
  network?: boolean
}

const PAGE_WORDS: Record<string, string[]> = {
  '/': ['overview', 'dashboard', 'balance'],
  '/month': ['paid', 'overdue', 'upcoming', 'bills'],
  '/outlook': ['forecast', 'still due'],
  '/accounts': ['balances', 'savings', 'cards'],
  '/spending': ['categories', 'budgets', 'charts', 'recurring costs'],
  '/transactions': ['payments', 'bank text', 'payee'],
  '/commitments': ['bills', 'subscriptions', 'recurring', 'rent'],
  '/matches': ['review', 'confirm', 'reject'],
  '/organisation': ['buckets', 'tags'],
  '/admin/rules': ['automatic matching'],
  '/admin/settings': ['configuration', 'preferences'],
  '/admin/bank-applications': ['enable banking'],
  '/rates': ['currency', 'conversion'],
  '/admin/users': ['people'],
  '/admin/roles': ['permissions', 'grants'],
  '/account/security': ['password', 'two-factor', 'recovery codes'],
  '/account/sessions': ['devices', 'signed in'],
  '/account/tokens': ['api keys'],
}
/** G, then this letter. Settings is the first settings page the grants allow. */
const GO: Record<string, string> = { '/': 'H', '/month': 'M', '/outlook': 'O', '/accounts': 'A', '/transactions': 'T', '/commitments': 'C', '/matches': 'R', '/organisation': 'L' }

export function commandsFor(grants: readonly string[], theme: ThemePreference, ghost = false): Command[] {
  const pages = visibleAreas(grants).flatMap((a) =>
    a.visiblePages.flatMap((p, i): Command[] => {
      const letter = a.key === 'settings' ? (i === 0 ? 'S' : undefined) : p.search ? undefined : GO[p.to]
      const page: Command = {
        id: 'page:' + p.to + (p.search ? '?' + p.search.tab : ''), kind: 'page', label: p.label, icon: a.icon, to: p.to, search: p.search,
        area: p.label === a.label ? undefined : a.label, words: p.search ? undefined : PAGE_WORDS[p.to],
        keys: letter ? ['G', letter] : undefined, main: !!letter && a.key !== 'settings' && a.key !== 'organise',
      }
      return a.key === 'accounts' ? [page, { id: 'page:/connections', kind: 'page', label: 'Bank connections', icon: Building2, area: 'Accounts', to: '/connections', words: ['reconnect', 'consent', 'refresh'] }] : [page]
    }),
  )
  const own = ACCOUNT_PAGES.map((p): Command => ({ id: 'page:' + p.to, kind: 'page', label: p.label, icon: p.to.endsWith('security') ? ShieldCheck : p.to.endsWith('tokens') ? KeyRound : Monitor, area: 'Your account', to: p.to, words: PAGE_WORDS[p.to] }))
  const act = (id: string, label: string, icon: LucideIcon, more: Partial<Command> = {}): Command => ({ id: 'do:' + id, kind: 'action', label, icon, ...more })
  // A write grant also reads (holds), so the page behind each of these opens too.
  const may = (g: string, c: Command) => (holds(grants, g) ? [c] : [])
  const actions = [
    ...may('commitments:write', act('record', 'Record a payment', ReceiptText, { main: true, network: true, keys: ['P'], to: '/', press: 'record', words: ['paid', 'mark paid', 'cash'] })),
    ...may('commitments:write', act('commitment', 'New commitment', Plus, { main: true, keys: ['N'], to: '/commitments/new', words: ['add bill', 'subscription'] })),
    ...may('connections:write', act('connect', 'Connect a bank', Plug, { main: true, network: true, to: '/connections', press: 'connect', words: ['add bank'] })),
    ...may('connections:write', act('refresh', 'Refresh all banks', RefreshCw, { main: true, network: true, to: '/accounts', press: 'refresh', words: ['fetch', 'update', 'sync'] })),
    act('keys', 'Keyboard shortcuts', Keyboard, { main: true, keys: ['?'], words: ['help'] }),
    ...may('organisation:write', act('category', 'Add category', FolderPlus, { to: '/organisation', press: 'category', words: ['new category'] })),
    ...may('organisation:write', act('label', 'Add label', Tag, { to: '/organisation', search: { kind: 'label' }, press: 'label', words: ['new label', 'tag'] })),
    ...may('organisation:write', act('bucket', 'Add bucket', WalletCards, { to: '/organisation', search: { kind: 'bucket' }, press: 'bucket', words: ['new bucket'] })),
    ...may('merchants:write', act('merchant', 'Add merchant', Store, { to: '/merchants', press: 'merchant', words: ['new merchant'] })),
    ...may('rules:write', act('rule', 'New matching rule', FileCog, { to: '/admin/rules/new', words: ['add rule'] })),
    ...may('users:write', act('user', 'Add user', UserPlus, { to: '/admin/users', press: 'user', words: ['new user', 'person'] })),
    act('token', 'Create an API token', KeyRound, { to: '/account/tokens', press: 'token', words: ['new token', 'api key'] }),
    ...(['light', 'dark', 'system'] as const).filter((t) => t !== theme).map((t) => act('theme-' + t, t === 'system' ? 'Use the system theme' : 'Use the ' + t + ' theme', { light: Sun, dark: Moon, system: Monitor }[t], { words: ['appearance', 'mode'] })),
    act('ghost', ghost ? 'Show amounts' : 'Hide amounts', ghost ? Eye : EyeOff, { words: ['ghost mode', 'privacy', 'figures', 'money'] }),
    act('sign-out', 'Sign out', LogOut, { press: 'sign-out', words: ['log out'] }),
  ]
  return [...pages, ...own, ...actions]
}

const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
const wordStart = (text: string, q: string) => {
  const t = fold(text)
  for (let i = t.indexOf(q); i >= 0; i = t.indexOf(q, i + 1)) if (i === 0 || !/[\p{L}\p{N}]/u.test(t[i - 1]!)) return i
  return -1
}
export interface Hit { c: Command; score: number; at?: [number, number][]; by?: string }

/** Every typed word starts a word of the label, of its area or of its other words. The label counts most. */
export function find(all: Command[], typed: string): Hit[] {
  const parts = fold(typed).split(/\s+/).filter(Boolean)
  return all
    .flatMap((c): Hit[] => {
      let score = 0
      let by: string | undefined
      const at: [number, number][] = []
      for (const q of parts) {
        const i = wordStart(c.label, q)
        if (i >= 0) {
          at.push([i, i + q.length])
          score = Math.max(score, i === 0 ? 0 : 1)
          continue
        }
        const w = c.words?.find((x) => wordStart(x, q) >= 0)
        if (w) by = w
        else if (!c.area || wordStart(c.area, q) < 0) return []
        score = 2
      }
      return [{ c, score, at: at.sort((a, b) => a[0] - b[0]), by }]
    })
    .sort((a, b) => a.score - b.score)
}

export interface Group { title: string; hits: Hit[] }
export function groups(all: Command[], typed: string): Group[] {
  const plain = (f: (c: Command) => boolean) => all.filter(f).map((c) => ({ c, score: 0 }))
  const hits = find(all, typed)
  const pages = hits.filter((h) => h.c.kind === 'page')
  const actions = hits.filter((h) => h.c.kind === 'action')
  const list: Group[] = typed.trim() === ''
    ? [
        { title: 'Go to', hits: plain((c) => c.kind === 'page' && !!c.main) },
        { title: 'Actions', hits: plain((c) => c.kind === 'action' && !!c.main) },
        { title: 'More pages', hits: plain((c) => c.kind === 'page' && !c.main) },
        { title: 'More actions', hits: plain((c) => c.kind === 'action' && !c.main) },
      ]
    : // The group with the best match comes first, so that Enter takes it; on a tie the pages do.
      [{ title: 'Pages', hits: pages }, { title: 'Actions', hits: actions }].sort((a, b) => (a.hits[0]?.score ?? 9) - (b.hits[0]?.score ?? 9))
  return list.filter((g) => g.hits.length > 0)
}
