import { describe, expect, it } from 'vitest'
import { takeOver, type FormMembers } from './sheet-form'

interface D {
  model: string
  fields: string[]
  key: string
}
const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x))
const members: FormMembers<object, D> = {
  model: { label: 'Model' },
  fields: { label: 'Fields', show: (x) => x.join(', ') || 'none', same: sameSet, set: true },
  key: { label: 'Key', written: () => 1 },
}
const d = (over: Partial<D> = {}): D => ({ model: 'm', fields: ['a', 'b'], key: '', ...over })
const run = (now: Partial<D>, edits: Partial<D>, locked: (k: keyof D) => boolean = () => false, was = d()) => takeOver(was, { ...was, ...now }, edits, members, locked)

describe('takeOver', () => {
  it('keeps an edit of a member only this person changed, and drops one that was taken back', () => {
    expect(run({}, { model: 'mine' })).toEqual({ edits: { model: 'mine' }, changes: [] })
    expect(run({ model: 'theirs' }, { model: 'm ' })).toEqual({ edits: {}, changes: [{ member: 'model', text: 'Now theirs (was m).' }] })
  })

  it('takes the server’s value where both changed one, with the other beside it unless they agree', () => {
    expect(run({ model: 'theirs' }, { model: 'mine' })).toEqual({ edits: {}, changes: [{ member: 'model', text: 'Now theirs (was m).', mine: { value: 'mine', text: 'mine' } }] })
    expect(run({ model: 'same' }, { model: 'same' }).changes[0]!.mine).toBeUndefined()
  })

  it('merges a set name by name: nothing either side removed comes back', () => {
    expect(run({ fields: ['b', 'd'] }, { fields: ['a', 'b', 'c'] }).edits).toEqual({ fields: ['b', 'd', 'c'] })
    expect(run({ fields: ['a', 'b', 'c'] }, { fields: ['b'] }).edits).toEqual({ fields: ['b', 'c'] })
  })

  it('names what was added to and removed from a set, not both lists', () => {
    expect(run({ fields: ['a'] }, {}).changes[0]!.text).toBe('b was removed.')
    expect(run({ fields: ['b', 'c', 'd'] }, {}).changes[0]!.text).toBe('c, d were added. a was removed.')
    expect(run({ fields: ['a'] }, { fields: ['a', 'b', 'c'] }).changes[0]!.text).toBe('b was removed. With your changes: a, c.')
    // An empty set can mean the default: both values are said.
    expect(run({ fields: [] }, {}).changes[0]!.text).toBe('Now none (was a, b).')
  })

  it('does not merge to or from an empty set, which can mean the default', () => {
    // Each removed one of the two: together nothing would be left, and that would send the provider's default.
    expect(run({ fields: ['a'] }, { fields: ['b'] })).toEqual({ edits: {}, changes: [{ member: 'fields', text: 'b was removed.', mine: { value: ['b'], text: 'b' } }] })
    expect(run({ fields: [] }, { fields: ['a', 'b', 'c'] }).edits).toEqual({})
  })

  it('drops an edit nobody can make any more, and keeps a typed key without naming it', () => {
    expect(run({ model: 'pinned' }, { model: 'mine' }, (k) => k === 'model').changes[0]!.mine).toBeUndefined()
    expect(run({}, { key: 'secret' })).toEqual({ edits: { key: 'secret' }, changes: [] })
  })
})
