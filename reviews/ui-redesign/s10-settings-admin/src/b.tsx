// S10b: Decision settings, Bank applications, Exchange rates.
import { type ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { Ban, Banknote, Building2, CircleOff, Clock, History, KeyRound, Layers, Plus, RefreshCw, ShieldCheck, TriangleAlert } from 'lucide-react'
import { cn } from '@/lib/utils'
import { formatInstant } from '@/lib/format'
import { AboutThis } from '@/components/about-this'
import { ActionsMenu, type MenuAction } from '@/components/actions-menu'
import { Breadcrumb } from '@/components/breadcrumb'
import { Card, Section } from '@/components/card'
import { DateText } from '@/components/formatted'
import { Field } from '@/components/field'
import { PageHeader } from '@/components/page-header'
import { RelativeTime } from '@/components/relative-time'
import { SegmentedControl } from '@/components/segmented-control'
import { StatTile } from '@/components/stat-tile'
import { Switch } from '@/components/switch'
import { Button } from '@/components/ui/button'
import { Input, Select } from '@/components/ui/input'
import { consentStatement } from '@/features/decision-settings/consents'
import { ATTESTATIONS, NEVER_SENT, SENDABLE_FIELDS } from '@/features/decision-settings/shared'
import type { ProviderName, TaskName } from '@/features/decision-settings/types'
import { area, Band, Check, Facts, Flag, Pairs, param, ReadOnlyBand, readOnly, Records, Settled, SheetShell, SourceChip, state, Sub, type Source } from './ui'

const noop = () => {}
const Crumb = () => <Breadcrumb><Link to="/admin/settings">Settings</Link></Breadcrumb>
const act = (...labels: string[]): MenuAction[] => labels.map((l) => ({ key: l, label: l, onSelect: noop, destructive: /^(Delete|Clear|Revoke)/.test(l) }))
const written = (d: string) => 'Written ' + formatInstant(d)
const Off = ({ children }: { children: ReactNode }) => <Settled icon={CircleOff} off>{children}</Settled>
const Name = ({ children, className }: { children: ReactNode; className?: string }) => <span className={cn('font-medium [overflow-wrap:anywhere]', className)}>{children}</span>

/* ---------- Decision settings ---------- */

const PROVIDER: Record<ProviderName, string> = { openrouter: 'OpenRouter', openai: 'OpenAI', anthropic: 'Anthropic', typesafe: 'TypeSafe' }
const TASK: Record<TaskName, [string, string]> = {
  categorisation: ['Categorisation', 'Suggests a category for a transaction or commitment'],
  label_suggestion: ['Label suggestions', 'Suggests labels for an object'],
  alerts: ['Alert wording', 'Optional extra wording for an alert'],
  payment_matching: ['Payment matching', 'Helps choose between candidate payments'],
}
const FIELD: Record<string, string> = { description: 'Description', amount: 'Amount', currency: 'Currency', booking_date: 'Booking date', merchant_name: 'Merchant name', candidate_names: 'Names to choose from' }
const names = (f: string[]) => f.map((x) => FIELD[x] ?? x).join(', ')

type Provider = { id: ProviderName; key?: string; source: Source; unreadable?: boolean; used: TaskName[]; upstreams?: string[] }
const providers = (): Provider[] => [
  { id: 'openrouter', key: '2026-12-12T08:14:00Z', source: 'api', used: ['categorisation', 'label_suggestion'], upstreams: ['anthropic', 'mistral'], unreadable: state() === 'exceptions' },
  { id: 'openai', source: 'default', used: [] },
  { id: 'anthropic', key: '2026-12-01T00:00:00Z', source: 'environment', used: ['categorisation'] },
  { id: 'typesafe', source: 'default', used: [] },
]
const KeyState = ({ p }: { p: Provider }) =>
  p.unreadable ? <><Flag tone="error">Key unreadable</Flag><Sub>{written(p.key!)}</Sub></> : p.key ? <><Settled icon={KeyRound}>Key set</Settled><Sub>{p.source === 'api' ? written(p.key) : 'Set outside Ledger'}</Sub></> : <><Off>No key</Off><Sub>No task can use it</Sub></>
const usedBy = (p: Provider) => (p.used.length ? p.used.map((t) => TASK[t][0]).join(', ') : <span className="text-muted-foreground">No task</span>)
const upstreams = (p: Provider) => p.upstreams && <Sub className="[overflow-wrap:anywhere]">Forwards only to {p.upstreams.join(', ')}</Sub>
function ProviderActions({ p }: { p: Provider }) {
  if (readOnly()) return null
  return (
    <>
      <Button variant="outline" size="sm" aria-label={'Edit ' + PROVIDER[p.id]}>{p.key || p.id === 'openrouter' ? 'Edit' : 'Add key'}</Button>
      <ActionsMenu id={'prov-' + p.id} name={PROVIDER[p.id]} actions={act(...(p.key && p.source === 'api' ? ['Clear stored key'] : []), 'Reset to defaults')} />
    </>
  )
}
function Providers() {
  return (
    <Records
      caption="Decision providers"
      rows={providers()}
      keyOf={(p) => p.id}
      cols={[
        { head: 'Provider', w: 'w-[24%]', cell: (p) => <><Name>{PROVIDER[p.id]}</Name>{upstreams(p)}</> },
        { head: 'API key', w: 'w-[24%]', cell: (p) => <KeyState p={p} /> },
        { head: 'Where it comes from', w: 'w-[18%]', cell: (p) => <SourceChip source={p.source} /> },
        { head: 'Chosen by', cell: usedBy },
        ...(readOnly() ? [] : [{ head: 'Actions', w: 'w-40', actions: true, cell: (p: Provider) => <ProviderActions p={p} /> }]),
      ]}
      card={(p) => (
        <>
          <div className="flex flex-wrap items-center gap-2"><div className="min-w-[min(8rem,100%)] flex-1"><Name className="font-semibold">{PROVIDER[p.id]}</Name>{upstreams(p)}</div><ProviderActions p={p} /></div>
          <Pairs items={[['API key', <KeyState key="k" p={p} />], ['Comes from', <SourceChip key="s" source={p.source} />], ['Chosen by', usedBy(p)]]} />
        </>
      )}
    />
  )
}

type Task = { id: TaskName; on: boolean; route?: string; fallback?: string; sends: string[]; consent: 'covers' | 'missing' | 'none'; limits: string; auto?: string }
const TASKS_: Task[] = [
  { id: 'categorisation', on: true, route: 'openrouter:mistral-small', fallback: 'anthropic:claude-haiku', sends: ['description', 'amount', 'currency', 'candidate_names'], consent: 'covers', limits: '1 000 a month · 30s · 1 retry', auto: 'Applies at 0.90 confidence or more' },
  { id: 'label_suggestion', on: true, route: 'openrouter:mistral-small', sends: ['description', 'merchant_name', 'candidate_names'], consent: 'missing', limits: '500 a month · 30s · no retry' },
  { id: 'alerts', on: false, sends: [], consent: 'none', limits: '1 000 a month · 30s · no retry' },
  { id: 'payment_matching', on: false, sends: [], consent: 'none', limits: '1 000 a month · 30s · no retry' },
]
const Consent = ({ t }: { t: Task }) =>
  !t.route ? <Sub>Nothing is sent</Sub> : (
    <>
      <span className="block text-small">{names(t.sends)}</span>
      <span className="mt-1 block text-xs">
        {t.consent === 'covers' ? <Settled icon={ShieldCheck}>Consent covers this</Settled> : <Flag tone="stale" icon={TriangleAlert}>Consent lacks Merchant name: refused</Flag>}
      </span>
    </>
  )
const Route = ({ t }: { t: Task }) => t.route ? <><span className="font-mono text-xs [overflow-wrap:anywhere]">{t.route}</span>{t.fallback && <Sub className="[overflow-wrap:anywhere]">Then {t.fallback}</Sub>}</> : <span className="text-muted-foreground">Not chosen</span>
const OnOff = ({ on }: { on: boolean }) => (on ? <Settled>On</Settled> : <Off>Off</Off>)
function TaskActions({ t }: { t: Task }) {
  if (readOnly()) return null
  return <><Button variant="outline" size="sm" aria-label={'Edit ' + TASK[t.id][0]}>Edit</Button><ActionsMenu id={'task-' + t.id} name={TASK[t.id][0]} actions={act('Reset to defaults')} /></>
}
function Tasks() {
  const limits = (t: Task) => <><span className="block text-small tabular-nums">{t.limits}</span>{t.auto && <Sub>{t.auto}</Sub>}</>
  return (
    <Records
      caption="Decision tasks"
      rows={TASKS_}
      keyOf={(t) => t.id}
      cols={[
        { head: 'Task', w: 'w-[21%]', cell: (t) => <><Name>{TASK[t.id][0]}</Name><Sub>{TASK[t.id][1]}</Sub></> },
        { head: 'State', w: 'w-20', cell: (t) => <OnOff on={t.on} /> },
        { head: 'Asks', w: 'w-[17%]', cell: (t) => <Route t={t} /> },
        { head: 'Sends', cell: (t) => <Consent t={t} /> },
        { head: 'Limits', w: 'w-[17%]', cell: limits },
        ...(readOnly() ? [] : [{ head: 'Actions', w: 'w-36', actions: true, cell: (t: Task) => <TaskActions t={t} /> }]),
      ]}
      card={(t) => (
        <>
          <div className="flex flex-wrap items-center gap-2"><div className="min-w-[min(8rem,100%)] flex-1"><Name className="font-semibold">{TASK[t.id][0]}</Name><Sub>{TASK[t.id][1]}</Sub></div><TaskActions t={t} /></div>
          <Pairs items={[['State', <OnOff key="o" on={t.on} />], ['Asks', <Route key="r" t={t} />], ['Sends', <Consent key="c" t={t} />], ['Limits', limits(t)]]} />
        </>
      )}
    />
  )
}

type ConsentRec = { id: string; provider: ProviderName; purpose: TaskName; fields: string[]; said?: string; granted: string; revoked?: string }
const CONSENTS: ConsentRec[] = [
  { id: 'c1', provider: 'openrouter', purpose: 'categorisation', fields: ['description', 'amount', 'currency', 'candidate_names'], said: 'No data collection', granted: '2026-12-12T08:20:00Z' },
  { id: 'c2', provider: 'anthropic', purpose: 'categorisation', fields: ['description', 'amount', 'currency', 'candidate_names'], granted: '2026-12-12T08:24:00Z' },
  { id: 'c3', provider: 'openrouter', purpose: 'label_suggestion', fields: ['description', 'candidate_names'], granted: '2026-12-13T18:02:00Z' },
  { id: 'c4', provider: 'openrouter', purpose: 'categorisation', fields: ['description', 'candidate_names'], granted: '2026-11-20T10:11:00Z', revoked: '2026-12-12T08:18:00Z' },
]
function Consents() {
  const st = (c: ConsentRec) => c.revoked ? <><Settled icon={Ban} off>Revoked</Settled><Sub>{formatInstant(c.revoked)}</Sub></> : <Settled icon={ShieldCheck}>Active</Settled>
  const given = (c: ConsentRec) => <><span className="block text-small">{formatInstant(c.granted)}</span><Sub>By a person · statement version 1</Sub></>
  const sends = (c: ConsentRec) => <><span className="block text-small">{names(c.fields)}</span>{c.said && <Sub>Your statement, not checked: {c.said}</Sub>}</>
  const revoke = (c: ConsentRec) => !c.revoked && !readOnly() && <Button variant="outline" size="sm" aria-label={'Revoke the ' + PROVIDER[c.provider] + ' consent for ' + TASK[c.purpose][0]}>Revoke</Button>
  return (
    <Records
      caption="Consents, active and revoked"
      rows={CONSENTS}
      keyOf={(c) => c.id}
      cols={[
        { head: 'Consent', w: 'w-[20%]', cell: (c) => <><Name>{PROVIDER[c.provider]}</Name><Sub>for {TASK[c.purpose][0]}</Sub></> },
        { head: 'May send', cell: sends },
        { head: 'Granted', w: 'w-[22%]', cell: given },
        { head: 'State', w: 'w-[18%]', cell: st },
        ...(readOnly() ? [] : [{ head: 'Actions', w: 'w-28', actions: true, cell: revoke }]),
      ]}
      card={(c) => (
        <>
          <div className="flex flex-wrap items-center gap-2"><div className="min-w-[min(8rem,100%)] flex-1"><Name className="font-semibold">{PROVIDER[c.provider]}</Name><Sub>for {TASK[c.purpose][0]}</Sub></div>{revoke(c)}</div>
          <Pairs items={[['State', st(c)], ['May send', sends(c)], ['Granted', given(c)]]} />
        </>
      )}
    />
  )
}

const Group = ({ title, children }: { title: string; children: ReactNode }) => <fieldset className="space-y-3 border-t border-border pt-4 first:border-0 first:pt-0"><legend className="float-left mb-3 w-full text-sm font-semibold">{title}</legend><div className="clear-both space-y-3">{children}</div></fieldset>
const Buttons = ({ save }: { save: string }) => <><Button type="button" variant="outline">Cancel</Button><Button type="button">{save}</Button></>
const Pair = ({ children }: { children: ReactNode }) => <div className="@container"><div className="grid gap-3 @min-[22rem]:grid-cols-2">{children}</div></div>

function ProviderSheet() {
  return (
    <SheetShell title="Edit OpenRouter" description="Saving asks you to confirm it is you, unless you signed in recently." footer={<Buttons save="Save changes" />}>
      <div className="space-y-4">
        <Facts items={[['Current key', 'Set, written 2026-12-12 08:14 UTC'], ['Comes from', <SourceChip key="s" source="api" />], ['Chosen by', 'Categorisation, Label suggestions']]} />
        <Field label="New API key" name="api_key" hint="Sealed when you save and never shown again. Leave empty to keep the current key.">{(p) => <Input {...p} type="password" autoComplete="off" />}</Field>
        <Field label="Allowed upstream providers" name="up" hint="One per line. OpenRouter may forward only to these. Empty means no task may use OpenRouter.">{(p) => <textarea {...p} rows={3} defaultValue={'anthropic\nmistral'} className={area} />}</Field>
      </div>
    </SheetShell>
  )
}
function TaskSheet() {
  const sent = ['description', 'amount', 'currency', 'candidate_names']
  return (
    <SheetShell title="Edit Categorisation" description="Suggests a category for a transaction or commitment." footer={<Buttons save="Save changes" />}>
      <div className="space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-[min(9rem,100%)] flex-1"><p id="t-on" className="text-sm font-medium">Ask for suggestions</p><p id="t-on-h" className="text-xs text-muted-foreground">Nothing is sent without a consent for the provider, even when this is on.</p></div>
          <Switch checked onChange={noop} labelledBy="t-on" describedBy="t-on-h" />
        </div>
        <Group title="Where it asks">
          <Pair>
            <Field label="Provider" name="provider">{(p) => <Select {...p} defaultValue="openrouter">{Object.entries(PROVIDER).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select>}</Field>
            <Field label="Model" name="model">{(p) => <Input {...p} defaultValue="mistral-small" />}</Field>
          </Pair>
          <Field label="Fallback routes" name="fallback" hint="One provider:model per line, tried in order only after an outage. Each needs its own consent and key.">{(p) => <textarea {...p} rows={2} defaultValue="anthropic:claude-haiku" className={cn(area, 'min-h-16')} />}</Field>
        </Group>
        <Group title="What it sends">
          <div>{SENDABLE_FIELDS.map((f) => <Check key={f.name} label={FIELD[f.name]!} hint={f.what} checked={sent.includes(f.name)} />)}</div>
          <p className="text-xs text-muted-foreground">Never sent: {NEVER_SENT}. None ticked means the provider’s default.</p>
        </Group>
        <Group title="Limits">
          <Pair>
            <Field label="Requests a month" name="monthly" hint="Every attempt counts. Calendar month in UTC.">{(p) => <Input {...p} inputMode="numeric" defaultValue="1000" />}</Field>
            <Field label="Time limit per run" name="timeout" hint="1s to 2m, retries included.">{(p) => <Input {...p} defaultValue="30s" />}</Field>
            <Field label="Retries" name="retries" hint="0 to 2.">{(p) => <Input {...p} inputMode="numeric" defaultValue="1" />}</Field>
          </Pair>
        </Group>
        <Group title="Without review">
          <Check checked label="Apply suggestions automatically" hint="As a category any person or rule outranks. Each can be reverted." />
          <Field label="Lowest confidence" name="floor" hint="Above 0, at most 1. It is the model’s own estimate, not proof. The rest wait for review.">{(p) => <Input {...p} inputMode="decimal" defaultValue="0.90" className="max-w-32" />}</Field>
        </Group>
      </div>
    </SheetShell>
  )
}
function ConsentSheet() {
  const sent = ['description', 'merchant_name', 'candidate_names']
  return (
    <SheetShell title="Record a consent" description="One provider, one purpose, exactly the fields you tick. It can be revoked, never edited." footer={<Buttons save="Record consent" />}>
      <div className="space-y-4">
        <Pair>
          <Field label="Provider" name="provider">{(p) => <Select {...p}><option>OpenRouter</option></Select>}</Field>
          <Field label="Purpose" name="purpose">{(p) => <Select {...p}><option>Label suggestions</option></Select>}</Field>
        </Pair>
        <Group title="Fields that may be sent"><div>{SENDABLE_FIELDS.map((f) => <Check key={f.name} label={FIELD[f.name]!} hint={f.what} checked={sent.includes(f.name)} />)}</div><p className="text-xs text-muted-foreground">Never available: {NEVER_SENT}.</p></Group>
        <Group title="Your statements about OpenRouter (optional)"><div>{Object.values(ATTESTATIONS).map((a) => <Check key={a.label} label={a.text} />)}</div><p className="text-xs text-muted-foreground">Recorded as your own statements. Ledger cannot check them.</p></Group>
        <div className="rounded-xl bg-muted p-3">
          <p className="text-xs font-semibold">Consent statement version 1: this exact text is what you accept</p>
          <p id="stmt" className="mt-1 text-small [overflow-wrap:anywhere]">{consentStatement('openrouter', 'label_suggestion', sent, [])}</p>
        </div>
        <Check checked label="I have read the statement above and consent." />
      </div>
    </SheetShell>
  )
}

export function DecisionSettings() {
  const tab = param('tab') ?? 'providers'
  const sheet = param('sheet')
  return (
    <div>
      <Crumb />
      <PageHeader title="Decision settings" description="Optional model suggestions never change a bank fact, a match or a payment." />
      {readOnly() && <ReadOnlyBand grant="integrations:write" what="these settings" />}
      {state() === 'exceptions' && <Band title="Decision settings: the last change is stored but not applied (secret_unreadable)">No decision task runs until this is fixed. Write the OpenRouter key again, or run <span className="font-mono text-xs">ledger settings reseal</span> on the host.</Band>}
      <Card>
        <div className="flex flex-wrap items-center gap-3 px-4 py-3 sm:px-5">
          <SegmentedControl label="Show" value={tab} onChange={noop} segments={[{ key: 'providers', label: 'Providers' }, { key: 'tasks', label: 'Tasks' }, { key: 'consents', label: 'Consents' }]} />
          <p className="min-w-[min(14rem,100%)] flex-1 text-small text-muted-foreground">{tab === 'providers' ? 'A provider needs a key before a task can use it. Keys are never shown.' : tab === 'tasks' ? 'A task that is off sends nothing.' : 'Nothing is sent without an active consent. The list keeps its history.'}</p>
          {tab === 'consents' && !readOnly() && <Button size="sm"><Plus aria-hidden className="size-4" />Record a consent</Button>}
        </div>
        {tab === 'providers' ? <Providers /> : tab === 'tasks' ? <Tasks /> : <Consents />}
      </Card>
      {sheet === 'provider' && <ProviderSheet />}
      {sheet === 'task' && <TaskSheet />}
      {sheet === 'consent' && <ConsentSheet />}
    </div>
  )
}

/* ---------- Bank applications ---------- */

type App = { name: string; mode: 'app' | 'developer'; env: 'Production' | 'Sandbox'; source: Source; on: boolean; key: 'set' | 'unreadable' | 'config'; keyAt?: string; uses: number; problem?: 'name_conflict' | 'adoption_refused' }
const APPS = (): App[] => [
  { name: 'app', mode: 'app', env: 'Production', source: 'yaml', on: true, key: 'config', uses: 2 },
  { name: 'family', mode: 'developer', env: 'Production', source: 'api', on: true, key: 'set', keyAt: '2026-12-10T09:30:00Z', uses: 1 },
  { name: 'trial', mode: 'app', env: 'Sandbox', source: 'api', on: false, key: 'set', keyAt: '2026-11-28T16:05:00Z', uses: 0 },
  ...(state() === 'exceptions' ? [
    { name: 'app', mode: 'app', env: 'Sandbox', source: 'api', on: true, key: 'set', keyAt: '2026-10-02T11:00:00Z', uses: 0, problem: 'name_conflict' } as App,
    { name: 'spare', mode: 'developer', env: 'Production', source: 'api', on: true, key: 'unreadable', keyAt: '2026-09-14T07:45:00Z', uses: 0 } as App,
  ] : []),
]
const modeName = (a: App) => (a.mode === 'app' ? 'App mode' : 'Developer mode')
const AppState = ({ a }: { a: App }) => a.problem ? <Flag tone="error">Not in use</Flag> : a.key === 'unreadable' ? <Flag tone="error">Cannot be used</Flag> : a.on ? <Settled>Enabled</Settled> : <Off>Disabled</Off>
const AppKey = ({ a }: { a: App }) => a.key === 'unreadable' ? <><Flag tone="error">Unreadable</Flag><Sub>{written(a.keyAt!)}</Sub></> : a.key === 'config' ? <><Settled icon={KeyRound}>Set outside Ledger</Settled></> : <><Settled icon={KeyRound}>Set</Settled><Sub>{written(a.keyAt!)}</Sub></>
const uses = (a: App) => a.problem ? <span className="text-muted-foreground">Served by the configured one</span> : a.uses === 0 ? <span className="text-muted-foreground">None</span> : a.uses + (a.uses === 1 ? ' connection' : ' connections')
const openName = (a: App) => <button type="button" className="rounded-sm text-left font-medium text-link [overflow-wrap:anywhere] hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring max-lg:min-h-11">{a.name}</button>
const appMenu = (a: App) => !readOnly() && a.source === 'api' && (
  <ActionsMenu id={'app-' + a.name + a.env} name={a.name + ', stored here'} actions={[...act(...(a.problem ? [] : ['Change', 'Replace key']), a.on ? 'Disable' : 'Enable'), { key: 'del', label: a.uses > 0 ? <span>Delete<Sub>Connections use it. Disable it instead.</Sub></span> : 'Delete', disabled: a.uses > 0, destructive: a.uses === 0, onSelect: noop }]} />
)
function AppDetail() {
  const a = APPS()[1]!
  return (
    <SheetShell title={a.name} description="Bank application stored in Ledger" footer={readOnly() ? undefined : <><Button type="button" variant="outline">Disable</Button><Button type="button">Change</Button></>}>
      <Facts items={[
        ['State', <AppState key="s" a={a} />],
        ['Mode', <>Developer mode<Sub>A restricted production application. It reaches only accounts linked to it at the provider. It does not mean sandbox.</Sub></>],
        ['Environment', 'Production'],
        ['Application id', <span key="i" className="font-mono text-xs">00000000-0000-4000-8000-000000000001</span>],
        ['API address', 'The shared banking address'],
        ['Private key', <AppKey key="k" a={a} />],
        ['Public key fingerprint', <><span className="font-mono text-xs">3f8a1c0d9e7b42651a0c4d8e2f6b9a7713c5e0d2b4f68a9170c3e5d7f9b1a2c4</span><Sub>SHA-256. Compare it with the provider’s control panel.</Sub></>],
        ['Used by', <>1 connection<Sub>It can’t be deleted while a connection uses it. Disable it instead.</Sub></>],
        ['Comes from', <SourceChip key="c" source="api" />],
      ]} />
    </SheetShell>
  )
}
function AppEdit() {
  return (
    <SheetShell title="Add a bank application" description="Your own Enable Banking application. This is never a bank login." footer={<Buttons save="Add application" />}>
      <div className="space-y-4">
        <Field label="Name" name="name" hint="Connections record this name. Lower-case letters, digits, hyphens and underscores.">{(p) => <Input {...p} defaultValue="household" />}</Field>
        <Pair>
          <Field label="Mode" name="mode">{(p) => <Select {...p} defaultValue="developer"><option value="app">App mode</option><option value="developer">Developer mode</option></Select>}</Field>
          <Field label="Environment" name="env">{(p) => <Select {...p}><option>Production</option><option>Sandbox</option></Select>}</Field>
        </Pair>
        <p className="text-xs text-muted-foreground">App mode is an unrestricted production application. Developer mode is a restricted one that reaches only accounts linked to it. Neither means sandbox.</p>
        <Field label="Application id" name="app_id" hint="A UUID from the Enable Banking control panel.">{(p) => <Input {...p} defaultValue="00000000-0000-4000-8000-000000000002" />}</Field>
        <Field label="Private key" name="key" hint="PEM, RSA, 2048 bits or more. Sealed when you save and never shown again.">{(p) => <textarea {...p} className={area} placeholder="-----BEGIN PRIVATE KEY-----" />}</Field>
        <Field label="API address (optional)" name="url" hint="Leave empty to use the shared Enable Banking address. https only, except on this machine.">{(p) => <Input {...p} />}</Field>
        <Check checked label="Enabled" hint="A disabled application stays listed but cannot start a connection." />
      </div>
    </SheetShell>
  )
}
export function BankApplications() {
  const kind = (a: App) => <>{modeName(a)}<Sub>{a.env}</Sub></>
  const name = (a: App) => <>{openName(a)}{a.problem && <Sub>Name taken by the configured one (name_conflict)</Sub>}</>
  return (
    <div>
      <Crumb />
      <PageHeader title="Bank applications" description="The Enable Banking applications Ledger connects banks through. Ledger never asks for a bank login." actions={readOnly() ? undefined : <Button><Plus aria-hidden className="size-4" />Add application</Button>} />
      {readOnly() && <ReadOnlyBand grant="integrations:write" what="the applications" />}
      {state() === 'exceptions' && (
        <>
          <Band title="app: the stored application is not in use (name_conflict)">The configuration defines an application with the same name, and that one is used. Disable or delete the stored one before the configuration drops the name.</Band>
          <Band title="spare: the stored key can’t be opened">This application can’t be used. Replace the key, or run <span className="font-mono text-xs">ledger settings reseal</span> on the host after a key change.</Band>
        </>
      )}
      <Card>
        <Records
          top={false}
          caption="Bank applications"
          rows={APPS()}
          keyOf={(a) => a.name + a.source}
          cols={[
            { head: 'Name', w: 'w-[17%]', cell: name },
            { head: 'Kind', w: 'w-[15%]', cell: kind },
            { head: 'State', w: 'w-[14%]', cell: (a) => <AppState a={a} /> },
            { head: 'Private key', w: 'w-[20%]', cell: (a) => <AppKey a={a} /> },
            { head: 'Used by', cell: uses },
            { head: 'Comes from', w: 'w-[15%]', cell: (a) => <SourceChip source={a.source} /> },
            ...(readOnly() ? [] : [{ head: 'Actions', w: 'w-16', actions: true, cell: appMenu }]),
          ]}
          card={(a) => (
            <>
              <div className="flex items-center gap-2"><div className="min-w-0 flex-1">{name(a)}</div>{appMenu(a)}</div>
              <Pairs items={[['Kind', kind(a)], ['State', <AppState key="s" a={a} />], ['Private key', <AppKey key="k" a={a} />], ['Used by', uses(a)], ['Comes from', <SourceChip key="c" source={a.source} />]]} />
            </>
          )}
        />
      </Card>
      <AboutThis className="mt-4" summary="App mode, developer mode and sandbox">
        <p>App mode and developer mode are Ledger’s names for an unrestricted and a restricted production application. Neither means sandbox: that is the environment, chosen separately.</p>
      </AboutThis>
      {param('sheet') === 'detail' && <AppDetail />}
      {param('sheet') === 'edit' && <AppEdit />}
    </div>
  )
}

/* ---------- Exchange rates ---------- */

type Rate = { base: string; value: string; was?: string; date: string; at: string; stale?: string }
const RATES = (): Rate[] => {
  const st = state() === 'stale' || state() === 'off'
  const at = st ? '2026-12-14T15:02:00Z' : '2026-12-21T15:02:00Z'
  const s = st ? 'Not retrieved for 5 days' : undefined
  return [
    { base: 'CHF', value: '1.0712', date: st ? '2026-12-14' : '2026-12-21', at, stale: s },
    { base: 'GBP', value: '1.1986', was: '1.1984', date: st ? '2026-12-14' : '2026-12-21', at, stale: s },
    { base: 'GBP', value: '1.1979', date: '2026-12-11', at: '2026-12-11T15:02:00Z', stale: st ? s : 'Rate date too old' },
    { base: 'PLN', value: '0.2341', date: st ? '2026-12-14' : '2026-12-21', at, stale: s },
    { base: 'SEK', value: '0.0894', date: st ? '2026-12-14' : '2026-12-21', at, stale: s },
    { base: 'USD', value: '0.9216', date: st ? '2026-12-14' : '2026-12-21', at, stale: s },
  ]
}
const big = (t: ReactNode) => <p className="text-stat font-semibold tabular-nums [overflow-wrap:anywhere]">{t}</p>
export function Rates() {
  const stale = state() === 'stale'
  const off = state() === 'off'
  const fresh = (r: Rate) => r.stale ? <><Flag tone="stale" icon={History}>Stale</Flag><Sub className="mt-0.5">{r.stale}</Sub></> : <Settled>Current</Settled>
  const val = (r: Rate) => <><span className="font-medium tabular-nums">{r.value}</span>{r.was && <Sub>was {r.was}</Sub>}</>
  return (
    <div>
      <Crumb />
      <PageHeader title="Exchange rates" description="Published reference rates for converted totals. They are not what a bank or card would charge." actions={readOnly() ? undefined : <Button variant="outline" disabled={off}><RefreshCw aria-hidden className="size-4" />Refresh now</Button>} />
      {stale && <Band tone="stale" icon={History} title="The last refresh failed: the rate provider did not answer (unavailable)">The cached rates below are kept. A stale rate is never used in a converted total, so those totals leave amounts out and say why.</Band>}
      {off && <Band tone="neutral" icon={CircleOff} title="The rate provider is off" action={<Link to="/admin/settings/$group" params={{ group: 'rates' }} className="text-sm font-medium text-link underline">Exchange-rate provider</Link>}>These rates were cached while it was on. Nothing refreshes them.</Band>}
      <div className="mb-4 grid gap-3 min-[22rem]:grid-cols-2 sm:gap-4 xl:grid-cols-4">
        <StatTile label="Provider" icon={Building2} value={big(off ? 'Off' : 'frankfurter')} sub={<p>Source: ECB</p>} />
        <StatTile label="Last refresh" icon={stale ? undefined : Clock} tone={stale ? 'stale' : 'primary'} value={big(<RelativeTime value={stale || off ? '2026-12-14T15:02:00Z' : '2026-12-21T15:02:00Z'} />)} sub={<p>{stale ? 'Last one that worked. Tried again today.' : off ? 'Before it was turned off' : 'Scheduled, 5 currencies'}</p>} />
        <StatTile label="Reporting currency" icon={Banknote} value={big('EUR')} sub={<p>Every rate converts to this</p>} />
        <StatTile label="Stale after" icon={Layers} value={big('5 days')} sub={<p>A stale rate is never used in a converted total</p>} />
      </div>
      <Section title="Cached rates" flush>
        <Records
          caption="Cached exchange rates, newest rate date first within each pair"
          rows={RATES()}
          keyOf={(r) => r.base + r.date}
          cols={[
            { head: 'Pair', w: 'w-[14%]', cell: (r) => <Name>{r.base}/EUR</Name> },
            { head: 'Rate', w: 'w-[13%]', right: true, cell: val },
            { head: 'Rate date', w: 'w-[15%]', cell: (r) => <DateText value={r.date} /> },
            { head: 'Retrieved', w: 'w-[21%]', cell: (r) => <span className="tabular-nums">{formatInstant(r.at)}</span> },
            { head: 'Source', cell: () => 'frankfurter / ECB' },
            { head: 'Freshness', w: 'w-[18%]', cell: fresh },
          ]}
          card={(r) => (
            <>
              <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
                <div className="min-w-[min(9rem,100%)] flex-1"><Name className="font-semibold">{r.base}/EUR</Name><Sub>For <DateText value={r.date} /></Sub></div>
                <div className="space-y-1 text-right">{val(r)}<div>{fresh(r)}</div></div>
                <Sub className="basis-full">Retrieved {formatInstant(r.at)} · frankfurter / ECB</Sub>
              </div>
            </>
          )}
        />
        <div className="border-t border-border px-4 py-3 sm:px-5"><Button variant="outline" size="sm">Load more rates</Button></div>
      </Section>
    </div>
  )
}
