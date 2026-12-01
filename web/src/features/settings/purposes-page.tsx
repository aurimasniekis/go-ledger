import { useId } from 'react'
import { Link } from '@tanstack/react-router'
import { Loader2, WifiOff } from 'lucide-react'
import { Section } from '@/components/card'
import { PageHeader } from '@/components/page-header'
import { FailedState } from '@/components/state-panels'
import { Skeleton } from '@/components/skeleton'
import { useToast } from '@/components/toast'
import { useQueryClient } from '@tanstack/react-query'
import { holds, useMe } from '@/lib/auth'
import { useOnline } from '@/lib/connection'
import { isVersionConflict, useOptimisticSave } from '@/lib/optimistic-save'
import { cn } from '@/lib/utils'
import { PURPOSE_ICON } from '@/features/home/purpose-icons'
import { PURPOSE_KEYS, PURPOSE_ORDER, PURPOSES, purposeSettingsKey, setPurposeCounting, usePurposeSettings, type AccountPurpose, type PurposeSetting } from '@/features/bank-data/purposes'

type Vars = { purpose: AccountPurpose; counts: boolean; version: number | null; previous: boolean }

export const COUNTING_CONFLICT = 'Someone changed this setting; showing the latest.'

/** A switch (role="switch"): the label is the purpose's name, the state is read out as on or off. 44 px tall below lg. */
function Switch({ checked, disabled, onChange, labelledBy, describedBy }: { checked: boolean; disabled: boolean; onChange: (v: boolean) => void; labelledBy: string; describedBy?: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="group grid min-h-11 min-w-11 shrink-0 place-items-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-60 lg:min-h-8"
    >
      {/* The track's padding box is 38 x 22 px: the 18 px thumb sits at 2 px from the left when off and 18 px when on, so it
          stays inside the track. The off thumb has a border-control edge (3:1 against the track in both themes). */}
      <span aria-hidden data-switch-track className={cn('relative block h-6 w-10 rounded-full border transition-colors', checked ? 'border-primary bg-primary' : 'border-border-control bg-muted')}>
        <span
          data-switch-thumb
          className={cn(
            'absolute top-0.5 left-0 size-4.5 rounded-full shadow-card motion-safe:transition-transform',
            checked ? 'translate-x-4.5 bg-primary-foreground' : 'translate-x-0.5 border border-border-control bg-surface',
          )}
        />
      </span>
    </button>
  )
}

function PurposeRow({ s, canWrite, online, pending, onToggle }: { s: PurposeSetting; canWrite: boolean; online: boolean; pending?: Vars; onToggle: (counts: boolean) => void }) {
  const nameId = useId()
  const hintId = useId()
  const Icon = PURPOSE_ICON[s.purpose]
  const saving = pending?.purpose === s.purpose
  const shown = saving ? pending!.counts : s.counts_toward_balance
  return (
    <li className="flex min-h-14 flex-wrap items-center gap-x-3 gap-y-1 py-2" data-testid={'counting-' + s.purpose}>
      <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <div className="min-w-[min(10rem,100%)] flex-1">
        <p id={nameId} className="text-small font-semibold">
          {PURPOSES[s.purpose].label}
        </p>
        <p id={hintId} className="text-label text-muted-foreground">
          {s.owed ? 'Money owed: never counted in Balance' : s.default ? 'Default' : 'Set by you'}
          {!s.owed && (shown ? ' · counts in Balance and the outlook' : ' · not counted')}
        </p>
      </div>
      {saving && (
        <span role="status" className="flex items-center gap-1 text-label font-semibold text-muted-foreground">
          <Loader2 aria-hidden className="size-3.5 motion-safe:animate-spin" />
          Saving…
        </span>
      )}
      {s.owed ? (
        <span className="text-label text-muted-foreground">Not counted</span>
      ) : canWrite ? (
        <Switch checked={shown} disabled={!online || !!pending} onChange={onToggle} labelledBy={nameId} describedBy={hintId} />
      ) : (
        <span className="text-label font-semibold">{s.counts_toward_balance ? 'Counts' : 'Not counted'}</span>
      )}
    </li>
  )
}

/**
 * Settings › Purposes (spec v2 4.1, slice S4): one switch per purpose for whether its accounts count toward Balance
 * and the outlook (settings:write). A switch saves at once and shows "Saving…" until the server has confirmed and the
 * figures were refetched; a Toast offers Undo. Cards and loans are owed money and never count (the server refuses it).
 * Without settings:write the settings are shown as text.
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
    queryKey: purposeSettingsKey,
    alsoInvalidate: PURPOSE_KEYS,
    mutationFn: (v) => setPurposeCounting(v.purpose, v.counts, v.version),
    messages: { saved: () => '', failed: (e) => (isVersionConflict(e) ? COUNTING_CONFLICT : `Not saved: ${e.message}`) },
    onSaved: (s, v) => {
      toast({
        title: `${PURPOSES[s.purpose].label} ${s.counts_toward_balance ? 'now counts' : 'no longer counts'} in Balance`,
        description: 'Balance and the outlook show the server’s new figures.',
        undo: async () => {
          await setPurposeCounting(v.purpose, v.previous, s.version)
          await Promise.all(PURPOSE_KEYS.map((queryKey) => qc.invalidateQueries({ queryKey })))
        },
      })
    },
  })
  const pending = save.phase === 'pending' ? save.vars : undefined
  let body
  if (me.data && !canRead)
    body = (
      <p className="text-small text-muted-foreground" data-testid="purposes-no-access">
        Seeing what counts in Balance needs the connections:read grant, because purposes belong to the bank data. Ask an administrator if you need it.
      </p>
    )
  else if (settings.isPending) body = <Skeleton className="h-64 w-full" />
  else if (!settings.data) body = <FailedState bare title="Purposes not loaded" error={settings.error} onRetry={() => void settings.refetch()} />
  else {
    const byPurpose = new Map(settings.data.map((s) => [s.purpose, s] as const))
    body = (
      <>
        <ul className="-my-2 divide-y divide-border" aria-label="Purposes and whether they count in Balance">
          {PURPOSE_ORDER.map((p) => {
            const s = byPurpose.get(p)
            if (!s) return null
            return (
              <PurposeRow
                key={p}
                s={s}
                canWrite={canWrite}
                online={online}
                pending={pending}
                onToggle={(counts) => save.save({ purpose: p, counts, version: s.version, previous: s.counts_toward_balance })}
              />
            )
          })}
        </ul>
        {!online && canWrite && (
          <p className="mt-3 flex items-center gap-2 text-small text-muted-foreground">
            <WifiOff aria-hidden className="size-4" />
            Not available offline
          </p>
        )}
        {save.conflict && (
          <p role="status" className="mt-3 rounded-xl border border-status-stale bg-status-stale-bg p-2.5 text-small text-status-stale">
            {COUNTING_CONFLICT}
          </p>
        )}
        {save.phase === 'failed' && !save.conflict && (
          <p role="alert" className="mt-3 text-small text-status-error">
            Not saved: {save.error?.message}
          </p>
        )}
      </>
    )
  }
  return (
    <div className="max-w-3xl">
      <nav aria-label="Breadcrumb" className="mb-1 text-small">
        <Link to="/admin/settings" className="text-link hover:underline">
          Settings
        </Link>
      </nav>
      <PageHeader
        title="Purposes"
        description="Which accounts count toward Balance and the outlook, by purpose. An account's purpose is set on its page under Accounts. A change applies to every account of the purpose once the server confirms it."
      />
      <Section title="What counts in Balance">{body}</Section>
      {!canWrite && settings.data && <p className="mt-3 text-small text-muted-foreground">Changing these needs the settings:write grant.</p>}
    </div>
  )
}
