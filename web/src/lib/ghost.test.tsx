import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { act } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AmountInput } from '@/components/amount-input'
import { AnnouncerProvider, useAnnounce } from '@/components/announcer'
import { AccountHint, Amount, TextWithAmounts } from '@/components/formatted'
import { Money } from '@/components/money'
import { payee } from '@/features/bank-data/transactions-model'
import { formatAmount, formatCount, hideAmounts, hintText, namedAmount, spokenAmount } from '@/lib/format'
import { ghostOn, setGhost, useGhost } from '@/lib/ghost'
import { hasUnsaved } from '@/lib/session-end'

const KEY = 'ledger.ghost'
afterEach(() => {
  vi.restoreAllMocks()
  setGhost(false)
  localStorage.clear()
})
const blocked = () => {
  const refuse = () => {
    throw new DOMException('blocked', 'SecurityError')
  }
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(refuse)
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(refuse)
  vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(refuse)
}
const State = () => <p>{useGhost() ? 'hidden' : 'shown'}</p>

describe('the setting', () => {
  it('is off by default, and kept in this browser over a reload', async () => {
    expect(ghostOn()).toBe(false)
    setGhost(true)
    expect(localStorage.getItem(KEY)).toBe('on')
    // A reload: the module starts again and has only the storage.
    vi.resetModules()
    const again = await import('@/lib/ghost')
    expect(again.ghostOn()).toBe(true)
    again.setGhost(false)
    expect(localStorage.getItem(KEY)).toBeNull()
  })

  it('follows another tab, both ways and when its storage is cleared', () => {
    render(<State />)
    const otherTab = (value: string | null, key: string | null = KEY) =>
      act(() => {
        if (value === null) localStorage.removeItem(KEY)
        else localStorage.setItem(KEY, value)
        window.dispatchEvent(new StorageEvent('storage', { key, newValue: value }))
      })
    otherTab('on')
    expect(screen.getByText('hidden')).toBeInTheDocument()
    otherTab(null)
    expect(screen.getByText('shown')).toBeInTheDocument()
    otherTab('on')
    otherTab(null, null)
    expect(screen.getByText('shown')).toBeInTheDocument()
  })

  it('works for this page load when storage is blocked', () => {
    blocked()
    render(<State />)
    expect(screen.getByText('shown')).toBeInTheDocument()
    act(() => setGhost(true))
    expect(screen.getByText('hidden')).toBeInTheDocument()
    expect(formatAmount('12.50')).toBe('••••')
    act(() => setGhost(false))
    expect(screen.getByText('shown')).toBeInTheDocument()
  })
})

const AMOUNTS = ['12.50', '-12.50', '0.00', '0', '-1234567890.123456', '99999999999999999999.99']
describe('the mask', () => {
  it('is the same for every amount, without a sign or a digit count', () => {
    setGhost(true)
    for (const a of AMOUNTS) {
      expect(formatAmount(a)).toBe('••••')
      expect(namedAmount(a)).toBe('amount hidden')
      expect(spokenAmount(a, 'EUR')).toBe('amount hidden, Euro')
    }
    expect(formatAmount('')).toBe('')
    expect(formatCount(1287)).toBe('1\u{202f}287')
    expect(hintText('4821', ' ending ')).toBe('')
  })

  it('draws every amount alike, and as it was once it is off', () => {
    const all = (a: string) => (
      <>
        <Money amount={a} currency="EUR" size="tile" signed direction />
        <Amount amount={a} currency="EUR" />
      </>
    )
    for (const a of AMOUNTS) {
      const { container, unmount } = render(all(a))
      const before = container.innerHTML
      act(() => setGhost(true))
      const hidden = container.innerHTML
      expect(container.textContent!.replace(/\s/g, ' ')).toBe('•••• EURamount hidden, Euro•••• EURamount hidden, Euro')
      expect(hidden).not.toMatch(/text-status-paid|[+\u{2212}]/u)
      act(() => setGhost(false))
      expect(container.innerHTML).toBe(before)
      unmount()
      act(() => setGhost(true))
      const zero = render(all('0.00'))
      expect(hidden).toBe(zero.container.innerHTML)
      zero.unmount()
      act(() => setGhost(false))
    }
  })

  it('hides the account number', () => {
    const { container } = render(<AccountHint hint="4821" />)
    expect(container).toHaveTextContent('••ending 4821')
    act(() => setGhost(true))
    expect(container).toHaveTextContent('••••account number hidden')
  })
})

describe('a sentence with amounts', () => {
  it('loses the amounts and keeps the dates, counts and names', () => {
    const text = 'From 2 EUR accounts, 2 payments: 1\u{202f}015.00 EUR and \u{2212}3.5 GBP on 2026-11-02, by Studio 54'
    expect(hideAmounts(text)).toBe(text)
    setGhost(true)
    expect(hideAmounts(text)).toBe('From 2 EUR accounts, 2 payments: •••• EUR and •••• GBP on 2026-11-02, by Studio 54')
    expect(hideAmounts('from 12.50 to 15 since 2026-11', true)).toBe('from •••• to •••• since 2026-11')
  })

  it('loses every amount of a payee made from the bank text, with or without a currency', () => {
    const fallback = (value: string) => payee({ counterparty: '', description: '', bank_text_redacted: false, date: '2026-12-29', presentation: { title: { origin: 'fallback', source: '', inherited: false, value } } })
    const text = '86.45 EUR, EUR 86.45, 86,45EUR, €86.45, AMOUNT 86,45, 1 234.56 at Studio 54 on 29.12.2026'
    expect(fallback(text)).toBe(text)
    setGhost(true)
    expect(fallback(text)).toBe('•••• EUR, EUR ••••, ••••EUR, €••••, AMOUNT ••••, •••• at Studio 54 on 29.12.2026')
    expect(payee({ counterparty: '', description: 'AMOUNT 86,45', bank_text_redacted: false, date: '2026-12-29' })).toBe('AMOUNT ••••')
  })

  it('is read out with words for the dots, also when it was announced before', async () => {
    const { container } = render(<TextWithAmounts text="Short by 1.00 EUR." />)
    expect(container).toHaveTextContent('Short by 1.00 EUR.')
    act(() => setGhost(true))
    expect(container.querySelector('[aria-hidden]')).toHaveTextContent('••••')
    expect(container.querySelector('.sr-only')).toHaveTextContent('amount hidden')
    expect(container).not.toHaveTextContent('1.00')
  })

  it('does not stay in the live region', async () => {
    const Say = () => {
      const announce = useAnnounce()
      return <button onClick={() => announce('Payment recorded: 25.00 EUR.')}>say</button>
    }
    render(<AnnouncerProvider><Say /></AnnouncerProvider>)
    fireEvent.click(screen.getByRole('button'))
    expect(await screen.findByText(/25\.00 EUR/)).toBeInTheDocument()
    act(() => setGhost(true))
    expect(screen.getByText(/Payment recorded: amount hidden EUR/)).toBeInTheDocument()
  })
})

function Form({ start = '64.30', ...props }: { start?: string; readOnly?: boolean; disabled?: boolean }) {
  const [v, set] = useState(start)
  return (
    <form>
      <label>
        Amount <AmountInput value={v} onChange={(e) => set(e.target.value)} {...props} />
      </label>
      <button type="button">Next</button>
      <output>{'kept ' + v}</output>
    </form>
  )
}
describe('an amount field', () => {
  const field = () => screen.getByRole<HTMLInputElement>('textbox', { name: 'Amount' })

  it('shows its amount only while it has the focus, and never changes it', async () => {
    const user = userEvent.setup()
    setGhost(true)
    const { container } = render(<Form />)
    expect(field().value).toBe('••••')
    expect(container.querySelector('input')!.outerHTML).not.toContain('64.30')
    await user.tab()
    expect(field()).toHaveFocus()
    expect(field().value).toBe('64.30')
    // Tab selects the whole of a field: typing replaces it.
    expect([field().selectionStart, field().selectionEnd]).toEqual([0, 5])
    await user.tab()
    expect(field().value).toBe('••••')
    expect(screen.getByText('kept 64.30')).toBeInTheDocument()
    await user.click(field())
    await user.clear(field())
    await user.type(field(), '7.25')
    expect(field().value).toBe('7.25')
    await user.tab()
    expect(field().value).toBe('••••')
    expect(screen.getByText('kept 7.25')).toBeInTheDocument()
    act(() => setGhost(false))
    expect(field().value).toBe('7.25')
  })

  it('stays empty when it is empty, and hides what a disabled field holds', () => {
    setGhost(true)
    const { rerender } = render(<Form start="" />)
    expect(field().value).toBe('')
    rerender(<Form key="b" />)
    act(() => field().focus())
    rerender(<Form key="b" disabled />)
    expect(field().value).toBe('••••')
  })

  it('drops text that lands among the dots', () => {
    setGhost(true)
    render(<Form />)
    fireEvent.change(field(), { target: { value: '••9••' } })
    expect(screen.getByText('kept 64.30')).toBeInTheDocument()
  })

  it('does not count as typed in when only the dots came or went', async () => {
    const user = userEvent.setup()
    setGhost(true)
    render(<Form />)
    await user.click(field())
    await user.tab()
    expect(hasUnsaved()).toBe(false)
    act(() => setGhost(false))
    expect(hasUnsaved()).toBe(false)
    act(() => setGhost(true))
    await user.type(field(), '1')
    await user.tab()
    expect(hasUnsaved()).toBe(true)
  })
})
