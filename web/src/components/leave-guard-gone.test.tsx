import { renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useCloseGuard, useLeaveGuard } from '@/components/leave-guard'
import { adoptPerson, newPage } from '@/lib/page-person'

// The browser's prompt on reload or close cannot be raised from the app's memory history, so what the router is told is read.
const prompts = vi.hoisted(() => ({ last: (() => false) as () => boolean }))
vi.mock('@tanstack/react-router', () => ({
  useBlocker: ({ enableBeforeUnload }: { enableBeforeUnload: () => boolean }) => {
    prompts.last = enableBeforeUnload
    return { status: 'idle' }
  },
}))

afterEach(() => vi.restoreAllMocks())

describe('a page that is being replaced for another person (ADR-0117)', () => {
  it.each<[string, () => unknown]>([
    ['a page with unsaved changes', () => useLeaveGuard(true)],
    ['a form in a sheet', () => useCloseGuard({ unsaved: true, pending: false, onClose: () => {}, onKeep: () => {} })],
  ])('raises no browser prompt for %s', (_, guard) => {
    vi.spyOn(newPage, 'load').mockImplementation(() => {})
    renderHook(guard)
    adoptPerson('first')
    expect(prompts.last()).toBe(true)
    adoptPerson('second')
    expect(prompts.last()).toBe(false)
  })
})
