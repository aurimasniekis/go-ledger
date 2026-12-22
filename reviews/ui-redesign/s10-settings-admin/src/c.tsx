// S10c: Users, Roles, API tokens, Security, Sessions.
import { useEffect, type ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { CircleOff, KeyRound, Laptop, Link2, LogOut, Plus, ShieldCheck, Smartphone, TriangleAlert } from 'lucide-react'
import { cn } from '@/lib/utils'
import { formatInstant } from '@/lib/format'
import { ActionsMenu, type MenuAction } from '@/components/actions-menu'
import { Breadcrumb } from '@/components/breadcrumb'
import { Card, IconBox, Section } from '@/components/card'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { Field } from '@/components/field'
import { Notice } from '@/components/notice'
import { PageHeader } from '@/components/page-header'
import { RelativeTime } from '@/components/relative-time'
import { Button } from '@/components/ui/button'
import { Input, Select } from '@/components/ui/input'
import { Facts, Flag, Pairs, param, ReadOnlyBand, readOnly, Records, Settled, SheetShell, state, Sub, Tag, type IconType } from './ui'

const noop = () => {}
const Crumb = () => <Breadcrumb><Link to="/admin/settings">Settings</Link></Breadcrumb>
const Off = ({ children }: { children: ReactNode }) => <Settled icon={CircleOff} off>{children}</Settled>
const Name = ({ children, className }: { children: ReactNode; className?: string }) => <span className={cn('font-medium [overflow-wrap:anywhere]', className)}>{children}</span>
const When = ({ at }: { at: string }) => <span className="block tabular-nums"><RelativeTime value={at} /></span>
const Buttons = ({ save }: { save: string }) => <><Button type="button" variant="outline">Cancel</Button><Button type="button">{save}</Button></>
const More = ({ children }: { children: ReactNode }) => <div className="border-t border-border px-4 py-3 sm:px-5">{children}</div>

/* ---------- Users ---------- */

type U = { id: string; username: string; name?: string; you?: boolean; role: 'administrator' | 'read-only'; tf: boolean; sso: boolean; last?: string; disabled?: string }
const USERS: U[] = [
  { id: 'u1', username: 'alice', name: 'Alice Example', you: true, role: 'administrator', tf: true, sso: true, last: '2026-12-21T16:52:00Z' },
  { id: 'u2', username: 'bob', name: 'Bob Example', role: 'read-only', tf: false, sso: false, last: '2026-12-18T07:31:00Z' },
  { id: 'u3', username: 'carol', role: 'read-only', tf: false, sso: false },
  { id: 'u4', username: 'dave', name: 'Dave Example', role: 'administrator', tf: true, sso: false, last: '2026-09-02T19:20:00Z', disabled: '2026-10-01T08:00:00Z' },
]
const ROLE = { administrator: 'Administrator', 'read-only': 'Read-only' }
const initials = (u: U) => (u.name ? u.name.split(' ').map((w) => w[0]).join('') : u.username.slice(0, 2)).toUpperCase()
const Person = ({ u }: { u: U }) => (
  <span className="flex min-w-0 items-center gap-3">
    <span aria-hidden className={cn('grid size-9 shrink-0 place-items-center rounded-full @max-[14rem]:hidden bg-secondary text-xs font-semibold text-secondary-foreground', u.disabled && 'bg-muted text-muted-foreground')}>{initials(u)}</span>
    <span className="min-w-0"><Name>{u.name ?? u.username}</Name>{u.you && <span className="text-xs text-muted-foreground"> (you)</span>}<Sub className="[overflow-wrap:anywhere]">{u.name ? u.username : 'No display name'}</Sub></span>
  </span>
)
const TwoFactor = ({ on }: { on: boolean }) => (on ? <Settled icon={ShieldCheck}>On</Settled> : <Off>Off</Off>)
const Sso = ({ on }: { on: boolean }) => (on ? <Settled icon={Link2}>Linked</Settled> : <Off>Not linked</Off>)
// Past a week the relative time is only a date, so the full instant stands alone.
const recent = (at: string) => Date.now() - Date.parse(at) < 7 * 864e5
const LastIn = ({ u }: { u: U }) => <>{u.last ? recent(u.last) ? <><When at={u.last} /><Sub>{formatInstant(u.last)}</Sub></> : <span className="tabular-nums">{formatInstant(u.last)}</span> : <span className="text-muted-foreground">Never signed in</span>}</>
const Access = ({ u }: { u: U }) => <>{ROLE[u.role]}{u.disabled && <span className="mt-1 block"><Tag icon={CircleOff}>Disabled {formatInstant(u.disabled)}</Tag></span>}</>
const userMenu = (u: U) => !readOnly() && <ActionsMenu id={'user-' + u.id} name={u.username} actions={[['Edit'], ['Set password'], [u.disabled ? 'Enable' : 'Disable']].map(([l]): MenuAction => ({ key: l!, label: l, onSelect: noop }))} />
function UserSheet() {
  const u = USERS[1]!
  return (
    <SheetShell title="Edit bob" description="Saving asks you to confirm it is you, unless you signed in recently." footer={<Buttons save="Save changes" />}>
      <div className="space-y-4">
        <Field label="Username" name="username">{(p) => <Input {...p} defaultValue="bob" autoComplete="off" />}</Field>
        <Field label="Display name (optional)" name="name">{(p) => <Input {...p} defaultValue="Bob Example" />}</Field>
        <Field label="Role" name="role" hint="Read-only can see commitments and how things are organised, and change nothing but its own account.">{(p) => <Select {...p} defaultValue="read-only"><option value="administrator">Administrator</option><option value="read-only">Read-only</option></Select>}</Field>
        <div className="border-t border-border pt-2">
          <Facts items={[['Two-factor', <TwoFactor key="t" on={u.tf} />], ['Single sign-on', <Sso key="s" on={u.sso} />], ['Last sign-in', <LastIn key="l" u={u} />]]} />
        </div>
      </div>
    </SheetShell>
  )
}
export function UsersPage() {
  useEffect(() => {
    if (state() !== 'menu') return
    const t = setTimeout(() => [...document.querySelectorAll('[id="user-u2"]')].find((e) => (e as HTMLElement).offsetWidth > 0)?.dispatchEvent(new PointerEvent('pointerdown', { button: 0, bubbles: true })), 100)
    return () => clearTimeout(t)
  }, [])
  return (
    <div>
      <Crumb />
      <PageHeader title="Users" description="Who can sign in, and as what. A user is disabled, never deleted, so the history stays whole." actions={readOnly() ? undefined : <Button><Plus aria-hidden className="size-4" />Add user</Button>} />
      {readOnly() && <ReadOnlyBand grant="users:write" what="the users" />}
      <Card>
        <Records
          top={false}
          caption="Users"
          rows={USERS}
          keyOf={(u) => u.id}
          cols={[
            { head: 'User', w: 'w-[27%]', cell: (u) => <Person u={u} /> },
            { head: 'Role', w: 'w-[18%]', cell: (u) => <Access u={u} /> },
            { head: 'Two-factor', w: 'w-[14%]', cell: (u) => <TwoFactor on={u.tf} /> },
            { head: 'Single sign-on', w: 'w-[15%]', cell: (u) => <Sso on={u.sso} /> },
            { head: 'Last sign-in', cell: (u) => <LastIn u={u} /> },
            ...(readOnly() ? [] : [{ head: 'Actions', w: 'w-16', actions: true, cell: userMenu }]),
          ]}
          card={(u) => (
            <>
              <div className="flex flex-wrap items-center gap-2"><div className="min-w-[min(8rem,100%)] flex-1"><Person u={u} /></div>{userMenu(u)}</div>
              <Pairs items={[['Role', <Access key="r" u={u} />], ['Two-factor', <TwoFactor key="t" on={u.tf} />], ['Single sign-on', <Sso key="s" on={u.sso} />], ['Last sign-in', <LastIn key="l" u={u} />]]} />
            </>
          )}
        />
      </Card>
      {param('sheet') === 'user' && <UserSheet />}
    </div>
  )
}

/* ---------- Roles ---------- */

type Res = { name: string; title: string; text: string; readOnlyRole?: boolean; noWrite?: boolean }
const RESOURCES: Res[] = [
  { name: 'commitments', title: 'Commitments', text: 'Recurring commitments: amount, schedule, dates and notes', readOnlyRole: true },
  { name: 'organisation', title: 'Organisation', text: 'Categories, labels and buckets, and where they are used', readOnlyRole: true },
  { name: 'connections', title: 'Bank connections', text: 'Connect, refresh and disconnect banks; accounts, balances and freshness' },
  { name: 'banking', title: 'Bank text', text: 'Raw transaction descriptions and counterparty names', noWrite: true },
  { name: 'merchants', title: 'Merchants', text: 'Which merchant a transaction belongs to' },
  { name: 'rules', title: 'Rules', text: 'Matching rules, which may hold bank text' },
  { name: 'decisions', title: 'Suggestions and alerts', text: 'Accept, correct, reject or revert a suggestion; dismiss an alert' },
  { name: 'rates', title: 'Exchange rates', text: 'Cached rates, and asking for fresh ones' },
  { name: 'settings', title: 'Settings', text: 'Runtime settings and where each value comes from' },
  { name: 'integrations', title: 'Integrations', text: 'Integration settings and secrets, which are write-only' },
  { name: 'users', title: 'Users', text: 'Accounts, their roles and whether they are disabled' },
  { name: 'tokens', title: 'All API tokens', text: 'List and revoke every user’s tokens, never the tokens themselves' },
  { name: 'audit', title: 'Audit log', text: 'Security-relevant changes and corrections', noWrite: true },
]
const Can = ({ r, admin }: { r: Res; admin: boolean }) => admin ? <Tag>{r.noWrite ? 'Read' : 'Read and change'}</Tag> : r.readOnlyRole ? <Tag>Read</Tag> : <span className="text-small text-muted-foreground">No access</span>
export function RolesPage() {
  const title = (r: Res) => <><Name>{r.title}</Name> <span className="font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">{r.name}</span><Sub>{r.text}</Sub></>
  return (
    <div>
      <Crumb />
      <PageHeader title="Roles" description="Roles are built in and can’t be edited. A user has one. An API token never holds more than its owner’s role." />
      <Card>
        <Records
          top={false}
          caption="What each role may read and change"
          rows={RESOURCES}
          keyOf={(r) => r.name}
          cols={[{ head: 'Area', cell: title }, { head: 'Administrator', w: 'w-[20%]', cell: (r) => <Can r={r} admin /> }, { head: 'Read-only', w: 'w-[20%]', cell: (r) => <Can r={r} admin={false} /> }]}
          card={(r) => <>{title(r)}<Pairs items={[['Administrator', <Can key="a" r={r} admin />], ['Read-only', <Can key="r" r={r} admin={false} />]]} /></>}
        />
        <p className="border-t border-border px-4 py-3 text-xs text-muted-foreground sm:px-5">Every signed-in user also manages their own password, two-factor, sessions and API tokens, whatever their role.</p>
      </Card>
    </div>
  )
}

/* ---------- API tokens ---------- */

type T = { id: string; name: string; owner: string; hint: string; grants: string[]; root?: boolean; status: 'Active' | 'Expired' | 'Revoked'; at?: string; expires?: string; used?: string }
const TOKENS: T[] = [
  { id: 't1', name: 'Terraform', owner: 'alice', hint: 'ldgr_AbCd…wXyZ', grants: ['commitments:write', 'organisation:write', 'rules:write', 'settings:read', 'users:read'], status: 'Active', expires: '2027-03-01T00:00:00Z', used: '2026-12-21T17:05:00Z' },
  { id: 't2', name: 'Home dashboard', owner: 'bob', hint: 'ldgr_EfGh…sTuV', grants: ['commitments:read'], status: 'Active', used: '2026-12-21T18:01:00Z' },
  { id: 't3', name: 'Recovery', owner: 'alice', hint: 'ldgr_IjKl…oPqR', grants: [], root: true, status: 'Active' },
  { id: 't4', name: 'Old script', owner: 'alice', hint: 'ldgr_MnOp…kLmN', grants: ['connections:read', 'rates:read'], status: 'Expired', expires: '2026-11-30T00:00:00Z', used: '2026-11-29T22:14:00Z' },
  { id: 't5', name: 'Laptop test', owner: 'dave', hint: 'ldgr_QrSt…gHiJ', grants: ['commitments:read', 'organisation:read'], status: 'Revoked', at: '2026-10-01T08:02:00Z', used: '2026-09-02T19:44:00Z' },
]
const Grants = ({ t }: { t: T }) => t.root ? <Flag tone="stale" icon={TriangleAlert}>Root: everything its owner may do</Flag> : (
  <span className="flex flex-wrap items-center gap-1">
    {t.grants.slice(0, 2).map((g) => <Tag key={g} className="font-mono font-medium"><span className="[overflow-wrap:anywhere]">{g}</span></Tag>)}
    {t.grants.length > 2 && <button type="button" aria-expanded={false} aria-label={'Show ' + (t.grants.length - 2) + ' more grants of ' + t.name} className="min-h-6 rounded-sm px-1 text-xs font-medium text-link hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring max-lg:min-h-11">+{t.grants.length - 2} more</button>}
  </span>
)
const TStatus = ({ t }: { t: T }) => t.status === 'Active' ? <Settled>Active</Settled> : <><Off>{t.status}</Off>{t.at && <Sub>{formatInstant(t.at)}</Sub>}</>
const Expires = ({ t }: { t: T }) => t.expires ? <span className="tabular-nums">{formatInstant(t.expires)}</span> : <span className="text-muted-foreground">Never</span>
const Used = ({ t }: { t: T }) => t.used ? <span className="tabular-nums"><RelativeTime value={t.used} /></span> : <span className="text-muted-foreground">Never</span>
function Tokens({ rows, owner, caption }: { rows: T[]; owner: boolean; caption: string }) {
  const revoke = (t: T) => t.status !== 'Revoked' && !readOnly() && <Button variant="outline" size="sm" aria-label={'Revoke token ' + t.name}>Revoke</Button>
  const name = (t: T) => <><Name>{t.name}</Name><Sub className="font-mono [overflow-wrap:anywhere]">{t.hint}</Sub></>
  return (
    <Records
      top={owner}
      caption={caption}
      rows={rows}
      keyOf={(t) => t.id}
      cols={[
        { head: 'Token', w: 'w-[15%]', cell: name },
        ...(owner ? [{ head: 'Owner', w: 'w-[7%]', cell: (t: T) => t.owner }] : []),
        { head: 'May do', cell: (t) => <Grants t={t} /> },
        { head: 'Status', w: 'w-[13%]', cell: (t) => <TStatus t={t} /> },
        { head: 'Expires', w: 'w-[16%]', cell: (t) => <Expires t={t} /> },
        { head: 'Last used', w: 'w-[10%]', cell: (t) => <Used t={t} /> },
        ...(readOnly() ? [] : [{ head: 'Actions', w: 'w-28', actions: true, cell: revoke }]),
      ]}
      card={(t) => (
        <>
          <div className="flex flex-wrap items-center gap-2"><div className="min-w-[min(8rem,100%)] flex-1">{name(t)}</div>{revoke(t)}</div>
          <Pairs items={[...(owner ? [['Owner', t.owner] as [string, ReactNode]] : []), ['May do', <Grants key="g" t={t} />], ['Status', <TStatus key="s" t={t} />], ['Expires', <Expires key="e" t={t} />], ['Last used', <Used key="u" t={t} />]]} />
        </>
      )}
    />
  )
}
export function AllTokens() {
  return (
    <div>
      <Crumb />
      <PageHeader title="All API tokens" description="Every user’s tokens, including expired and revoked ones. Only a hint is ever shown, never the token." />
      {readOnly() && <ReadOnlyBand grant="tokens:write" what="the tokens" />}
      <Card>
        <div className="px-4 py-3 sm:px-5">
          <label className="flex flex-wrap items-center gap-x-3 gap-y-1 text-small font-medium">Owner<Select name="owner" className="w-auto min-w-40 max-w-full"><option>Everyone</option><option>alice</option><option>bob</option><option>carol</option><option>dave</option></Select></label>
        </div>
        <Tokens owner rows={TOKENS} caption="All API tokens" />
        <More><Button variant="outline" size="sm">Load more tokens</Button></More>
      </Card>
    </div>
  )
}
function TokenSheet() {
  const on = ['commitments:read', 'organisation:read', 'rates:read']
  return (
    <SheetShell title="Create a token" description="The token is shown once, when it is created." footer={<Buttons save="Create token" />}>
      <div className="space-y-4">
        <Field label="Name" name="name" hint="So you can recognise it later, such as the tool that uses it.">{(p) => <Input {...p} defaultValue="Kitchen display" />}</Field>
        <fieldset>
          <legend className="text-sm font-medium">May do</legend>
          <p className="text-xs text-muted-foreground">Only what your own role holds. Change also allows reading.</p>
          <ul className="@container mt-2 divide-y divide-border rounded-xl border border-border">
            {RESOURCES.map((r) => (
              <li key={r.name} className="flex flex-wrap items-center gap-x-4 px-3 py-1">
                <span className="min-w-[min(8rem,100%)] flex-1 text-small font-medium">{r.title}</span>
                {(['read', 'write'] as const).filter((a) => a === 'read' || !r.noWrite).map((a) => (
                  <label key={a} className={cn('flex min-h-9 items-center gap-2 text-small max-lg:min-h-11', '@min-[19rem]:w-[4.75rem]', r.noWrite && '@min-[19rem]:mr-[5.75rem]')}>
                    <input type="checkbox" className="size-4 accent-primary" defaultChecked={on.includes(r.name + ':' + a)} aria-label={(a === 'read' ? 'Read ' : 'Change ') + r.title} />
                    {a === 'read' ? 'Read' : 'Change'}
                  </label>
                ))}
              </li>
            ))}
          </ul>
        </fieldset>
        <Field label="Expires (optional)" name="exp" hint="Your local time. Leave empty for a token that never expires.">{(p) => <Input {...p} type="datetime-local" defaultValue="2027-06-30T00:00" />}</Field>
        <div className="space-y-2">
          <label className="flex min-h-9 items-center gap-2 text-sm font-medium max-lg:min-h-11"><input type="checkbox" className="size-4 accent-primary" />Root token</label>
          <Notice className="rounded-xl border text-xs">A root token holds every grant your role holds, now and in later versions of Ledger, and never expires unless you set an expiry. Anyone with it can act as you through the API. Store it like a password.</Notice>
        </div>
      </div>
    </SheetShell>
  )
}
export function MyTokens() {
  return (
    <div>
      <PageHeader title="Your API tokens" description="A token lets a script or tool use the API as you, within what you allow. It skips two-factor and password checks." actions={<Button><Plus aria-hidden className="size-4" />Create token</Button>} />
      <Card><Tokens owner={false} rows={TOKENS.filter((t) => t.owner === 'alice')} caption="Your API tokens" /></Card>
      {param('sheet') === 'token' && <TokenSheet />}
    </div>
  )
}

/* ---------- Security ---------- */

const Panel = ({ icon, title, status, children, actions }: { icon: IconType; title: string; status: ReactNode; children: ReactNode; actions: ReactNode }) => (
  <Section title={title} icon={icon} action={<span className="text-small">{status}</span>} className="flex flex-col" bodyClassName="flex flex-1 flex-col">
    <div className="flex-1">{children}</div>
    <div className="mt-4 flex flex-wrap gap-2 max-lg:*:min-h-11">{actions}</div>
  </Section>
)
function PasswordSheet() {
  return (
    <SheetShell title="Change password" description="Your other sessions are signed out. This one stays." footer={<Buttons save="Change password" />}>
      <div className="space-y-4">
        <Field label="New password" name="pw">{(p) => <Input {...p} type="password" autoComplete="new-password" />}</Field>
        <Field label="Repeat the new password" name="again">{(p) => <Input {...p} type="password" autoComplete="new-password" />}</Field>
      </div>
    </SheetShell>
  )
}
export function Security() {
  const off = state() === 'off'
  return (
    <div>
      <PageHeader title="Account security" description="How you sign in to Ledger. Changes here ask you to confirm it is you." />
      <div className="grid gap-4 lg:grid-cols-2 xl:grid-cols-3">
        <Panel icon={ShieldCheck} title="Two-factor" status={<TwoFactor on={!off} />} actions={off ? <Button>Set up an authenticator</Button> : <><Button variant="outline">Replace authenticator</Button><Button variant="outline">New recovery codes</Button></>}>
          {off ? <p className="text-sm">Signing in has no second step. An authenticator app adds one.</p> : <><Facts items={[['Authenticator app', <>Since 2026-08-14 10:22 UTC</>], ['Recovery codes', '8 left']]} /><p className="text-xs text-muted-foreground">This Ledger requires two-factor, so it can’t be turned off.</p></>}
        </Panel>
        <Panel icon={KeyRound} title="Password" status={off ? <Off>Not set</Off> : <Settled>Set</Settled>} actions={<Button variant="outline">{off ? 'Set a password' : 'Change password'}</Button>}>
          {off ? <p className="text-sm">You sign in with single sign-on only.</p> : <><Facts items={[['Changed', '2026-10-04 07:55 UTC']]} /><p className="text-xs text-muted-foreground">Changing it signs out your other sessions.</p></>}
        </Panel>
        <Panel icon={Link2} title="Single sign-on" status={<Sso on />} actions={<Button variant="outline" disabled={off}>Unlink</Button>}>
          <Facts items={[['Provider', 'Example ID'], ['Account', 'alice@example.com'], ['Linked', '2026-08-14 10:30 UTC']]} />
          {off && <p className="text-xs text-muted-foreground">Set a password first: this is your only way to sign in.</p>}
        </Panel>
      </div>
      {param('sheet') === 'password' && <PasswordSheet />}
    </div>
  )
}

/* ---------- Sessions ---------- */

type S = { id: string; what: string; icon: IconType; here?: boolean; address: string; since: string; seen: string; idle: string; latest: string }
const SESSIONS: S[] = [
  { id: 's1', what: 'Firefox 146 on Linux', icon: Laptop, here: true, address: '192.0.2.10', since: '2026-12-21T16:52:00Z', seen: '2026-12-21T18:10:00Z', idle: '2026-12-21T18:40:00Z', latest: '2026-12-22T04:52:00Z' },
  { id: 's2', what: 'Safari 26 on iPhone', icon: Smartphone, address: '198.51.100.24', since: '2026-12-21T12:05:00Z', seen: '2026-12-21T17:58:00Z', idle: '2026-12-21T18:28:00Z', latest: '2026-12-22T00:05:00Z' },
  { id: 's3', what: 'Unknown browser', icon: Laptop, address: 'Unknown address', since: '2026-12-21T09:40:00Z', seen: '2026-12-21T17:49:00Z', idle: '2026-12-21T18:19:00Z', latest: '2026-12-21T21:40:00Z' },
]
export function Sessions() {
  const rows = state() === 'one' ? SESSIONS.slice(0, 1) : SESSIONS
  const what = (s: S, phone = false) => <span className="flex min-w-0 items-center gap-3"><IconBox icon={s.icon} className="@max-[12rem]:hidden" /><span className="min-w-0"><Name>{s.what}</Name>{s.here ? <Sub className="font-medium text-foreground">This session</Sub> : phone && <Sub className="[overflow-wrap:anywhere]">{s.address}</Sub>}</span></span>
  const ends = (s: S) => <><span className="block tabular-nums">{formatInstant(s.idle)} if idle</span><Sub>Latest {formatInstant(s.latest)}</Sub></>
  const end = (s: S) => s.here ? <Button variant="ghost" size="sm" aria-label="Sign out of this session" className="whitespace-nowrap"><LogOut aria-hidden className="size-4" />Sign out</Button> : <Button variant="outline" size="sm" aria-label={'End the session on ' + s.what + ' from ' + s.address}>End</Button>
  return (
    <div>
      <PageHeader title="Sessions" description="Where you are signed in. An ended session is signed out on its next request." actions={rows.length > 1 ? <Button variant="outline">End all other sessions</Button> : undefined} />
      <Card>
        <Records
          top={false}
          caption="Your sessions"
          rows={rows}
          keyOf={(s) => s.id}
          cols={[
            { head: 'Browser', w: 'w-[24%]', cell: (s) => what(s) },
            { head: 'Address', w: 'w-[14%]', cell: (s) => s.address },
            { head: 'Signed in', w: 'w-[17%]', cell: (s) => <span className="tabular-nums">{formatInstant(s.since)}</span> },
            { head: 'Last active', w: 'w-[11%]', cell: (s) => (s.here ? 'Now' : <When at={s.seen} />) },
            { head: 'Ends', cell: ends },
            { head: 'Actions', w: 'w-36', actions: true, cell: end },
          ]}
          card={(s) => (
            <>
              <div className="flex flex-wrap items-center gap-2"><div className="min-w-[min(9rem,100%)] flex-1">{what(s, true)}</div>{end(s)}</div>
              <Pairs items={[...(s.here ? [['Address', s.address] as [string, ReactNode]] : []), ['Last active', s.here ? 'Now' : <When key="w" at={s.seen} />], ['Signed in', formatInstant(s.since)], ['Ends', ends(s)]]} />
            </>
          )}
        />
        {rows.length === 1 && <p className="border-t border-border px-4 py-3 text-small text-muted-foreground sm:px-5">You are not signed in anywhere else.</p>}
      </Card>
      <ConfirmDialog open={state() === 'confirm'} onOpenChange={noop} title="End all other sessions?" description="Every other browser you are signed in on is signed out on its next request. This one stays signed in." confirmLabel="End other sessions" onConfirm={async () => {}} />
    </div>
  )
}
