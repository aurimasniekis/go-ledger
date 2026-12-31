import { useQueryClient } from '@tanstack/react-query'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { DateText } from '@/components/formatted'
import { useToast } from '@/components/toast'
import { changedSince, goneToast, isGone, orGone, useSave, type Standing } from '@/lib/saves'
import { deleteIncome, getIncome, incomeKey, patchIncome, useInvalidateIncome } from './api'
import type { ExpectedIncome } from './types'

/** What stands when the income moved on under an open question. */
async function read(id: string, name: string, not: string): Promise<Standing> {
  const now = await orGone(getIncome(id))
  return now ? { changed: changedSince(not, 'this income', 'Its latest values have been read; press again if you still want to.'), version: now.version } : { done: name + ' was already deleted' }
}

/** Deleting takes the income and all its days away; for one that has only stopped, a last day keeps them. */
export function DeleteIncomeDialog({ income: i, onClose, onDeleted }: { income?: ExpectedIncome; onClose: () => void; onDeleted?: () => void }) {
  const toast = useToast()
  const refresh = useInvalidateIncome()
  const qc = useQueryClient()
  const m = useSave<void, { id: string; version: number; name: string }>({
    what: 'The expected income',
    deletes: 'The expected income',
    mutationFn: async ({ id, version, name }) => {
      try {
        await deleteIncome(id, version)
      } catch (e) {
        if (!isGone(e)) throw e
        toast(goneToast(name))
      }
    },
    onSuccess: async (_, { id, name }) => {
      onDeleted?.()
      qc.removeQueries({ queryKey: incomeKey(id) })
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
      standing={i && (() => read(i.id, i.name, 'Not deleted'))}
      save={m}
      check="Check whether it is still in the list before you try again."
      reread={refresh}
      onConfirm={() => m.mutateAsync({ id: i!.id, version: i!.version, name: i!.name })}
    />
  )
}

/** Ends an income on a day: what arrived stays, and nothing is expected after it. */
export function EndIncomeDialog({ income: i, today, open, onClose }: { income: ExpectedIncome; today: string; open: boolean; onClose: () => void }) {
  const toast = useToast()
  const refresh = useInvalidateIncome()
  const m = useSave<ExpectedIncome>({
    what: 'The end of the expected income',
    mutationFn: () => patchIncome(i.id, i.version, { end_date: today }),
    onSuccess: async (after) => {
      await refresh()
      toast({
        title: i.name + ' has ended',
        description: 'What arrived stays. Nothing is expected after ' + today + '.',
        undo: async () => {
          await patchIncome(i.id, after.version, { end_date: i.end_date })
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
      standing={() => read(i.id, i.name, 'Not ended')}
      save={m}
      check="Check its last day before you try again."
      reread={refresh}
      onConfirm={() => m.mutateAsync()}
    />
  )
}
