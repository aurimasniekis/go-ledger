import { screen, waitFor, within } from '@testing-library/react'
import type { UserEvent } from '@testing-library/user-event'
import { expect } from 'vitest'

// The question before a Sheet drops unsaved input (decision C-S10-UI-8), as the tests of each form Sheet use it.

const question = () => screen.queryByRole('alertdialog', { name: 'Close without saving?' })
const ask = () => screen.findByRole('alertdialog', { name: 'Close without saving?' })

/** Escape asks with Keep editing focused; Enter keeps the Sheet and puts focus back on `field`. */
export async function asksAndKeeps(user: UserEvent, sheet: HTMLElement, field: HTMLElement) {
  await user.keyboard('{Escape}')
  const keep = within(await ask()).getByRole('button', { name: 'Keep editing' })
  await waitFor(() => expect(keep).toHaveFocus())
  await user.keyboard('{Enter}')
  await waitFor(() => expect(question()).toBeNull())
  expect(sheet).toBeInTheDocument()
  await waitFor(() => expect(field).toHaveFocus())
}

/** ✕ asks; "Close without saving" closes the Sheet and the question. */
export async function discards(user: UserEvent, sheet: HTMLElement) {
  await user.click(within(sheet).getAllByRole('button', { name: 'Close' })[0]!)
  await user.click(within(await ask()).getByRole('button', { name: 'Close without saving' }))
  await waitFor(() => expect(sheet).not.toBeInTheDocument())
  await waitFor(() => expect(question()).toBeNull())
}

/** Escape closes with no question. */
export async function closesAtOnce(user: UserEvent, sheet: HTMLElement) {
  await user.keyboard('{Escape}')
  expect(question()).toBeNull()
  await waitFor(() => expect(sheet).not.toBeInTheDocument())
}

/** The Sheet is gone and nothing was asked (after a save, or on Cancel). */
export async function closedUnasked(sheet: HTMLElement) {
  await waitFor(() => expect(sheet).not.toBeInTheDocument())
  expect(question()).toBeNull()
}

/**
 * Types and then acts in one task, as a browser does for a key or a press that comes right after the last letter: with no
 * act(), nothing React left for a later task has run when `then` acts.
 */
export function typeAndAtOnce(field: HTMLElement, text: string, then: () => void) {
  const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  const was = env.IS_REACT_ACT_ENVIRONMENT
  env.IS_REACT_ACT_ENVIRONMENT = false
  try {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, text)
    field.dispatchEvent(new Event('input', { bubbles: true }))
    then()
  } finally {
    env.IS_REACT_ACT_ENVIRONMENT = was
  }
}
