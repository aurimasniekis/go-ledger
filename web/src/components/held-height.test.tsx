import { act, render, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { HeldHeight, SAVE_PENDING } from './held-height'

// jsdom has no layout: the block's height and the observer's reports are given by hand.
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  window.innerWidth = 1024
})

function layout() {
  const block = { height: 400, report: () => {} }
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { block.report = () => act(callback) }
    observe() { block.report() }
    disconnect() {}
  })
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(() => block.height)
  return block
}
const view = (pending: boolean, evenPending = false) => (
  <HeldHeight evenPending={evenPending} role="listitem">
    {pending && <span {...SAVE_PENDING}>Not confirmed yet</span>}
    <span role="status">a notice that stays</span>
  </HeldHeight>
)

test('a block grows with what opens in it and never shrinks again, also with a notice in it', () => {
  const block = layout()
  render(view(false))
  const box = screen.getByRole('listitem')
  expect(box.style.minHeight).toBe('400px')
  block.height = 660
  block.report()
  block.height = 430
  block.report()
  expect(box.style.minHeight).toBe('660px')
})

test('the lines of a pending save are not measured, unless asked to', () => {
  const block = layout()
  const { rerender, unmount } = render(view(false))
  rerender(view(true))
  block.height = 424
  block.report()
  expect(screen.getByRole('listitem').style.minHeight).toBe('400px')
  unmount()
  render(view(true, true))
  expect(screen.getByRole('listitem').style.minHeight).toBe('424px')
})

test('a new window width measures the height afresh', () => {
  const block = layout()
  render(view(false))
  block.height = 250
  window.innerWidth = 1400
  act(() => { window.dispatchEvent(new Event('resize')) })
  expect(screen.getByRole('listitem').style.minHeight).toBe('250px')
})
