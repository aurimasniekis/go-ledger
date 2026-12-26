import { useState, type ReactNode } from 'react'
import { createMemoryHistory, createRootRoute, createRouter, RouterContextProvider } from '@tanstack/react-router'

/** For a form rendered alone: its leave guard needs a router, which renders nothing here. */
export function InRouter({ children }: { children: ReactNode }) {
  const [router] = useState(() => createRouter({ routeTree: createRootRoute(), history: createMemoryHistory() }))
  return <RouterContextProvider router={router as never}>{children}</RouterContextProvider>
}
