import { useState } from 'react'
import { QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { setIconsOn } from '@/lib/icons'
import { makeQueryClient } from '@/lib/query'
import { LookPicker, surprise, type Look } from './icon-picker'

function Picker({ first }: { first: Look }) {
  const [look, setLook] = useState(first)
  return (
    <QueryClientProvider client={makeQueryClient()}>
      <LookPicker look={look} onChange={setLook} />
      <output>{look.color + ' ' + look.icon}</output>
    </QueryClientProvider>
  )
}
const icons = (on: boolean) => act(() => setIconsOn(on))
afterEach(() => {
  icons(false)
  vi.unstubAllGlobals()
})

it('offers the twelve colours without asking anybody when icons are off', async () => {
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  render(<Picker first={{ color: 'blue', icon: 'lucide:car' }} />)
  expect(screen.getAllByRole('radio')).toHaveLength(12)
  await userEvent.click(screen.getByRole('radio', { name: 'Teal' }))
  // The icon chosen before is kept for when icons are on again.
  expect(screen.getByRole('status')).toHaveTextContent('teal lucide:car')
  expect(screen.queryByRole('searchbox', { name: 'Find an icon' })).toBeNull()
  expect(fetch).not.toHaveBeenCalled()
})

it('searches Iconify for the words typed, sends nothing else, and takes the icon that is chosen', async () => {
  icons(true)
  const fetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(() => Promise.resolve(new Response(JSON.stringify({ icons: ['mdi:fuel-pump', 'tabler:gas-station', 7] }))))
  vi.stubGlobal('fetch', fetch)
  render(<Picker first={{ color: 'orange', icon: null }} />)
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Icon set' }), 'Material Design')
  await userEvent.type(screen.getByRole('searchbox', { name: 'Find an icon' }), 'fuel')
  await userEvent.click(await screen.findByRole('radio', { name: 'fuel pump' }))
  expect(screen.getByText('orange mdi:fuel-pump')).toBeInTheDocument()
  const search = fetch.mock.calls.filter(([u]) => String(u).includes('/search'))
  expect(search).toHaveLength(1)
  expect(search[0]![0]).toBe('https://api.iconify.design/search?query=fuel&limit=48&prefixes=mdi')
  expect(search[0]![1]).toMatchObject({ credentials: 'omit', referrerPolicy: 'no-referrer' })
  await userEvent.click(screen.getByRole('button', { name: 'Use no icon' }))
  expect(screen.getByText('orange null')).toBeInTheDocument()
})

it('says that the icons cannot be searched without a network, and the colours still work', async () => {
  icons(true)
  vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')))
  render(<Picker first={{ color: 'orange', icon: null }} />)
  await userEvent.type(screen.getByRole('searchbox', { name: 'Find an icon' }), 'fuel')
  await waitFor(() => expect(screen.getByText(/could not be searched: there is no connection/)).toBeInTheDocument())
  await userEvent.click(screen.getByRole('radio', { name: 'Red' }))
  expect(screen.getByText('red null')).toBeInTheDocument()
})

it('surprises with another colour and another icon, and leaves the icon alone when icons are off', () => {
  for (let i = 0; i < 50; i++) {
    const now = { color: 'red', icon: 'lucide:car' }
    const next = surprise(now, true)
    expect(next.color).not.toBe('red')
    expect(next.icon).toMatch(/^lucide:/)
    expect(next.icon).not.toBe('lucide:car')
    expect(surprise(now, false).icon).toBe('lucide:car')
  }
})
