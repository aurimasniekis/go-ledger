import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import { CircleCheck, Clock } from 'lucide-react'
import { ApiError, splitErrors } from '@/lib/api'
import { holds, useMe } from '@/lib/auth'
import { formatInstant } from '@/lib/format'
import { isVersionConflict, useOptimisticSave } from '@/lib/optimistic-save'
import { changedSince, maybeOwnText, mayBeSaved, type Standing, useSave, maybeSavedText, storedText } from '@/lib/saves'
import { holdsSent, sameDuration, type Same } from '@/lib/same-value'
import { sentFrom } from '@/lib/session-end'
import { ChangedElsewhere, takeOver, type Change, type FormMembers } from '@/lib/sheet-form'
import { cn } from '@/lib/utils'
import { useAnnounce } from '@/components/announcer'
import { Button } from '@/components/ui/button'
import { Input, Select } from '@/components/ui/input'
import { AlertDialog, AlertDialogCancel, AlertDialogContent } from '@/components/ui/dialog'
import { Section } from '@/components/card'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { Field } from '@/components/field'
import { FormError } from '@/components/form-error'
import { useLeaveGuard } from '@/components/leave-guard'
import { Notice } from '@/components/notice'
import { PageHeader } from '@/components/page-header'
import { QueryState, Unread, useUnread } from '@/components/query-state'
import { SheetContent } from '@/components/sheet'
import { GuardedSheet, SheetCancel } from '@/components/sheet-guard'
import { StoredNote } from '@/components/stored-note'
import { Switch } from '@/components/switch'
import { useToast } from '@/components/toast'
import { Mono } from '@/components/mono'
import { groupKey, patchGroup, readGroup, resetGroup, settingsKey, useSettingsGroup, type PatchVars } from './api'
import { noteOwnWrite, ownSteps, useOwnWrites } from './own-writes'
import { GuardHelp, PasswordGuardNote, RotationSteps } from './signin-guide'
import { groupDef, type GroupDef, type MemberDef } from './registry'
import { sortingKey } from '@/features/sorting/api'
import { Band, ReadOnlyBand } from '@/components/band'
import { Facts } from '@/components/facts'
import { Flag, isLayer, SettingRow, SOURCE_LABEL, SourceChip, UnsavedBar, ValueWell, wholeSignOn, type RowIds } from './shared'
import type { SettingsGroup, SettingsSource } from './types'

type Draft = Record<string, string | boolean>
const isSecret = (m: MemberDef) => m.kind === 'secret' || m.kind === 'secret-multiline'
const asText = (v: unknown): string | boolean => (typeof v === 'boolean' ? v : v === null || v === undefined ? '' : Array.isArray(v) ? v.join(', ') : String(v))
const secretInfo = (g: SettingsGroup, m: MemberDef) => ({
  set: g[m.name + '_set'] === true,
  source: g[m.name + '_source'] as SettingsSource | undefined,
  state: g[m.name + '_state'] as 'ok' | 'unreadable' | undefined,
  setAt: g[m.name + '_set_at'] as string | null | undefined,
})

// What Go's time.ParseDuration takes, which is what the server parses: "90s", "1h30m", "0".
const DURATION = /^[+-]?(0|((\d+(\.\d*)?|\.\d+)(ns|us|µs|μs|ms|s|m|h))+)$/

/** The changed members as a merge patch, and what is wrong with the edits. Secrets are written through their own dialog, never here. */
function buildPatch(def: GroupDef, g: SettingsGroup, draft: Draft) {
  const patch: Record<string, unknown> = {}
  const errors: Record<string, string> = {}
  for (const m of def.members) {
    if (isSecret(m) || !(m.name in draft) || g.pinned.includes(m.name)) continue
    const value = draft[m.name]!
    if (value === asText(g[m.name])) continue
    if (typeof value === 'boolean') {
      patch[m.name] = value
      continue
    }
    const text = m.kind === 'pem' ? value : value.trim()
    if (text.trim() === '') {
      // Clearing removes the stored value; a value that is not stored here has nothing to remove.
      if (g.sources[m.name] === 'api') patch[m.name] = null
      else errors[m.name] = `This value comes from ${g.sources[m.name] ? SOURCE_LABEL[g.sources[m.name]!] : 'configuration or the default'}; set a value instead.`
    } else if (m.kind === 'list') {
      patch[m.name] = text.split(/[\s,]+/).filter(Boolean)
    } else if (m.kind === 'int') {
      if (/^\d+$/.test(text)) patch[m.name] = Number(text)
      else errors[m.name] = 'Enter a whole number.'
    } else if (m.kind === 'duration' && !DURATION.test(text)) {
      errors[m.name] = 'Write a duration with a unit, such as 30s, 15m or 6h.'
    } else patch[m.name] = text
  }
  return { patch, errors }
}

/**
 * The patch, with what each save without an answer would have changed (`sent`): a value put back to what it was is sent.
 * To remove what one of those may have stored, the member counts as stored here.
 */
function patchSince(def: GroupDef, g: SettingsGroup, draft: Draft, sent: Record<string, unknown>[]) {
  const now = buildPatch(def, g, draft)
  const stored = sent.flatMap((s) => Object.entries(s).flatMap(([k, v]) => (v === null ? [] : [[k, 'api' as const]])))
  const sources = { ...g.sources, ...Object.fromEntries(stored) }
  const since = sent.map((s) => buildPatch(def, { ...g, ...s, sources } as SettingsGroup, draft).patch)
  return { errors: now.errors, patch: Object.assign({}, ...since, now.patch) as Record<string, unknown> }
}

/** The name a configuration layer sets a member by: its variable, flag or key. A value is never part of it. */
function outsideName(key: string, source: SettingsSource): string {
  if (source === 'environment' || source === 'dotenv') return 'LEDGER_' + key.toUpperCase().replaceAll('.', '_')
  if (source === 'flag') return '--' + key
  if (source === 'file') return key + '_file'
  return key
}

/** A member's value in words, for a well and for "was …". */
const shown = (v: unknown): string => {
  const t = asText(v)
  return typeof t === 'boolean' ? (t ? 'On' : 'Off') : t === '' ? 'Empty' : t
}

/** Focus on a member's control (a secret has only its buttons): after Undo, Discard and a save. */
function focusMember(name: string | undefined): boolean {
  if (!name) return false
  const row = document.querySelector(`[data-member="${name}"]`)
  const el = row?.querySelector<HTMLElement>('input, select, textarea, [role="switch"]') ?? row?.querySelector<HTMLElement>('button')
  el?.focus()
  return !!el
}

/** Focus on a value that needs fixing, with its message clear of the unsaved bar; when both do not fit, the field at the top. */
function focusProblem(name: string | undefined) {
  if (!focusMember(name)) return
  document.querySelector(`[data-member="${name}"] [data-field-error]`)?.scrollIntoView?.({ block: 'nearest' })
  const field = document.activeElement!
  if (field.getBoundingClientRect().top < 0) field.scrollIntoView?.({ block: 'start' })
}

// A group for takeOver: a list is a set of names, a secret only says that it was written.
type Values = Record<string, string | boolean | string[]>
const names = (text: string) => text.split(/[\s,]+/).filter(Boolean)
/** The same names in any order, each as often: a repeated name is not passed for another one. */
const sameNames = (a: string[], b: string[]) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort())
const valueOf = (m: MemberDef, v: string | boolean): string | boolean | string[] => (m.kind === 'list' ? names(String(v)) : v)
const valuesOf = (def: GroupDef, g: SettingsGroup): Values => Object.fromEntries(def.members.map((m) => [m.name, isSecret(m) ? '' : valueOf(m, asText(g[m.name]))]))
const written = (g: SettingsGroup, m: MemberDef) => {
  const s = secretInfo(g, m)
  return [s.set, s.setAt, s.source].join()
}
const formMembers = (def: GroupDef) =>
  Object.fromEntries(
    def.members.map((m) => [
      m.name,
      m.kind === 'list'
        ? { label: m.label, set: true, show: (v: string[]) => v.join(', ') || 'empty', same: sameNames }
        : { label: m.label, written: isSecret(m) ? (g: SettingsGroup) => written(g, m) : undefined },
    ]),
  ) as unknown as FormMembers<SettingsGroup, Values>

/** The edits made on `was`, carried over to `now`, and what changed between the two (ADR-0109's rule, see takeOver). `before` is what the page still lists from an earlier refusal. */
function carryOver(def: GroupDef, was: SettingsGroup, now: SettingsGroup, draft: Draft, locked: (k: string) => boolean, before: Change<Values>[]) {
  const edits: Values = {}
  for (const m of def.members) if (m.name in draft) edits[m.name] = valueOf(m, draft[m.name]!)
  const next = takeOver<SettingsGroup, Values>(valuesOf(def, was), valuesOf(def, now), edits, formMembers(def), (k) => locked(String(k)), before)
  const kept: Draft = Object.fromEntries(
    Object.entries(next.edits).map(([k, v]) => [k, !Array.isArray(v) ? v! : sameNames(v, names(String(draft[k]))) ? draft[k]! : v.join(', ')]),
  )
  const rewritten = def.members.flatMap((m): Change<Values>[] =>
    isSecret(m) && written(was, m) !== written(now, m) ? [{ member: m.name, text: 'It was written again or cleared elsewhere.' }] : [],
  )
  return { draft: kept, changes: [...next.changes, ...rewritten] }
}

/** Whether the group holds all that a save sent: a removed value is one that is not stored here any more. */
function holdsPatch(def: GroupDef, now: SettingsGroup, patch: Record<string, unknown>): boolean {
  const kinds: Partial<Record<MemberDef['kind'], Same[string]>> = { duration: sameDuration, list: sameNames, pem: (a: string, b: string) => a.trim() === b.trim() }
  const same = Object.fromEntries(def.members.flatMap((m) => (kinds[m.kind] ? [[m.name, kinds[m.kind]!]] : [])))
  const [removed, set] = [true, false].map((gone) => Object.entries(patch).filter(([, v]) => (v === null) === gone)) as [[string, unknown][], [string, unknown][]]
  return removed.every(([k]) => now.sources[k] !== 'api') && holdsSent(Object.fromEntries(set), now, same)
}

/** Whether the two differ in nothing but the secrets named. */
const onlySecrets = (def: GroupDef, was: SettingsGroup, now: SettingsGroup, secrets: string[]) =>
  was.pinned.join() === now.pinned.join() &&
  def.members.every((m) => (isSecret(m) ? secrets.includes(m.name) || written(was, m) === written(now, m) : asText(was[m.name]) === asText(now[m.name]) && was.sources[m.name] === now.sources[m.name]))

/** A settings page that is one group's form. */
export function SettingsGroupPage({ name }: { name: string }) {
  const def = groupDef(name)!
  return <GroupPage def={def} />
}

function GroupPage({ def }: { def: GroupDef }) {
  const q = useSettingsGroup(def.name)
  const title = useRef<HTMLHeadingElement>(null)
  return (
    <div>
      <PageHeader title={wholeSignOn(def.title)} titleId="settings-title" titleRef={title} description={def.summary} />
      <QueryState query={q} label={`${def.title} settings`} stamp="none">{(g) => <GroupForm def={def} latest={g} />}</QueryState>
    </div>
  )
}

/** A group's form on a page that holds more than it, under a heading of its own. */
export function SettingsGroupSection({ name, title, legend }: { name: string; title?: string; legend?: boolean }) {
  const def = groupDef(name)!
  const q = useSettingsGroup(def.name)
  return (
    // Not a region: the card inside is one already, under the group's own title.
    <div className="mt-6 first:mt-0">
      <h2 className="text-heading font-semibold">{title ?? def.title}</h2>
      <p className="mb-3 text-small text-muted-foreground">{def.summary}</p>
      <QueryState query={q} label={`${def.title} settings`} stamp="none">{(g) => <GroupForm def={def} latest={g} part={title ?? def.title} legend={legend} />}</QueryState>
    </div>
  )
}

/** A new zone or currency changes what other screens show. */
const refreshOthers = (qc: QueryClient) => void qc.invalidateQueries({ predicate: (q) => q.queryKey[0] !== 'settings' && q.queryKey[0] !== 'session' && q.queryKey[0] !== 'me' })

/** `part` names the group on a page that holds several: its side cards then carry the name, and one of them, `legend`, explains the sources. */
function GroupForm({ def, latest, part, legend }: { def: GroupDef; latest: SettingsGroup; part?: string; legend?: boolean }) {
  const qc = useQueryClient()
  const me = useMe()
  const unread = useUnread(me, 'your permissions')
  const toast = useToast()
  const formId = useId()
  const canWrite = holds(me.data?.grants, def.grant + ':write')
  const [draft, setDraft] = useState<Draft>({})
  const [local, setLocal] = useState<Record<string, string>>({})
  /** A save waiting for the person to confirm a change of the reporting zone. */
  const [asking, setAsking] = useState<{ vars: PatchVars; from: string; to: string } | null>(null)
  const [secretFor, setSecretFor] = useState<MemberDef | null>(null)
  const [clearing, setClearing] = useState<MemberDef | null>(null)
  const [resetting, setResetting] = useState(false)
  /** The members edited since the last refused save: the server's message about one no longer describes what is typed. */
  const [edited, setEdited] = useState<string[]>([])
  /** The edits the running save sends. A field changed while it runs is newer than that and stays unsaved. */
  const sent = useRef<Draft>({})
  const zoneConfirmed = useRef(false)
  /** A save that turns password sign-in off, waiting for the person to confirm it. */
  const [askingOff, setAskingOff] = useState<PatchVars | null>(null)
  const offConfirmed = useRef(false)
  // Single sign-on credentials cannot change while password sign-in is off (ADR-0066 point 19a); the oidc page reads that from the auth group.
  const authQ = useSettingsGroup('auth', def.name === 'oidc')
  const passwordOn = def.name === 'auth' ? latest['password.enabled'] === true : authQ.data ? authQ.data['password.enabled'] === true : undefined
  const locked = (m: MemberDef) => def.name === 'oidc' && m.credential === true && passwordOn === false
  /** Set once a Clear or Reset succeeded: only then did the action take away what opened its dialog. */
  const clearedSecret = useRef<string | null>(null)
  const resetDone = useRef(false)
  /** The group the edits were made on. While something is being edited a reload changes nothing here, so a save over someone else's change is refused. */
  const [held, setHeld] = useState(latest)
  /** What changed under the edits, found when a save was refused. */
  const [changes, setChanges] = useState<Change<Values>[]>([])
  /** A refused write of a secret, Clear or Reset, and the refusal the latest group was already taken over for. */
  const [refusal, setRefusal] = useState<unknown>(null)
  const [settled, setSettled] = useState<unknown[]>([])
  const changesView = useRef<HTMLDivElement>(null)
  /** A refused save that the page has since followed the server past: what it says is no longer about anything here. */
  const [outdated, setOutdated] = useState<unknown>(null)
  /** An earlier save of this page whose answer was lost turned out to be stored (ADR-0116, point 8): what it sent, until the next save. */
  const [stored, setStored] = useState<Record<string, unknown> | null>(null)
  /** Where focus goes when a dialog closes after an action removed what opened it: never a disabled button or the page body. */
  const focusAfter = (e: Event, target: () => HTMLElement | null | undefined) => {
    const el = target() ?? document.getElementById('settings-title')
    if (!el) return
    e.preventDefault()
    el.focus()
  }

  const save = useOptimisticSave<PatchVars, SettingsGroup, SettingsGroup>({
    queryKey: groupKey(def.name),
    what: `The ${def.title} settings`,
    mutationFn: (v) => patchGroup(def.name, v, { leaveTold: true }),
    sends: (v) => ({ version: v.version, values: v.patch }),
    // The edits are now made on the save's answer, which holds nobody else's changes (the write named its version).
    reconcile: (_c, server) => {
      setHeld(server)
      return server
    },
    onSaved: (s, vars) => {
      const was = sent.current
      setDraft((d) => Object.fromEntries(Object.entries(d).filter(([k, v]) => !(k in was) || was[k] !== v)))
      setChanges([])
      // The bar with the Save button goes away: focus moves to the first member that was saved, never to the page body.
      const active = document.activeElement
      if (!active || active === document.body || active.closest('[data-unsaved-bar]')) focusMember(def.members.find((m) => m.name in vars.patch)?.name)
      // A change that was stored but not applied is told by the band on the page, not by a toast that reads as success.
      if (s.apply_state.state !== 'failed') {
        const cleared = def.members.filter((m) => vars.patch[m.name] === null && s.sources[m.name]).map((m) => `${m.label} now comes from ${SOURCE_LABEL[s.sources[m.name]!]}.`)
        toast({ title: `${def.title} settings saved`, description: cleared.length > 0 ? cleared.join(' ') : undefined })
      }
      void qc.invalidateQueries({ queryKey: [...settingsKey, 'list'] })
      // Its state and the list to agree to follow from these settings.
      if (def.name === 'assistant') void qc.invalidateQueries({ queryKey: sortingKey })
      if (def.name === 'reporting') refreshOthers(qc)
    },
    messages: {
      saved: (s) => (s.apply_state.state === 'failed' ? `${def.title} settings saved, but not applied (${s.apply_state.code ?? 'apply_failed'}).` : ''),
      failed: (e): string =>
        // Whose change it was is known only once the latest values are here.
        (e instanceof ApiError && e.code === 'reclassification_required') || (isVersionConflict(e) && save.tracked.unanswered.on(held.version)) ? '' : mayBeSaved(e) ? `Not confirmed: ${maybeSavedText(e.message)}` : `Not saved: ${e.message}`,
    },
  })

  const pending = save.phase === 'pending'
  const differs = (m: MemberDef, from: SettingsGroup) => m.name in draft && !from.pinned.includes(m.name) && draft[m.name] !== asText(from[m.name])
  const using = (c: Change<Values>) => {
    const m = def.members.find((x) => x.name === c.member)!
    if (!c.mine || !(m.name in draft)) return false
    const mine = c.mine.value
    return Array.isArray(mine) ? sameNames(mine, names(String(draft[m.name]))) : draft[m.name] === mine
  }
  // A value of theirs that is still beside the form is not saved either.
  const offered = changes.some((c) => c.mine && !using(c))
  const sentOn = (s: SettingsGroup) => save.tracked.unanswered.lefts(s.version, {} as Record<string, unknown>)
  const putBack = Object.keys(patchSince(def, held, draft, sentOn(held)).patch).length > 0
  const editing = pending || offered || secretFor !== null || clearing !== null || resetting || putBack || def.members.some((m) => differs(m, held))
  if (!editing && held !== latest) {
    setHeld(latest)
    setDraft({})
    setChanges([])
    if (save.error) setOutdated(save.error)
    // A refusal with no edit left to carry over is done with.
    if (refusal && !settled.includes(refusal)) setSettled((s) => [...s, refusal])
  }
  /** What the page shows, and what a write is made on. */
  const g = editing ? held : latest
  const { patch, errors } = patchSince(def, g, draft, sentOn(g))
  const refusals = [save.phase === 'failed' ? save.error : undefined, refusal].filter(
    (e): e is ApiError => e instanceof ApiError && (e.code === 'version_conflict' || e.code === 'setting_pinned') && !settled.includes(e),
  )
  // The refusal can name the version it was refused for: a reload that is still older is not taken for the latest.
  const wanted = refusals[0]?.reconciliation?.current_version
  // A newer group that only this page's own secret writes made holds nobody else's changes: the edits are now made on it.
  // While one of those writes has no answer, nothing is decided: it may yet be refused.
  const ownWrites = useOwnWrites(def.name)
  const steps = editing && latest !== held ? ownSteps(ownWrites, held.version, latest.version) : undefined
  const own = steps && onlySecrets(def, held, latest, steps.members) ? steps.state : undefined
  if (own === 'done') {
    setHeld(latest)
    const past = refusals.filter((e) => (e.reconciliation?.current_version ?? latest.version + 1) <= latest.version)
    if (past.length > 0) setSettled((s) => [...s, ...past])
  }
  if (!own && editing && refusals.length > 0 && latest !== held && !(typeof wanted === 'number' && latest.version < wanted)) {
    // What an earlier save of this page stored is where the edits start from: only what was typed since is still one.
    const sentBefore = save.tracked.unanswered.stored(held.version, (v) => holdsPatch(def, latest, v))
    const [from, typed] = [{ ...held }, { ...draft }]
    for (const k of Object.keys(sentBefore ?? {})) {
      from[k] = latest[k]
      if (JSON.stringify(patch[k]) === JSON.stringify(sentBefore![k])) delete typed[k]
    }
    setStored(sentBefore ?? null)
    const next = carryOver(def, from, latest, typed, (k) => latest.pinned.includes(k) || locked(def.members.find((m) => m.name === k)!), changes)
    setHeld(latest)
    setDraft(next.draft)
    setLocal({})
    setChanges(next.changes)
    setSettled((s) => [...s, ...refusals])
  }
  /** After a write of this page's own: the edits are now made on its answer, which holds nobody else's changes. */
  const adopt = (s: SettingsGroup) => {
    setDraft((d) => Object.fromEntries(Object.entries(d).filter(([k, v]) => v !== asText(g[k]))))
    setHeld(s)
    qc.setQueryData(groupKey(def.name), s)
  }
  /** The refusal of the last Clear or Reset. */
  const refusedWith = useRef<unknown>(null)
  /**
   * What stands after a Clear or Reset (`secret`: the one to clear) was refused for a newer version. Where the wanted state
   * stands and there is nothing typed that the newer values could undo, the page takes them; otherwise it meets the change
   * as it does a refused save.
   */
  const standing = async (secret: MemberDef | null): Promise<Standing> => {
    const now = await readGroup(def.name)
    const cleared = secret ? !secretInfo(now, secret).set : !def.members.some((m) => (isSecret(m) ? secretInfo(now, m).source === 'api' : now.sources[m.name] === 'api'))
    if (cleared && (!def.members.some((m) => differs(m, held)) || (secret && onlySecrets(def, held, now, [secret.name])))) {
      // Not over a newer group, which holds more than this one.
      adopt(now)
    } else {
      setRefusal(refusedWith.current)
      qc.setQueryData(groupKey(def.name), now)
    }
    if (cleared) {
      if (secret) clearedSecret.current = secret.name
      else resetDone.current = true
      void qc.invalidateQueries({ queryKey: settingsKey })
      return { done: secret ? `The ${lower(secret.label)} is already cleared.` : 'These settings already hold no values stored here.' }
    }
    return {
      version: now.version,
      changed: secret
        ? changedSince('Not cleared', 'these settings', `The ${lower(secret.label)} is still set. Check it before you try again.`)
        : changedSince('Not reset', 'these settings', 'They still hold values stored here. Check them before you try again.'),
    }
  }
  const changed = def.members.filter((m) => m.name in patch || m.name in errors)
  // A running save still counts: its values are in the cache already, but the server's answer is not confirmed on screen.
  const count = Math.max(changed.length, pending ? Object.keys(save.vars?.patch ?? {}).length : 0)
  const leaveDialog = useLeaveGuard(count > 0 || offered, () => (offered && sentFrom(document.getElementById(formId)) === 'sent' ? 'both' : sentFrom(document.getElementById(formId))), save.tracked.drop)
  const known = def.members.flatMap((m) => [m.name, def.prefix + m.name])
  const server = splitErrors(save.phase === 'failed' ? save.error : undefined, known)
  const fieldError = (m: MemberDef) => local[m.name] ?? (edited.includes(m.name) ? undefined : (server.fields[m.name] ?? server.fields[def.prefix + m.name]))
  const invalid = def.members.filter((m) => fieldError(m))
  const err = save.phase === 'failed' ? save.error : undefined
  // The server asks for the confirmation itself when a write changes the zone in a way this form did not foresee (removing a stored zone).
  const ask = err instanceof ApiError && err.code === 'reclassification_required' ? err.reclassification : undefined
  const conflict = isVersionConflict(err)
  const perhapsOwn = conflict && refusals.includes(err) && save.tracked.unanswered.on(held.version)
  // Refused because a secret this page wrote got there first: that is not a change from elsewhere.
  const raced =
    isVersionConflict(err) && changes.length === 0
      ? ownWrites.find((w) => w.version === save.vars?.version && err.reconciliation?.current_version === w.version + 1)
      : undefined
  const racedMember = raced && def.members.find((m) => m.name === raced.member)!
  const racedName = racedMember && lower(racedMember.label)
  // Without its answer, only the loaded group can show that the secret was stored.
  const secretStored = raced && (raced.state === 'saved' || (latest.version > raced.version && written(latest, racedMember!) !== raced.before))
  // No answer to the save, or a 5xx: it may be saved, so nothing says that it was not.
  const unconfirmed = save.phase === 'failed' && mayBeSaved(save.error)
  const formMessage = raced
    ? raced.state === 'out'
      ? `Not saved: your new ${racedName} was on its way too. Save again once it is saved.`
      : secretStored
        ? `Not saved: your new ${racedName} was stored first. Save again.`
        : `Not saved: these settings changed before this save arrived. Your new ${racedName} was sent too and got no answer, so it may be stored. ${refusals.includes(err as ApiError) ? 'The latest values have not loaded yet; what you typed is kept.' : 'Check the values, then save again.'}`
    : perhapsOwn
    ? maybeOwnText('these settings')
    : conflict
    ? err === outdated
      ? undefined
      : refusals.includes(err as ApiError)
      ? 'Not saved: these settings were changed elsewhere. The latest values have not loaded yet; what you typed is kept.'
      : `Not saved: these settings were changed elsewhere. The latest values have been loaded${count > 0 ? '; review them and save again' : changes.length > 0 ? '; see what changed below' : ''}.`
    : ask
      ? undefined
      : unconfirmed && server.form
        ? `${maybeSavedText(server.form)}`
        : server.form

  // As the page's own check does, a refusal moves focus to the first field it names: that field can be off screen. Someone
  // who went on typing while the save ran is not interrupted.
  const refused = err && edited.length === 0 ? invalid[0]?.name : undefined
  useEffect(() => {
    if (err) focusProblem(refused)
  }, [err, refused])
  // The save button is at the bottom of the page: what changed is brought into view under the message that has the focus.
  useEffect(() => {
    changesView.current?.scrollIntoView?.({ block: 'nearest' })
  }, [changes])

  // The refusal, or the lost answer before it, is dealt with: nothing says any more that the save failed.
  const { discard: forgetSave } = save
  useLayoutEffect(() => {
    if (!stored) return
    forgetSave()
    void qc.invalidateQueries({ queryKey: [...settingsKey, 'list'] })
    if (def.name === 'reporting') refreshOthers(qc)
  }, [stored, forgetSave, qc, def.name])

  const send = (vars: PatchVars) => {
    setEdited([])
    setStored(null)
    save.save(vars)
  }
  const submit = () => {
    if (pending) return
    // Drawn at once: the focus below needs the message, and the bar's line about it, to be on the page to clear both.
    flushSync(() => setLocal(errors))
    if (Object.keys(errors).length > 0) {
      focusProblem(def.members.find((m) => m.name in errors)?.name)
      return
    }
    if (Object.keys(patch).length === 0) return
    sent.current = draft
    const vars: PatchVars = { version: g.version, patch }
    if (def.name === 'reporting' && 'timezone' in patch) {
      setAsking({ vars, from: String(g.timezone ?? ''), to: patch.timezone === null ? 'the zone captured at the first start' : String(patch.timezone) })
      return
    }
    if (def.name === 'auth' && patch['password.enabled'] === false) {
      setAskingOff(vars)
      return
    }
    send(vars)
  }
  const confirmZone = (vars: PatchVars) => {
    setAsking(null)
    zoneConfirmed.current = true
    send({ ...vars, reclassify: true })
  }
  const firstUnreadable = def.members.find((m) => isSecret(m) && secretInfo(g, m).state === 'unreadable')?.name
  // Undo and Discard wait for a running save: the server may store the value whatever the page shows.
  const undo = (name: string) => {
    if (pending) return
    setDraft((d) => Object.fromEntries(Object.entries(d).filter(([k]) => k !== name)))
    setLocal((l) => Object.fromEntries(Object.entries(l).filter(([k]) => k !== name)))
    setEdited((e) => [...e, name])
    // The last change is gone, and with it what a refused save was about.
    if (changed.every((m) => m.name === name)) save.discard()
    focusMember(name)
  }
  const discard = () => {
    if (pending) return
    const first = changed[0]?.name
    setDraft({})
    setLocal({})
    setChanges([])
    save.discard()
    focusMember(first)
  }
  const storedAny = def.members.some((m) => (isSecret(m) ? secretInfo(g, m).source === 'api' : g.sources[m.name] === 'api'))
  const allSensitive = def.members.every((m) => m.sensitive)
  const sections = def.members.reduce<[string, MemberDef[]][]>((all, m) => {
    const name = m.section ?? def.title
    const last = all.at(-1)
    if (last?.[0] === name) last[1].push(m)
    else all.push([name, [m]])
    return all
  }, [])
  const sourceOf = (m: MemberDef) => (isSecret(m) ? (secretInfo(g, m).source ?? g.sources[m.name] ?? 'default') : g.sources[m.name])
  const isPinned = (m: MemberDef) => g.pinned.includes(m.name) || (isSecret(m) && isLayer(secretInfo(g, m).source))
  const layer = def.members.map(sourceOf).find((s) => isLayer(s)) ?? 'environment'
  const failedApply = g.apply_state.state === 'failed'

  return (
    <div data-version={g.version}>
      {failedApply && (
        <Band title={<>Stored, but not applied{g.apply_state.code ? <> ({g.apply_state.code})</> : null}</>}>
          {g.apply_state.code === 'secret_unreadable' ? (
            <>
              A stored secret cannot be opened with the current encryption key, so it is not used, nothing falls back to another source, and what this page controls may be off. Replace it to repair this, or run <Mono>ledger settings reseal</Mono> on the host.
            </>
          ) : (
            <>The last change is stored, but Ledger could not apply it, so what this page controls may be off. Check the values{def.members.some(isSecret) && ', or write the secret again if one is unreadable'}, then save.</>
          )}
        </Band>
      )}
      {g.apply_state.state === 'restart_required' && (
        <Band tone="stale" icon={Clock} title="Stored, in force after a restart">
          The stored values are valid but take effect only at the next start of Ledger.
        </Band>
      )}
      {!canWrite && me.data && <ReadOnlyBand grant={def.grant + ':write'} />}
      {/* The form is locked until the grants are known: say why when they cannot be read. */}
      {unread && (
        <div className="mb-4">
          <Unread query={me} label="your permissions" held="The settings cannot be changed until they load." />
        </div>
      )}
      {def.caution && canWrite && <Notice className="mb-4 rounded-xl border">{def.caution}</Notice>}
      {def.name === 'auth' && canWrite && <PasswordGuardNote />}
      {def.name === 'oidc' && passwordOn === false && (
        <Notice role="alert" className="mb-4 rounded-xl border">
          Password sign-in is off, so the client ID, client secret, redirect URL and scopes cannot be changed here. Follow the four steps under Client credentials: turn password sign-in on first.
        </Notice>
      )}
      <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-[minmax(0,1fr)_18rem]">
        <form
          id={formId}
          data-own-unsaved
          className="min-w-0 space-y-4"
          noValidate
          aria-label={`${def.title} settings`}
          onSubmit={(e) => {
            e.preventDefault()
            submit()
          }}
        >
          <FormError message={formMessage} />
          {stored && <StoredNote>{storedText(count > 0, changes.length > 0)}</StoredNote>}
          {changes.length > 0 && (
            <div ref={changesView}>
              <ChangedElsewhere
                heading="h2"
                since="you started editing"
                changes={changes}
                label={(k) => def.members.find((m) => m.name === k)!.label}
                using={using}
                pending={pending}
                canKeep={(c) => !differs(def.members.find((m) => m.name === c.member)!, g)}
                onKeep={(c) => {
                  const k = String(c.member)
                  setChanges((all) => all.map((x) => (x.member === c.member ? { member: x.member, text: x.text } : x)))
                  setLocal((l) => Object.fromEntries(Object.entries(l).filter(([n]) => n !== k)))
                  setEdited((e) => (e.includes(k) ? e : [...e, k]))
                  // The button goes away with the offer.
                  focusMember(k)
                }}
                onChoose={(c, mine) => {
                  const k = String(c.member)
                  const v = c.mine!.value
                  setDraft((d) =>
                    mine ? { ...d, [k]: Array.isArray(v) ? v.join(', ') : v } : Object.fromEntries(Object.entries(d).filter(([n]) => n !== k)),
                  )
                  setLocal((l) => Object.fromEntries(Object.entries(l).filter(([n]) => n !== k)))
                  setEdited((e) => (e.includes(k) ? e : [...e, k]))
                }}
              />
            </div>
          )}
          <GuardHelp error={err} />
          {sections.map(([title, members]) => (
            <Section key={title} title={title} flush>
              <ul className="@container divide-y divide-border border-t border-border">
                {members.map((m) => {
                  const source = sourceOf(m)
                  const pinned = isPinned(m)
                  const isChanged = changed.includes(m)
                  // A credential that became locked while it was being edited stays a field, so the edit is not hidden; the server refuses it.
                  const fixed = !canWrite || pinned || (locked(m) && !isChanged)
                  return (
                    <SettingRow
                      key={m.name}
                      name={m.name}
                      label={m.label}
                      hint={
                        pinned && source ? (
                          <>
                            Set outside Ledger as <span className="font-mono">{outsideName(def.prefix + m.name, source)}</span>. Change it there and restart.
                          </>
                        ) : (
                          m.hint
                        )
                      }
                      sensitive={m.sensitive && !allSensitive}
                      source={source}
                      was={isChanged ? shown(g[m.name]) : undefined}
                      error={fieldError(m)}
                      group={fixed || isSecret(m)}
                      labelsControl={!fixed && !isSecret(m) && m.kind !== 'bool'}
                      onUndo={() => undo(m.name)}
                      undoDisabled={pending}
                      control={(ids) =>
                        isSecret(m) ? (
                          <SecretControl m={m} g={g} canWrite={!fixed} alert={!failedApply && m.name === firstUnreadable} explain={!(failedApply && g.apply_state.code === 'secret_unreadable')} onSet={() => setSecretFor(m)} onClear={() => setClearing(m)} />
                        ) : fixed ? (
                          <ValueWell className={short(m) ? '@min-[46rem]:max-w-44' : undefined}>{shown(g[m.name])}</ValueWell>
                        ) : (
                          <MemberControl
                            m={m}
                            ids={ids}
                            value={draft[m.name] ?? asText(g[m.name])}
                            invalid={!!fieldError(m)}
                            onChange={(v) => {
                              setDraft((d) => ({ ...d, [m.name]: v }))
                              setLocal((l) => Object.fromEntries(Object.entries(l).filter(([k]) => k !== m.name)))
                              setEdited((e) => (e.includes(m.name) ? e : [...e, m.name]))
                            }}
                          />
                        )
                      }
                    />
                  )
                })}
              </ul>
              {def.name === 'oidc' && title === 'Client credentials' && <RotationSteps passwordOn={passwordOn} ssoOn={g.enabled === true && canWrite} />}
            </Section>
          ))}
        </form>
        <aside aria-label={part ? `About the values: ${part}` : 'About these values'} className="space-y-4">
          <Section title={part ? `Status: ${part}` : 'Status'}>
            <p className="flex items-center gap-2 text-sm font-medium">
              {failedApply ? (
                <Flag tone="error">Not applied</Flag>
              ) : g.apply_state.state === 'restart_required' ? (
                <Flag tone="stale" icon={Clock}>Restart needed</Flag>
              ) : (
                <>
                  <CircleCheck aria-hidden className="size-4 text-muted-foreground" />
                  In force
                </>
              )}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">{g.updated_at ? <>Last changed here {formatInstant(g.updated_at)}</> : 'Nothing has been stored here: every value comes from your configuration or the default.'}</p>
            {canWrite && def.members.some((m) => m.sensitive) && (
              <p className="mt-3 border-t border-border pt-3 text-xs text-muted-foreground">
                {allSensitive ? (
                  'Saving asks you to confirm it is you, unless you signed in recently.'
                ) : (
                  <>
                    Saving a value marked <span className="font-medium text-foreground">Sensitive</span> asks you to confirm it is you, unless you signed in recently.
                  </>
                )}
              </p>
            )}
            {canWrite && storedAny && (
              <div className="mt-3 border-t border-border pt-3">
                <Button variant="outline" size="sm" className="w-full" data-reset-button disabled={pending} onClick={() => setResetting(true)}>Reset stored values</Button>
                <p className="mt-2 text-xs text-muted-foreground">Removes what is stored here. Pinned values stay, the rest go back to the default.</p>
              </div>
            )}
          </Section>
          {(!part || legend) && <Section title="Where values come from">
            <dl className="space-y-3 text-xs text-muted-foreground">
              <Origin source="api">Saved on this page. Clear it to go back to the default.</Origin>
              <Origin source={layer}>Your configuration sets it, so it wins and is read-only here.</Origin>
              {def.members.some((m) => sourceOf(m) === 'captured') && <Origin source="captured">Kept from the first start. A value saved here replaces it.</Origin>}
              <Origin source="default">Built into Ledger.</Origin>
            </dl>
          </Section>}
        </aside>
      </div>
      {canWrite && count > 0 && (
        <UnsavedBar count={count} invalid={invalid.length} phase={pending ? 'pending' : save.phase === 'failed' && !ask && err !== outdated ? (unconfirmed ? 'unconfirmed' : 'failed') : 'editing'} form={formId} onDiscard={discard} className="xl:mr-[19rem]" />
      )}
      {leaveDialog}

      <ZoneDialog
        open={asking !== null || ask !== undefined}
        from={asking?.from ?? ask?.current ?? ''}
        to={asking?.to ?? ask?.resulting ?? ''}
        onCloseAutoFocus={(e) => {
          if (!zoneConfirmed.current) return // cancelled: focus goes back to where it was, the form is unchanged
          zoneConfirmed.current = false
          e.preventDefault()
          focusMember('timezone')
        }}
        onCancel={() => {
          setAsking(null)
          save.discard()
        }}
        onConfirm={() => {
          const vars = asking?.vars ?? save.vars
          if (vars) confirmZone(vars)
        }}
      />
      <AlertDialog open={askingOff !== null} onOpenChange={(o) => !o && setAskingOff(null)}>
        <AlertDialogContent
          title="Turn off password sign-in?"
          onCloseAutoFocus={(e) => {
            if (!offConfirmed.current) return // cancelled: focus goes back to where it was
            offConfirmed.current = false
            e.preventDefault()
            focusMember('password.enabled')
          }}
          description={
            <>
              Nobody will be able to sign in with a password. Ledger checks first that single sign-on works for you and refuses the change when it does not, so you cannot lock yourself out.
              If something goes wrong later, set <Mono>LEDGER_AUTH_PASSWORD_ENABLED=true</Mono> in the environment and restart, or run <Mono>ledger auth recovery-sign-in</Mono> on the host.
            </>
          }
        >
          <div className="flex flex-wrap justify-end gap-2">
            <AlertDialogCancel asChild>
              <Button variant="outline">Keep password sign-in</Button>
            </AlertDialogCancel>
            <Button
              onClick={() => {
                const vars = askingOff
                setAskingOff(null)
                offConfirmed.current = true
                if (vars) send(vars)
              }}
            >
              Turn off password sign-in
            </Button>
          </div>
        </AlertDialogContent>
      </AlertDialog>
      {secretFor && <SecretSheet def={def} m={secretFor} g={g} behind={count > 0 || offered} onWritten={adopt} onRefused={setRefusal} onClose={() => setSecretFor(null)} />}
      <ConfirmDialog
        open={clearing !== null}
        onOpenChange={(o) => !o && setClearing(null)}
        title={`Clear ${clearing ? lower(clearing.label) : 'the secret'}?`}
        description="The stored secret is removed. The feature that uses it stops working until you set a new one."
        confirmLabel="Clear secret"
        check="It is not known whether the secret was cleared: check its row before you try again."
        reread={() => qc.invalidateQueries({ queryKey: groupKey(def.name) })}
        standing={() => standing(clearing)}
        version={g.version}
        onCloseAutoFocus={(e) => {
          // The Clear button is gone once the secret is unset: its row's Add button takes focus. After a cancel the opener is still there and keeps it.
          const name = clearedSecret.current
          clearedSecret.current = null
          if (name) focusAfter(e, () => document.querySelector<HTMLElement>(`[data-member="${name}"] button`))
        }}
        onConfirm={async () => {
          let s: SettingsGroup
          try {
            s = await patchGroup(def.name, { version: g.version, patch: { [clearing!.name]: null } })
          } catch (e) {
            refusedWith.current = e
            throw e
          }
          clearedSecret.current = clearing!.name
          adopt(s)
          void qc.invalidateQueries({ queryKey: settingsKey })
        }}
      />
      <ConfirmDialog
        open={resetting}
        onOpenChange={setResetting}
        title={`Reset ${lower(def.title)} settings?`}
        description={
          (def.name === 'reporting'
            ? 'Every value and secret stored here is removed. If a reporting zone was stored here, the zone falls back to the configured or captured one, which reclassifies due dates and monthly views. Confirming here confirms that reclassification.'
            : 'Every value and secret stored here is removed. Values set by configuration are kept.') +
          (count > 0 ? ' Your unsaved changes stay on this page, still unsaved.' : '')
        }
        confirmLabel="Reset stored values"
        check="It is not known whether the stored values were reset: check them on this page before you try again."
        reread={() => qc.invalidateQueries({ queryKey: groupKey(def.name) })}
        standing={() => standing(null)}
        version={g.version}
        onCloseAutoFocus={(e) => {
          if (!resetDone.current) return // cancelled: the opener keeps focus
          resetDone.current = false
          focusAfter(e, () => document.querySelector<HTMLElement>('[data-reset-button]'))
        }}
        onConfirm={async () => {
          let s: SettingsGroup
          try {
            s = await resetGroup(def.name, { version: g.version, reclassify: def.name === 'reporting' })
          } catch (e) {
            refusedWith.current = e
            throw e
          }
          resetDone.current = true
          adopt(s)
          // What was typed stays, but nothing said about it before the reset does. A cleared field has nothing left to clear.
          setDraft((d) => Object.fromEntries(Object.entries(d).filter(([, v]) => typeof v !== 'string' || v.trim() !== '')))
          setLocal({})
          setChanges([])
          save.discard()
          void qc.invalidateQueries({ queryKey: settingsKey })
        }}
      />
    </div>
  )
}

function ZoneDialog({ open, from, to, onCancel, onConfirm, onCloseAutoFocus }: { open: boolean; from: string; to: string; onCancel: () => void; onConfirm: () => void; onCloseAutoFocus: (e: Event) => void }) {
  return (
    <AlertDialog open={open} onOpenChange={(o) => !o && onCancel()}>
      <AlertDialogContent
        onCloseAutoFocus={onCloseAutoFocus}
        title="Change the reporting zone?"
        description={
          <>
            The reporting zone moves from <Mono>{from || 'the current zone'}</Mono> to <Mono>{to}</Mono>. This reclassifies due dates and the monthly views: a due date near midnight can fall on another day, and in another month.
            The change is recorded in the audit log with your identity, and applies from the next request. Work already running finishes in the zone it started with.
          </>
        }
      >
        <div className="flex flex-wrap justify-end gap-2">
          <AlertDialogCancel asChild>
            <Button variant="outline">Keep the current zone</Button>
          </AlertDialogCancel>
          <Button onClick={onConfirm}>Change zone and reclassify</Button>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  )
}

/** One look of the source chip with what it means. */
const Origin = ({ source, children }: { source: SettingsSource; children: ReactNode }) => (
  <div>
    <dt className="mb-1"><SourceChip source={source} /></dt>
    <dd>{children}</dd>
  </div>
)

/** A label inside a sentence: "Client secret" is "client secret", an abbreviation ("API key") keeps its capitals. */
const lower = (label: string) => (/^[A-Z][a-z]/.test(label) ? label[0]!.toLowerCase() + label.slice(1) : label)
/** Numbers, durations and choices are short: their control does not span the column. */
const short = (m: MemberDef) => m.kind === 'int' || m.kind === 'duration' || (m.kind === 'enum' && !m.optionLabels) || m.kind === 'bool'

const area =
  'min-h-24 w-full rounded-xl border border-border-control bg-surface px-3 py-2 font-mono text-xs text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring aria-[invalid=true]:border-status-error'

function MemberControl({ m, ids, value, invalid, onChange }: { m: MemberDef; ids: RowIds; value: string | boolean; invalid: boolean; onChange: (v: string | boolean) => void }) {
  if (m.kind === 'bool') {
    return (
      <span className="flex items-center gap-2">
        <Switch checked={value === true} onChange={onChange} labelledBy={ids.labelId} describedBy={ids.describedBy} />
        <span aria-hidden className="text-sm">{value === true ? 'On' : 'Off'}</span>
      </span>
    )
  }
  const text = String(value)
  const p = { id: ids.id, name: m.name, 'aria-describedby': ids.describedBy, 'aria-invalid': invalid ? (true as const) : undefined }
  const width = short(m) ? '@min-[46rem]:max-w-44' : undefined
  if (m.kind === 'enum')
    return (
      <Select {...p} className={width} value={text} onChange={(e) => onChange(e.target.value)}>
        {m.options!.map((o, i) => (
          <option key={o} value={o}>{m.optionLabels?.[i] ?? o}</option>
        ))}
      </Select>
    )
  if (m.kind === 'pem') return <textarea {...p} className={area} spellCheck={false} autoCapitalize="none" placeholder="-----BEGIN CERTIFICATE-----" value={text} onChange={(e) => onChange(e.target.value)} />
  return (
    <>
      <Input
        {...p}
        className={cn(width)}
        value={text}
        placeholder="Not set"
        autoCapitalize="none"
        autoComplete="off"
        spellCheck={false}
        inputMode={m.kind === 'int' ? 'numeric' : m.kind === 'url' ? 'url' : undefined}
        list={m.kind === 'zone' ? ids.id + '-zones' : undefined}
        onChange={(e) => onChange(e.target.value)}
      />
      {m.kind === 'zone' && (
        <datalist id={ids.id + '-zones'}>
          {zones().map((z) => (
            <option key={z} value={z} />
          ))}
        </datalist>
      )}
    </>
  )
}

let zoneCache: string[] | undefined
function zones(): string[] {
  if (zoneCache) return zoneCache
  try {
    zoneCache = (Intl as unknown as { supportedValuesOf(k: string): string[] }).supportedValuesOf('timeZone')
  } catch {
    zoneCache = []
  }
  return zoneCache
}

/** A write-only secret: whether it is set and when it was written, never its value. */
function SecretControl({ m, g, canWrite, alert, explain, onSet, onClear }: { m: MemberDef; g: SettingsGroup; canWrite: boolean; /** Announce the unreadable state: false when the group's own failure band already does. */ alert: boolean; /** Say what an unreadable value means: false when that band has just said it. */ explain: boolean; onSet: () => void; onClear: () => void }) {
  const s = secretInfo(g, m)
  const unreadable = s.state === 'unreadable'
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1 basis-36 text-sm">
          {unreadable ? <Flag tone="error">Unreadable</Flag> : <p>{s.set ? 'Set' : 'Not set'}</p>}
          <p className="text-xs text-muted-foreground">{s.set ? <>{s.source === 'api' && s.setAt ? <>Written {formatInstant(s.setAt)}. </> : null}Never shown.</> : 'Never shown once written.'}</p>
        </div>
        {canWrite && (
          <span className="flex flex-wrap gap-1">
            <Button type="button" variant="outline" size="sm" aria-label={`${s.set ? 'Replace' : 'Add'} ${m.label}`} onClick={onSet}>
              {s.set ? 'Replace' : 'Add'}
            </Button>
            {s.set && (
              <Button type="button" variant="ghost" size="sm" aria-label={`Clear ${m.label}`} onClick={onClear}>
                Clear
              </Button>
            )}
          </span>
        )}
      </div>
      {unreadable && explain && (
        <p role={alert ? 'alert' : undefined} className="text-xs text-status-error [overflow-wrap:anywhere]">
          The stored value cannot be opened with the current encryption key, so it is not used and nothing falls back to another source. Replace it to repair this, or run <Mono>ledger settings reseal</Mono> on the host after a key change.
        </p>
      )}
    </div>
  )
}

/** Writes a secret. The value lives only in this sheet's state, is never rendered back and is dropped when the sheet closes. */
function SecretSheet({ def, m, g, behind, onWritten, onRefused, onClose }: { def: GroupDef; m: MemberDef; g: SettingsGroup; /** The page has unsaved changes of its own. */ behind: boolean; onWritten: (s: SettingsGroup) => void; onRefused: (e: unknown) => void; onClose: () => void }) {
  const qc = useQueryClient()
  const announce = useAnnounce()
  const [value, setValue] = useState('')
  const [local, setLocal] = useState<string>()
  const mut = useSave({
    what: m.label,
    gcTime: 0,
    // The confirmation says that the secret is entered again after the provider. It says nothing about the page's own
    // changes, so with some of those the browser still asks.
    mutationFn: async (v: string) => {
      const answered = noteOwnWrite(qc, def.name, g.version, m.name, written(g, m))
      let s: SettingsGroup
      try {
        s = await patchGroup(def.name, { version: g.version, patch: { [m.name]: v } }, { leaveTold: !behind })
      } catch (e) {
        answered(mayBeSaved(e) ? 'lost' : 'refused')
        throw e
      }
      // Here and not in onSuccess, which does not run once the Sheet was closed over the save (ADR-0116): the page's next
      // save has to name this version. Not over a newer one, nor into a cache that signing out has emptied.
      const cached = qc.getQueryData<SettingsGroup>(groupKey(def.name))
      if (cached && cached.version <= s.version) onWritten(s)
      answered('saved')
      return s
    },
    onSuccess: async () => {
      void qc.invalidateQueries({ queryKey: settingsKey })
      announce(`${m.label} saved.`)
      onClose()
    },
    onError: (e) => {
      if (!isVersionConflict(e)) return
      onRefused(e)
      void qc.invalidateQueries({ queryKey: groupKey(def.name) })
    },
  })
  const { fields, form } = splitErrors(mut.error, [m.name, def.prefix + m.name])
  const [openedOn] = useState(() => written(g, m))
  const message = !isVersionConflict(mut.error)
    ? form && mayBeSaved(mut.error)
      ? maybeSavedText(form)
      : form
    : written(g, m) === openedOn
      ? 'These settings were changed elsewhere. The latest values have been loaded; try again.'
      : `Not saved: the ${lower(m.label)} was written again or cleared elsewhere. Saving now replaces that with what you typed.`
  const s = secretInfo(g, m)
  // What the sheet was opened for: a save makes the secret set before the sheet has closed.
  const [had] = useState(s.set)
  return (
    <GuardedSheet onClose={onClose} unsaved={value !== ''} save={mut.tracked}>
      <SheetContent
        title={`${had ? 'Replace' : 'Add'} ${lower(m.label)}`}
        description="The value is sealed when you save and is never shown again."
        form={{
          onSubmit: (e) => {
            e.preventDefault()
            if (mut.isPending) return
            if (value === '') return setLocal('Enter a value.')
            setLocal(undefined)
            mut.mutate(value)
          },
        }}
        footer={
          <>
            <SheetCancel variant="outline" onCancel={onClose} busy={mut.isPending}>Cancel</SheetCancel>
            <Button type="submit" disabled={mut.isPending}>{mut.isPending ? 'Saving…' : 'Save'}</Button>
          </>
        }
      >
        <div className="space-y-4">
          {def.name === 'oidc' && <Notice className="rounded-xl border">Test the new secret with a single sign-on before you turn password sign-in off.</Notice>}
          <FormError message={message} />
          <GuardHelp error={mut.error} />
          <Field label={had ? `New ${lower(m.label)}` : m.label} name={m.name} hint={def.name === 'oidc' ? 'Copy it from your identity provider. It is sent only to that provider.' : 'It is sent only to the service this setting configures.'} error={local ?? fields[m.name] ?? fields[def.prefix + m.name]}>
            {(p) =>
              m.kind === 'secret-multiline' ? (
                <textarea {...p} data-secret data-autofocus className={area + ' [-webkit-text-security:disc]'} autoComplete="off" spellCheck={false} value={value} onChange={(e) => setValue(e.target.value)} />
              ) : (
                <Input {...p} data-autofocus type="password" autoComplete="off" spellCheck={false} value={value} onChange={(e) => setValue(e.target.value)} />
              )
            }
          </Field>
          {had && (
            <Facts
              items={[
                ['Current secret', !s.set ? 'Not set' : s.source === 'api' && s.setAt ? <>Set, written {formatInstant(s.setAt)}</> : 'Set'],
                ...(s.set ? [['Source', <SourceChip key="source" source={s.source} />] as [string, ReactNode]] : []),
              ]}
            />
          )}
          {mut.isPending && <p role="status" className="text-small text-muted-foreground">Not confirmed yet</p>}
        </div>
      </SheetContent>
    </GuardedSheet>
  )
}
