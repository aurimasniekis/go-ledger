import { useId, useState, type ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { History, Landmark, Loader2, PenLine, RotateCcw, WifiOff } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Section } from '@/components/card'
import { CorrectionChip } from '@/components/chips'
import { DateText, InstantText } from '@/components/formatted'
import { Sheet, SheetContent } from '@/components/sheet'
import { UndoUnconfirmed, useToast } from '@/components/toast'
import { apiFetch, isGone } from '@/lib/api'
import { useOnline } from '@/lib/connection'
import { isVersionConflict, useOptimisticSave } from '@/lib/optimistic-save'
import { mayBeSaved, maybeSavedText } from '@/lib/saves'
import { cn } from '@/lib/utils'
import { calendarDateIn } from '@/lib/zone'
import { useReportingZone } from '@/lib/reporting-zone'
import { PURPOSE_ICON } from '@/features/home/purpose-icons'
import { bankDataKey } from './api'
import {
  PURPOSE_KEYS,
  PURPOSE_ORDER,
  PURPOSES,
  bankTypeLong,
  isOwed,
  purposeLabel,
  readAccountPurpose,
  resetAccountPurpose,
  restoreAccountPurpose,
  setAccountPurpose,
  userSet,
  type AccountPurpose,
  type PurposeSetting,
} from './purposes'
import type { BankAccountEntry } from './types'

/** What the 409 version conflict says after the account has been reloaded (spec v2 4.2). */
export const PURPOSE_CONFLICT = "Someone changed this account's purpose; showing the latest."
/** What a refused Undo says: Ledger knows only that the purpose changed since the notice, not who changed it. */
const PURPOSE_UNDO_CHANGED = "This account's purpose has changed since this notice."
export const SETTINGS_PURPOSES = '/settings/account-purposes'

interface AuditEntry {
  id: string
  action: string
  actor_kind: string
  at: string
  details: Record<string, string>
}

/** The audit entries of this account's purpose, oldest first (GET /audit, audit:read), every page of them. Only the History sheet reads them. */
function usePurposeHistory(id: string, enabled: boolean) {
  return useQuery({
    queryKey: [...bankDataKey, 'account', id, 'purpose-history'],
    enabled,
    // A failed walk shows the alert at once: the default retry would repeat the whole walk before saying so.
    retry: false,
    queryFn: async ({ signal }) => {
      const items: AuditEntry[] = []
      const seen = new Set<string>()
      let cursor: string | null = null
      // The log is oldest first; the newest change (the one "You set … on" names) is on the last page, so follow them all.
      do {
        // A cursor the log has already handed out would fetch the same page again, forever: fail instead of looping.
        if (cursor) {
          if (seen.has(cursor)) throw new Error('The audit log repeated a page cursor, so the purpose history is incomplete.')
          seen.add(cursor)
        }
        const q = new URLSearchParams({ target_type: 'bank_account', target_id: id, 'action[prefix]': 'bank_account.purpose', limit: '100' })
        if (cursor) q.set('cursor', cursor)
        const page: { items: AuditEntry[]; next_cursor: string | null } = await apiFetch<{ items: AuditEntry[]; next_cursor: string | null }>('/api/v1/audit?' + q.toString(), { signal })
        items.push(...page.items)
        cursor = page.next_cursor
      } while (cursor)
      return items
    },
  })
}

const ACTOR: Record<string, string> = { user: 'by you', token: 'by an API token', system: 'by Ledger', mcp: 'through MCP' }
const asPurpose = (v: string | undefined) => (v && v in PURPOSES ? purposeLabel(v as AccountPurpose) : (v ?? 'unknown'))

function HistoryList({ items }: { items: AuditEntry[] }) {
  if (items.length === 0) return <p className="text-small text-muted-foreground">No purpose has been set for this account yet: it has always used the bank's default.</p>
  return (
    <ol className="space-y-3" aria-label="Purpose changes, newest first">
      {[...items].reverse().map((e) => (
        <li key={e.id} className="rounded-xl border border-border bg-surface p-3 text-small">
          <p className="font-semibold">
            {e.action.endsWith('purpose_reset') ? <>Back to the bank default, {asPurpose(e.details.purpose)}</> : <>Set to {asPurpose(e.details.purpose)}</>}
          </p>
          <p className="text-muted-foreground">
            was {asPurpose(e.details.previous)} · <InstantText value={e.at} /> · {ACTOR[e.actor_kind] ?? e.actor_kind}
          </p>
        </li>
      ))}
    </ol>
  )
}

type Vars = { purpose: AccountPurpose; reset: boolean; version: number | null; previous: { purpose: AccountPurpose; user: boolean } }

/**
 * The PurposeControl (spec v2 4.2): the account's purpose as a radio group of the seven built-ins. The bank's default
 * carries "· bank default"; the chosen option is drawn as your change (dashed violet) when it differs from that default.
 * Choosing saves at once: the option shows "Saving…" until the server has confirmed and the figures were refetched, then
 * a Toast offers Undo (back to the previous choice, or back to the bank default). A version conflict reloads the account
 * and says so. Offline the radios are disabled; without connections:write the purpose is shown as text only.
 */
export function PurposeControl({
  account,
  settings,
  canWrite,
  canAudit,
  bare = false,
  demo = false,
  onSaved,
}: {
  account: BankAccountEntry
  settings: PurposeSetting[] | undefined
  canWrite: boolean
  canAudit: boolean
  /** Without the card frame: inside the phone sheet. */
  bare?: boolean
  /** The /design gallery: a choice is kept on the page only, nothing is sent. */
  demo?: boolean
  /** After the server confirmed a choice (the phone sheet closes, so its Toast and Undo are on top). */
  onSaved?: () => void
}) {
  const qc = useQueryClient()
  const toast = useToast()
  const online = useOnline()
  const zone = useReportingZone()
  const name = useId()
  const hintId = useId()
  const [history, setHistory] = useState(false)
  // The history is read when History is opened: "You set … on" takes its date from the account (purpose_set_at).
  const audit = usePurposeHistory(account.id, canAudit && !demo && history)
  const [demoPick, setDemoPick] = useState<AccountPurpose | null>(null)
  const bankDefault = account.default_purpose ?? 'day_to_day'
  const current = demoPick ?? account.purpose ?? 'day_to_day'
  const mine = demoPick ? demoPick !== bankDefault : userSet(account)
  const counts = (p: AccountPurpose) => !isOwed(p) && !!settings?.find((s) => s.purpose === p)?.counts_toward_balance

  const reload = () => Promise.all(PURPOSE_KEYS.map((queryKey) => qc.invalidateQueries({ queryKey })))
  const save = useOptimisticSave<Vars, BankAccountEntry>({
    what: 'The account’s purpose',
    queryKey: [...bankDataKey, 'account', account.id],
    alsoInvalidate: PURPOSE_KEYS,
    mutationFn: (v) => (v.reset ? resetAccountPurpose(account.id, v.version!) : setAccountPurpose(account.id, v.purpose, v.version)),
    messages: { saved: () => '', failed: (e) => (isVersionConflict(e) ? PURPOSE_CONFLICT : mayBeSaved(e) ? `Purpose not confirmed: ${maybeSavedText(e.message)}` : `Purpose not saved: ${e.message}`) },
    onSaved: (a, v) => {
      let unanswered = false
      const undo = async () => {
        // Back to what it was: the choice the reset took away, the previous choice (on the new version), or no choice at
        // all. The server refuses each when the purpose was chosen or reset again since.
        try {
          if (v.reset) await restoreAccountPurpose(account.id, v.previous.purpose, v.version!)
          else if (v.previous.user) await setAccountPurpose(account.id, v.previous.purpose, a.purpose_version)
          else await resetAccountPurpose(account.id, a.purpose_version!)
        } catch (e) {
          if (mayBeSaved(e)) unanswered = true
          await reload()
          if (!isVersionConflict(e) && !isGone(e)) throw e
          const now = await readAccountPurpose(account.id).catch(() => {
            throw new UndoUnconfirmed()
          })
          const chosen = now.purpose_source === 'user'
          if (chosen === v.previous.user && (!chosen || now.purpose === v.previous.purpose))
            toast({ title: 'The purpose is as it was before', description: unanswered ? 'Undone, perhaps by your earlier try.' : 'This Undo had nothing to change.' })
          else toast({ tone: 'error', title: 'Could not undo', description: `${PURPOSE_UNDO_CHANGED} It is ${purposeLabel(now.purpose)} now. Nothing was undone.`, duration: 10000 })
          return
        }
        await reload()
      }
      toast({
        title: v.reset ? `Purpose back to the bank default, ${purposeLabel(a.purpose)}` : `Purpose set to ${purposeLabel(a.purpose)}`,
        description: `${a.name || a.product || 'The account'} is now grouped under ${purposeLabel(a.purpose)}.`,
        undo,
      })
      onSaved?.()
    },
  })
  // A 409: the hook has refetched the account; say why the choice did not stick (until the next choice).
  const notice = save.conflict ? PURPOSE_CONFLICT : null

  const pending = save.phase === 'pending' ? save.vars : undefined
  // While a save is pending the controls stay focusable (aria-disabled, not disabled): a disabled control drops keyboard
  // focus to the page top. The handlers ignore a choice made meanwhile.
  const busy = save.phase === 'pending'

  const choose = (p: AccountPurpose) => {
    if (demo) return setDemoPick(p)
    if (busy || p === current) return
    const previous = { purpose: current, user: mine }
    // Choosing the bank's default removes your choice rather than storing a copy of the default.
    if (mine && p === bankDefault) save.save({ purpose: p, reset: true, version: account.purpose_version ?? null, previous })
    else save.save({ purpose: p, reset: false, version: account.purpose_version ?? null, previous })
  }
  const shown = pending?.purpose ?? current
  const type = bankTypeLong(account.provider_account_type)
  // The server's date of the current choice (connections:read is enough); none for a demo pick or from an older server.
  const setOn = !demoPick && account.purpose_source === 'user' ? (account.purpose_set_at ?? undefined) : undefined

  const provenance = (
    <div className="space-y-1.5 rounded-xl bg-muted p-3 text-small" data-testid="purpose-provenance">
      <p className="flex gap-2">
        <Landmark aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <span>
          {account.purpose_source === 'not_read' ? (
            <>The bank's account type is not read yet (it is read at the next fetch), so the default is {purposeLabel(bankDefault)}.</>
          ) : type ? (
            <>
              Bank reports <strong className="font-semibold">{type}</strong>, so the default is {purposeLabel(bankDefault)}.
            </>
          ) : (
            <>The bank gave no account type, so the default is {purposeLabel(bankDefault)}.</>
          )}
        </span>
      </p>
      {mine && (
        <p className="flex gap-2 text-manual" data-testid="purpose-set-by-you">
          <PenLine aria-hidden className="mt-0.5 size-4 shrink-0" />
          <span>
            You set <strong className="font-semibold">{purposeLabel(current)}</strong>
            {setOn ? (
              <>
                {' '}
                on <DateText value={calendarDateIn(Date.parse(setOn), zone)} />
              </>
            ) : null}
            .
          </span>
        </p>
      )}
    </div>
  )
  const consequence = (
    <p className="text-small text-muted-foreground" data-testid="purpose-consequence">
      {isOwed(current)
        ? `${purposeLabel(current)} is shown as owed and never counted in Balance.`
        : counts(current)
          ? `${purposeLabel(current)} is counted in Balance and the outlook.`
          : `${purposeLabel(current)} is not counted in Balance.`}{' '}
      <Link to={SETTINGS_PURPOSES} className="font-medium text-link underline-offset-4 hover:underline">
        Change what counts
      </Link>
    </p>
  )
  const historySheet = canAudit && (
    <Sheet open={history} onOpenChange={setHistory}>
      <SheetContent title="Purpose history" description={`Every change to the purpose of ${account.name || account.product || 'this account'}, from the audit log.`}>
        {audit.isPending ? <p role="status">Loading the history…</p> : audit.data ? <HistoryList items={audit.data} /> : <p role="alert">The history could not be loaded.</p>}
      </SheetContent>
    </Sheet>
  )

  let body: ReactNode
  if (!canWrite) {
    // Read-only: the purpose as text, with whose word it is.
    body = (
      <div className="space-y-3">
        <p className="flex flex-wrap items-center gap-2 text-small" data-testid="purpose-read-only">
          <span className="font-semibold">{purposeLabel(current)}</span>
          {mine ? <CorrectionChip bankValue={type ?? undefined}>Set by you</CorrectionChip> : <span className="text-muted-foreground">bank default</span>}
        </p>
        {provenance}
        {consequence}
        {canAudit && (
          <Button variant="ghost" size="sm" onClick={() => setHistory(true)}>
            <History aria-hidden className="size-4" />
            History
          </Button>
        )}
      </div>
    )
  } else {
    const disabled = !online
    body = (
      <div className="space-y-3">
        <fieldset aria-describedby={!online ? hintId : undefined} data-testid="purpose-control">
          <legend className="sr-only">Purpose of {account.name || account.product || 'this account'}</legend>
          {/* Narrower than 16rem (only above 100 % text), what a row counts toward goes under its words. */}
          <div className="@container space-y-1">
            {PURPOSE_ORDER.map((p) => {
              const Icon = PURPOSE_ICON[p]
              const selected = p === shown
              const correction = selected && p !== bankDefault
              const saving = pending?.purpose === p
              return (
                <label
                  key={p}
                  data-purpose={p}
                  className={cn(
                    'flex min-h-13 cursor-pointer items-center gap-3 rounded-xl border px-3 py-2 @max-[16rem]:gap-1.5 @max-[16rem]:px-1.5 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ring',
                    correction ? 'border-dashed border-manual bg-manual-bg' : selected ? 'border-primary bg-secondary/50' : 'border-transparent hover:bg-muted',
                    disabled && 'cursor-not-allowed',
                    busy && 'cursor-progress',
                  )}
                >
                  <input
                    type="radio"
                    name={name}
                    value={p}
                    checked={selected}
                    disabled={disabled}
                    aria-disabled={busy || undefined}
                    onChange={() => choose(p)}
                    className="size-4 shrink-0 accent-primary"
                  />
                  <Icon aria-hidden className={cn('size-4 shrink-0', correction ? 'text-manual' : 'text-muted-foreground')} />
                  <span className="flex min-w-0 flex-1 items-center gap-3 @max-[16rem]:flex-col @max-[16rem]:items-start @max-[16rem]:gap-1">
                    <span className="min-w-0 flex-1">
                      <span className={cn('block text-small font-semibold', correction && 'text-manual')}>
                        {PURPOSES[p].label}
                        {p === bankDefault && <span className="font-normal text-muted-foreground"> · bank default</span>}
                      </span>
                      <span className="block text-label text-muted-foreground">{PURPOSES[p].hint}</span>
                    </span>
                    {saving ? (
                      <span role="status" className="flex shrink-0 items-center gap-1 text-label font-semibold text-muted-foreground">
                        <Loader2 aria-hidden className="size-3.5 motion-safe:animate-spin" />
                        Saving…
                      </span>
                    ) : (
                      counts(p) && <span className="shrink-0 text-label font-semibold text-status-paid @max-[16rem]:shrink">Counts in Balance</span>
                    )}
                  </span>
                </label>
              )
            })}
          </div>
        </fieldset>
        {!online && (
          <p id={hintId} className="flex items-center gap-2 text-small text-muted-foreground">
            <WifiOff aria-hidden className="size-4" />
            Not available offline
          </p>
        )}
        {notice && (
          <p role="status" className="rounded-xl border border-status-stale bg-status-stale-bg p-2.5 text-small text-status-stale" data-testid="purpose-conflict">
            {notice}
          </p>
        )}
        {save.phase === 'failed' && !save.conflict && (
          <p role="alert" className="text-small text-status-error">
            {mayBeSaved(save.error) ? `Purpose not confirmed: ${maybeSavedText(save.error?.message)}` : `Purpose not saved: ${save.error?.message}`}
          </p>
        )}
        {provenance}
        <div className="flex flex-wrap items-center gap-2">
          {mine && (
            <Button
              variant="outline"
              size="sm"
              disabled={disabled}
              aria-disabled={busy || undefined}
              className="aria-disabled:pointer-events-none aria-disabled:opacity-50"
              title={!online ? 'Not available offline' : undefined}
              onClick={() => {
                if (busy) return
                if (demo) setDemoPick(bankDefault)
                else save.save({ purpose: bankDefault, reset: true, version: account.purpose_version ?? null, previous: { purpose: current, user: true } })
              }}
            >
              <RotateCcw aria-hidden className="size-4" />
              Use bank default
            </Button>
          )}
          {canAudit && (
            <Button variant="ghost" size="sm" onClick={() => setHistory(true)}>
              <History aria-hidden className="size-4" />
              History
            </Button>
          )}
        </div>
        {consequence}
      </div>
    )
  }
  if (bare)
    return (
      <>
        {body}
        {historySheet}
      </>
    )
  return (
    <Section title="Purpose" className="scroll-mt-4" bodyClassName="space-y-3">
      <p className="-mt-2 text-small text-muted-foreground">What this account is for. It sets the group it appears in and whether it counts in Balance and the outlook.</p>
      {body}
      {historySheet}
    </Section>
  )
}

/**
 * The phone form (spec v2 4.2): one line under the header, "Purpose [Emergency fund ✎] Change", opening the same
 * control in a sheet. Read-only shows the line without Change.
 */
export function PurposeSummary({ account, settings, canWrite, canAudit, className }: { account: BankAccountEntry; settings: PurposeSetting[] | undefined; canWrite: boolean; canAudit: boolean; className?: string }) {
  const [open, setOpen] = useState(false)
  const current = account.purpose ?? 'day_to_day'
  const type = bankTypeLong(account.provider_account_type)
  return (
    // A size container: narrower than 16rem (a phone at 200 % text), the value takes a line of its own under "Purpose"
    // and "Change"; when even those two do not fit side by side (320 px at 200 %), "Change" wraps under "Purpose". Below
    // 11rem (never at 100 % text) the button's own padding is taken back on the right, so its word sits at the card's
    // right edge rather than floating short of it.
    <div className={cn('@container', className)}>
    <div className="flex min-h-14 flex-wrap items-center gap-x-3 gap-y-1 rounded-card border border-border bg-surface px-4 py-2 shadow-card" data-testid="purpose-summary">
      <span className="text-small text-muted-foreground">Purpose</span>
      {/* The value may wrap inside its column, so "Change" keeps the line at 320 px. */}
      <div className="min-w-0 flex-1 @max-[16rem]:order-last @max-[16rem]:basis-full">
        {userSet(account) ? (
          <CorrectionChip bankValue={type ?? undefined} className="h-auto max-w-full py-0.5 text-left whitespace-normal">
            {purposeLabel(current)}
          </CorrectionChip>
        ) : (
          <span className="text-small font-semibold">
            {purposeLabel(current)} <span className="font-normal text-muted-foreground">· bank default</span>
          </span>
        )}
      </div>
      {canWrite && (
        <Sheet open={open} onOpenChange={setOpen}>
          {/* Closing the sheet once the server confirmed returns focus to Change and leaves the Toast with Undo on top. */}
          <Button variant="ghost" size="sm" className="ml-auto text-link @max-[11rem]:-mr-3" onClick={() => setOpen(true)} aria-haspopup="dialog">
            Change<span className="sr-only"> purpose</span>
          </Button>
          <SheetContent title="Purpose" description="What this account is for. It sets the group it appears in and whether it counts in Balance and the outlook.">
            <PurposeControl account={account} settings={settings} canWrite={canWrite} canAudit={canAudit} bare onSaved={() => setOpen(false)} />
          </SheetContent>
        </Sheet>
      )}
    </div>
    </div>
  )
}
