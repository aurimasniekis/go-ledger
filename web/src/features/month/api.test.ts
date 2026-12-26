import { afterEach, describe, expect, it, vi } from 'vitest'
import { occurrenceChange, onUndoEnded } from '@/lib/undo-window'
import { deletePayment, recordPayment, setStatusOverride, undoStatusOverride } from './api'

afterEach(() => vi.unstubAllGlobals())

// The server takes a match decision back only while nothing else changed its occurrence (ADR-0045): each of these
// changes it, so whatever still offers that Undo has to be told.
describe.each([
  ['a recorded manual payment', () => recordPayment('occ-a', { amount: '10.00', currency: 'EUR', paid_on: '2026-11-24' })],
  ['a deleted manual payment', () => deletePayment({ id: 'mp1', occurrence_id: 'occ-a', version: 1 })],
  ['a status set by hand', () => setStatusOverride('occ-a', 1, { status: 'unpaid', reason: 'x' })],
  ['the undo of a status set by hand', () => undoStatusOverride('occ-a', 2)],
])('%s', (_name, change) => {
  it('ends the Undos of its occurrence once saved, and not when the server refuses it', async () => {
    const heard: string[] = []
    const stop = onUndoEnded((what) => heard.push(what))
    try {
      vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ code: 'version_conflict', message: 'x', request_id: 'r' }), { status: 409, headers: { 'Content-Type': 'application/json' } })))
      await expect(change()).rejects.toThrow()
      expect(heard).toEqual([])
      vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } })))
      await change()
      expect(heard).toEqual([occurrenceChange('occ-a')])
    } finally {
      stop()
    }
  })
})
