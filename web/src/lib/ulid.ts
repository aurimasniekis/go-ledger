/**
 * A ULID as the server issues and accepts it (resource.ValidID): 26 upper-case Crockford base32 characters whose first is
 * 0-7, because a ULID never exceeds 128 bits. Lower case and the ambiguous I, L, O and U are refused, so one identifier
 * has exactly one spelling. The address's id params (account, category, merchant_id, bucket) use this check: an id the
 * server would refuse is never kept in the address, sent, or shown.
 */
export const ULID = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/

export function isULID(s: unknown): s is string {
  return typeof s === 'string' && ULID.test(s)
}
