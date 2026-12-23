// The merchant filter (merchant_id in the address, ADR-0105). A leaf module: the api and the model both import it.
import { isULID } from '@/lib/ulid'
import type { TxSearch } from './types'

/** The merchant filter the list applies: merchant_id from the address, when the session may send it and it is a ULID the server accepts. */
export function merchantFilter(s: TxSearch, can: { merchant?: boolean }): string | undefined {
  return can.merchant && isULID(s.merchant_id) ? s.merchant_id : undefined
}
