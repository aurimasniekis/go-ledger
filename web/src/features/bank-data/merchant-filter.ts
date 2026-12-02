// The merchant filter (merchant_id in the address, ADR-0105). A leaf module: the api and the model both import it.
import type { TxSearch } from './types'

/** A merchant id as the server issues it: a ULID (26 Crockford base32 characters). Anything else is not a merchant filter. */
export const MERCHANT_ID = /^[0-9A-HJKMNP-TV-Z]{26}$/

/** The merchant filter the list applies: merchant_id from the address, when the session may send it and it is a merchant id. */
export function merchantFilter(s: TxSearch, can: { merchant?: boolean }): string | undefined {
  return can.merchant && typeof s.merchant_id === 'string' && MERCHANT_ID.test(s.merchant_id) ? s.merchant_id : undefined
}
