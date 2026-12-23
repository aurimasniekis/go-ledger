import { describe, expect, it } from 'vitest'
import { match } from './fixtures'
import { arrange, sameSlots, type Decisions } from './stable-queue'

const a = match('a')
const b = match('b', { occurrence_id: 'occ-a' })
const c = match('c')
const ids = (s: ReturnType<typeof arrange>) => s.map((x) => x.status + ' ' + x.ids.join('+'))

describe('arrange: the review queue keeps its cards in place', () => {
  const first = arrange([], [], [a, c], {})

  it('keeps a decided card where it was, before and after the list drops the match', () => {
    const decisions: Decisions = { a: { kind: 'confirmed', version: 2 } }
    for (const list of [[a, c], [c]]) {
      const next = arrange(first, [], list, decisions)
      expect(ids(next)).toEqual(['decided a', 'open c'])
      expect(next[0]!.matches).toEqual([a])
      expect(next[0]!.hold).toBe(true)
    }
  })

  it('opens the card again in place when a newer version of the match is listed (Undo)', () => {
    const decisions: Decisions = { a: { kind: 'confirmed', version: 2 } }
    const decided = arrange(first, [], [c], decisions)
    const undone = arrange(decided, [], [match('a', { version: 3 }), c], decisions)
    expect(ids(undone)).toEqual(['open a', 'open c'])
    expect(undone.map((s) => s.key)).toEqual(first.map((s) => s.key))
  })

  it('leaves a card that vanished without a decision here as gone, and puts new suggestions at the end', () => {
    const next = arrange(first, [], [match('0'), c], {})
    expect(ids(next)).toEqual(['gone a', 'open c', 'open 0'])
  })

  it('moves the other transactions of a confirmed occurrence to a card of their own at the end', () => {
    const group = arrange([], [], [a, b, c], {})
    expect(ids(group)).toEqual(['open a+b', 'open c'])
    const next = arrange(group, [], [a, b, c], { a: { kind: 'confirmed', version: 2 } })
    expect(ids(next)).toEqual(['decided a', 'open c', 'open b'])
    expect(new Set(next.map((s) => s.key)).size).toBe(3)
  })

  it('keeps the card open while one of its rejected matches remains, and decides it when none does', () => {
    const group = arrange([], [], [a, b], {})
    const one = arrange(group, [], [a, b], { a: { kind: 'rejected', version: 2 } })
    expect(ids(one)).toEqual(['open a+b'])
    expect(one[0]!.matches).toEqual([b])
    expect(one[0]!.hold).toBe(true)
    expect(ids(arrange(one, [], [], { a: { kind: 'rejected', version: 2 }, b: { kind: 'rejected', version: 2 } }))).toEqual(['decided a+b'])
  })

  it('a correction decides nothing', () => {
    expect(ids(arrange(first, [], [a, c], { a: { kind: 'corrected', version: 2 } }))).toEqual(['open a', 'open c'])
  })

  it('is stable: arranging the same input again changes nothing', () => {
    const decisions: Decisions = { a: { kind: 'confirmed', version: 2 } }
    const next = arrange(arrange([], [], [a, b, c], {}), [], [b, c], decisions)
    expect(sameSlots(next, arrange(next, [], [b, c], decisions))).toBe(true)
  })
})
