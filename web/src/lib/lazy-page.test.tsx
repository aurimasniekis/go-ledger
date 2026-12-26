import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { lazyPage } from './lazy-page'

const Page = () => <h1>The page</h1>

describe('lazyPage', () => {
  it('renders at once when the router preloaded it, and fetches the chunk once', async () => {
    const load = vi.fn(async () => Page)
    const Lazy = lazyPage(load)
    await Lazy.preload()
    render(<Lazy />)
    expect(screen.getByRole('heading', { name: 'The page' })).toBeInTheDocument()
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('shows a loading state and then the page when nothing preloaded it', async () => {
    let release: (c: typeof Page) => void = () => {}
    const Lazy = lazyPage(() => new Promise((r) => (release = r)))
    render(<Lazy />)
    expect(screen.getByRole('status')).toHaveTextContent('Loading the page')
    await act(async () => release(Page))
    expect(await screen.findByRole('heading', { name: 'The page' })).toBeInTheDocument()
  })

  it('tries again by itself after a failed preload', async () => {
    const load = vi.fn(async () => Page).mockRejectedValueOnce(new TypeError('Failed to fetch dynamically imported module'))
    const Lazy = lazyPage(load)
    await Lazy.preload()
    render(<Lazy />)
    expect(await screen.findByRole('heading', { name: 'The page' })).toBeInTheDocument()
  })

  it('says so when the chunk cannot be fetched, without reloading the document, and Try again loads it', async () => {
    const user = userEvent.setup()
    const load = vi.fn(async () => Page).mockRejectedValueOnce(new TypeError('offline')).mockRejectedValueOnce(new TypeError('offline'))
    const Lazy = lazyPage(load)
    await expect(Lazy.preload()).resolves.toBeUndefined()
    render(<Lazy />)
    expect(await screen.findByRole('heading', { level: 1, name: 'Page not loaded' })).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('Check the connection.')
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'The page' })).toBeInTheDocument())
  })
})
