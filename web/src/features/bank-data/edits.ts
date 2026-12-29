import { useMemo, useRef } from 'react'
import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import { UndoRefused, useToast } from '@/components/toast'
import { mayBeSaved, maybeSavedText, useSave } from '@/lib/saves'
import { clearTransactionMerchantReview, merchantsKey, reviewTransactionMerchant } from '@/features/merchants/api'
import { merchantProblem } from '@/features/merchants/problems'
import type { TransactionMerchant } from '@/features/merchants/types'
import { addObjectLabel, objectKey, orgKey, removeObjectLabel, resetObjectCategory, setObjectCategory } from '@/features/organisation/api'
import type { Definition, ObjectAssignments } from '@/features/organisation/types'
import { sortingKey } from '@/features/sorting/api'
import { useRememberNotice } from '@/features/sorting/remember'
import type { Remembered } from '@/features/sorting/types'
import { bankDataKey, deleteDetail, deleteFeeOf, getTransaction, patchTransaction, putDetail, putFeeOf, transactionKey, type DetailField } from './api'
import { KIND_WORDS, payee } from './transactions-model'
import type { BankTransaction, Presentation, ShownCategory, ShownLabel, TxKind } from './types'

// What a person changes on a transaction: title, category, labels, merchant, kind and the payment a fee belongs to. Each
// change shows at once in the list and the panel, is then read back from the server, and has an Undo that goes through the
// same audited routes. The bank's own record never changes.

interface Edit {
  t: BankTransaction
  /** The member the change is about, to see before an Undo that it is still as this change left it. */
  part: (p: Presentation) => unknown
  /** What it looks like once saved; left out where only the server can tell. */
  show?: (p: Presentation) => Presentation
  run: () => Promise<unknown>
  /** The category that was chosen: Ledger may remember it, and what it made of it is said in the notice (ADR-0123). */
  chose?: string
  remembered?: Remembered | null
  undo?: () => Promise<unknown>
  /** "Category", for a failure: "Category not saved: …". */
  what: string
  done: string
  description?: string
  /** Why it failed, in words. */
  problem?: (e: unknown) => string
  /** Other transactions change with it (a fee and its payment). */
  others?: boolean
}

/** Reads the transaction again, and marks what depends on it as out of date. The list itself is not read again at once: a row that no longer fits the filter stays in view, so that it can be undone. */
async function readBack(qc: QueryClient, id: string, others?: boolean, waiting: readonly Edit[] = []) {
  const now = await getTransaction(id)
  // A change that still waits for this one stays in view.
  const seen = waiting.reduce((t, e) => (e.t.id === id && e.show ? { ...t, presentation: e.show(t.presentation) } : t), now)
  patchTransaction(qc, id, () => seen)
  qc.setQueryData(transactionKey(id), seen)
  void qc.invalidateQueries({ queryKey: [...bankDataKey, 'transactions'], refetchType: others ? 'active' : 'none' })
  void qc.invalidateQueries({ queryKey: [...bankDataKey, 'transactions', 'counts'] })
  void qc.invalidateQueries({ queryKey: [...bankDataKey, 'history'] })
  if (others) void qc.invalidateQueries({ queryKey: [...bankDataKey, 'transaction'] })
  void qc.invalidateQueries({ queryKey: objectKey('transaction', id) })
  void qc.invalidateQueries({ queryKey: merchantsKey })
  return now
}

const failedText = (what: string, e: Error, problem?: (e: unknown) => string) =>
  problem ? problem(e) : mayBeSaved(e) ? `${what} not confirmed: ${maybeSavedText(e.message)}` : `${what} not saved: ${e.message}`

/** Who made it goes with the value: what a person chooses is theirs. */
const mine = { origin: 'user' as const, source: '', inherited: false }

export function useTransactionEdits() {
  const qc = useQueryClient()
  const toast = useToast()
  const remember = useRememberNotice()
  const waiting = useRef<Edit[]>([])
  const { mutate } = useSave<BankTransaction, Edit>({
    what: 'The change to a transaction',
    late: (_t, e) => ({ title: e.done }),
    // One after the other: two labels added in a row are two changes to one transaction.
    scope: { id: 'transaction-edits' },
    onMutate: (e) => {
      waiting.current.push(e)
      if (e.show) patchTransaction(qc, e.t.id, (t) => ({ ...t, presentation: e.show!(t.presentation) }))
    },
    mutationFn: async (e) => {
      try {
        const saved = await e.run()
        if (e.chose) e.remembered = (saved as ObjectAssignments).remembered
      } finally {
        waiting.current = waiting.current.filter((x) => x !== e)
      }
      // The change is stored. If only reading it back fails, the lists are read again instead.
      return readBack(qc, e.t.id, e.others, waiting.current).catch(() => {
        void qc.invalidateQueries({ queryKey: bankDataKey })
        return e.t
      })
    },
    onSuccess: (now, e) => {
      const { undo } = e
      const left = JSON.stringify(e.part(now.presentation))
      const takeBack = undo && (async () => {
          const at = await getTransaction(e.t.id)
          if (JSON.stringify(e.part(at.presentation)) !== left) {
            await readBack(qc, e.t.id, e.others)
            throw new UndoRefused('It was changed again since, so nothing was undone.')
          }
          await undo()
          await readBack(qc, e.t.id, e.others).catch(() => void qc.invalidateQueries({ queryKey: bankDataKey }))
        })
      if (e.chose && e.remembered) {
        void qc.invalidateQueries({ queryKey: sortingKey })
        remember(e.remembered, e.chose, takeBack)
      } else toast({ title: e.done, description: e.description, undo: takeBack })
    },
    onError: (err, e) => {
      void readBack(qc, e.t.id, e.others, waiting.current).catch(() => {
        patchTransaction(qc, e.t.id, () => e.t)
        void qc.invalidateQueries({ queryKey: bankDataKey })
      })
      toast({ tone: 'error', title: failedText(e.what, err, e.problem), duration: 10000 })
    },
  })

  return useMemo(() => {
    const category = (p: Presentation) => p.category && [p.category.id, p.category.origin]
    const back = (t: BankTransaction) => {
      const was = t.presentation.category
      return was?.origin === 'user' && !was.inherited ? () => setObjectCategory('transaction', t.id, was.id) : () => resetObjectCategory('transaction', t.id)
    }
    const detail = (t: BankTransaction, field: DetailField, value: string | null, what: string, done: string) => {
      const was = t.presentation[field]
      const shown = value === null ? null : { ...mine, value }
      mutate({
        t, what, done,
        part: (p) => p[field],
        show: value === null ? undefined : (p) => ({ ...p, [field]: shown }),
        run: () => (value === null ? deleteDetail(t.id, field) : putDetail(t.id, field, value)),
        undo: () => (was && was.origin !== 'fallback' && (was.origin === 'user' || value === null) && !was.inherited ? putDetail(t.id, field, was.value) : deleteDetail(t.id, field)),
      })
    }
    return {
      /** null: the person says that it has none. */
      setCategory: (t: BankTransaction, c: Definition | null, parent?: string) =>
        mutate({
          t, what: 'Category', part: category,
          done: c ? `${payee(t)} is now ${c.name}` : `${payee(t)} has no category now`,
          show: (p) => ({ ...p, question: null, category: c ? ({ ...mine, id: c.id, name: c.name, parent_name: parent ?? null, color: c.color, icon: c.icon } satisfies ShownCategory) : null }),
          chose: c?.name,
          run: () => setObjectCategory('transaction', t.id, c?.id ?? null),
          undo: back(t),
        }),
      /** Takes the category away: an automatic one is refused, a person's own gives way to Ledger's. */
      resetCategory: (t: BankTransaction) => {
        const was = t.presentation.category
        mutate({
          t, what: 'Category', part: category,
          done: was?.origin === 'user' ? 'Your category is taken back' : `${was?.name ?? 'The category'} is taken off`,
          show: was?.origin === 'user' ? undefined : (p) => ({ ...p, category: null }),
          run: () => resetObjectCategory('transaction', t.id),
          undo: was ? () => setObjectCategory('transaction', t.id, was.id) : undefined,
        })
      },
      addLabel: (t: BankTransaction, l: Definition) =>
        mutate({
          t, what: 'Label', done: `Label ${l.name} added`, description: payee(t),
          part: (p) => p.labels.some((x) => x.id === l.id),
          show: (p) => (p.labels.some((x) => x.id === l.id) ? p : { ...p, labels: [...p.labels, { ...mine, id: l.id, name: l.name, color: l.color, icon: l.icon }] }),
          run: () => addObjectLabel('transaction', t.id, l.id),
          undo: () => removeObjectLabel('transaction', t.id, l.id),
        }),
      removeLabel: (t: BankTransaction, l: Pick<ShownLabel, 'id' | 'name'>) =>
        mutate({
          t, what: 'Label', done: `Label ${l.name} removed`, description: payee(t),
          part: (p) => p.labels.some((x) => x.id === l.id),
          show: (p) => ({ ...p, labels: p.labels.filter((x) => x.id !== l.id) }),
          run: () => removeObjectLabel('transaction', t.id, l.id),
          undo: () => addObjectLabel('transaction', t.id, l.id, true),
        }),
      setTitle: (t: BankTransaction, title: string) => detail(t, 'title', title, 'Title', 'Title changed'),
      resetTitle: (t: BankTransaction) => detail(t, 'title', null, 'Title', t.presentation.title?.origin === 'user' ? 'Your title is taken back' : 'Title taken back'),
      setBranch: (t: BankTransaction, branch: string) => detail(t, 'branch', branch, 'Branch', 'Branch changed'),
      resetBranch: (t: BankTransaction) => detail(t, 'branch', null, 'Branch', 'Branch taken back'),
      setKind: (t: BankTransaction, kind: TxKind | null) => detail(t, 'kind', kind, 'Type', kind ? `Type is now ${KIND_WORDS[kind]}` : 'Type taken back'),
      /** payment: null says that it belongs to none, undefined takes back what is set. */
      setFeeOf: (t: BankTransaction, payment: BankTransaction | null | undefined) => {
        const was = t.presentation.fee_of
        mutate({
          t, what: 'Fee', others: true,
          part: (p) => p.fee_of && [p.fee_of.id, p.fee_of.origin],
          done: payment ? `Now a fee of ${payee(payment)}` : 'Not a fee of another payment now',
          run: () => (payment === undefined ? deleteFeeOf(t.id) : putFeeOf(t.id, payment?.id ?? null)),
          undo: () => (was && !was.inherited && (was.origin === 'user' || payment === undefined) ? putFeeOf(t.id, was.id) : deleteFeeOf(t.id)),
        })
      },
      /** The merchant is a decision of its own (ADR-0051): `was` is the one before, for Undo. */
      setMerchant: (t: BankTransaction, was: TransactionMerchant | undefined, to: { id: string; name: string } | { name: string } | null) => {
        const review = was?.review
        mutate({
          t, what: 'Merchant', part: (p) => p.merchant && [p.merchant.id, p.merchant.name],
          done: to ? `Merchant is now ${to.name}` : 'This payment has no merchant now',
          problem: merchantProblem,
          run: () => reviewTransactionMerchant(t.id, to === null ? { decision: 'rejected' } : 'id' in to ? { decision: 'corrected', merchant_id: to.id } : { decision: 'corrected', name: to.name }),
          undo: was && (() =>
            review && !was.review_inherited
              ? reviewTransactionMerchant(t.id, { decision: review.decision, ...(review.decision === 'corrected' ? (review.merchant_id ? { merchant_id: review.merchant_id } : { name: review.name ?? '' }) : {}) })
              : clearTransactionMerchantReview(t.id)),
        })
      },
      clearMerchant: (t: BankTransaction, was: TransactionMerchant | undefined) => {
        const review = was?.review
        mutate({
          t, what: 'Merchant', part: (p) => p.merchant && [p.merchant.id, p.merchant.name], done: 'Your merchant is taken back', problem: merchantProblem,
          run: () => clearTransactionMerchantReview(t.id),
          undo: review ? () => reviewTransactionMerchant(t.id, { decision: review.decision, ...(review.decision === 'corrected' ? (review.merchant_id ? { merchant_id: review.merchant_id } : { name: review.name ?? '' }) : {}) }) : undefined,
        })
      },
      /** After a category or label was made in a picker. */
      definitionsChanged: () => qc.invalidateQueries({ queryKey: orgKey }),
    }
  }, [mutate, qc])
}
export type TransactionEdits = ReturnType<typeof useTransactionEdits>
