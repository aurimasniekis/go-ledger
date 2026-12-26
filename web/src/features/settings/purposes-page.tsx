import { useId } from 'react'
import { Unread } from '@/components/query-state'
import { Link } from '@tanstack/react-router'
import { Loader2, WifiOff } from 'lucide-react'
import { Breadcrumb } from '@/components/breadcrumb'
import { IconBox, Section } from '@/components/card'
import { PageHeader } from '@/components/page-header'
import { FailedState } from '@/components/state-panels'
import { Skeleton } from '@/components/skeleton'
import { Switch } from '@/components/switch'
import { UndoUnconfirmed, useToast } from '@/components/toast'
import { isGone } from '@/lib/api'
import { useQueryClient } from '@tanstack/react-query'
import { holds, useMe } from '@/lib/auth'
import { useOnline } from '@/lib/connection'
import { cn } from '@/lib/utils'
import { isVersionConflict, useOptimisticSave } from '@/lib/optimistic-save'
import { mayBeSaved, maybeSavedText } from '@/lib/saves'
import { PURPOSE_ICON } from '@/features/home/purpose-icons'
import { PURPOSE_KEYS, PURPOSE_ORDER, PURPOSES, purposeSettingsKey, readPurposeSettings, setPurposeCounting, usePurposeSettings, type AccountPurpose, type PurposeSetting } from '@/features/bank-data/purposes'
import { ReadOnlyBand } from '@/components/band'
import { SourceChip } from './shared'

type Vars = { purpose: AccountPurpose; counts: boolean; version: number | null; previous: boolean }

export const COUNTING_CONFLICT = 'Someone changed this setting; showing the latest.'
/** What a refused Undo says: Ledger knows only that the setting changed since the notice, not who changed it. */
const COUNTING_UNDO_CHANGED = 'This setting has changed since this notice.'

function PurposeRow({ s, canWrite, online, pending, onToggle }: { s: PurposeSetting; canWrite: boolean; online: boolean; pending?: Vars; onToggle: (counts: boolean) => void }) {
  const nameId = useId()
  const hintId = useId()
  const saving = pending?.purpose === s.purpose
  const shown = saving ? pending!.counts : s.counts_toward_balance
  return (
    <li className="flex min-h-14 flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2.5 sm:px-5" data-testid={'counting-' + s.purpose}>
      <IconBox icon={PURPOSE_ICON[s.purpose]} className="@max-[15rem]:hidden" />
      <div className="min-w-[min(7.5rem,100%)] flex-1 [overflow-wrap:anywhere]">
        <p id={nameId} className="text-sm font-medium">{PURPOSES[s.purpose].label}</p>
        <p id={hintId} className="text-xs text-muted-foreground">{PURPOSES[s.purpose].hint}</p>
        {!s.owed && !s.default && <SourceChip source="api" label="Set by you" className="mt-1" />}
      </div>
      {!s.owed && (
        <span className="ml-auto flex flex-wrap items-center gap-2">
          {saving ? (
            <span role="status" className="flex items-center gap-1 text-small font-medium text-muted-foreground">
              <Loader2 aria-hidden className="size-3.5 motion-safe:animate-spin" />
              Saving…
            </span>
          ) : (
            <span className={cn('text-small', shown ? 'font-medium' : 'text-muted-foreground')}>{shown ? 'Counts' : 'Not counted'}</span>
          )}
          {canWrite && <Switch checked={shown} disabled={!online || !!pending} onChange={onToggle} labelledBy={nameId} describedBy={hintId} />}
        </span>
      )}
    </li>
  )
}

/**
 * Settings › Purposes (spec v2 4.1, slice S4): one switch per purpose for whether its accounts count toward Balance
 * and the outlook (settings:write). A switch saves at once and shows "Saving…" until the server has confirmed and the
 * figures were refetched; a Toast offers Undo. Cards and loans are owed money and never count (the server refuses it).
 * Without settings:write the settings are shown as text. Two cards: the purposes that can count, and money owed.
 */
export function PurposesSettingsPage() {
  const me = useMe()
  const qc = useQueryClient()
  const toast = useToast()
  const online = useOnline()
  const canWrite = holds(me.data?.grants, 'settings:write')
  // GET /bank-account-purposes needs connections:read (bank data is administrator data): without it, say so.
  const canRead = holds(me.data?.grants, 'connections:read')
  const settings = usePurposeSettings(!!me.data && canRead)
  const save = useOptimisticSave<Vars, PurposeSetting>({
    what: 'The purpose setting',
    queryKey: purposeSettingsKey,
    alsoInvalidate: PURPOSE_KEYS,
    mutationFn: (v) => setPurposeCounting(v.purpose, v.counts, v.version),
    messages: { saved: () => '', failed: (e) => (isVersionConflict(e) ? COUNTING_CONFLICT : mayBeSaved(e) ? `Not confirmed: ${maybeSavedText(e.message)}` : `Not saved: ${e.message}`) },
    onSaved: (s, v) => {
      let unanswered = false
      const reload = () => Promise.all([purposeSettingsKey, ...PURPOSE_KEYS].map((queryKey) => qc.invalidateQueries({ queryKey })))
      toast({
        title: `${PURPOSES[s.purpose].label} ${s.counts_toward_balance ? 'now counts' : 'no longer counts'} in Balance`,
        description: 'Balance and the outlook show the server’s new figures.',
        undo: async () => {
          try {
            await setPurposeCounting(v.purpose, v.previous, s.version)
          } catch (e) {
            if (mayBeSaved(e)) unanswered = true
            await reload()
            if (!isVersionConflict(e) && !isGone(e)) throw e
            // The version is spent: the setting is read, to say how it stands.
            const now = await readPurposeSettings()
              .then((all) => all.find((x) => x.purpose === v.purpose))
              .catch(() => undefined)
            if (!now) throw new UndoUnconfirmed()
            const label = PURPOSES[v.purpose].label
            if (now.counts_toward_balance === v.previous)
              toast({ title: `${label} is as it was before`, description: unanswered ? 'Undone, perhaps by your earlier try.' : 'This Undo had nothing to change.' })
            else {
              const stands = `${label} ${now.counts_toward_balance ? 'counts' : 'does not count'} in Balance now.`
              toast({ tone: 'error', title: 'Could not undo', description: `${COUNTING_UNDO_CHANGED} ${stands} Nothing was undone.`, duration: 10000 })
            }
            return
          }
          await reload()
        },
      })
    },
  })
  const pending = save.phase === 'pending' ? save.vars : undefined
  let body
  if (!me.data) body = <Unread query={me} label="the purposes" bare />
  else if (!canRead)
    body = (
      <p className="text-small text-muted-foreground" data-testid="purposes-no-access">
        Seeing what counts in Balance needs the connections:read grant, because purposes belong to the bank data. Ask an administrator if you need it.
      </p>
    )
  else if (settings.isPending) body = <Skeleton className="h-64 w-full" />
  else if (!settings.data) body = <FailedState bare title="Purposes not loaded" error={settings.error} onRetry={() => void settings.refetch()} />
  else {
    const byPurpose = new Map(settings.data.map((s) => [s.purpose, s] as const))
    const rows = (owed: boolean) =>
      PURPOSE_ORDER.flatMap((p) => {
        const s = byPurpose.get(p)
        if (!s || s.owed !== owed) return []
        return [
          <PurposeRow
            key={p}
            s={s}
            canWrite={canWrite}
            online={online}
            pending={pending}
            onToggle={(counts) => save.save({ purpose: p, counts, version: s.version, previous: s.counts_toward_balance })}
          />,
        ]
      })
    const NOTE = 'border-t border-border px-4 py-3 text-xs text-muted-foreground sm:px-5'
    body = (
      <>
        {!canWrite && <ReadOnlyBand grant="settings:write" />}
        {save.conflict && (
          <p role="status" className="mb-4 rounded-xl border border-status-stale bg-status-stale-bg p-2.5 text-small text-status-stale">
            {COUNTING_CONFLICT}
          </p>
        )}
        {save.phase === 'failed' && !save.conflict && (
          <p role="alert" className="mb-4 text-small text-status-error">
            {mayBeSaved(save.error) ? `Not confirmed: ${maybeSavedText(save.error?.message)}` : `Not saved: ${save.error?.message}`}
          </p>
        )}
        <div className="grid items-start gap-4 xl:grid-cols-2">
          <Section title="Can count in Balance" flush>
            <ul className="@container divide-y divide-border border-t border-border">{rows(false)}</ul>
            {canWrite && online && <p className={NOTE}>A switch saves at once and applies to every account with that purpose. You can undo it.</p>}
            {canWrite && !online && (
              <p className={cn(NOTE, 'flex items-center gap-2')}>
                <WifiOff aria-hidden className="size-4 shrink-0" />
                Not available offline
              </p>
            )}
          </Section>
          <Section title="Money owed, never counted" flush>
            <ul className="@container divide-y divide-border border-t border-border">{rows(true)}</ul>
            <p className={NOTE}>Cards and loans are shown as owed, beside Balance.</p>
          </Section>
        </div>
      </>
    )
  }
  return (
    <div>
      <Breadcrumb>
        <Link to="/admin/settings">Settings</Link>
      </Breadcrumb>
      <PageHeader title="Purposes" description="Choose which accounts count in Balance and the outlook. You set an account’s purpose on its page under Accounts." />
      {body}
    </div>
  )
}
