import { useQueryClient } from '@tanstack/react-query'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { DateText } from '@/components/formatted'
import { useToast } from '@/components/toast'
import { changedSince, goneToast, isGone, orGone, useSave, type Standing } from '@/lib/saves'
import { deleteIncome, deleteSplit, getIncome, getSplit, incomeKey, patchIncome, patchSplit, splitKey, useInvalidateIncome } from './api'
import { isSplit } from './model'
import type { IncomeEntry } from './types'

/** What stands when the income moved on under an open question. */
async function read({ name, ...i }: IncomeEntry, not: string): Promise<Standing> {
  const now = await orGone<IncomeEntry>('parts' in i ? getSplit(i.id) : getIncome(i.id))
  return now ? { changed: changedSince(not, 'this income', 'Its latest values have been read; press again if you still want to.'), version: now.version } : { done: name + ' was already deleted' }
}

/** Deleting takes the income and all its days away; for one that has only stopped, a last day keeps them. */
export function DeleteIncomeDialog({ income: i, onClose, onDeleted }: { income?: IncomeEntry; onClose: () => void; onDeleted?: () => void }) {
  const toast = useToast()
  const refresh = useInvalidateIncome()
  const qc = useQueryClient()
  const m = useSave<void, { id: string; version: number; name: string; split: boolean }>({
    what: 'The expected income',
    deletes: 'The expected income',
    mutationFn: async ({ id, version, name, split }) => {
      try {
        await (split ? deleteSplit(id, version) : deleteIncome(id, version))
      } catch (e) {
        if (!isGone(e)) throw e
        toast(goneToast(name))
      }
    },
    onSuccess: async (_, { id, name, split }) => {
      onDeleted?.()
      qc.removeQueries({ queryKey: split ? splitKey(id) : incomeKey(id) })
      await refresh()
      toast({ title: name + ' deleted', description: 'Your bank transactions stay as they are.' })
    },
  })
  return (
    <ConfirmDialog
      open={!!i}
      onOpenChange={(o) => !o && onClose()}
      title={'Delete ' + (i?.name ?? 'this income') + '?'}
      description="It goes with all its days and the links to the payments that arrived. The bank transactions stay. If it only stopped coming, choose “It no longer comes” instead: that keeps what arrived. This cannot be undone."
      confirmLabel="Delete"
      destructive
      version={i?.version}
      standing={i && (() => read(i, 'Not deleted'))}
      save={m}
      check="Check whether it is still in the list before you try again."
      reread={refresh}
      onConfirm={() => m.mutateAsync({ id: i!.id, version: i!.version, name: i!.name, split: isSplit(i!) })}
    />
  )
}

/** Ends an income on a day: what arrived stays, and nothing is expected after it. */
export function EndIncomeDialog({ income: i, today, open, onClose }: { income: IncomeEntry; today: string; open: boolean; onClose: () => void }) {
  const toast = useToast()
  const refresh = useInvalidateIncome()
  const end = (version: number, end_date: string | null): Promise<IncomeEntry> => (isSplit(i) ? patchSplit(i.id, version, { end_date }) : patchIncome(i.id, version, { end_date }))
  const m = useSave<IncomeEntry>({
    what: 'The end of the expected income',
    mutationFn: () => end(i.version, today),
    onSuccess: async (after) => {
      await refresh()
      toast({
        title: i.name + ' has ended',
        description: 'What arrived stays. Nothing is expected after ' + today + '.',
        undo: async () => {
          await end(after.version, i.end_date)
          await refresh()
        },
      })
    },
  })
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={i.name + ' no longer comes?'}
      description={
        <>
          Its last day becomes <DateText value={today} />. What arrived stays, and the outlook stops counting on it.
        </>
      }
      confirmLabel="End it today"
      version={i.version}
      standing={() => read(i, 'Not ended')}
      save={m}
      check="Check its last day before you try again."
      reread={refresh}
      onConfirm={() => m.mutateAsync()}
    />
  )
}
