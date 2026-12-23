import { describe, expect, it } from 'vitest'
import { outlookKey, outlookQuery, sliceBucket } from './api'

const GOOD = '01JD3Y4C8V9M2Q7W5R6T0XZB00'
const REFUSED = '8' + GOOD.slice(1)

describe('the outlook bucket: checked where it is sent', () => {
  it('slices by a bucket id the server accepts', () => {
    expect(sliceBucket(GOOD)).toBe(GOOD)
    expect(outlookQuery(undefined, undefined, GOOD)).toBe('bucket=' + GOOD)
  })

  it('never sends a bucket id the server refuses (first character 8-Z)', () => {
    expect(sliceBucket(REFUSED)).toBeUndefined()
    expect(outlookQuery(undefined, undefined, REFUSED)).toBe('')
    expect(outlookQuery('2026-11', 'EUR', 'Z' + GOOD.slice(1))).toBe('through=2026-11&currency=EUR')
  })

  it('keys the cache on the slice that is sent, so a refused bucket shares the whole outlook', () => {
    expect(outlookKey(undefined, undefined, REFUSED)).toEqual(outlookKey(undefined, undefined, undefined))
  })
})
