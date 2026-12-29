import { useCallback } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useToast } from '@/components/toast'
import { deleteRule, refreshSorted } from './api'
import { openRule } from './rule-store'
import type { Remembered } from './types'

/**
 * The notice after a person sorted a payment (ADR-0123): what Ledger made of it, and the three answers to that. `undo`
 * takes the choice itself back; without it the notice offers only what concerns the rule.
 */
export function useRememberNotice() {
  const toast = useToast()
  const qc = useQueryClient()
  return useCallback(
    (r: Remembered | null | undefined, category: string, undo?: () => Promise<unknown>) => {
      if (!r) return
      const rule = r.rule
      if (rule) {
        const name = rule.merchant_name ?? 'this merchant'
        const forget = async () => {
          await deleteRule(rule)
          await refreshSorted(qc)
        }
        toast({
          title: `${name} is ${category} from now on`,
          description: 'Later payments are sorted the same way. Earlier ones stay as they are.',
          undo: undo
            ? async () => {
                await undo()
                await forget()
              }
            : undefined,
          actions: [
            { label: 'Only this one', run: forget },
            { label: 'Depends on the amount…', run: () => openRule({ merchant: { id: rule.match.merchant_id!, name }, rules: [{ match: rule.match, set: rule.set }], replaces: [rule.id], byAmount: true }) },
          ],
        })
        return
      }
      const first = r.proposed[0]
      if (!first?.match.merchant_id) return
      toast({
        title: `Saved as ${category}`,
        description: r.limit ? 'You sorted this merchant in two ways. Ledger can tell them apart by the amount.' : 'You sorted this merchant in more than one way.',
        undo: undo && (async () => void (await undo())),
        actions: [
          { label: 'Always do this…', primary: true, run: () => openRule({ merchant: { id: first.match.merchant_id!, name: '' }, rules: r.proposed, replaces: r.replaces, limit: r.limit }) },
          { label: 'Only this one', run: () => {} },
        ],
      })
    },
    [toast, qc],
  )
}
