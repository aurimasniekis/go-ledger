import { describe, expect, it } from 'vitest'
import { refinements } from './transactions-model'
import { txParams, type TxGrants } from './api'
import { withoutRefusedIds } from './address-ids'
import type { TxSearch } from './types'

// The ULIDs below are the ones the server accepts (first character 0-7); the refused ones start 8 or 9, or with Z.
const GOOD_ACCOUNT = '01JD3Y4C8V9M2Q7W5R6T0XZA01'
const GOOD_CATEGORY = '01JD3Y4C8V9M2Q7W5R6T0XZC01'
const GOOD_MERCHANT = '01HZX3K8M2N4P6Q8R0S2T4V6W8'
const REFUSED_ACCOUNT = '9' + GOOD_ACCOUNT.slice(1)
const REFUSED_CATEGORY = 'Z' + GOOD_CATEGORY.slice(1)
const REFUSED_MERCHANT = '8' + GOOD_MERCHANT.slice(1)
const ALL: TxGrants = { match: true, search: true, category: true, merchant: true }

describe('txParams: each id is checked where it is sent', () => {
  it('sends an account and a category the server accepts', () => {
    const p = txParams({ account: GOOD_ACCOUNT, category: GOOD_CATEGORY }, ALL)
    expect(p.account_id).toBe(GOOD_ACCOUNT)
    expect(p.category_id).toBe(GOOD_CATEGORY)
  })

  it('never sends an account_id the server refuses (first character 8-Z)', () => {
    expect(txParams({ account: REFUSED_ACCOUNT }, ALL).account_id).toBeUndefined()
    expect(txParams({ account: 'foo' }, ALL).account_id).toBeUndefined()
  })

  it('never sends a category_id the server refuses, even with the category grant', () => {
    expect(txParams({ category: REFUSED_CATEGORY }, ALL).category_id).toBeUndefined()
  })

  it('never sends a merchant_id the server refuses', () => {
    expect(txParams({ merchant_id: REFUSED_MERCHANT }, ALL).merchant_id).toBeUndefined()
    expect(txParams({ merchant_id: GOOD_MERCHANT }, ALL).merchant_id).toBe(GOOD_MERCHANT)
  })
})

describe('refinements: the Filters count counts what is sent', () => {
  const s = (over: TxSearch): TxSearch => over
  it('counts an accepted account and category when the session may use the category filter', () => {
    expect(refinements(s({ account: GOOD_ACCOUNT, category: GOOD_CATEGORY }), { search: false, category: true })).toBe(2)
  })

  it('does not count a refused account or category', () => {
    expect(refinements(s({ account: REFUSED_ACCOUNT }), { search: false, category: true })).toBe(0)
    expect(refinements(s({ category: REFUSED_CATEGORY }), { search: false, category: true })).toBe(0)
  })

  it('does not count a category the session may not filter by', () => {
    expect(refinements(s({ category: GOOD_CATEGORY }), { search: false, category: false })).toBe(0)
  })
})

describe('withoutRefusedIds: the address the page works from', () => {
  it('returns the same object when no id is refused', () => {
    const s: TxSearch = { account: GOOD_ACCOUNT, category: GOOD_CATEGORY, merchant_id: GOOD_MERCHANT, direction: 'out' }
    expect(withoutRefusedIds(s)).toBe(s)
  })

  it('takes out each refused id and keeps the rest', () => {
    const out = withoutRefusedIds({ account: REFUSED_ACCOUNT, category: REFUSED_CATEGORY, merchant_id: REFUSED_MERCHANT, direction: 'out' })
    expect(out).toEqual({ direction: 'out' })
    expect('account' in out).toBe(false)
    expect('category' in out).toBe(false)
    expect('merchant_id' in out).toBe(false)
  })
})
