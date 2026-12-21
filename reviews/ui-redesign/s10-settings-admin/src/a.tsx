// S10a: Settings index, runtime group pages, Purposes, Deployment, and the Sheet's sticky footer.
import { type ReactNode } from 'react'
import { Link, useParams } from '@tanstack/react-router'
import { ArrowLeftRight, Bell, CalendarClock, ChevronRight, CircleCheck, Clock, Coins, Fingerprint, KeyRound, Landmark, ListTree, Lock, LogIn, Plug, Radio, ScrollText, Search, Server, ShieldCheck, Sparkles, Store, Target, Ticket, Users } from 'lucide-react'
import { cn } from '@/lib/utils'
import { formatInstant } from '@/lib/format'
import { AboutThis } from '@/components/about-this'
import { Breadcrumb } from '@/components/breadcrumb'
import { Card, IconBox, Section } from '@/components/card'
import { CorrectionChip } from '@/components/chips'
import { DateText } from '@/components/formatted'
import { Field } from '@/components/field'
import { Notice } from '@/components/notice'
import { PageHeader } from '@/components/page-header'
import { RelativeTime } from '@/components/relative-time'
import { Switch } from '@/components/switch'
import { Button } from '@/components/ui/button'
import { Input, Select } from '@/components/ui/input'
import { groupDef, type MemberDef } from '@/features/settings/registry'
import { PURPOSES, PURPOSE_ORDER, isOwed } from '@/features/bank-data/purposes'
import { PURPOSE_ICON } from '@/features/home/purpose-icons'
import { DEPLOYMENT, GROUP_LIST, SECTIONS, VALUES } from './settings-data'
import { area, Band, Chevron, Facts, Flag, isPinned, ReadOnlyBand, readOnly, SettingRow, SheetShell, SourceChip, state, Tag, TD, TH, UnsavedBar, ValueWell, type IconType, type Source } from './ui'

const noop = () => {}

/* ---------- Index ---------- */

type Row = { to: string; group?: string; title: string; text: string; icon: IconType; meta?: ReactNode }
const g = (group: string, title: string, text: string, icon: IconType): Row => ({ to: '/admin/settings/' + group, group, title, text, icon })
const CARDS: [string, Row[]][] = [
  ['Money and banks', [
    g('reporting', 'Reporting', 'Time zone and currency of every total', CalendarClock),
    { to: '/admin/settings/purposes', title: 'Purposes', text: 'Which accounts count in Balance', icon: Target },
    g('banking', 'Banking', 'Consent, refresh and freshness', Landmark),
    { to: '/admin/bank-applications', title: 'Bank applications', text: 'Enable Banking applications and keys', icon: KeyRound },
    { to: '/rates', title: 'Exchange rates', text: 'Cached rates and their age', icon: Coins, meta: <>Refreshed <RelativeTime value="2026-12-21T15:02:00Z" /></> },
    g('rates', 'Exchange-rate provider', 'Where rates come from, when they go stale', ArrowLeftRight),
  ]],
  ['People and access', [
    { to: '/admin/users', title: 'Users', text: 'Who can sign in, and as what', icon: Users },
    { to: '/admin/roles', title: 'Roles', text: 'What each role may read and change', icon: ShieldCheck },
    g('auth', 'Sign-in and sessions', 'Passwords, two-factor, session length', LogIn),
    g('oidc', 'Single sign-on', 'An optional OpenID Connect provider', Fingerprint),
    { to: '/admin/tokens', title: 'All API tokens', text: 'Every user’s tokens', icon: Ticket },
  ]],
  ['Automation and integrations', [
    { to: '/settings/decisions', title: 'Decision settings', text: 'Optional model suggestions and consent', icon: Sparkles },
    g('merchant_enrichment', 'Merchant enrichment', 'An optional remote merchant service', Store),
    g('alerts', 'Alerts', 'When Ledger warns you, and where', Bell),
    g('pulse', 'Pulse events', 'Publishing events to a Pulse server', Radio),
    g('mcp', 'MCP server', 'Access for assistants, and its limits', Plug),
    g('logging', 'Logging', 'How much Ledger logs', ScrollText),
  ]],
]

function IndexRow({ r }: { r: Row }) {
  const exceptions = state() === 'exceptions'
  const s = r.group ? GROUP_LIST[r.group] : undefined
  const failed = exceptions && r.group === 'pulse'
  const restart = exceptions && r.group === 'logging'
  const staleRates = exceptions && r.to === '/rates'
  const meta = staleRates ? <>Refreshed <RelativeTime value="2026-12-14T15:02:00Z" /></> : r.meta ?? (s?.updated ? <>Changed <DateText value={s.updated} /></> : null)
  return (
    <li>
      <Link to={r.to} className="flex min-h-14 items-center gap-3 px-4 py-2.5 hover:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring sm:px-5">
        <r.icon aria-hidden className="size-4.5 shrink-0 text-muted-foreground @max-[15rem]:hidden" />
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-baseline justify-between gap-x-3">
            <span className="text-sm font-medium">{r.title}</span>
            {meta && <span className="text-xs text-muted-foreground @max-[24rem]:hidden">{meta}</span>}
          </span>
          <span className="block text-xs text-muted-foreground">{r.text}</span>
          {meta && <span className="block text-xs text-muted-foreground @min-[24rem]:hidden">{meta}</span>}
          {(s?.pinned || failed || restart || staleRates) && (
            <span className="mt-1.5 flex flex-wrap gap-1.5">
              {failed && <Flag tone="error">Not applied</Flag>}
              {restart && <Flag tone="stale" icon={Clock}>Restart needed</Flag>}
              {staleRates && <Flag tone="error">Last refresh failed</Flag>}
              {s?.pinned && <Tag icon={Lock} className="bg-secondary text-secondary-foreground">Some values pinned</Tag>}
            </span>
          )}
        </span>
        <Chevron />
      </Link>
    </li>
  )
}

export function SettingsIndex() {
  return (
    <div>
      <PageHeader title="Settings" description="Changes apply at once. Pinned values are set by your configuration and change only there." />
      {state() === 'exceptions' && (
        <Band title="Pulse events: the last change is stored but not applied" action={<Button asChild variant="outline" size="sm" className="bg-surface text-foreground"><Link to="/admin/settings/$group" params={{ group: 'pulse' }}>Open Pulse events</Link></Button>}>
          Events are not being published. The other settings are in force.
        </Band>
      )}
      <div className="grid items-start gap-4 lg:grid-cols-2 xl:grid-cols-3">
        {CARDS.map(([title, rows]) => (
          <Section key={title} title={title} flush>
            <ul className="@container divide-y divide-border border-t border-border [&>li:last-child>a]:rounded-b-card">{rows.map((r) => <IndexRow key={r.to} r={r} />)}</ul>
          </Section>
        ))}
      </div>
      <Card className="mt-4 @container">
        <Link to="/admin/settings/deployment" className="flex min-h-14 items-center gap-3 rounded-card px-4 py-3 hover:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring sm:px-5">
          <Server aria-hidden className="size-4.5 shrink-0 text-muted-foreground @max-[15rem]:hidden" />
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-medium">Deployment</span>
            <span className="block text-xs text-muted-foreground">Listeners, database path and secret files. Read-only here: only your configuration changes them, and they need a restart.</span>
          </span>
          <Chevron />
        </Link>
      </Card>
    </div>
  )
}

/* ---------- Group page ---------- */

/** The edits each state shows: member to its new, unsaved value. */
const EDITS: Record<string, Record<string, Record<string, string | boolean>>> = {
  banking: {
    unsaved: { consent_ttl: '2h', 'refresh.interval': '4h', 'enable_banking.base_url': 'https://api.example.com' },
    invalid: { consent_ttl: '2h', 'refresh.interval': '4 hours' },
  },
}
const envName = (key: string) => 'LEDGER_' + key.toUpperCase().replaceAll('.', '_')
const show = (v: unknown, m: MemberDef) => (typeof v === 'boolean' ? (v ? 'On' : 'Off') : v === '' ? (m.kind === 'secret' || m.kind === 'secret-multiline' ? 'Not set' : 'Empty') : String(v))

function Control({ m, value, source, ids, error }: { m: MemberDef; value: string | number | boolean; source: Source; ids: { labelId: string; hintId: string }; error?: boolean }) {
  const secret = m.kind === 'secret' || m.kind === 'secret-multiline'
  const locked = isPinned(source) || readOnly()
  if (secret) {
    const set = value !== ''
    const bad = state() === 'failed'
    return (
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <p className="min-w-0 flex-1 basis-36 text-sm">
          {bad ? <Flag tone="error">Unreadable</Flag> : set ? 'Set' : 'Not set'}
          <span className="block text-xs text-muted-foreground">{set ? 'Written 2026-12-09 08:14 UTC. Never shown.' : 'Never shown once written.'}</span>
        </p>
        {!locked && (
          <span className="flex flex-wrap gap-1">
            <Button type="button" variant="outline" size="sm">{set ? 'Replace' : 'Add'}</Button>
            {set && <Button type="button" variant="ghost" size="sm">Clear</Button>}
          </span>
        )}
      </div>
    )
  }
  if (locked) return <ValueWell className={m.kind === 'int' || m.kind === 'duration' || m.kind === 'enum' || m.kind === 'bool' ? '@min-[46rem]:max-w-44' : undefined}>{show(value, m)}</ValueWell>
  if (m.kind === 'bool')
    return (
      <span className="flex items-center gap-2">
        <Switch checked={value === true} onChange={noop} labelledBy={ids.labelId} describedBy={ids.hintId} />
        <span aria-hidden className="text-sm">{value ? 'On' : 'Off'}</span>
      </span>
    )
  const p = { 'aria-labelledby': ids.labelId, 'aria-describedby': ids.hintId, 'aria-invalid': error || undefined }
  if (m.kind === 'enum') return <Select {...p} defaultValue={String(value)} className="@min-[46rem]:max-w-44">{m.options!.map((o) => <option key={o}>{o}</option>)}</Select>
  if (m.kind === 'pem') return <textarea {...p} className={area} defaultValue={String(value)} placeholder="-----BEGIN CERTIFICATE-----" />
  return <Input {...p} defaultValue={String(value)} placeholder={value === '' ? 'Not set' : undefined} className={cn((m.kind === 'int' || m.kind === 'duration') && '@min-[46rem]:max-w-44')} />
}

function Rotation() {
  return (
    <details open={state() === 'steps'} className="group border-t border-border px-4 py-2 text-small sm:px-5">
      <summary className="flex min-h-9 cursor-pointer list-none items-center gap-2 rounded-sm font-medium text-link focus-visible:outline-2 focus-visible:outline-ring max-lg:min-h-11 [&::-webkit-details-marker]:hidden">
        <ChevronRight aria-hidden className="size-4 shrink-0 transition-transform group-open:rotate-90 motion-reduce:transition-none" />
        <span className="min-w-0 [overflow-wrap:anywhere]">Changing the client credentials, in four steps</span>
      </summary>
      <ol className="list-decimal space-y-1.5 py-2 pl-10">
        <li>Turn password sign-in on in <Link to="/admin/settings/$group" params={{ group: 'auth' }} className="text-link underline">Sign-in and sessions</Link>. It is on now.</li>
        <li>Change the client ID, client secret, redirect URL or scopes here.</li>
        <li>Sign in again with single sign-on, to show the new credentials work.</li>
        <li>Turn password sign-in off again. Ledger checks that single sign-on works for you first.</li>
      </ol>
      <p className="pb-2 pl-6 text-xs text-muted-foreground">Locked out? Set <span className="font-mono [overflow-wrap:anywhere]">LEDGER_AUTH_PASSWORD_ENABLED=true</span> and restart, or run <span className="font-mono">ledger auth recovery-sign-in</span> on the host.</p>
    </details>
  )
}

export function GroupPage() {
  const { group = 'banking' } = useParams({ strict: false }) as { group?: string }
  const def = groupDef(group)
  if (!def) return null
  const title = group === 'rates' ? 'Exchange-rate provider' : group === 'oidc' ? 'Single sign-on' : def.title
  const info = GROUP_LIST[group]!
  const edits = EDITS[group]?.[state()] ?? {}
  const failed = state() === 'failed'
  const values = VALUES[group]!
  const byName = new Map(def.members.map((m) => [m.name, m]))
  const sections = SECTIONS[group] ?? [[title, def.members.map((m) => m.name)] as [string, string[]]]
  const allSensitive = def.members.every((m) => m.sensitive)
  const stored = Object.values(values).some(([, s]) => s === 'api')
  const hintOf = (m: MemberDef, source: Source) =>
    isPinned(source) ? <>Set outside Ledger as <span className="font-mono">{source === 'yaml' ? def.prefix + m.name : envName(def.prefix + m.name)}</span>. Change it there and restart.</> : m.kind === 'duration' ? undefined : m.hint
  return (
    <div>
      <Breadcrumb><Link to="/admin/settings">Settings</Link></Breadcrumb>
      <PageHeader title={title} description={def.summary} />
      {failed && (
        <Band title="Stored, but not applied (secret_unreadable)">
          The saved credentials cannot be opened with the current encryption key, so events are not being published. Replace the credentials to repair this, or run <span className="font-mono text-xs">ledger settings reseal</span> on the host.
        </Band>
      )}
      {readOnly() && <ReadOnlyBand grant={def.grant + ':write'} what="these settings" />}
      {def.caution && !readOnly() && <Notice className="mb-4 rounded-xl border">{group === 'oidc' ? 'These settings decide who can sign in. Read the four steps under Client credentials before you change them.' : def.caution}</Notice>}
      {group === 'auth' && !readOnly() && <Notice className="mb-4 rounded-xl border">Password sign-in can be turned off only while single sign-on works for you. Ledger checks when you save, and refuses the change otherwise.</Notice>}
      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_18rem]">
        <form aria-label={title + ' settings'} className="min-w-0 space-y-4" onSubmit={(e) => e.preventDefault()}>
          {sections.map(([name, members]) => (
            <Section key={name} title={name} flush>
              <ul className="@container divide-y divide-border border-t border-border">
                {members.map((n) => {
                  const m = byName.get(n)!
                  const [value, source] = values[n]!
                  const changed = n in edits
                  const bad = changed && state() === 'invalid' && n === 'refresh.interval'
                  return (
                    <SettingRow
                      key={n}
                      label={m.label}
                      hint={hintOf(m, source)}
                      sensitive={m.sensitive && !allSensitive}
                      source={source}
                      was={changed ? show(value, m) : undefined}
                      error={bad ? 'Write a duration with a unit, such as 30s, 15m or 6h.' : undefined}
                      control={(ids) => <Control m={m} value={changed ? edits[n]! : value} source={source} ids={ids} error={bad} />}
                    />
                  )
                })}
              </ul>
              {name === 'Client credentials' && <Rotation />}
            </Section>
          ))}
        </form>
        <aside aria-label="About these values" className="space-y-4">
          <Section title="Status">
            <p className="flex items-center gap-2 text-sm font-medium">
              {failed ? <Flag tone="error">Not applied</Flag> : <><CircleCheck aria-hidden className="size-4 text-muted-foreground" />In force</>}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">{info.updated ? <>Last changed here {formatInstant(info.updated + 'T09:12:00Z')}</> : 'Nothing is stored here: every value is the default.'}</p>
            {def.members.some((m) => m.sensitive) && !readOnly() && (
              <p className="mt-3 border-t border-border pt-3 text-xs text-muted-foreground">
                {allSensitive ? 'Saving asks you to confirm it is you, unless you signed in recently.' : <>Saving a value marked <span className="font-medium text-foreground">Sensitive</span> asks you to confirm it is you, unless you signed in recently.</>}
              </p>
            )}
            {stored && !readOnly() && (
              <div className="mt-3 border-t border-border pt-3">
                <Button variant="outline" size="sm" className="w-full">Reset stored values</Button>
                <p className="mt-2 text-xs text-muted-foreground">Removes what is stored here. Pinned values stay, the rest go back to the default.</p>
              </div>
            )}
          </Section>
          <Section title="Where values come from">
            <dl className="space-y-3 text-xs text-muted-foreground">
              <div><dt className="mb-1"><SourceChip source="api" /></dt><dd>Saved on this page. Clear it to go back to the default.</dd></div>
              <div><dt className="mb-1"><SourceChip source="environment" /></dt><dd>Your configuration sets it, so it wins and is read-only here.</dd></div>
              <div><dt className="mb-1"><SourceChip source="default" /></dt><dd>Built into Ledger.</dd></div>
            </dl>
          </Section>
        </aside>
      </div>
      <UnsavedBar count={Object.keys(edits).length} invalid={state() === 'invalid' ? 1 : 0} className="xl:mr-[19rem]" />
      {state() === 'secret' && (
        <SheetShell
          title="Replace client secret"
          description="The value is sealed when you save and is never shown again."
          footer={<><Button variant="outline">Cancel</Button><Button>Save</Button></>}
        >
          <div className="space-y-4">
            <Notice className="rounded-xl border">Test the new secret with a single sign-on before you turn password sign-in off.</Notice>
            <Field label="New client secret" name="secret" hint="Copy it from your identity provider. It is sent only to that provider.">
              {(p) => <Input {...p} type="password" autoComplete="off" defaultValue="example-only-value" />}
            </Field>
            <Facts items={[['Current secret', 'Set, written 2026-12-09 08:14 UTC'], ['Source', <SourceChip key="s" source="api" />]]} />
          </div>
        </SheetShell>
      )}
    </div>
  )
}

/* ---------- Purposes ---------- */

export function Purposes() {
  const ro = readOnly()
  const counts: Record<string, boolean> = { day_to_day: true, savings: false, emergency_fund: true, investment: false, other: false }
  const row = (p: (typeof PURPOSE_ORDER)[number]) => {
    const Icon = PURPOSE_ICON[p]
    const owed = isOwed(p)
    const on = counts[p] === true
    return (
      <li key={p} className="flex min-h-14 flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2.5 sm:px-5">
        <IconBox icon={Icon} className="@max-[15rem]:hidden" />
        <div className="min-w-[min(7.5rem,100%)] flex-1">
          <p id={'n-' + p} className="text-sm font-medium">{PURPOSES[p].label}</p>
          <p id={'h-' + p} className="text-xs text-muted-foreground">{PURPOSES[p].hint}</p>
          {p === 'emergency_fund' && <CorrectionChip className="mt-1 h-auto min-h-6 whitespace-normal">Set by you</CorrectionChip>}
        </div>
        {!owed && (
          <span className="ml-auto flex items-center gap-2">
            <span className={cn('text-small', on ? 'font-medium' : 'text-muted-foreground')}>{on ? 'Counts' : 'Not counted'}</span>
            {!ro && <Switch checked={on} onChange={noop} labelledBy={'n-' + p} describedBy={'h-' + p} />}
          </span>
        )}
      </li>
    )
  }
  return (
    <div>
      <Breadcrumb><Link to="/admin/settings">Settings</Link></Breadcrumb>
      <PageHeader title="Purposes" description="Choose which accounts count in Balance and the outlook. You set an account’s purpose on its page under Accounts." />
      {ro && <ReadOnlyBand grant="settings:write" what="these settings" />}
      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Section title="Can count in Balance" flush>
          <ul className="@container divide-y divide-border border-t border-border">{PURPOSE_ORDER.filter((p) => !isOwed(p)).map(row)}</ul>
          {!ro && <p className="border-t border-border px-4 py-3 text-xs text-muted-foreground sm:px-5">A switch saves at once and applies to every account with that purpose. You can undo it.</p>}
        </Section>
        <Section title="Money owed, never counted" flush>
          <ul className="@container divide-y divide-border border-t border-border">{PURPOSE_ORDER.filter(isOwed).map(row)}</ul>
          <p className="border-t border-border px-4 py-3 text-xs text-muted-foreground sm:px-5">Cards and loans are shown as owed, beside Balance.</p>
        </Section>
      </div>
    </div>
  )
}

/* ---------- Deployment ---------- */

const depValue = (v: string | undefined, set?: boolean) => (v === undefined ? <span className="text-muted-foreground">{set ? 'Set, not shown' : 'Not set'}</span> : <span className="font-mono text-xs [overflow-wrap:anywhere]">{v}</span>)

export function Deployment() {
  return (
    <div>
      <Breadcrumb><Link to="/admin/settings">Settings</Link></Breadcrumb>
      <PageHeader title="Deployment" description="Read-only. These keys are set by flags, the environment, a .env file or the YAML file, and need a restart to change." />
      <Card>
        <div className="px-4 py-3 sm:px-5">
          <label className="relative block max-w-sm">
            <span className="sr-only">Find a key</span>
            <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input type="search" placeholder="Find a key" className="pl-9" />
          </label>
        </div>
        <table className="w-full table-fixed border-t border-border text-sm max-lg:hidden">
          <caption className="sr-only">Deployment settings and where each value comes from</caption>
          <colgroup><col className="w-[42%]" /><col /><col className="w-44" /></colgroup>
          <thead><tr><th scope="col" className={TH}>Key</th><th scope="col" className={TH}>Value</th><th scope="col" className={TH}>Source</th></tr></thead>
          {DEPLOYMENT.map(([name, keys]) => (
            <tbody key={name}>
              <tr className="border-t border-border bg-muted"><th scope="rowgroup" colSpan={3} className="px-5 py-1.5 text-left text-label font-semibold">{name}</th></tr>
              {keys.map(([k, v, s, set]) => (
                <tr key={k} className="border-t border-border">
                  <th scope="row" className={cn(TD, 'py-2 text-left font-mono text-xs font-normal [overflow-wrap:anywhere]')}>{k}</th>
                  <td className={cn(TD, 'py-2')}>{depValue(v, set)}</td>
                  <td className={cn(TD, 'py-2')}><SourceChip source={s} plain /></td>
                </tr>
              ))}
            </tbody>
          ))}
        </table>
        <div className="lg:hidden">
          {DEPLOYMENT.map(([name, keys]) => (
            <section key={name} aria-label={name}>
              <h2 className="flex items-center gap-2 border-t border-border bg-muted px-4 py-2 text-label font-semibold sm:px-5"><ListTree aria-hidden className="size-3.5 text-muted-foreground" />{name}</h2>
              <ul className="divide-y divide-border">
                {keys.map(([k, v, s, set]) => (
                  <li key={k} className="px-4 py-2.5 sm:px-5">
                    <p className="font-mono text-xs [overflow-wrap:anywhere]">{k}</p>
                    <p className="mt-1 flex flex-wrap items-center justify-between gap-2 text-sm">{depValue(v, set)}<SourceChip source={s} plain /></p>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </Card>
      <div className="mt-4"><AboutThis summary="Why some values are not shown">Secrets, the paths of secret files and application identifiers say only whether they are set.</AboutThis></div>
    </div>
  )
}
