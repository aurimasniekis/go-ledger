import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { onlineManager } from '@tanstack/react-query'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { setCsrfToken } from '@/lib/api'
import { makeQueryClient } from '@/lib/query'
import { reconnectRequired } from '@/features/banking/fixtures'
import { ALL_GRANTS, installApi, none, ok, renderApp, signedIn, type Handler } from '@/test/fake-api'

// The palette, the list of shortcuts and the letters, in the whole app (ADR-0091, point 11).

beforeAll(() => {
  const p = Element.prototype as unknown as Record<string, unknown>
  p.hasPointerCapture ??= () => false
  p.setPointerCapture ??= () => {}
  p.releasePointerCapture ??= () => {}
  p.scrollIntoView ??= () => {}
  p.scrollTo ??= () => {}
})
const network = (on: boolean) => {
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: on })
  onlineManager.setOnline(on)
}
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  setCsrfToken(null)
  network(true)
  localStorage.clear()
  delete document.documentElement.dataset.theme
})

const empty = ok({ items: [], next_cursor: null })
const READ_ONLY = ['commitments:read', 'organisation:read']
async function open(path = '/commitments', grants = ALL_GRANTS, extra: Record<string, Handler> = {}) {
  const calls = installApi({
    ...signedIn(undefined, grants),
    'GET /api/v1/commitments': empty,
    'GET /api/v1/merchants': empty,
    'GET /api/v1/categories': empty,
    'GET /api/v1/labels': empty,
    'GET /api/v1/buckets': empty,
    'GET /api/v1/bank-connections': empty,
    ...extra,
  })
  const view = renderApp(path, makeQueryClient())
  await screen.findByRole('heading', { level: 1 })
  await screen.findByRole('button', { name: 'Account menu' })
  // The grants are read: the first link that needs one is there.
  await waitFor(() => expect(document.querySelector('[data-shell="rail"] a[href="/commitments"]')).not.toBeNull())
  return { calls, user: userEvent.setup(), ...view }
}
type User = ReturnType<typeof userEvent.setup>
const palette = () => screen.queryByRole('dialog', { name: 'Find a page or action' })
const opened = () => screen.findByRole('dialog', { name: 'Find a page or action' })
const input = () => screen.getByRole('combobox', { name: 'Find a page or action' })
const chosen = () => screen.getByRole('option', { selected: true })
const title = (name: string) => screen.findByRole('heading', { level: 1, name })
const ctrlK = (user: User) => user.keyboard('{Control>}k{/Control}')
const field = () => {
  const el = document.createElement('input')
  document.getElementById('main')!.append(el)
  el.focus()
  return el
}

describe('the palette', () => {
  it('opens with Ctrl K, keeps the focus in its field, wraps round, and gives the focus back on Escape and on Ctrl K', async () => {
    const { user } = await open()
    const el = field()
    await ctrlK(user)
    await opened()
    expect(input()).toHaveFocus()
    expect(chosen()).toHaveTextContent('Home')
    await user.keyboard('{ArrowUp}')
    expect(chosen()).toHaveTextContent('Sign out')
    expect(input()).toHaveAttribute('aria-activedescendant', chosen().id)
    await user.keyboard('{ArrowDown}')
    expect(chosen()).toHaveTextContent('Home')
    expect(input()).toHaveFocus()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(palette()).toBeNull())
    await waitFor(() => expect(el).toHaveFocus())
    await ctrlK(user)
    await opened()
    await ctrlK(user)
    await waitFor(() => expect(palette()).toBeNull())
    await waitFor(() => expect(el).toHaveFocus())
    expect(el).toHaveValue('')
  })

  it('opens the best match with Enter and puts the focus on the title of the page', async () => {
    const { user } = await open()
    await user.click(screen.getByRole('button', { name: 'Find a page or action' }))
    await opened()
    await user.keyboard('merch{Enter}')
    const h1 = await title('Merchants')
    await waitFor(() => expect(h1).toHaveFocus())
    expect(palette()).toBeNull()
  })

  it('runs an action as the button of its page: Add label opens the form of that kind, and closing it leads back to the button', async () => {
    const { user, calls } = await open()
    await ctrlK(user)
    await opened()
    await user.keyboard('add label{Enter}')
    const form = await screen.findByRole('dialog', { name: /label/i })
    expect(form).toBeInTheDocument()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(document.querySelector('[data-command="label"]')).toHaveFocus()
    expect(calls.filter((c) => c.method !== 'GET')).toEqual([])
  })

  it('gives up on an action when the person does something else before its page is there', async () => {
    let answer!: () => void
    const gate = new Promise<void>((r) => (answer = r))
    const { user } = await open('/commitments', ALL_GRANTS, { 'GET /api/v1/bank-connections': async () => (await gate, empty) })
    await ctrlK(user)
    await opened()
    await user.keyboard('connect a{Enter}')
    await title('Bank connections')
    expect(screen.queryByRole('dialog')).toBeNull()
    // The page may already offer the button; only a page still without it is waited for.
    if (!screen.queryByRole('button', { name: 'Connect a bank' })) {
      await user.keyboard('{Tab}')
      await act(async () => answer())
      await screen.findByRole('button', { name: 'Connect a bank' })
      expect(screen.queryByRole('dialog')).toBeNull()
    }
  })

  it('says when nothing is found, and names the Transactions search only where the session has it', async () => {
    const first = await open()
    await ctrlK(first.user)
    await opened()
    await first.user.keyboard('netflix')
    expect(palette()).toHaveTextContent('No page or action for “netflix”')
    expect(palette()).toHaveTextContent('This finds pages and actions, not your records. To find a transaction, use the search field on Transactions.')
    first.unmount()
    const second = await open('/commitments', READ_ONLY)
    await ctrlK(second.user)
    await opened()
    await second.user.keyboard('netflix')
    expect(palette()).toHaveTextContent('This finds pages and actions, not your records.')
    expect(palette()).not.toHaveTextContent('Transactions')
  })

  it('offline: says so, and an entry whose button is off offline can be reached and does nothing', async () => {
    const { user } = await open()
    act(() => network(false))
    act(() => void window.dispatchEvent(new Event('offline')))
    await ctrlK(user)
    await opened()
    expect(palette()).toHaveTextContent('You are offline. Pages keep the data they last loaded.')
    await user.keyboard('record')
    expect(chosen()).toHaveTextContent('Not available offline')
    expect(chosen()).toHaveAttribute('aria-disabled', 'true')
    await user.keyboard('{Enter}')
    expect(palette()).not.toBeNull()
    expect(screen.getByRole('option', { name: /Record a payment/ })).toBeInTheDocument()
  })

  it('marks the page that is shown', async () => {
    const { user } = await open()
    await ctrlK(user)
    await opened()
    expect(screen.getAllByText('You are here')).toHaveLength(1)
    expect(screen.getByRole('option', { name: /Commitments.*You are here/ })).toBeInTheDocument()
  })

  it('from the More sheet: closing it leads back to More', async () => {
    const { user } = await open()
    const more = within(document.querySelector<HTMLElement>('[data-shell="tabs"]')!).getByRole('button', { name: /^More/ })
    await user.click(more)
    const sheet = await screen.findByRole('dialog', { name: 'More' })
    await user.click(within(sheet).getByRole('button', { name: 'Find a page or action' }))
    await opened()
    expect(screen.queryByRole('dialog', { name: 'More' })).toBeNull()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(more).toHaveFocus())
  })

  it('asks about unsaved changes before it leaves a form, for a page, an action and Sign out; staying gives the focus back', async () => {
    const { user, calls } = await open('/commitments/new', ALL_GRANTS, { 'POST /api/v1/auth/sign-out': none() })
    const name = await screen.findByLabelText('Name')
    await user.type(name, 'Rent')
    for (const typed of ['outlook', 'connect a', 'sign out']) {
      name.focus()
      await ctrlK(user)
      await opened()
      await user.keyboard(typed + '{Enter}')
      const ask = await screen.findByRole('alertdialog', { name: 'Leave without saving?' })
      await user.click(within(ask).getByRole('button', { name: 'Stay' }))
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
      expect(screen.getByLabelText('Name')).toHaveValue('Rent')
      if (typed !== 'sign out') await waitFor(() => expect(name).toHaveFocus())
    }
    expect(calls.some((c) => c.path === '/api/v1/auth/sign-out')).toBe(false)
    // An action given up this way does not come back when the person goes to its page later.
    await user.click(document.querySelector<HTMLElement>('[data-shell="rail"] a[href="/accounts"]')!)
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Leave without saving' }))
    await title('Accounts')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('goes on with the action after "Leave without saving"', async () => {
    const { user } = await open('/commitments/new')
    await user.type(await screen.findByLabelText('Name'), 'Rent')
    await ctrlK(user)
    await opened()
    await user.keyboard('connect a{Enter}')
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Leave without saving' }))
    expect(await screen.findByRole('dialog', { name: 'Connect a bank' })).toBeInTheDocument()
  })
})

describe('the letters', () => {
  it('G then a letter opens a page, N the form, within two seconds and only with the grant', async () => {
    const { user } = await open()
    await user.keyboard('gt')
    await title('Transactions')
    await user.keyboard('n')
    await title('New commitment')
    vi.useFakeTimers({ toFake: ['Date'] })
    fireEvent.keyDown(document.body, { key: 'g' })
    vi.setSystemTime(Date.now() + 2001)
    fireEvent.keyDown(document.body, { key: 't' })
    expect(screen.getByRole('heading', { level: 1, name: 'New commitment' })).toBeInTheDocument()
  })

  it('a read-only session: N, P and G then A do nothing', async () => {
    const { user } = await open('/commitments', READ_ONLY)
    await user.keyboard('npga')
    expect(screen.getByRole('heading', { level: 1, name: 'Commitments' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('does nothing in a text field, a select or editable text, with a modifier, held down, or under an open dialog or menu', async () => {
    const { user } = await open()
    const stays = () => {
      expect(screen.getByRole('heading', { level: 1, name: 'Commitments' })).toBeInTheDocument()
      expect(screen.queryByRole('dialog', { name: 'Keyboard shortcuts' })).toBeNull()
    }
    const el = field()
    await user.keyboard('gtn?')
    expect(el).toHaveValue('gtn?')
    stays()
    for (const make of [() => document.createElement('select'), () => Object.assign(document.createElement('div'), { tabIndex: 0 })]) {
      const other = make()
      if (other instanceof HTMLDivElement) other.setAttribute('contenteditable', '')
      document.getElementById('main')!.append(other)
      fireEvent.keyDown(other, { key: 'n' })
      stays()
      other.remove()
    }
    el.remove()
    for (const init of [{ ctrlKey: true }, { altKey: true }, { metaKey: true }, { repeat: true }]) fireEvent.keyDown(document.body, { key: 'n', ...init })
    stays()
    await user.click(screen.getByRole('button', { name: 'Account menu' }))
    await user.keyboard('n')
    await ctrlK(user)
    expect(palette()).toBeNull()
    stays()
    await user.keyboard('{Escape}?')
    const list = await screen.findByRole('dialog', { name: 'Keyboard shortcuts' })
    await user.keyboard('n')
    await ctrlK(user)
    expect(palette()).toBeNull()
    expect(list).toBeInTheDocument()
  })

  it('the letter after G never reaches the page, also after a G held down or pressed twice', async () => {
    await open('/commitments', READ_ONLY)
    const seen: string[] = []
    const see = (e: KeyboardEvent) => seen.push(e.key)
    document.addEventListener('keydown', see)
    const press = (key: string, repeat = false) => fireEvent.keyDown(document.body, { key, repeat })
    press('g')
    press('a')
    press('g')
    press('g', true)
    press('g', true)
    press('x')
    press('g')
    press('g')
    press('x')
    expect(seen).toEqual([])
    // Other keys stay the page's own.
    press('g')
    press('Tab')
    press('x')
    document.removeEventListener('keydown', see)
    expect(seen).toEqual(['Tab', 'x'])
  })

  it('a key held down does not act on what it opened', async () => {
    const { user } = await open()
    await ctrlK(user)
    await opened()
    await user.keyboard('add merch')
    fireEvent.keyDown(input(), { key: 'Enter' })
    await screen.findByRole('dialog', { name: 'Add a merchant' })
    expect(fireEvent.keyDown(document.activeElement!, { key: 'Enter', repeat: true })).toBe(false)
    fireEvent.keyUp(document.activeElement!, { key: 'Enter' })
    expect(fireEvent.keyDown(document.activeElement!, { key: 'Enter' })).toBe(true)
  })

  it('switched off: letters and ? do nothing and no hint is shown; Ctrl K still works, and the switch is kept', async () => {
    const { user } = await open()
    await user.keyboard('?')
    const list = await screen.findByRole('dialog', { name: 'Keyboard shortcuts' })
    expect(list).toHaveFocus()
    expect(list).toHaveTextContent('When off, letters and ? do nothing. Ctrl K, Esc and the arrow keys still work. Saved in this browser.')
    await user.click(within(list).getByRole('switch', { name: 'Letter shortcuts' }))
    expect(within(list).queryByText('This list')).toBeNull()
    expect(within(list).queryByText('Go to a page')).toBeNull()
    expect(within(list).queryByText('Next or previous card')).toBeNull()
    expect(within(list).getByText('Choose a transaction')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await user.keyboard('?n')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByRole('heading', { level: 1, name: 'Commitments' })).toBeInTheDocument()
    await ctrlK(user)
    expect(within(await opened()).queryByText('then')).toBeNull()
    expect(localStorage.getItem('ledger.letter-keys')).toBe('off')
    // The entry stays, as the way to switch them on again.
    await user.keyboard('keyb{Enter}')
    expect(await screen.findByRole('switch', { name: 'Letter shortcuts' })).toHaveAttribute('aria-checked', 'false')
  })
})

describe('Refresh all banks where Accounts has no Refresh all', () => {
  it.each([
    ['every bank needs reconnecting', [reconnectRequired({ id: 'conn-1', accounts: [] })], 'No bank can be refreshed now.'],
    ['no bank is connected', [], 'No bank is connected.'],
  ])('says that nothing was refreshed when %s', async (_, items, why) => {
    const { user, calls } = await open('/commitments', ALL_GRANTS, {
      'GET /api/v1/bank-connections': ok({ items, next_cursor: null }),
      'GET /api/v1/bank-accounts': empty,
      'GET /api/v1/bank-account-purposes': ok({ items: [] }),
    })
    await ctrlK(user)
    await opened()
    await user.type(input(), 'refresh all{Enter}')
    await title('Accounts')
    const toast = (await screen.findByText('Nothing was refreshed')).closest<HTMLElement>('[data-toast]')!
    expect(toast).toHaveTextContent(why)
    expect(screen.queryByRole('button', { name: 'Refresh all' })).toBeNull()
    expect(calls.filter((c) => c.method === 'POST')).toEqual([])
  })
})
