import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { CircleHelp } from 'lucide-react'
import { CategoryChip } from '@/components/marks'
import { TextWithAmounts } from '@/components/formatted'
import { Button } from '@/components/ui/button'
import { useToast } from '@/components/toast'
import { ApiError } from '@/lib/api'
import { holds, useMe } from '@/lib/auth'
import { useOnline } from '@/lib/connection'
import { mayBeSaved, maybeSavedText } from '@/lib/saves'
import { KIND_WORDS } from '@/features/bank-data/transactions-model'
import type { BankTransaction, TxKind } from '@/features/bank-data/types'
import { refreshSorted } from '@/features/sorting/api'
import type { Looks } from '@/features/sorting/looks'
import { useLooks } from '@/features/sorting/looks'
import { useRememberNotice } from '@/features/sorting/remember'
import { answerQuestion } from './api'
import type { Question, QuestionOption } from './types'

/** What an answer is called: the API names a kind by its code. */
const nameOf = (o: QuestionOption) => (o.type === 'kind' ? (KIND_WORDS[o.name as TxKind] ?? o.name) : o.name)

/** The one-press answers to a question. Used on the Assistant page and at the transaction itself. */
export function QuestionAnswers({ q, looks, canWrite, other = true, tabIndex }: { q: Pick<Question, 'options'> & { transaction: { id: string } }; looks: Looks; canWrite: boolean; other?: boolean; tabIndex?: number }) {
  const qc = useQueryClient()
  const toast = useToast()
  const online = useOnline()
  const remember = useRememberNotice()
  const [chosen, setChosen] = useState<number>()
  const answer = useMutation({
    meta: { what: 'The answer' },
    mutationFn: (i: number) => answerQuestion(q.transaction.id, i),
    onSuccess: async (a) => {
      if (a.remembered) remember(a.remembered, nameOf(a.option))
      else toast({ title: 'Answered: ' + nameOf(a.option), description: a.option.type === 'text' ? 'Nothing was changed for it.' : 'It is your own choice now.' })
      await refreshSorted(qc)
    },
    // Answered in the other place meanwhile: the list is read again.
    onError: (e) => (e instanceof ApiError && e.status < 500 ? refreshSorted(qc) : undefined),
  })
  const face = (o: QuestionOption) => {
    if (o.type === 'category') return <CategoryChip category={looks.category(o.id) ?? { name: o.name }} />
    return <span className="inline-flex min-h-7 items-center rounded-chip bg-secondary px-3 text-small font-semibold text-secondary-foreground [overflow-wrap:anywhere]">{o.type === 'label' ? `Add label “${o.name}”` : nameOf(o)}</span>
  }
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1" role="group" aria-label="Answers">
      {q.options.map((o, i) => (
        <button
          key={i}
          type="button"
          tabIndex={tabIndex}
          disabled={!canWrite || !online || answer.isPending}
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

/** The question a transaction carries, as the answers need it. Its options stay in their order: an answer names a place in it. */
function questionOf(t: BankTransaction) {
  const q = t.presentation.question
  if (!q) return null
  const options = q.options.map((o): QuestionOption =>
    o.category_id
      ? { type: 'category', id: o.category_id, name: o.name ?? 'A category' }
      : o.label_id
        ? { type: 'label', id: o.label_id, name: o.name ?? 'a label' }
        : o.kind
          ? { type: 'kind', id: o.kind, name: o.kind }
          : { type: 'text', id: null, name: o.text ?? '' },
  )
  return { transaction: { id: t.id }, question: q.text, options }
}

/** The answers in a row of the list, under the question. Nothing for a person who may not answer. */
export function RowAnswers({ t, tabIndex }: { t: BankTransaction; tabIndex?: number }) {
  const q = questionOf(t)
  const looks = useLooks(!!q)
  const canWrite = holds(useMe().data?.grants, 'sorting:write')
  if (!q || !canWrite) return null
  return (
    // An answer is not a press on the row, which would open it.
    <span className="block" data-testid="row-answers" onClick={(e) => e.stopPropagation()}>
      <QuestionAnswers q={q} looks={looks} canWrite other={false} tabIndex={tabIndex} />
    </span>
  )
}

/** The question about one transaction, where the transaction is shown. Nothing when there is none. */
export function TransactionQuestion({ t }: { t: BankTransaction }) {
  const q = questionOf(t)
  const looks = useLooks(!!q)
  const canWrite = holds(useMe().data?.grants, 'sorting:write')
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
