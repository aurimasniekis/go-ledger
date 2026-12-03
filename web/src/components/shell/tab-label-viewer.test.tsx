import { act, fireEvent, render, screen } from '@testing-library/react'
import { House, Landmark, Menu } from 'lucide-react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FOCUS_MS, HOLD_MS, TabLabelViewer, textEnlarged, useTabLabelViewer } from './tab-label-viewer'

// The hook on a bare bar: three tabs side by side, 100 px each, at y 0-56; anything above y 0 is the page.
const TABS = [
  { key: 'home', label: 'Home', icon: House },
  { key: 'accounts', label: 'Accounts', icon: Landmark },
  { key: 'more', label: 'More', icon: Menu },
]

function Bar({ onActivate, enabled = () => true }: { onActivate: (key: string) => void; enabled?: () => boolean }) {
  const v = useTabLabelViewer(enabled)
  return (
    <>
      <nav aria-label="Main" data-testid="bar" data-label-viewer={v.enabled ? 'on' : undefined} {...v.navProps}>
        <TabLabelViewer shown={v.shown} tabs={TABS} current="home" review={{ count: 2, urgent: false }} />
        {TABS.map((t) => (
          <button key={t.key} type="button" data-tab={t.key} data-held={v.shown?.via === 'touch' && v.shown.key === t.key ? '' : undefined} onClick={() => onActivate(t.key)}>
            {t.label}
          </button>
        ))}
      </nav>
      <button type="button">Outside</button>
    </>
  )
}

const tab = (key: string) => document.querySelector<HTMLElement>('[data-tab="' + key + '"]')!
const at = (key: string) => ({ clientX: TABS.findIndex((t) => t.key === key) * 100 + 50, clientY: 28 })
const viewer = () => document.querySelector<HTMLElement>('[data-shell="tab-label"]')
const open = () => viewer()?.dataset.state === 'open'
const touch = (type: 'pointerDown' | 'pointerMove' | 'pointerUp' | 'pointerCancel', target: Element, pos: { clientX: number; clientY: number }, pointerType = 'touch') =>
  act(() => {
    fireEvent[type](target, { pointerId: 7, pointerType, isPrimary: true, ...pos })
  })

beforeEach(() => {
  vi.useFakeTimers()
  // jsdom does no layout: the tab under a point comes from the x coordinate; above the bar is the page.
  document.elementFromPoint = (x: number, y: number) => (y < 0 ? document.body : (tab(TABS[Math.min(2, Math.floor(x / 100))]!.key) as Element))
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('tab label viewer, touch and pen', () => {
  it('shows after the hold time on the held tab, aria-hidden and without pointer events, with the pressed fill', () => {
    render(<Bar onActivate={() => {}} />)
    touch('pointerDown', tab('accounts'), at('accounts'))
    act(() => vi.advanceTimersByTime(HOLD_MS - 1))
    expect(open()).toBe(false)
    act(() => vi.advanceTimersByTime(1))
    expect(open()).toBe(true)
    expect(viewer()).toHaveAttribute('aria-hidden', 'true')
    expect(viewer()).toHaveClass('pointer-events-none')
    expect(viewer()).toHaveTextContent('Accounts')
    expect(tab('accounts')).toHaveAttribute('data-held')
    // Nothing in it is reachable: no accessible name gains or loses a word.
    expect(screen.getByRole('button', { name: 'Accounts' })).toBe(tab('accounts'))
  })

  it('a tap shorter than the hold time shows nothing and leaves the click to the browser', () => {
    const activate = vi.fn()
    render(<Bar onActivate={activate} />)
    touch('pointerDown', tab('accounts'), at('accounts'))
    act(() => vi.advanceTimersByTime(HOLD_MS - 100))
    touch('pointerUp', tab('accounts'), at('accounts'))
    act(() => vi.advanceTimersByTime(HOLD_MS))
    expect(viewer()).toBeNull()
    expect(activate).not.toHaveBeenCalled()
    fireEvent.click(tab('accounts'))
    expect(activate).toHaveBeenCalledTimes(1)
  })

  it('moving more than 10 px before the hold time cancels it; less does not', () => {
    render(<Bar onActivate={() => {}} />)
    touch('pointerDown', tab('accounts'), at('accounts'))
    touch('pointerMove', tab('accounts'), { clientX: 158, clientY: 34 }) // 10 px away
    act(() => vi.advanceTimersByTime(HOLD_MS))
    expect(open()).toBe(true)
    touch('pointerUp', tab('accounts'), { clientX: 158, clientY: 34 })

    touch('pointerDown', tab('accounts'), at('accounts'))
    touch('pointerMove', tab('accounts'), { clientX: 161, clientY: 28 })
    act(() => vi.advanceTimersByTime(HOLD_MS))
    expect(open()).toBe(false)
  })

  it('a cancelled pointer before or after the hold time shows nothing and activates nothing', () => {
    const activate = vi.fn()
    render(<Bar onActivate={activate} />)
    touch('pointerDown', tab('home'), at('home'))
    touch('pointerCancel', tab('home'), at('home'))
    act(() => vi.advanceTimersByTime(HOLD_MS))
    expect(viewer()).toBeNull()
    touch('pointerDown', tab('home'), at('home'))
    act(() => vi.advanceTimersByTime(HOLD_MS))
    expect(open()).toBe(true)
    touch('pointerCancel', tab('home'), at('home'))
    expect(open()).toBe(false)
    expect(activate).not.toHaveBeenCalled()
  })

  it('sliding swaps the viewer to the tab under the finger at once; off the bar hides it, back shows it again', () => {
    render(<Bar onActivate={() => {}} />)
    touch('pointerDown', tab('accounts'), at('accounts'))
    act(() => vi.advanceTimersByTime(HOLD_MS))
    touch('pointerMove', tab('accounts'), at('more'))
    expect(open()).toBe(true)
    expect(viewer()).toHaveTextContent('More2 waiting')
    expect(tab('more')).toHaveAttribute('data-held')
    expect(tab('accounts')).not.toHaveAttribute('data-held')
    touch('pointerMove', tab('accounts'), { clientX: 250, clientY: -40 })
    expect(open()).toBe(false)
    touch('pointerMove', tab('accounts'), at('home'))
    expect(open()).toBe(true)
    expect(viewer()).toHaveTextContent('Home')
  })

  it('releasing on a tab activates it exactly once and swallows the click that follows (D2)', () => {
    const activate = vi.fn()
    render(<Bar onActivate={activate} />)
    touch('pointerDown', tab('accounts'), at('accounts'))
    act(() => vi.advanceTimersByTime(HOLD_MS))
    touch('pointerMove', tab('accounts'), at('more'))
    touch('pointerUp', tab('accounts'), at('more'))
    expect(activate.mock.calls).toEqual([['more']])
    expect(open()).toBe(false)
    // The browser's own click after the long press (if it sends one) is swallowed.
    fireEvent.click(tab('accounts'))
    expect(activate).toHaveBeenCalledTimes(1)
    // It swallows that one click only: the next tap works.
    fireEvent.pointerDown(tab('home'), { pointerId: 8, pointerType: 'touch' })
    fireEvent.pointerUp(tab('home'), { pointerId: 8, pointerType: 'touch' })
    fireEvent.click(tab('home'))
    expect(activate.mock.calls).toEqual([['more'], ['home']])
  })

  it('releasing off the bar activates nothing', () => {
    const activate = vi.fn()
    render(<Bar onActivate={activate} />)
    touch('pointerDown', tab('accounts'), at('accounts'))
    act(() => vi.advanceTimersByTime(HOLD_MS))
    touch('pointerMove', tab('accounts'), { clientX: 150, clientY: -80 })
    touch('pointerUp', tab('accounts'), { clientX: 150, clientY: -80 })
    expect(open()).toBe(false)
    expect(activate).not.toHaveBeenCalled()
  })

  it('prevents the long-press menu for a touch press only; a mouse is ignored (D4)', () => {
    render(<Bar onActivate={() => {}} />)
    touch('pointerDown', tab('home'), at('home'))
    expect(fireEvent.contextMenu(tab('home'))).toBe(false) // default prevented
    touch('pointerUp', tab('home'), at('home'))
    expect(fireEvent.contextMenu(tab('home'))).toBe(true)

    touch('pointerDown', tab('home'), at('home'), 'mouse')
    act(() => vi.advanceTimersByTime(HOLD_MS * 2))
    expect(viewer()).toBeNull()
    expect(fireEvent.contextMenu(tab('home'))).toBe(true)
    touch('pointerUp', tab('home'), at('home'), 'mouse')

    touch('pointerDown', tab('home'), at('home'), 'pen')
    act(() => vi.advanceTimersByTime(HOLD_MS))
    expect(open()).toBe(true)
  })
})

describe('tab label viewer, the D1 gate', () => {
  it('at 100 % text nothing happens: no viewer, the long-press menu stays', () => {
    render(<Bar onActivate={() => {}} enabled={() => false} />)
    expect(screen.getByTestId('bar')).not.toHaveAttribute('data-label-viewer')
    touch('pointerDown', tab('home'), at('home'))
    expect(fireEvent.contextMenu(tab('home'))).toBe(true)
    act(() => vi.advanceTimersByTime(HOLD_MS * 2))
    tab('home').focus()
    act(() => vi.advanceTimersByTime(FOCUS_MS * 2))
    expect(viewer()).toBeNull()
  })

  it('reads the text size at each press', () => {
    let big = false
    render(<Bar onActivate={() => {}} enabled={() => big} />)
    touch('pointerDown', tab('home'), at('home'))
    act(() => vi.advanceTimersByTime(HOLD_MS))
    expect(viewer()).toBeNull()
    touch('pointerUp', tab('home'), at('home'))
    big = true
    touch('pointerDown', tab('home'), at('home'))
    act(() => vi.advanceTimersByTime(HOLD_MS))
    expect(open()).toBe(true)
    expect(screen.getByTestId('bar')).toHaveAttribute('data-label-viewer', 'on')
  })

  it('textEnlarged is the root font size above 16 px', () => {
    const real = window.getComputedStyle
    const at = (fontSize: string) => vi.spyOn(window, 'getComputedStyle').mockImplementation((el) => (el === document.documentElement ? ({ fontSize } as CSSStyleDeclaration) : real(el)))
    at('16px')
    expect(textEnlarged()).toBe(false)
    vi.restoreAllMocks()
    at('20px')
    expect(textEnlarged()).toBe(true)
  })
})

describe('tab label viewer, keyboard (D3)', () => {
  // jsdom matches :focus-visible for any focus, as a keyboard would.
  it('shows after 600 ms of focus, swaps at once to the next tab, Escape hides it and keeps focus, leaving the bar hides it', () => {
    render(<Bar onActivate={() => {}} />)
    act(() => tab('accounts').focus())
    act(() => vi.advanceTimersByTime(FOCUS_MS - 1))
    expect(open()).toBe(false)
    act(() => vi.advanceTimersByTime(1))
    expect(open()).toBe(true)
    expect(viewer()).toHaveTextContent('Accounts')
    // Keyboard focus keeps its ring, not the pressed fill.
    expect(tab('accounts')).not.toHaveAttribute('data-held')
    act(() => tab('more').focus())
    expect(open()).toBe(true)
    expect(viewer()).toHaveTextContent('More')
    fireEvent.keyDown(tab('more'), { key: 'Escape' })
    expect(open()).toBe(false)
    expect(document.activeElement).toBe(tab('more'))
    act(() => vi.advanceTimersByTime(FOCUS_MS * 2))
    expect(open()).toBe(false)
    // Back only when focus moves to another tab.
    act(() => tab('home').focus())
    act(() => vi.advanceTimersByTime(FOCUS_MS))
    expect(viewer()).toHaveTextContent('Home')
    act(() => screen.getByRole('button', { name: 'Outside' }).focus())
    expect(open()).toBe(false)
  })

  it('never moves focus', () => {
    render(<Bar onActivate={() => {}} />)
    act(() => tab('home').focus())
    act(() => vi.advanceTimersByTime(FOCUS_MS))
    expect(document.activeElement).toBe(tab('home'))
    touch('pointerDown', tab('accounts'), at('accounts'))
    act(() => vi.advanceTimersByTime(HOLD_MS))
    expect(document.activeElement).toBe(tab('home'))
  })
})
