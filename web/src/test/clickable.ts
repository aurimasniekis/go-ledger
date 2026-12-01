import { waitFor } from '@testing-library/react'
import { expect } from 'vitest'

// Radix locks the page with pointer-events: none while an overlay is open or closing: the Sheet and menu set it on the
// body, and a Toast sets it on its viewport until the toast count is committed (a low-priority update that lags under
// load). user-event refuses to click through that lock. Wait until no ancestor of the element is pointer-events: none;
// a lock that never clears still fails the test at the timeout.
export const waitClickable = (el: Element) =>
  waitFor(() => {
    for (let e: Element | null = el; e; e = e.parentElement) expect(getComputedStyle(e).pointerEvents).not.toBe('none')
  })
