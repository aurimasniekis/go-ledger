import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Section } from '@/components/card'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { RelativeTime } from '@/components/relative-time'
import { Button } from '@/components/ui/button'
import { useToast } from '@/components/toast'
import { useOnline } from '@/lib/connection'
import { useSave } from '@/lib/saves'
import { refreshSorted, stopRun, undoRun } from '@/features/sorting/api'
import type { SortingRun, UndoResult } from '@/features/sorting/types'
import { plural, runWords } from './words'

const undoWords = (u: UndoResult) =>
  [plural(u.restored, 'value') + ' put back.', u.left > 0 && plural(u.left, 'value') + ' changed since stay.', u.removed > 0 && plural(u.removed, 'label, merchant or spelling', 'labels, merchants and spellings') + ' of the run removed.', u.kept > 0 && plural(u.kept, 'of them is', 'of them are') + ' in use and stay.']
    .filter(Boolean)
    .join(' ')

/** The last runs with their result; one that goes shows its progress and can be stopped, one that ended can be undone. */
export function RunList({ runs, canWrite }: { runs: SortingRun[]; canWrite: boolean }) {
  const qc = useQueryClient()
  const toast = useToast()
  const online = useOnline()
  const [undoing, setUndoing] = useState<SortingRun>()
  const stop = useSave<SortingRun, string>({ what: 'The stop', mutationFn: stopRun, onSuccess: () => void refreshSorted(qc) })
  const undo = useSave<UndoResult, string>({ what: 'The undo of the run', mutationFn: (id) => undoRun(id) })
  if (runs.length === 0) return null
  return (
    <Section title="Last runs">
      <ul className="-my-2 divide-y divide-border">
        {runs.map((r) => {
          const going = r.state === 'running'
          return (
            <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2" data-run={r.kind}>
              <div className="min-w-0 flex-1 basis-40 text-small">
                <p className="font-medium">
                  {r.kind === 'rules' ? 'Your rules' : 'Assistant'} <RelativeTime value={r.started_at} className="font-normal text-muted-foreground" />
                </p>
                <p className="text-xs text-muted-foreground">
                  {runWords(r)}: {r.done} of {r.planned} done, {plural(r.changed, 'transaction')} changed.
                </p>
                {going && (
                  <div role="progressbar" aria-label="Sorting" aria-valuemin={0} aria-valuemax={r.planned} aria-valuenow={r.done} className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-muted">
                    <div className="h-full rounded-full bg-primary" style={{ width: (r.planned > 0 ? Math.min(100, (100 * r.done) / r.planned) : 0) + '%' }} />
                  </div>
                )}
              </div>
              {canWrite && going && (
                <Button variant="outline" size="sm" disabled={!online || stop.isPending} onClick={() => stop.mutate(r.id)}>
                  {stop.isPending ? 'Stopping…' : 'Stop'}
                </Button>
              )}
              {canWrite && !going && !r.undone_at && r.changed > 0 && (
                <Button variant="ghost" size="sm" disabled={!online} onClick={() => setUndoing(r)} aria-label={'Undo the run of ' + (r.kind === 'rules' ? 'your rules' : 'the assistant')}>
                  Undo
                </Button>
              )}
            </li>
          )
        })}
      </ul>
      {stop.error && (
        <p role="alert" className="mt-2 text-small text-status-error">
          The stop is not confirmed: {stop.error.message}
        </p>
      )}
      <ConfirmDialog
        open={!!undoing}
        onOpenChange={(o) => !o && setUndoing(undefined)}
        title="Undo this run?"
        description={undoing && plural(undoing.changed, 'transaction') + ' changed in it. Each value goes back to what it was, unless it was changed since. Labels and merchants that only this run made go too. The run does not come back, and later runs do not write these values again.'}
        confirmLabel="Undo the run"
        check="look at the run in Last runs"
        reread={() => refreshSorted(qc)}
        save={undo}
        onConfirm={async () => {
          const u = await undo.mutateAsync(undoing!.id)
          toast({ title: 'Run undone', description: undoWords(u) })
          await refreshSorted(qc)
        }}
      />
    </Section>
  )
}
