import { useQueryClient } from '@tanstack/react-query'
import { useToast } from '@/components/toast'
import { useSave } from '@/lib/saves'
import { answerArrival, decideDay, forgetArrival, undecideDay, useInvalidateIncome } from './api'
import type { IncomeDay } from './types'

export type DayAnswer = { day: IncomeDay } & ({ decision: 'complete' | 'skipped' } | { reopen: true } | { link: string[]; refuse?: string[] } | { refuse: string[] })

async function send(a: DayAnswer): Promise<IncomeDay> {
  if ('decision' in a) return decideDay(a.day, a.decision)
  if ('reopen' in a) return undecideDay(a.day)
  let day = a.day
  // One after the other: each answer names the version the one before it left.
  for (const id of ('link' in a && a.link) || []) day = await answerArrival(day, id, 'confirmed')
  for (const id of a.refuse ?? []) day = await answerArrival(day, id, 'rejected')
  return day
}

/** Puts a day back to what it was before an answer. */
async function putBack(before: IncomeDay, a: DayAnswer, after: IncomeDay): Promise<void> {
  if ('decision' in a) return void (await (before.decision ? decideDay(after, before.decision) : undecideDay(after)))
  if ('reopen' in a) return void (before.decision && (await decideDay(after, before.decision)))
  let day = after
  for (const id of [...(('link' in a && a.link) || []), ...(a.refuse ?? [])]) {
    const had = before.arrivals.find((x) => x.transaction_id === id)
    // Ledger decides again about one it linked by itself; the person's own answer is given back as it was.
    day = had && had.origin === 'user' ? await answerArrival(day, id, had.state) : await forgetArrival(day, id)
  }
}

function said(a: DayAnswer): { title: string; description: string } {
  const name = a.day.name
  if ('decision' in a) return a.decision === 'complete' ? { title: 'That is all of ' + name, description: 'Nothing more is expected for ' + a.day.expected_date + '.' } : { title: name + ' does not come this time', description: 'The estimate does not count ' + a.day.expected_date + '.' }
  if ('reopen' in a) return { title: name + ' is expected again', description: 'For ' + a.day.expected_date + '.' }
  if ('link' in a && a.link.length > 0) return { title: a.link.length > 1 ? 'Payments linked to ' + name : 'Payment linked to ' + name, description: 'It is in the bank balance, so the estimate does not add it again.' }
  return { title: 'Not ' + name, description: 'Ledger will not link that payment to it again.' }
}

/** One answer about an income day, with its notice and Undo. Nothing is shown as done before the server says so. */
export function useDayAnswer(onDone?: () => void) {
  const toast = useToast()
  const qc = useQueryClient()
  const refresh = useInvalidateIncome()
  return useSave<IncomeDay, DayAnswer>({
    what: 'An answer about an expected income',
    mutationFn: send,
    onSuccess: async (after, a) => {
      await refresh()
      toast({
        ...said(a),
        undo: async () => {
          await putBack(a.day, a, after)
          await refresh()
        },
      })
      onDone?.()
    },
    // Some of several answers may have been stored, or the day moved on: what stands is read again.
    onError: () => void Promise.all([refresh(), qc.invalidateQueries({ queryKey: ['attention'] })]),
  })
}
