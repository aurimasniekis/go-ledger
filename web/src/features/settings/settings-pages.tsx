import { useState, type ComponentType, type ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import {
  ArrowLeftRight, Bell, CalendarClock, ChevronRight, Clock, Coins, Fingerprint, GraduationCap, Image as ImageIcon, KeyRound, Landmark, ListTree, Lock, LogIn, Palette, Plug, Radio, ScrollText, Search, Server, ShieldCheck, Sparkles, Store, Target, Ticket, Users, WandSparkles,
} from 'lucide-react'
import { holds, useMe } from '@/lib/auth'
import { cn } from '@/lib/utils'
import { AboutThis } from '@/components/about-this'
import { Breadcrumb } from '@/components/breadcrumb'
import { Card, Section } from '@/components/card'
import { DateText } from '@/components/formatted'
import { PageHeader } from '@/components/page-header'
import { QueryState } from '@/components/query-state'
import { RelativeTime } from '@/components/relative-time'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useRatesStatus } from '@/features/rates/api'
import { useDeploymentSettings, useSettingsList } from './api'
import { groupDef } from './registry'
import { Band } from '@/components/band'
import { Flag, SourceChip, wholeSignOn } from './shared'
import type { DeploymentSetting, SettingsGroupSummary } from './types'

type IconType = ComponentType<{ className?: string; 'aria-hidden'?: boolean }>
interface IndexRow {
  to: string
  title: string
  text: string
  icon: IconType
  /** A runtime group: shown when GET /settings lists it. */
  group?: string
  /** Any other page: shown with this read grant. */
  grant?: string
}
const group = (name: string, text: string, icon: IconType): IndexRow => ({ to: '/admin/settings/' + name, group: name, title: groupDef(name)!.title, text, icon })

/** The Settings index (ADR-0108): every settings page, by what it is about. */
export const INDEX_CARDS: [string, IndexRow[]][] = [
  ['Money and banks', [
    group('reporting', 'Time zone and currency of every total', CalendarClock),
    { to: '/admin/settings/purposes', title: 'Purposes', text: 'Which accounts count in Balance', icon: Target, grant: 'connections:read' },
    group('banking', 'Consent, refresh and freshness', Landmark),
    { to: '/admin/bank-applications', title: 'Bank applications', text: 'Enable Banking applications and keys', icon: KeyRound, grant: 'connections:read' },
    { to: '/rates', title: 'Exchange rates', text: 'Cached rates and their age', icon: Coins, grant: 'rates:read' },
    group('rates', 'Where rates come from, when they go stale', ArrowLeftRight),
    group('appearance', 'Icons of categories and labels', Palette),
  ]],
  ['People and access', [
    { to: '/admin/users', title: 'Users', text: 'Who can sign in, and as what', icon: Users, grant: 'users:read' },
    { to: '/admin/roles', title: 'Roles', text: 'What each role may read and change', icon: ShieldCheck, grant: 'users:read' },
    group('auth', 'Passwords, two-factor, session length', LogIn),
    group('oidc', 'An optional OpenID Connect provider', Fingerprint),
    { to: '/admin/tokens', title: 'All API tokens', text: 'Every user’s tokens', icon: Ticket, grant: 'tokens:read' },
  ]],
  ['Automation and integrations', [
    group('assistant', 'Names and sorts your transactions', WandSparkles),
    group('learning', 'What a corrected category teaches Ledger', GraduationCap),
    { to: '/settings/decisions', title: 'Decision settings', text: 'Optional model suggestions and consent', icon: Sparkles, grant: 'integrations:read' },
    group('merchant_enrichment', 'An optional remote merchant service', Store),
    group('logos', 'Pictures of the shops you pay', ImageIcon),
    group('alerts', 'When Ledger warns you, and where', Bell),
    group('pulse', 'Publishing events to a Pulse server', Radio),
    group('mcp', 'Access for assistants, and its limits', Plug),
    group('logging', 'How much Ledger logs', ScrollText),
  ]],
]

const LINK = 'flex min-h-14 items-center gap-3 px-4 hover:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring sm:px-5'
const RowIcon = ({ icon: Icon }: { icon: IconType }) => <Icon aria-hidden className="size-4.5 shrink-0 text-muted-foreground @max-[15rem]:hidden" />
/** Gives way, like the icon, when the text would have to break inside a word (320 px at 200 % text). */
const Chevron = () => <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground @max-[10rem]:hidden" />

/** One page of Settings as a link. It speaks up only for an exception; a healthy row says nothing about its state. */
function Row({ row, meta, flags }: { row: IndexRow; meta?: ReactNode; flags: ReactNode[] }) {
  return (
    <li>
      <Link to={row.to} className={cn(LINK, 'py-2.5')}>
        <RowIcon icon={row.icon} />
        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
          <span className="flex flex-wrap items-baseline justify-between gap-x-3">
            <span className="text-sm font-medium">{wholeSignOn(row.title)}</span>
            {/* Beside the name when the card has 24rem, on its own line below that. */}
            {meta && <span className="text-xs text-muted-foreground @max-[24rem]:hidden">{meta}</span>}
          </span>
          <span className="block text-xs text-muted-foreground">{row.text}</span>
          {meta && <span className="block text-xs text-muted-foreground @min-[24rem]:hidden">{meta}</span>}
          {flags.length > 0 && <span className="mt-1.5 flex flex-wrap gap-1.5">{flags}</span>}
        </span>
        <Chevron />
      </Link>
    </li>
  )
}

function IndexCards({ items }: { items: SettingsGroupSummary[] }) {
  const me = useMe()
  const grants = me.data?.grants
  const rates = useRatesStatus(holds(grants, 'rates:read'))
  const byGroup = new Map(items.map((i) => [i.group, i]))
  const cards = INDEX_CARDS.map(([title, rows]) => [title, rows.filter((r) => (r.group ? byGroup.has(r.group) : holds(grants, r.grant!)))] as const).filter(([, rows]) => rows.length > 0)
  const deployment = holds(grants, 'settings:read')
  if (me.data && cards.length === 0 && !deployment) return <p className="text-sm text-muted-foreground">You can read none of the settings.</p>
  return (
    <>
      <div className="grid items-start gap-4 lg:grid-cols-2 xl:grid-cols-3">
        {cards.map(([title, rows]) => (
          <Section key={title} title={title} flush>
            <ul className="@container divide-y divide-border border-t border-border [&>li:last-child>a]:rounded-b-card">
              {rows.map((r) => {
                const s = r.group ? byGroup.get(r.group) : undefined
                const isRates = r.to === '/rates'
                const refreshed = isRates ? rates.data?.last_success_at : undefined
                const flags: ReactNode[] = []
                if (s?.apply_state.state === 'failed') flags.push(<Flag key="failed" tone="error">Not applied</Flag>)
                if (s?.apply_state.state === 'restart_required') flags.push(<Flag key="restart" tone="stale" icon={Clock}>Restart needed</Flag>)
                if (isRates && rates.data?.last_run?.outcome === 'failed') flags.push(<Flag key="rates" tone="error">Last refresh failed</Flag>)
                if (s?.pinned) flags.push(<Flag key="pinned" tone="neutral" icon={Lock}>Some values pinned</Flag>)
                return (
                  <Row
                    key={r.to}
                    row={r}
                    meta={
                      s?.updated_at ? <>Changed <DateText value={new Date(s.updated_at).toISOString().slice(0, 10)} /></>
                      : refreshed ? <>Refreshed <RelativeTime value={refreshed} /></>
                      : isRates && rates.isError ? 'Refresh time not loaded'
                      : undefined
                    }
                    flags={flags}
                  />
                )
              })}
            </ul>
          </Section>
        ))}
      </div>
      {deployment && (
        <Card className="@container mt-4">
          <Link to="/admin/settings/deployment" className={cn(LINK, 'rounded-card py-3')}>
            <RowIcon icon={Server} />
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
              <span className="block text-sm font-medium">Deployment</span>
              <span className="block text-xs text-muted-foreground">
                Listeners, database path and secret files. Read-only here: only your configuration changes them, and they need a restart.
              </span>
            </span>
            <Chevron />
          </Link>
        </Card>
      )}
    </>
  )
}

/** The way in to every settings page, in three cards by subject. Exceptions only: a failed apply is also told above the cards. */
export function SettingsIndexPage() {
  const q = useSettingsList()
  return (
    <div>
      <PageHeader title="Settings" description="Changes apply when you save them. Pinned values are set by your configuration and change only there." />
      <QueryState query={q} label="settings" stamp="none">
        {(items) => (
          <div>
            {items.filter((i) => i.apply_state.state === 'failed' && groupDef(i.group)).map((i) => {
              const title = groupDef(i.group)!.title
              return (
                <Band
                  key={i.group}
                  title={`${title}: the last change is stored but not applied`}
                  action={
                    <Button asChild variant="outline" size="sm" className="h-auto min-h-8 max-w-full bg-surface py-1 whitespace-normal text-foreground">
                      <Link to="/admin/settings/$group" params={{ group: i.group }}>Open {title}</Link>
                    </Button>
                  }
                >
                  What these settings control may be off until this is repaired.
                </Band>
              )
            })}
            <IndexCards items={items} />
          </div>
        )}
      </QueryState>
      {/* The other pages do not depend on the groups, so they stay reachable when the groups could not be read. */}
      {q.data === undefined && q.isError && <div className="mt-4"><IndexCards items={[]} /></div>}
    </div>
  )
}

const SECTIONS: [string, (key: string) => boolean][] = [
  ['HTTP server', (k) => k.startsWith('http.')],
  ['Database and logging', (k) => k.startsWith('database.') || k.startsWith('log.')],
  ['Encryption key', (k) => k.startsWith('kek.')],
  // Everything else: the keys that name a secret file and the configured bank applications.
  ['Secret files and applications', () => true],
]
function deploymentSections(items: DeploymentSetting[]): [string, DeploymentSetting[]][] {
  const bySection = new Map<string, DeploymentSetting[]>(SECTIONS.map(([name]) => [name, []]))
  for (const s of items) bySection.get(SECTIONS.find(([, has]) => has(s.key))![0])!.push(s)
  return [...bySection].filter(([, keys]) => keys.length > 0)
}

const TH = 'px-3 py-2 text-left text-label font-semibold text-muted-foreground first:pl-5 last:pr-5'
const TD = 'px-3 py-2 align-middle first:pl-5 last:pr-5'

function DeploymentValue({ s }: { s: DeploymentSetting }) {
  if (s.value === undefined) return <span className="text-muted-foreground">{s.set ? 'Set, not shown' : 'Not set'}</span>
  const text = Array.isArray(s.value) ? s.value.join(', ') : String(s.value ?? '')
  return text === '' ? <span className="text-muted-foreground">Empty</span> : <span className="font-mono text-xs [overflow-wrap:anywhere]">{text}</span>
}

function DeploymentKeys({ items }: { items: DeploymentSetting[] }) {
  const [find, setFind] = useState('')
  const wanted = find.trim().toLowerCase()
  const sections = deploymentSections(items.filter((s) => s.key.toLowerCase().includes(wanted)))
  const count = sections.reduce((n, [, keys]) => n + keys.length, 0)
  return (
    <Card>
      <div className="flex flex-wrap items-center gap-x-4 px-4 py-3 sm:px-5">
        <label className="relative block w-full max-w-sm">
          <span className="sr-only">Find a key</span>
          <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input type="search" placeholder="Find a key" className="pl-9" autoCapitalize="none" autoComplete="off" spellCheck={false} value={find} onChange={(e) => setFind(e.target.value)} />
        </label>
        <p role="status" className="text-xs text-muted-foreground max-sm:not-empty:pt-2">{wanted ? `${count} of ${items.length} keys` : ''}</p>
      </div>
      {count === 0 ? (
        <p className="border-t border-border px-4 py-6 text-center text-sm text-muted-foreground [overflow-wrap:anywhere] sm:px-5">{wanted ? <>No key contains “{find.trim()}”.</> : 'No deployment settings.'}</p>
      ) : (
        <>
          <table className="w-full table-fixed border-t border-border text-sm max-lg:hidden">
            <caption className="sr-only">Deployment settings and where each value comes from</caption>
            <colgroup>
              <col className="w-[42%]" />
              <col />
              <col className="w-44" />
            </colgroup>
            <thead>
              <tr>
                <th scope="col" className={TH}>Key</th>
                <th scope="col" className={TH}>Value</th>
                <th scope="col" className={TH}>Source</th>
              </tr>
            </thead>
            {sections.map(([name, keys]) => (
              <tbody key={name}>
                <tr className="border-t border-border bg-muted">
                  <th scope="rowgroup" colSpan={3} className="px-5 py-1.5 text-left text-label font-semibold">{name}</th>
                </tr>
                {keys.map((s) => (
                  <tr key={s.key} className="border-t border-border">
                    <th scope="row" className={cn(TD, 'text-left font-mono text-xs font-normal [overflow-wrap:anywhere]')}>{s.key}</th>
                    <td className={TD}><DeploymentValue s={s} /></td>
                    <td className={TD}><SourceChip source={s.source} plain /></td>
                  </tr>
                ))}
              </tbody>
            ))}
          </table>
          <div className="lg:hidden" data-testid="deployment-list">
            {sections.map(([name, keys]) => (
              <section key={name} aria-label={name}>
                <h2 className="flex items-center gap-2 border-t border-border bg-muted px-4 py-2 text-label font-semibold sm:px-5">
                  <ListTree aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                  {name}
                </h2>
                <ul className="divide-y divide-border border-t border-border">
                  {keys.map((s) => (
                    <li key={s.key} className="px-4 py-2.5 sm:px-5">
                      <p className="font-mono text-xs [overflow-wrap:anywhere]">{s.key}</p>
                      <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-sm">
                        <span className="min-w-0"><DeploymentValue s={s} /></span>
                        <SourceChip source={s.source} plain />
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        </>
      )}
    </Card>
  )
}

/** The configuration-only keys, read-only (ADR-0066 point 2). Secrets, file paths and application identifiers are shown as set or unset only. */
export function DeploymentSettingsPage() {
  const q = useDeploymentSettings()
  return (
    <div>
      <Breadcrumb>
        <Link to="/admin/settings">Settings</Link>
      </Breadcrumb>
      <PageHeader title="Deployment" description="Read-only. These keys are set by flags, the environment, a .env file or the YAML file, and need a restart to change." />
      <QueryState query={q} label="deployment settings" stamp="none">{(items) => <DeploymentKeys items={items} />}</QueryState>
      <AboutThis summary="Why some values are not shown" className="mt-4">
        <p>Secrets, the paths of secret files and application identifiers say only whether they are set.</p>
      </AboutThis>
    </div>
  )
}
