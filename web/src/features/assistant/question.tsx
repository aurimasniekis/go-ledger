import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { CircleHelp } from 'lucide-react'
import { CategoryChip, LabelChip } from '@/components/marks'
import { TextWithAmounts } from '@/components/formatted'
import { Button } from '@/components/ui/button'
import { useToast } from '@/components/toast'
import { ApiError } from '@/lib/api'
import { useOnline } from '@/lib/connection'
import { mayBeSaved, maybeSavedText } from '@/lib/saves'
import { refreshSorted } from '@/features/sorting/api'
import type { Looks } from '@/features/sorting/looks'
import { useLooks } from '@/features/sorting/looks'
import { useRememberNotice } from '@/features/sorting/remember'
import { answerQuestion, useQuestions } from './api'
import type { Question, QuestionOption } from './types'

/** The one-press answers to a question. Used on the Assistant page and at the transaction itself. */
export function QuestionAnswers({ q, looks, canWrite, other = true }: { q: Question; looks: Looks; canWrite: boolean; other?: boolean }) {
  const qc = useQueryClient()
  const toast = useToast()
  const online = useOnline()
  const remember = useRememberNotice()
  const [chosen, setChosen] = useState<number>()
  const answer = useMutation({
    meta: { what: 'The answer' },
    mutationFn: (i: number) => answerQuestion(q.transaction.id, i),
    onSuccess: async (a) => {
      if (a.remembered) remember(a.remembered, a.option.name)
      else toast({ title: 'Answered: ' + a.option.name, description: a.option.type === 'text' ? 'Nothing was changed for it.' : 'It is your own choice now.' })
      await refreshSorted(qc)
    },
    // Answered in the other place meanwhile: the list is read again.
    onError: (e) => (e instanceof ApiError && e.status < 500 ? refreshSorted(qc) : undefined),
  })
  const face = (o: QuestionOption) => {
    if (o.type === 'category') return <CategoryChip category={looks.category(o.id) ?? { name: o.name }} />
    if (o.type === 'label') return <LabelChip label={looks.label(o.id) ?? { name: o.name }} className="min-h-7" />
    return <span className="inline-flex min-h-7 items-center rounded-chip bg-secondary px-3 text-small font-semibold text-secondary-foreground">{o.name}</span>
  }
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1" role="group" aria-label="Answers">
      {q.options.map((o, i) => (
        <button
          key={i}
          type="button"
          disabled={!canWrite || !online || answer.isPending}
          aria-label={(o.type === 'label' ? 'Add label ' : '') + o.name}
          onClick={() => {
            setChosen(i)
            answer.mutate(i)
          }}
          className="inline-flex min-h-11 max-w-full items-center rounded-chip hover:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-60 lg:min-h-8"
        >
          {answer.isPending && chosen === i ? <span className="px-3 text-small font-medium">Saving…</span> : face(o)}
        </button>
      ))}
      {other && (
        <Button asChild variant="ghost" size="sm">
          <Link to="/transactions/$id" params={{ id: q.transaction.id }}>
            Other…
          </Link>
        </Button>
      )}
      {answer.error && (
        <p role="alert" className="basis-full text-small text-status-error">
          {mayBeSaved(answer.error) ? 'Not confirmed: ' + maybeSavedText(answer.error.message) : 'Not saved: ' + answer.error.message}
        </p>
      )}
    </div>
  )
}

/** The question about one transaction, where the transaction is shown. Nothing when there is none. */
export function TransactionQuestion({ id, canRead, canWrite }: { id: string; canRead: boolean; canWrite: boolean }) {
  const q = useQuestions(canRead).data?.find((x) => x.transaction.id === id)
  const looks = useLooks(!!q)
  if (!q) return null
  return (
    <section aria-label="A question about this transaction" className="space-y-2 rounded-xl border border-dashed border-status-upcoming p-3" data-testid="transaction-question">
      <p className="flex items-start gap-2 text-sm">
        <CircleHelp aria-hidden className="mt-0.5 size-4 shrink-0 text-status-upcoming" />
        <span className="min-w-0 [overflow-wrap:anywhere]">
          <TextWithAmounts text={q.question} every />
        </span>
      </p>
      <QuestionAnswers q={q} looks={looks} canWrite={canWrite} other={false} />
    </section>
  )
}
