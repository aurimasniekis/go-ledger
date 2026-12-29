// The id params of the Transactions address (account, category, label, merchant_id). The router keeps the raw value of a search
// param it merges (TanStack), so a refused id can reach the page: each use checks it (isULID here, in the API and in the
// count), and the page works from the address without it and takes it out. A leaf module: the api, the model and the page import it.
import { isULID } from '@/lib/ulid'
import type { TxSearch } from './types'

export const ID_PARAMS = ['account', 'category', 'label', 'merchant_id'] as const

/** The category filter's word for "without a category". */
export const NO_CATEGORY = 'none'
const accepted = (k: (typeof ID_PARAMS)[number], v: string | undefined) => isULID(v) || (k === 'category' && v === NO_CATEGORY)

/** The address with every id the server would refuse taken out; the same object when none is refused. */
export function withoutRefusedIds(s: TxSearch): TxSearch {
  const refused = ID_PARAMS.filter((k) => s[k] !== undefined && !accepted(k, s[k]))
  if (refused.length === 0) return s
  const out = { ...s }
  for (const k of refused) delete out[k]
  return out
}
