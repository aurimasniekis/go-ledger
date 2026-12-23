import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ActionsMenu } from '@/components/actions-menu'
import { AnnouncerProvider, useAnnounce } from '@/components/announcer'
import { PopoverRoot } from '@/components/menu-roots'
import { ToastProvider, useToast } from '@/components/toast'
import { apiFetch } from '@/lib/api'
import { markSessionOver, resetSessionEnd } from '@/lib/session-end'
import { Popover } from 'radix-ui'

afterEach(() => {
  act(() => resetSessionEnd())
  vi.unstubAllGlobals()
})

const end = () => act(() => markSessionOver())
const wait = () => act(() => new Promise<void>((r) => setTimeout(r, 120)))

describe('what a session that ends takes with it', () => {
  it('sends nothing', async () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    end()
    void apiFetch('/api/v1/auth/tokens')
    await wait()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('leaves no announcement, said or still waiting, in either live region', async () => {
    function Say() {
      const announce = useAnnounce()
      return (
        <button
          onClick={() => {
            announce('Rule AliceRule saved.')
            announce('Could not save AliceRule.', 'assertive')
          }}
        >
          say
        </button>
      )
    }
    const { container } = render(
      <AnnouncerProvider>
        <Say />
      </AnnouncerProvider>,
    )
    const user = userEvent.setup()
    const regions = () => [...container.querySelectorAll('[data-announcer]')].map((r) => r.textContent).join('')
    await user.click(screen.getByRole('button'))
    await wait()
    expect(regions()).toContain('AliceRule')
    end()
    act(() => resetSessionEnd())
    expect(regions()).toBe('')
    // One that had not been said yet.
    await user.click(screen.getByRole('button'))
    end()
    act(() => resetSessionEnd())
    await wait()
    expect(regions()).toBe('')
  })

  it('leaves no toast', async () => {
    function Say() {
      const toast = useToast()
      return <button onClick={() => toast({ title: 'Marked AliceRent as paid' })}>say</button>
    }
    render(
      <ToastProvider>
        <Say />
      </ToastProvider>,
    )
    await userEvent.setup().click(screen.getByRole('button', { name: 'say' }))
    expect(await screen.findAllByText('Marked AliceRent as paid')).not.toHaveLength(0)
    end()
    act(() => resetSessionEnd())
    expect(screen.queryByText('Marked AliceRent as paid')).not.toBeInTheDocument()
  })

  it('closes an open menu and an open popover', async () => {
    render(
      <>
        <ActionsMenu id="m" name="Rent" actions={[{ key: 'a', label: 'Rename' }]} />
        <PopoverRoot>
          <Popover.Trigger>dates</Popover.Trigger>
          <Popover.Content aria-label="Dates">from</Popover.Content>
        </PopoverRoot>
      </>,
    )
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Actions for Rent' }))
    expect(screen.getByRole('menu')).toBeInTheDocument()
    end()
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    act(() => resetSessionEnd())
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'dates' }))
    expect(screen.getByRole('dialog', { name: 'Dates' })).toBeInTheDocument()
    end()
    expect(screen.queryByRole('dialog', { name: 'Dates' })).not.toBeInTheDocument()
  })

  it('opens every menu and popover through the roots that close', () => {
    const sources = import.meta.glob<string>(['/src/**/*.tsx', '!/src/**/*.test.tsx', '!/src/components/menu-roots.tsx'], { query: '?raw', import: 'default', eager: true })
    expect(Object.keys(sources).length).toBeGreaterThan(50)
    expect(Object.entries(sources).filter(([, s]) => /<(DropdownMenu|Popover)\.Root\b/.test(s)).map(([f]) => f)).toEqual([])
  })
})
