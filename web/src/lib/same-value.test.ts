import { describe, expect, it } from 'vitest'
import { holdsSent, sameDecimal, sameDuration } from './same-value'

describe('values the server writes in another way', () => {
  it.each([['3h', '3h0m0s', true], ['90s', '1m30s', true], ['1.5h', '1h30m0s', true], ['0', '0s', true], ['3h', '3h0m1s', false], ['x', 'x ', true], ['3h', 'x', false]])('duration %s is %s: %s', (a, b, same) => {
    expect(sameDuration(a, b)).toBe(same)
  })
  it.each([['12.5', '12.50', true], ['012', '12.0', true], ['.5', '0.50', true], ['-0', '0.00', true], ['', '', true], ['', '0', false], ['10', '1', false], ['0.1', '0.10000000000000000001', false], ['9007199254740993', '9007199254740992', false]])('amount %s is %s: %s', (a, b, same) => {
    expect(sameDecimal(a, b)).toBe(same)
  })
  it('holds a patch only when every member is there with exactly its value', () => {
    expect(holdsSent({ a: 1, b: null, c: ['x'] }, { a: 1, b: null, c: ['x'], d: 2 })).toBe(true)
    expect(holdsSent({ a: 1 }, { a: '1' })).toBe(false)
    expect(holdsSent({ name: '1.0' }, { name: '1' })).toBe(false)
    // A secret is not in what the server shows.
    expect(holdsSent({ api_key: null }, { api_key_set: false })).toBe(false)
  })
})
