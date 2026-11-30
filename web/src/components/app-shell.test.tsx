import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setCsrfToken } from '@/lib/api'
import { ALL_GRANTS, fail, installApi, ok, renderApp, sess, session, signedIn, type Handler } from '@/test/fake-api'

afterEach(() => {
  vi.unstubAllGlobals()
  setCsrfToken(null)
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: true })
  localStorage.clear()
  delete document.documentElement.dataset.theme
})

const ADMIN = [...ALL_GRANTS, 'decisions:read', 'decisions:write', 'rules:read', 'rules:write']
const READ_ONLY = ['commitments:read', 'organisation:read']
const summary: Handler = { json: { month: '2026-11', as_of: '2026-11-21', items: [], totals: [], freshness: { computed_at: '2026-11-21T12:00:00Z', occurrences_changed_at: null, bank: { available: false, note: '' } } } }

/** Heading levels in document order: the outline must start at 1 and never skip a level going down. */
function expectSoundOutline() {
  const levels = screen.getAllByRole('heading').map((h) => Number(h.tagName[1]))
  expect(levels.filter((l) => l === 1)).toHaveLength(1)
  expect(levels[0]).toBe(1)
  levels.slice(1).forEach((l, i) => expect(l - levels[i]!, `heading ${i + 1} follows level ${levels[i]}`).toBeLessThanOrEqual(1))
}

// jsdom applies no CSS, so the rail and the tab bar are both in the tree: each is found by its data-shell mark.
const rail = () => document.querySelector<HTMLElement>('[data-shell="rail"]')!
const tabs = () => document.querySelector<HTMLElement>('[data-shell="tabs"]')!
const names = (el: HTMLElement) => within(el).getAllByRole('link').map((l) => l.textContent)

describe('shell while signed out', () => {
  it('shows the brand and the theme toggle but no navigation or account menu', async () => {
    installApi({ 'GET /api/v1/auth/session': fail(401, 'unauthenticated', 'Sign in.') })
    renderApp('/sign-in')
    expect(await screen.findByRole('heading', { level: 1, name: 'Sign in' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Theme: System' })).toBeInTheDocument()
    expect(screen.queryByRole('navigation')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Account menu' })).toBeNull()
    expect(screen.getByRole('link', { name: 'Skip to content' })).toHaveAttribute('href', '#main')
    await waitFor(() => expect(document.title).toBe('Sign in - Ledger'))
  })
})

describe('shell while signed in', () => {
  const open = async (grants: string[] = ADMIN, path = '/month?month=2026-11', extra: Record<string, Handler> = {}) => {
    installApi({ ...signedIn(session(), grants), 'GET /api/v1/occurrences/summary': summary, 'GET /api/v1/auth/sessions': ok({ items: [sess({ current: true })] }), ...extra })
    renderApp(path)
    return screen.findByRole('button', { name: 'Account menu' })
  }

  it('administrator: the rail lists every area with Settings at its foot, the tab bar four tabs and More', async () => {
    await open()
    await waitFor(() => expect(names(rail())).toContain('Settings'))
    expect(within(rail()).getAllByRole('link').map((l) => l.getAttribute('aria-label') ?? l.textContent)).toEqual([
      'Ledger, home', 'Home', 'Month', 'Outlook', 'Accounts', 'Transactions', 'Commitments', 'Review', 'Organise', 'Settings',
    ])
    expect(names(tabs())).toEqual(['Home', 'Accounts', 'Transactions', 'Month'])
    expect(within(tabs()).getByRole('button', { name: 'More' })).toBeInTheDocument()
    // WCAG 2.5.3: the visible label is the accessible name.
    for (const l of within(rail()).getAllByRole('link').slice(1)) expect(l).not.toHaveAttribute('aria-label')
  })

  it('administrator: the More sheet lists the other areas, their pages and the account pages', async () => {
    await open()
    await waitFor(() => expect(names(rail())).toContain('Settings'))
    await userEvent.click(within(tabs()).getByRole('button', { name: 'More' }))
    const sheet = await screen.findByRole('dialog', { name: 'More' })
    expect(within(sheet).getAllByRole('link').map((l) => l.textContent)).toEqual([
      'Outlook', 'Commitments', 'Review',
      'Categories & labels', 'Merchants', 'Matching rules',
      'Runtime settings', 'Bank applications', 'Exchange rates', 'Users', 'Roles', 'All API tokens',
      'Security', 'Sessions', 'Your API tokens',
    ])
  })

  it('read-only: no Accounts, Transactions or Settings anywhere; More holds Review and Organise', async () => {
    await open(READ_ONLY)
    await waitFor(() => expect(names(rail())).toContain('Organise'))
    expect(names(rail()).slice(1)).toEqual(['Home', 'Month', 'Outlook', 'Commitments', 'Review', 'Organise'])
    expect(names(tabs())).toEqual(['Home', 'Month', 'Outlook', 'Commitments'])
    await userEvent.click(within(tabs()).getByRole('button', { name: 'More' }))
    const sheet = await screen.findByRole('dialog', { name: 'More' })
    expect(within(sheet).getAllByRole('link').map((l) => l.textContent)).toEqual(['Review', 'Organise', 'Security', 'Sessions', 'Your API tokens'])
    expect(screen.queryByRole('link', { name: /Settings|Accounts|Transactions/ })).toBeNull()
  })

  it('marks the current area with aria-current="page" in the rail and the tab bar', async () => {
    await open()
    await waitFor(() => expect(within(rail()).getByRole('link', { name: 'Month' })).toHaveAttribute('aria-current', 'page'))
    expect(within(tabs()).getByRole('link', { name: 'Month' })).toHaveAttribute('aria-current', 'page')
    expect(within(rail()).getAllByRole('link').filter((l) => l.getAttribute('aria-current') === 'page')).toHaveLength(1)
    expect(document.title).toBe('Month - Ledger')
  })

  it('shows the Review count from /attention in the name and a badge, in the overdue hue when a match needs review', async () => {
    await open(ADMIN, '/month?month=2026-11', {
      'GET /api/v1/attention': ok({ as_of: '2026-11-21', matches: { suggested: 2, needs_review: 1 }, suggestions_pending: 1, alerts_open: [{ kind: 'category', count: 1 }], connections: null, unmatched_outgoing: null, overdue: null }),
    })
    const review = await within(rail()).findByRole('link', { name: 'Review, 5 waiting' })
    expect(review.parentElement!.querySelector('[data-tone]')).toHaveAttribute('data-tone', 'overdue')
    expect(within(tabs()).getByRole('button', { name: 'More, 5 waiting' })).toBeInTheDocument()
  })

  it('shows the pages of a multi-page area as a row of links with the current one marked', async () => {
    await open(ADMIN, '/admin/roles')
    const area = await screen.findByRole('navigation', { name: 'Settings pages' })
    expect(within(area).getByRole('link', { name: 'Roles' })).toHaveAttribute('aria-current', 'page')
    expect(within(rail()).getByRole('link', { name: 'Settings' })).toHaveAttribute('aria-current', 'page')
  })

  it('moves focus to the new page\'s h1 after a navigation, and sets its title', async () => {
    const button = await open()
    await screen.findByRole('heading', { level: 1, name: 'November 2026' })
    await userEvent.click(button)
    await userEvent.click(within(screen.getByRole('navigation', { name: 'Account' })).getByRole('link', { name: 'Sessions' }))
    const h1 = await screen.findByRole('heading', { level: 1, name: 'Sessions' })
    await waitFor(() => expect(h1).toHaveFocus())
    expect(document.title).toBe('Sessions - Ledger')
  })

  it('the More sheet traps focus, closes on Escape with focus back on More, and closes on navigation', async () => {
    await open()
    await waitFor(() => expect(names(rail())).toContain('Settings'))
    const more = within(tabs()).getByRole('button', { name: 'More' })
    await userEvent.click(more)
    const sheet = await screen.findByRole('dialog', { name: 'More' })
    expect(sheet).toContainElement(document.activeElement as HTMLElement)
    // Tab past the last link wraps inside the sheet.
    for (let i = 0; i < 20; i++) {
      await userEvent.tab()
      expect(sheet).toContainElement(document.activeElement as HTMLElement)
    }
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'More' })).toBeNull())
    await waitFor(() => expect(more).toHaveFocus())
    await userEvent.click(more)
    await userEvent.click(within(await screen.findByRole('dialog', { name: 'More' })).getByRole('link', { name: 'Sessions' }))
    const h1 = await screen.findByRole('heading', { level: 1, name: 'Sessions' })
    expect(screen.queryByRole('dialog', { name: 'More' })).toBeNull()
    await waitFor(() => expect(h1).toHaveFocus())
  })

  it('the avatar menu holds the account pages, the theme and sign out; Escape returns focus', async () => {
    const button = await open()
    expect(button).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('link', { name: 'Security' })).toBeNull()
    await userEvent.click(button)
    expect(button).toHaveAttribute('aria-expanded', 'true')
    expect(within(screen.getByRole('navigation', { name: 'Account' })).getAllByRole('link').map((l) => l.textContent)).toEqual(['Security', 'Sessions', 'Your API tokens'])
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeInTheDocument()
    const theme = screen.getByRole('group', { name: 'Theme' })
    await userEvent.click(within(theme).getByRole('radio', { name: 'Dark' }))
    expect(document.documentElement.dataset.theme).toBe('dark')
    // The top-bar toggle follows the same preference.
    expect(screen.getByRole('button', { name: 'Theme: Dark' })).toBeInTheDocument()
    screen.getByRole('link', { name: 'Security' }).focus()
    await userEvent.keyboard('{Escape}')
    expect(button).toHaveAttribute('aria-expanded', 'false')
    expect(button).toHaveFocus()
  })

  it('the theme toggle cycles light, dark, system and names the current state', async () => {
    await open()
    const toggle = screen.getByRole('button', { name: 'Theme: System' })
    await userEvent.click(toggle)
    expect(document.documentElement.dataset.theme).toBe('light')
    await userEvent.click(screen.getByRole('button', { name: 'Theme: Light' }))
    expect(document.documentElement.dataset.theme).toBe('dark')
    await userEvent.click(screen.getByRole('button', { name: 'Theme: Dark' }))
    expect(document.documentElement.dataset.theme).toBeUndefined()
    expect(screen.getByRole('button', { name: 'Theme: System' })).toBeInTheDocument()
  })

  it('closes the avatar menu on a click elsewhere and after choosing a page', async () => {
    const button = await open()
    await userEvent.click(button)
    await userEvent.click(document.body)
    expect(button).toHaveAttribute('aria-expanded', 'false')
    await userEvent.click(button)
    await userEvent.click(screen.getByRole('link', { name: 'Sessions' }))
    await screen.findByRole('heading', { level: 1, name: 'Sessions' })
    expect(button).toHaveAttribute('aria-expanded', 'false')
  })

  it('has a sound heading outline on the month page', async () => {
    await open()
    await screen.findByRole('heading', { level: 1, name: 'November 2026' })
    await screen.findByRole('heading', { name: /No commitments fall due/ })
    expectSoundOutline()
  })

  it('shows an offline banner that keeps the page and announces the change', async () => {
    await open()
    await screen.findByRole('heading', { level: 1, name: 'November 2026' })
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false })
    act(() => {
      window.dispatchEvent(new Event('offline'))
    })
    const banner = await screen.findByText(/You are offline\. Pages keep the data/)
    expect(banner.closest('[role="alert"]')).toHaveTextContent('Disconnected')
    expect(screen.getByRole('heading', { level: 1, name: 'November 2026' })).toBeInTheDocument()
    expect(screen.queryByText('Not available offline')).toBeNull() // this page has its data
    await waitFor(() => expect(document.querySelector('[data-announcer="assertive"]')).toHaveTextContent('You are offline'))
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true })
    act(() => {
      window.dispatchEvent(new Event('online'))
    })
    await waitFor(() => expect(screen.queryByText(/You are offline\. Pages keep/)).toBeNull())
    await waitFor(() => expect(document.querySelector('[data-announcer="polite"]')).toHaveTextContent('Connection restored.'))
  })

  it('a page opened offline with nothing cached says "Not available offline" instead of loading forever', async () => {
    await open()
    await screen.findByRole('heading', { level: 1, name: 'November 2026' })
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false })
    act(() => {
      window.dispatchEvent(new Event('offline'))
    })
    await userEvent.click(within(rail()).getByRole('link', { name: 'Outlook' }))
    expect(await screen.findByRole('heading', { name: 'Not available offline' }, { timeout: 5000 })).toBeInTheDocument()
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true })
    act(() => {
      window.dispatchEvent(new Event('online'))
    })
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Not available offline' })).toBeNull())
  })
})
