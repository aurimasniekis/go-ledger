import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect } from 'vitest'

/**
 * A Toast's button, once neither it nor an ancestor has pointer-events: none (a closing layer leaves them off for a
 * moment under load). The same wait as the e2e helper; the click itself is unchanged.
 */
export async function clickWhenClickable(name: string, within: () => Promise<HTMLElement> = () => screen.findByRole('button', { name })) {
  const button = await within()
  await waitFor(() => {
    for (let el: Element | null = button; el; el = el.parentElement) expect(getComputedStyle(el).pointerEvents).not.toBe('none')
  })
  await userEvent.click(button)
}
