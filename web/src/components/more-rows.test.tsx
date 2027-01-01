import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AnnouncerProvider } from '@/components/announcer'
import { MoreRows } from '@/components/more-rows'
import { usePagedList } from '@/lib/paged'
import { fail, installApi, ok, type Handler, type Reply } from '@/test/fake-api'
import { scrollAway, scrollToEnd } from '@/test/scroll'

interface Row {
  id: string
}

function Things() {
  const list = usePagedList<Row>(['things'], '/api/v1/things')
  const rows = list.data ?? []
  return (
    <main>
      <ul>
        {rows.map((r) => (
          <li key={r.id}>
            {/* The router takes the press over; without this jsdom would move to a new history entry. */}
            <a href={'#' + r.id} onClick={(e) => e.preventDefault()}>
              {r.id}
            </a>
          </li>
        ))}
      </ul>
      {list.data && <MoreRows query={list} noun="things" loaded={rows.length} />}
      <button type="button">After the list</button>
    </main>
  )
}

/** Three pages: a, b, c. */
const page = (cursor: string | null): Reply => (cursor === null ? ok({ items: [{ id: 'a' }], next_cursor: '2' }) : cursor === '2' ? ok({ items: [{ id: 'b' }], next_cursor: '3' }) : ok({ items: [{ id: 'c' }], next_cursor: null }))

function start(handler: Handler = (r) => page(r.query.get('cursor'))) {
  const calls = installApi({ 'GET /api/v1/things': handler })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <AnnouncerProvider>
        <Things />
      </AnnouncerProvider>
    </QueryClientProvider>,
  )
  const cursors = () => calls.map((c) => c.query.get('cursor'))
  return { client, cursors }
}

const rows = () => screen.queryAllByRole('listitem').map((li) => li.textContent)
const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 30)))
const said = () => document.querySelector('[data-announcer="polite"]')!.textContent!.trim()

const hide = (state: 'hidden' | 'visible') => {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state)
  act(() => void document.dispatchEvent(new Event('visibilitychange')))
}
const online = (on: boolean) => {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(on)
  act(() => void window.dispatchEvent(new Event(on ? 'online' : 'offline')))
}

afterEach(() => vi.restoreAllMocks())

describe('MoreRows', () => {
  it('asks for nothing until the end is near, and has no button', async () => {
    const { cursors } = start()
    await screen.findByText('a')
    await settle()
    expect(cursors()).toEqual([null])
    expect(screen.queryByRole('button', { name: /more|again/i })).toBeNull()
  })

  it('loads page after page while the end stays near, one at a time, and says where the list ends', async () => {
    let release: ((r: Reply) => void) | undefined
    const { cursors } = start((r) => (r.query.get('cursor') === '2' ? new Promise((res) => (release = res)) : page(r.query.get('cursor'))))
    await screen.findByText('a')
    scrollToEnd()
    expect(await screen.findByText('Loading more things…', { selector: '[data-more-rows] span' })).toBeInTheDocument()
    await waitFor(() => expect(said()).toBe('Loading more things…'))
    // Still near, still loading: asked once.
    scrollToEnd()
    await settle()
    expect(cursors()).toEqual([null, '2'])
    release!(page('2'))
    expect(await screen.findByText('All things are shown.')).toBeInTheDocument()
    expect(rows()).toEqual(['a', 'b', 'c'])
    expect(cursors()).toEqual([null, '2', '3'])
    await waitFor(() => expect(said()).toBe('All things are loaded.'))
    expect(document.body).toHaveFocus()
  })

  it('stops when the end is no longer near', async () => {
    let release: ((r: Reply) => void) | undefined
    const { cursors } = start((r) => (r.query.get('cursor') === '2' ? new Promise((res) => (release = res)) : page(r.query.get('cursor'))))
    await screen.findByText('a')
    scrollToEnd()
    await waitFor(() => expect(cursors()).toEqual([null, '2']))
    scrollAway()
    release!(page('2'))
    await screen.findByText('b')
    await settle()
    expect(cursors()).toEqual([null, '2'])
  })

  it('after a failure says so and asks again only on Try again, also when the list was read again meanwhile', async () => {
    let down = true
    const { client, cursors } = start((r) => (r.query.get('cursor') === '2' && down ? fail(500, 'internal', 'Boom') : page(r.query.get('cursor'))))
    await screen.findByText('a')
    scrollToEnd()
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load more things. The ones above are unchanged.')
    await settle()
    expect(cursors()).toEqual([null, '2'])
    // The window comes back, or a poll: the list is read again and the query's error goes.
    await act(() => client.refetchQueries({ queryKey: ['things'] }))
    await settle()
    expect(cursors()).toEqual([null, '2', null])
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
    down = false
    scrollAway()
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await screen.findByText('b')
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull())
    // The button is gone: the focus stays at the end of the list, not at the start of the page.
    expect(document.activeElement).toBe(document.querySelector('[data-more-rows]'))
  })

  it('keeps Try again, with the focus on it, when it fails once more', async () => {
    const { cursors } = start((r) => (r.query.get('cursor') ? fail(500, 'internal', 'Boom') : page(null)))
    await screen.findByText('a')
    scrollToEnd()
    const button = await screen.findByRole('button', { name: 'Try again' })
    await userEvent.click(button)
    await waitFor(() => expect(cursors()).toHaveLength(3))
    await settle()
    expect(screen.getByRole('button', { name: 'Try again' })).toHaveFocus()
    expect(cursors()).toHaveLength(3)
  })

  it('waits while the page is hidden', async () => {
    const { cursors } = start()
    await screen.findByText('a')
    hide('hidden')
    scrollToEnd()
    await settle()
    expect(cursors()).toEqual([null])
    hide('visible')
    expect(await screen.findByText('All things are shown.')).toBeInTheDocument()
  })

  it('waits while the browser is offline, and says why', async () => {
    const { cursors } = start()
    await screen.findByText('a')
    online(false)
    scrollToEnd()
    expect(screen.getByText('You are offline. More things load when the connection is back.')).toBeInTheDocument()
    await settle()
    expect(cursors()).toEqual([null])
    online(true)
    expect(await screen.findByText('All things are shown.')).toBeInTheDocument()
  })

  it('does not push away what has the keyboard focus below the list', async () => {
    const { cursors } = start()
    await screen.findByText('a')
    // jsdom lays nothing out: put the button below the end of the list.
    const after = screen.getByRole('button', { name: 'After the list' })
    vi.spyOn(after, 'getBoundingClientRect').mockReturnValue({ top: 50, bottom: 90, height: 40 } as DOMRect)
    act(() => after.focus())
    scrollToEnd()
    await settle()
    expect(cursors()).toEqual([null])
    // Back into the list: it loads.
    act(() => screen.getByRole('link', { name: 'a' }).focus())
    expect(await screen.findByText('All things are shown.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'a' })).toHaveFocus()
  })

  it('offers a button where the browser cannot watch the end', async () => {
    vi.stubGlobal('IntersectionObserver', undefined)
    start()
    await userEvent.click(await screen.findByRole('button', { name: 'Load more' }))
    expect(await screen.findByText('b')).toBeInTheDocument()
    vi.unstubAllGlobals()
  })

  it('returns to the place in the list after a link was followed from it', async () => {
    const scroll = vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    vi.spyOn(window, 'scrollY', 'get').mockReturnValue(640)
    // The router gives every history entry a key.
    window.history.replaceState({ __TSR_key: 'entry-1' }, '')
    const writes = vi.spyOn(window.history, 'replaceState')
    start()
    await userEvent.click(await screen.findByRole('link', { name: 'a' }))
    // Writing to the history would be a navigation for the router.
    expect(writes).not.toHaveBeenCalled()
    expect(scroll).not.toHaveBeenCalled()
    // Back draws the list again, on the same history entry.
    cleanup()
    start()
    await screen.findByText('a')
    await waitFor(() => expect(scroll).toHaveBeenCalledWith(0, 640))
    // Applied once: a later visit of the entry starts where the browser puts it.
    cleanup()
    scroll.mockClear()
    start()
    await screen.findByText('a')
    await settle()
    expect(scroll).not.toHaveBeenCalled()
  })

  it('says nothing under a list that was only one page', async () => {
    start(() => ok({ items: [{ id: 'a' }], next_cursor: null }))
    await screen.findByText('a')
    expect(screen.queryByText(/are shown/)).toBeNull()
  })
})

describe('a cursor-paged list', () => {
  it('lists a row that moved to the next page once', async () => {
    const { cursors } = start((r) => (r.query.get('cursor') === null ? ok({ items: [{ id: 'a' }, { id: 'b' }], next_cursor: '2' }) : ok({ items: [{ id: 'b' }, { id: 'c' }], next_cursor: null })))
    await waitFor(() => expect(rows()).toEqual(['a', 'b']))
    act(() => scrollToEnd())
    await waitFor(() => expect(rows()).toEqual(['a', 'b', 'c']))
    expect(cursors()).toEqual([null, '2'])
  })

  it('ends at an empty page, whatever cursor it carries', async () => {
    const { cursors } = start((r) => (r.query.get('cursor') === null ? ok({ items: [{ id: 'a' }], next_cursor: '2' }) : ok({ items: [], next_cursor: '3' })))
    await waitFor(() => expect(rows()).toEqual(['a']))
    act(() => scrollToEnd())
    await waitFor(() => expect(cursors()).toEqual([null, '2']))
    await settle()
    expect(cursors()).toEqual([null, '2'])
  })
})
