import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryHistory } from '@tanstack/react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '@/App'
import { fail, findRail, installApi, ok, signedIn } from '@/test/fake-api'

beforeEach(() => {
  installApi(signedIn())
})
afterEach(() => vi.unstubAllGlobals())

describe('App shell', () => {
  it('opens Home at /, with the monthly view one link away and no placeholder overview', async () => {
    render(<App history={createMemoryHistory({ initialEntries: ['/'] })} />)
    // "/" is Home (C-UI-HOME, spec v2 5), no longer a redirect to the monthly view.
    expect(await screen.findByRole('heading', { level: 1, name: 'Home' })).toBeInTheDocument()
    const rail = await findRail()
    expect(within(rail).getAllByRole('link')[1]).toHaveAccessibleName('Home')
    expect(within(rail).getByRole('link', { name: 'Home' })).toHaveAttribute('aria-current', 'page')
    expect(within(rail).getByRole('link', { name: 'Month' })).toBeInTheDocument()
    expect(screen.queryByText(/will appear here/)).toBeNull()
    expect(screen.queryByRole('link', { name: 'Overview' })).toBeNull()
  })

  it('renders a not-found page for an unknown route', async () => {
    render(<App history={createMemoryHistory({ initialEntries: ['/nope'] })} />)
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeInTheDocument()
  })

  it('lets the theme be chosen with the keyboard-reachable toggle', async () => {
    localStorage.removeItem('ledger.theme')
    render(<App history={createMemoryHistory({ initialEntries: ['/'] })} />)
    await screen.findByRole('button', { name: 'Account menu' }) // the signed-in shell, not the signed-out header shown while the session loads
    const toggle = await screen.findByRole('button', { name: 'Theme: System' })
    toggle.focus()
    await userEvent.keyboard('{Enter}')
    await userEvent.keyboard('{Enter}')
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(localStorage.getItem('ledger.theme')).toBe('dark')
    expect(toggle).toHaveAccessibleName('Theme: Dark')
    await userEvent.keyboard('{Enter}')
    localStorage.removeItem('ledger.theme')
  })

  it('reaches the theme toggle by Tab and keeps a visible-focus class', async () => {
    render(<App history={createMemoryHistory({ initialEntries: ['/'] })} />)
    await screen.findByRole('button', { name: 'Account menu' })
    const toggle = await screen.findByRole('button', { name: /^Theme: / })
    for (let i = 0; i < 30 && document.activeElement !== toggle; i++) await userEvent.tab()
    expect(toggle).toHaveFocus()
    expect(toggle.className).toContain('focus-visible:outline-ring')
  })

  it('renders the design page with every status', async () => {
    render(<App history={createMemoryHistory({ initialEntries: ['/design'] })} />)
    expect(await screen.findByRole('heading', { level: 1, name: 'Design system' })).toBeInTheDocument()
    for (const l of ['Paid', 'Upcoming', 'Overdue', 'Deferred', 'Stale', 'Error']) expect(screen.getAllByText(l).length).toBeGreaterThan(0)
  })

  it('keeps the design page behind sign-in and out of the navigation', async () => {
    installApi({
      'GET /api/v1/auth/session': fail(401, 'unauthenticated', 'sign in required'),
      'GET /api/v1/auth/methods': ok({ password: true, oidc: [] }),
    })
    render(<App history={createMemoryHistory({ initialEntries: ['/design'] })} />)
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Design system' })).toBeNull()
    expect(screen.queryByRole('link', { name: /design/i })).toBeNull()
  })
})
