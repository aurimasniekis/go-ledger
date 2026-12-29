import { useSyncExternalStore } from 'react'
import type { RuleFields, SortingLimit, SortingRule } from './types'

/** What the rule editor opens with. */
export interface RuleStart {
  /** The merchant the rule is for; without one it is for words of the bank's text. */
  merchant?: { id: string; name: string }
  rules: RuleFields[]
  /** Saved rules that these take the place of. */
  replaces: string[]
  /** One saved rule that is changed in place. */
  editing?: SortingRule
  limit?: SortingLimit | null
  /** Open with the amount question: "Depends on the amount". */
  byAmount?: boolean
}

// The editor opens from a notification too, which outlives the page it came from. So what is open is kept here and the
// shell draws it (RuleEditorHost).
let open: RuleStart | null = null
const listeners = new Set<() => void>()
export function openRule(start: RuleStart | null) {
  open = start
  listeners.forEach((l) => l())
}
const subscribe = (fn: () => void) => {
  listeners.add(fn)
  return () => void listeners.delete(fn)
}
export const useOpenRule = () => useSyncExternalStore(subscribe, () => open)

/** What opens for a saved rule: with its other half when the two share a limit. */
export function startOf(rule: SortingRule, all: readonly SortingRule[]): RuleStart {
  const merchant = rule.match.merchant_id ? { id: rule.match.merchant_id, name: rule.merchant_name ?? 'this merchant' } : undefined
  const { amount_from: from, amount_below: below } = rule.match
  const other =
    !from !== !below
      ? all.find(
          (r) =>
            r.id !== rule.id &&
            r.match.merchant_id === rule.match.merchant_id &&
            (r.match.words ?? null) === (rule.match.words ?? null) &&
            (r.match.direction ?? null) === (rule.match.direction ?? null) &&
            !r.match.amount_from !== !r.match.amount_below &&
            same(below ? r.match.amount_from : r.match.amount_below, below ?? from),
        )
      : undefined
  const fields = ({ match, set }: SortingRule): RuleFields => ({ match, set })
  if (other) return { merchant, rules: (below ? [rule, other] : [other, rule]).map(fields), replaces: [rule.id, other.id] }
  return { merchant, rules: [fields(rule)], replaces: [rule.id], editing: rule }
}
const same = (a: { amount: string; currency: string } | null | undefined, b: { amount: string; currency: string } | null | undefined) => !!a && !!b && a.currency === b.currency && a.amount === b.amount
