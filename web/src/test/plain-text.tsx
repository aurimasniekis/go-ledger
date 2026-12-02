import type { ReactNode } from 'react'
import { render } from '@testing-library/react'

/** The text a node renders to, for assertions on helpers that return JSX. */
export function plainText(node: ReactNode): string {
  const { container, unmount } = render(<>{node}</>)
  const text = container.textContent ?? ''
  unmount()
  return text
}
