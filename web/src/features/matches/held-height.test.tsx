import { act, render, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { HeldHeight } from './held-height'

// jsdom has no layout: the block's height and the observer's reports are given by hand.
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

test('a held block grows with what opens in it and never shrinks again', () => {
  let height = 400
  let report = () => {}
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { report = () => act(callback) }
    observe() { report() }
    disconnect() {}
  })
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(() => height)
  const block = (hold: boolean) => <HeldHeight hold={hold} role="listitem">card</HeldHeight>
  const { rerender } = render(block(false))
  const box = screen.getByRole('listitem')
  expect(box.style.minHeight).toBe('')
  height = 200
  rerender(block(true))
  expect(box.style.minHeight).toBe('400px')
  height = 660
  report()
  height = 430
  report()
  expect(box.style.minHeight).toBe('660px')
})
