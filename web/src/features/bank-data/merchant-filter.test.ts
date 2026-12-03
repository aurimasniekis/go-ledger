import { describe, expect, it } from 'vitest'
import type { TxSearch } from './types'
import { merchantFilter } from './merchant-filter'

// The at-use check on its own: merchantFilter must refuse an id the server would refuse even when the caller did not
// strip it (the route's validateSearch and the page's effect are not in play here).
const GOOD = '01HZX3K8M2N4P6Q8R0S2T4V6W8'
const ALL = { merchant: true }

describe('merchantFilter', () => {
  it('returns a merchant id the server accepts when the session may send it', () => {
    expect(merchantFilter({ merchant_id: GOOD }, ALL)).toBe(GOOD)
  })

  it('returns nothing without merchants:read, even for a valid id', () => {
    expect(merchantFilter({ merchant_id: GOOD }, { merchant: false })).toBeUndefined()
    expect(merchantFilter({ merchant_id: GOOD }, {})).toBeUndefined()
  })

  it('returns nothing when there is no merchant_id', () => {
    expect(merchantFilter({} as TxSearch, ALL)).toBeUndefined()
  })

  it('refuses an id whose first character is 8-Z: the server refuses it, so it is never sent', () => {
    for (const bad of ['8' + GOOD.slice(1), '9' + GOOD.slice(1), 'Z' + GOOD.slice(1), 'A' + GOOD.slice(1)]) {
      expect(merchantFilter({ merchant_id: bad }, ALL), bad).toBeUndefined()
    }
  })

  it('refuses lower case, ambiguous letters and malformed ids', () => {
    for (const bad of [GOOD.toLowerCase(), GOOD.slice(0, 25) + 'U', GOOD.slice(1), GOOD + 'X', 'not-a-merchant', '']) {
      expect(merchantFilter({ merchant_id: bad }, ALL), JSON.stringify(bad)).toBeUndefined()
    }
  })
})
