import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { createMemoryHistory } from '@tanstack/react-router'
import { App } from '@/App'
import { setCsrfToken } from '@/lib/api'
import { commitment } from '@/features/commitments/fixtures'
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
      'Ledger, home', 'Home', 'Month', 'Outlook', 'Spending', 'Accounts', 'Transactions', 'Commitments', 'Review', 'Organise', 'Settings',
    ])
    expect(names(tabs())).toEqual(['Home', 'Spending', 'Transactions', 'Month'])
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
      'Outlook', 'Accounts', 'Commitments', 'Review', 'Settings',
      'Categories & labels', 'Merchants', 'Matching rules',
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
    // The match that needs review is one of the two suggested: to_review counts it once (C-UI-S6-1), so 2 + 1 + 1.
    await open(ADMIN, '/month?month=2026-11', {
      'GET /api/v1/attention': ok({ as_of: '2026-11-21', matches: { suggested: 2, needs_review: 1, to_review: 2 }, suggestions_pending: 1, alerts_open: [{ kind: 'category', count: 1 }], connections: null, unmatched_outgoing: null, overdue: null }),
    })
    const review = await within(rail()).findByRole('link', { name: 'Review, 4 waiting' })
    expect(review.parentElement!.querySelector('[data-tone]')).toHaveAttribute('data-tone', 'overdue')
    expect(within(tabs()).getByRole('button', { name: 'More, 4 waiting' })).toBeInTheDocument()
  })

  it('shows the pages of a multi-page area as a row of links with the current one marked', async () => {
    await open(ADMIN, '/settings/roles')
    const area = await screen.findByRole('navigation', { name: 'Settings pages' })
    expect(within(area).getByRole('link', { name: 'Roles' })).toHaveAttribute('aria-current', 'page')
    expect(within(rail()).getByRole('link', { name: 'Settings' })).toHaveAttribute('aria-current', 'page')
  })

  it('puts the area pages row and the phone pill under the h1, and the top bar beside it, never in a row of its own', async () => {
    await open(ADMIN, '/merchants', { 'GET /api/v1/bank-connections': ok({ items: [] }) })
    const h1 = await screen.findByRole('heading', { level: 1, name: 'Merchants' })
    const area = await screen.findByRole('navigation', { name: 'Organise pages' })
    const after = (a: Node, b: Node) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)
    expect(after(h1, area)).toBe(true)
    expect(area.closest('[data-shell-after-title]')).not.toBeNull()
    // The compact pill (phones) is in the same slot, after the h1 (C-UI-S2B-2).
    const compact = await waitFor(() => {
      const link = document.querySelector<HTMLElement>('[data-shell-after-title] [data-freshness]')
      expect(link).not.toBeNull()
      return link!
    })
    expect(after(h1, compact)).toBe(true)
    // The top bar is the shell's, the same on every page: no tools row, no tools inside the page.
    expect(document.querySelector('[data-shell-tools]')).toBeNull()
    const bar = document.querySelector<HTMLElement>('[data-shell-topbar]')!
    expect(within(bar).getByRole('button', { name: 'Account menu' })).toBeInTheDocument()
    expect(document.getElementById('main')!.contains(bar)).toBe(false)
  })

  it('shows each Review page\'s count on its segment, from the same members as the badge', async () => {
    await open(ADMIN, '/matches', {
      'GET /api/v1/attention': ok({ as_of: '2026-11-21', matches: { suggested: 2, needs_review: 1, to_review: 2 }, suggestions_pending: 1, alerts_open: [{ kind: 'category', count: 1 }], connections: null, unmatched_outgoing: null, overdue: null }),
    })
    const area = await screen.findByRole('navigation', { name: 'Review pages' })
    // Payment matches shows the server's to_review (each match once), not suggested + needs_review (#308).
    await waitFor(() => expect(within(area).getAllByRole('link').map((l) => l.textContent)).toContain('Payment matches 2 waiting'))
    expect(within(area).getByRole('link', { name: 'Payment matches 2 waiting' })).toHaveAttribute('aria-current', 'page')
    // Suggestions and Alerts are separate segments (spec v2 6.5), each with its own server count.
    expect(within(area).getByRole('link', { name: 'Suggestions 1 waiting' })).toBeInTheDocument()
    expect(within(area).getByRole('link', { name: 'Alerts 1 waiting' })).toHaveAttribute('href', '/alerts')
  })

  it('moves focus to the new page\'s h1 after navigating with the area pages row (S2b code review)', async () => {
    await open(ADMIN, '/merchants')
    await screen.findByRole('heading', { level: 1, name: 'Merchants' })
    const area = await screen.findByRole('navigation', { name: 'Organise pages' })
    await userEvent.click(within(area).getByRole('link', { name: 'Categories & labels' }))
    const h1 = await screen.findByRole('heading', { level: 1, name: 'Categories, labels and buckets' })
    await waitFor(() => expect(h1).toHaveFocus())
  })

  it('moves focus to the new settings page\'s h1 after choosing it in the list', async () => {
    await open(ADMIN, '/settings/users')
    await screen.findByRole('heading', { level: 1, name: 'Users' })
    const list = await screen.findByRole('navigation', { name: 'Settings pages' })
    await userEvent.click(within(list).getByRole('link', { name: 'Roles' }))
    const h1 = await screen.findByRole('heading', { level: 1, name: 'Roles' })
    await waitFor(() => expect(h1).toHaveFocus())
  })

  it('choosing the page already shown in the More sheet returns focus to More, not to the page body (S2b code review)', async () => {
    await open(ADMIN, '/account/sessions')
    await screen.findByRole('heading', { level: 1, name: 'Sessions' })
    const more = within(tabs()).getByRole('button', { name: /^More/ })
    await userEvent.click(more)
    await userEvent.click(within(await screen.findByRole('dialog', { name: 'More' })).getByRole('link', { name: 'Sessions' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'More' })).toBeNull())
    await waitFor(() => expect(more).toHaveFocus())
    expect(document.activeElement).not.toBe(document.body)
  })

  describe('focus after a navigation to a page that has to load', () => {
    /** Opens the month, then /merchants/m1 whose read answers when `release` is called. `focused` lists the headings that were given focus. */
    async function go(answer: 'held' | 'at once', result = () => fail(404, 'not_found', 'no such merchant')) {
      let release: () => void = () => {}
      const held = new Promise<void>((r) => (release = r))
      installApi({
        ...signedIn(),
        'GET /api/v1/occurrences/summary': summary,
        'GET /api/v1/merchants/m1': async () => {
          if (answer === 'held') await held
          return result()
        },
      })
      const history = createMemoryHistory({ initialEntries: ['/month'] })
      render(<App history={history} />)
      await screen.findByRole('heading', { level: 1 })
      const focused: (string | null)[] = []
      const note = (e: FocusEvent) => {
        const el = e.target as HTMLElement
        if (el.tagName === 'H1') focused.push(el.textContent)
      }
      document.addEventListener('focusin', note)
      onTestFinished(() => document.removeEventListener('focusin', note))
      act(() => history.push('/merchants/m1'))
      return { focused, release: () => act(async () => release()) }
    }

    it('gives focus to one heading, the settled one, after a fast load', async () => {
      const { focused } = await go('at once')
      const h1 = await screen.findByRole('heading', { level: 1, name: 'Merchant not found' })
      await waitFor(() => expect(h1).toHaveFocus())
      expect(focused).toEqual(['Merchant not found'])
    })

    it('waits for a slow load before it gives focus to the heading', async () => {
      const { focused, release } = await go('held')
      const loading = await screen.findByRole('heading', { level: 1, name: 'Merchant' })
      await act(() => new Promise((r) => setTimeout(r, 100)))
      expect(loading).not.toHaveFocus()
      await release()
      const h1 = await screen.findByRole('heading', { level: 1, name: 'Merchant not found' })
      await waitFor(() => expect(h1).toHaveFocus())
      expect(focused).toEqual(['Merchant not found'])
    })

    it('gives focus to the heading of a page that could not load', async () => {
      // 403 is not retried, so the failure is there at once.
      const { focused, release } = await go('held', () => fail(403, 'forbidden', 'not yours'))
      await screen.findByRole('heading', { level: 1, name: 'Merchant' })
      await release()
      await screen.findByRole('button', { name: 'Try again' })
      const h1 = screen.getByRole('heading', { level: 1, name: 'Merchant' })
      await waitFor(() => expect(h1).toHaveFocus())
      expect(focused).toEqual(['Merchant'])
    })

    it('keeps focus on a way back that was tabbed to while a commitment loaded', async () => {
      let release: () => void = () => {}
      const held = new Promise<void>((r) => (release = r))
      installApi({
        ...signedIn(),
        'GET /api/v1/commitments/c-rent': async () => {
          await held
          return ok(commitment())
        },
      })
      renderApp('/commitments/c-rent')
      await screen.findByRole('heading', { level: 1, name: 'Commitment' })
      const back = within(screen.getByRole('navigation', { name: 'Breadcrumb' })).getByRole('link', { name: 'Commitments' })
      act(() => back.focus())
      await act(async () => release())
      await screen.findByRole('heading', { level: 1, name: commitment().name })
      expect(back).toBeInTheDocument()
      expect(back).toHaveFocus()
    })

    it('leaves focus alone when the person has moved on during the load', async () => {
      const { focused, release } = await go('held')
      await screen.findByRole('heading', { level: 1, name: 'Merchant' })
      await act(() => new Promise((r) => setTimeout(r, 100)))
      const back = within(screen.getByRole('navigation', { name: 'Breadcrumb' })).getByRole('link', { name: 'Merchants' })
      await userEvent.tab()
      act(() => back.focus())
      await release()
      await screen.findByRole('heading', { level: 1, name: 'Merchant not found' })
      await act(() => new Promise((r) => setTimeout(r, 100)))
      expect(focused).toEqual([])
    })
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

  it('does not scroll back to a field after a Tab when the window lost and regained the focus', async () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q === '(width < 64rem)', media: q, addEventListener() {}, removeEventListener() {} }))
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => (cb(0), 0))
    const scroll = vi.fn()
    const had = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = scroll
    onTestFinished(() => {
      Element.prototype.scrollIntoView = had
    })
    await open()
    const field = document.createElement('input')
    document.body.append(field)
    onTestFinished(() => field.remove())
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }))
    field.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    expect(scroll).toHaveBeenCalledTimes(1)
    window.dispatchEvent(new Event('blur'))
    field.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    expect(scroll).toHaveBeenCalledTimes(1)
  })

  it('the search field opens the palette and names its key', async () => {
    await open()
    const search = screen.getByRole('button', { name: 'Find a page or action' })
    expect(search).toHaveAttribute('aria-haspopup', 'dialog')
    expect(search).toHaveAttribute('aria-keyshortcuts', 'Control+K')
    expect(search).toHaveTextContent('Ctrl K')
    await userEvent.click(search)
    expect(await screen.findByRole('dialog', { name: 'Find a page or action' })).toBeInTheDocument()
  })

  it('the theme toggle cycles light, dark, system and names the current state', async () => {
    await open()
    const toggle = screen.getByRole('button', { name: 'Theme: System' })
    // A bordered control with a visible focus ring, as the select it replaced had (S2b code review). The border is the
    // soft one of the pill and avatar beside it (spec v2 3.1); the icon identifies the control (WCAG 1.4.11).
    expect(toggle.className).toMatch(/(^|\s)border(\s|$)/)
    expect(toggle.className).toMatch(/(^|\s)border-border(\s|$)/)
    expect(toggle.className).toMatch(/(^|\s)focus-visible:outline-ring(\s|$)/)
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

  it('a page opened offline with nothing cached says "Not available offline" once its request has failed', async () => {
    let up = false
    await open(ADMIN, '/month?month=2026-11', {
      'GET /api/v1/outlook': () => {
        if (up) return ok({})
        throw new TypeError('no connection')
      },
    })
    await screen.findByRole('heading', { level: 1, name: 'November 2026' })
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false })
    act(() => {
      window.dispatchEvent(new Event('offline'))
    })
    await userEvent.click(within(rail()).getByRole('link', { name: 'Outlook' }))
    expect(await screen.findByRole('heading', { name: 'Not available offline' }, { timeout: 6000 })).toBeInTheDocument()
    up = true
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true })
    act(() => {
      window.dispatchEvent(new Event('online'))
    })
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Not available offline' })).toBeNull())
  }, 15_000)
})
