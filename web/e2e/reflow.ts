import type { Locator, Page } from '@playwright/test'
import { expect } from './fixtures'

// WCAG 1.4.10 reflow with 1.4.4 resize text: 320 CSS px wide, text at 200%, both themes. Call before the first goto.
export const reflowThemes = ['light', 'dark'] as const

export async function reflowSetUp(page: Page, theme: 'light' | 'dark') {
  await page.setViewportSize({ width: 320, height: 640 })
  await page.addInitScript((t) => localStorage.setItem('ledger.theme', t), theme)
  await page.addInitScript(() => {
    document.addEventListener('DOMContentLoaded', () => {
      const s = document.createElement('style')
      s.textContent = 'html { font-size: 200% }'
      document.head.append(s)
    })
  })
}

// The widths and text sizes at which the phone's tab bar is checked against the keyboard focus (WCAG 2.4.11).
export const tabBarModes = [320, 390, 768].flatMap((width) => [100, 200].map((text) => ({ width, height: width === 768 ? 1024 : width === 320 ? 640 : 844, text })))

/** As expectFocusClearOfTabBar, for another bar over the foot of the page (settings' unsaved bar, above the tab bar). */
export const expectFocusClearOfUnsavedBar = (page: Page, label: string) => expectFocusClearOfTabBar(page, label, '[data-unsaved-bar] [role="region"]')

/**
 * Tabs through the whole page, forwards and then backwards, without ever scrolling for the browser: whatever gets the
 * focus must be fully above the tab bar (or fill the room above it, when it is taller), and nothing may be over it.
 * Returns how many elements had the focus, so that the caller can tell an empty page from a passing one.
 */
export async function expectFocusClearOfTabBar(page: Page, label: string, barAt = '[data-shell="tabs"]'): Promise<number> {
  await expect(page.locator(barAt), label + ': the bar').toBeVisible()
  let reached = 0
  for (const key of ['Tab', 'Shift+Tab']) {
    await page.evaluate(() => document.querySelectorAll('[data-tabbed]').forEach((el) => el.removeAttribute('data-tabbed')))
    const hidden: string[] = []
    // Ends when the focus leaves the page or comes round again; the bound only stops a page that traps it.
    for (let i = 0; i < 600; i++) {
      await page.keyboard.press(key)
      const at = await page.evaluate(async (barAt) => {
        const el = document.activeElement
        if (!el || el === document.body || el.hasAttribute('data-tabbed')) return null
        el.setAttribute('data-tabbed', '')
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
        // The bar's own items are not behind it, and neither are the tab bar's, which is under every other bar.
        if (el.closest(barAt + ', [data-shell="tabs"]')) return { wrong: null }
        const r = el.getBoundingClientRect()
        // A bar that has scrolled out above the screen (a section's unsaved bar on a page of several) is over nothing.
        const edges = document.querySelector(barAt)!.getBoundingClientRect()
        const bar = edges.bottom <= 0 ? window.innerHeight : edges.top
        const seen = Math.min(r.bottom, bar) - Math.max(r.top, 0)
        const whole = seen >= Math.min(r.height, bar) - 1
        // What is painted over the middle of the part above the bar: anything stuck there would hide the focus too.
        const x = Math.min(Math.max(r.left + r.width / 2, 0), window.innerWidth - 1)
        const y = (Math.max(r.top, 0) + Math.min(r.bottom, bar)) / 2
        const over = r.width > 4 && r.height > 4 ? document.elementFromPoint(x, y) : null
        const covered = over && !el.contains(over) && !over.contains(el) && !(el as HTMLInputElement).labels?.[0]?.contains(over)
        const name = el.tagName.toLowerCase() + ' "' + (el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 40) + '"'
        return { wrong: whole && !covered ? null : name + ' at ' + Math.round(r.top) + '..' + Math.round(r.bottom) + ', bar at ' + Math.round(bar) + (covered ? ', under ' + over.tagName.toLowerCase() : '') }
      }, barAt)
      if (!at) break
      reached++
      if (at.wrong) hidden.push(at.wrong)
    }
    expect.soft(hidden, label + ', ' + key + ': focused but not fully visible').toEqual([])
  }
  return reached
}

// A row's ⋯ menu at 1440x900, and at 390 and 320 px with 200% text: its panel stays on the screen, and every entry can be
// reached by keyboard and by a finger. The button is put in the middle of the screen first, where the menu has the least
// room. Call with 200% text already set (reflowSetUp); the size at 1440 is checked with that text too.
export async function expectRowMenuInReach(page: Page, trigger: Locator, entries: string[], label: string) {
  const menu = page.getByRole('menu')
  const items = menu.getByRole('menuitem')
  const list = menu.locator('[data-menu-scroll]')
  const more = menu.locator('[data-more-below]')
  // The entry is on the screen and not cut by the list that scrolls.
  const inView = (item: Locator) =>
    item.evaluate((el) => {
      const r = el.getBoundingClientRect()
      const m = el.closest('[data-menu-scroll]')!.getBoundingClientRect()
      return r.top >= Math.max(0, m.top) - 0.5 && r.bottom <= Math.min(window.innerHeight, m.bottom) + 0.5 && r.left >= 0 && r.right <= window.innerWidth + 0.5
    })
  for (const [width, height] of [[320, 640], [390, 844], [1440, 900]] as const) {
    const at = label + ' at ' + width + ' px'
    await page.setViewportSize({ width, height })
    await page.waitForTimeout(200)
    await trigger.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await trigger.focus()
    await page.keyboard.press('Enter')
    await expect(items, at).toHaveText(entries)
    await expect
      .poll(() => menu.evaluate((m) => { const r = m.getBoundingClientRect(); return r.top >= 0 && r.left >= 0 && r.bottom <= window.innerHeight && r.right <= window.innerWidth }), { message: at + ': the menu is on the screen' })
      .toBe(true)
    // A list that scrolls says that more entries are below, in a strip under the list (so over no entry) that assistive
    // technology does not get; one that fits has no strip.
    const scrolls = await list.evaluate((l) => l.scrollHeight > l.clientHeight)
    if (width === 320 && entries.length > 3) expect(scrolls, at + ': the list scrolls').toBe(true)
    if (scrolls) {
      await expect(more, at + ': more below').toHaveAttribute('data-more-below', 'true')
      await expect(more.locator('svg'), at + ': the chevron').toBeVisible()
      await expect(more, at).toHaveAttribute('aria-hidden', 'true')
      expect((await more.boundingBox())!.y, at + ': the strip is below the list').toBeGreaterThanOrEqual((await list.boundingBox())!.y + (await list.boundingBox())!.height - 0.5)
    } else await expect(more, at + ': no strip').toHaveCount(0)
    for (let i = 0; i < entries.length; i++) {
      if (i > 0) await page.keyboard.press('ArrowDown')
      await expect(items.nth(i), at).toBeFocused()
      await expect.poll(() => inView(items.nth(i)), { message: at + ': ' + entries[i] + ' by keyboard' }).toBe(true)
    }
    if (scrolls) {
      await expect(more, at + ': at the end by keyboard').toHaveAttribute('data-more-below', 'false')
      await expect(more.locator('svg'), at).toHaveCount(0)
    }
    // By finger: back at the top, swipes up on the panel bring the last entry into view. Real touch events (the spec
    // turns hasTouch on): the browser scrolls only what it would scroll for a person.
    await list.evaluate((l) => l.scrollTo(0, 0))
    if (scrolls) await expect(more, at + ': back at the top').toHaveAttribute('data-more-below', 'true')
    await swipeUpUntil(page, list, () => inView(items.last()))
    await expect.poll(() => inView(items.last()), { message: at + ': the last entry by touch' }).toBe(true)
    // A swipe that started on an entry has chosen none.
    await expect(items, at).toHaveText(entries)
    await page.keyboard.press('Escape')
    await expect(menu).toHaveCount(0)
    await expect(trigger, at).toBeFocused()
  }
}

// Swipes up on a panel that scrolls, with real touch events (the spec turns hasTouch on: the browser scrolls only what it
// would scroll for a person), until done answers true.
async function swipeUpUntil(page: Page, panel: Locator, done: () => Promise<boolean>) {
  const box = (await panel.boundingBox())!
  const x = box.x + box.width / 2
  const from = box.y + box.height - 8
  const cdp = await page.context().newCDPSession(page)
  for (let swipe = 0; swipe < 12 && !(await done()); swipe++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: from }] })
    for (let step = 1; step <= 10; step++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: from - (step * (box.height - 16)) / 10 }] })
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await page.waitForTimeout(300)
  }
  await cdp.detach()
}

// The element is on the screen and not cut by the popover that scrolls.
export const inPopoverView = (el: Locator) =>
  el.evaluate((e) => {
    const r = e.getBoundingClientRect()
    const p = e.closest('[role="dialog"]')!.getBoundingClientRect()
    return r.top >= Math.max(0, p.top) - 0.5 && r.bottom <= Math.min(window.innerHeight, p.bottom) + 0.5 && r.left >= 0 && r.right <= window.innerWidth + 0.5
  })

// The element's bottom edge is in view. For the last thing in a panel, which may be taller than the panel: with large
// text it is then read by scrolling through it.
export const endInPopoverView = (el: Locator) =>
  el.evaluate((e) => {
    const r = e.getBoundingClientRect()
    const p = e.closest('[role="dialog"]')!.getBoundingClientRect()
    return r.bottom > Math.max(0, p.top) && r.bottom <= Math.min(window.innerHeight, p.bottom) + 0.5
  })

// An open popover stays on the screen, and by a finger its end and then, scrolled back, its start can be reached.
export async function expectPopoverInReach(page: Page, popover: Locator, first: Locator, last: Locator, label: string) {
  await expect
    .poll(() => popover.evaluate((m) => { const r = m.getBoundingClientRect(); return r.top >= 0 && r.left >= 0 && r.bottom <= window.innerHeight && r.right <= window.innerWidth }), { message: label + ': the popover is on the screen' })
    .toBe(true)
  await popover.evaluate((m) => m.scrollTo(0, 0))
  await swipeUpUntil(page, popover, () => endInPopoverView(last))
  await expect.poll(() => endInPopoverView(last), { message: label + ': the end by touch' }).toBe(true)
  await popover.evaluate((m) => m.scrollTo(0, 0))
  await expect.poll(() => inPopoverView(first), { message: label + ': the start' }).toBe(true)
}

// Keys and a wheel that scroll, at either end of an open popover, do not go on to the page, which would carry the popover
// off the screen with its button. The page must have room to scroll that way, or this would prove nothing.
export async function expectPageStays(page: Page, popover: Locator, label: string) {
  const state = () => popover.evaluate((m) => ({ page: window.scrollY, panel: m.getBoundingClientRect().top }))
  for (const [end, keys] of [['bottom', ['PageDown', 'End', 'ArrowDown', 'Space']], ['top', ['PageUp', 'Home', 'ArrowUp']]] as const) {
    await popover.evaluate((m, e) => m.scrollTo({ top: e === 'bottom' ? m.scrollHeight : 0, behavior: 'instant' }), end)
    const room = await page.evaluate((e) => (e === 'bottom' ? document.documentElement.scrollHeight - window.innerHeight - window.scrollY : window.scrollY), end)
    expect(room, label + ': the page can scroll past the ' + end).toBeGreaterThan(0)
    const before = await state()
    // A scroll of the page would take a moment to show, and no state says that none is coming.
    for (const key of keys) {
      await page.keyboard.press(key)
      await page.waitForTimeout(250)
      expect(await state(), label + ': ' + key + ' at the ' + end).toEqual(before)
    }
    await popover.hover()
    await page.mouse.wheel(0, end === 'bottom' ? 400 : -400)
    await page.waitForTimeout(250)
    expect(await state(), label + ': the wheel at the ' + end).toEqual(before)
  }
}

// An open row menu follows with its "more below" sign what changes under it: the window's height, and its entries. Call at
// 320x640 with 200% text, on a menu whose entries do not all fit there.
export async function expectMoreBelowFollows(page: Page, trigger: Locator) {
  const menu = page.getByRole('menu')
  const more = menu.locator('[data-more-below]')
  // By attribute, not by role: a hidden entry has no role to find it by.
  const entries = menu.locator('[role="menuitem"]')
  await trigger.evaluate((el) => el.scrollIntoView({ block: 'start' }))
  await trigger.focus()
  await page.keyboard.press('Enter')
  await expect(more, 'more below on opening').toHaveAttribute('data-more-below', 'true')

  await page.setViewportSize({ width: 320, height: 1600 })
  await expect(more, 'a taller window, where all fits').toHaveCount(0)
  await page.setViewportSize({ width: 320, height: 640 })
  await expect(more, 'the window short again').toHaveAttribute('data-more-below', 'true')

  // Entries go and come back as the layout sees it: hidden from it, so that React's own nodes stay where they are.
  const show = (count: number) => entries.evaluateAll((all, n) => all.forEach((e, i) => ((e as HTMLElement).style.display = i < n ? '' : 'none')), count)
  const total = await entries.count()
  await show(1)
  await expect(more, 'one entry left').toHaveCount(0)
  await show(total)
  await expect(more, 'the entries back').toHaveAttribute('data-more-below', 'true')
  // An entry (a copy) that comes while the list is at its end and keeps its own height: only the entries grow.
  const list = menu.locator('[data-menu-scroll]')
  await list.evaluate((l) => l.scrollTo(0, l.scrollHeight))
  await expect(more, 'at the end').toHaveAttribute('data-more-below', 'false')
  const height = await list.evaluate((l) => l.clientHeight)
  await entries.last().evaluate((e) => e.after(e.cloneNode(true)))
  await expect(more, 'an entry added below').toHaveAttribute('data-more-below', 'true')
  expect(await list.evaluate((l) => l.clientHeight), 'the list kept its height').toBe(height)

  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)
}

// The two buttons of a question stack on a phone at 200% text, and are then equally wide.
export async function expectStackedButtonsEqual(page: Page, label: string) {
  const [a, b] = await page.getByRole('alertdialog').getByRole('button').evaluateAll((bs) => bs.map((x) => x.getBoundingClientRect()))
  expect(b!.top, label + ': stacked').toBeGreaterThanOrEqual(a!.bottom)
  expect(a!.left, label + ': same left edge').toBeCloseTo(b!.left, 0)
  expect(a!.width, label + ': same width').toBeCloseTo(b!.width, 0)
}

// After the screen has loaded: the page must not scroll sideways. A failure names the widest elements.
export async function expectNoSideways(page: Page, label: string) {
  const { scroll, client, size } = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth, size: getComputedStyle(document.documentElement).fontSize,
  }))
  expect(size, label + ': text is at 200%').toBe('32px')
  const chain = scroll <= client ? '' : await page.evaluate((w) => {
    const out: string[] = []
    let e: Element | null = [...document.querySelectorAll('body *')].find((x) => x.getBoundingClientRect().right > w) ?? null
    while (e && e !== document.body) { out.unshift(e.tagName.toLowerCase() + '.' + String(e.className).slice(0, 50) + ' w=' + Math.round(e.getBoundingClientRect().width)); e = e.parentElement }
    return ' chain: ' + out.join(' > ')
  }, client)
  const clipped = scroll <= client ? '' : await page.evaluate(() => ' overflowing: ' + [...document.querySelectorAll('body *')]
    .filter((e) => e.scrollWidth > e.clientWidth + 1 && e.clientWidth > 0)
    .map((e) => e.tagName.toLowerCase() + '.' + String(e.className).slice(0, 40) + '[' + (e.textContent ?? '').slice(0, 30) + '] ' + e.scrollWidth + '>' + e.clientWidth).slice(-6).join('; '))
  const wide = scroll <= client ? '' : await page.evaluate((w) => [...document.querySelectorAll('body *')]
    .filter((e) => e.getBoundingClientRect().right > w + 0.5)
    .sort((a, b) => b.getBoundingClientRect().right - a.getBoundingClientRect().right)
    .map((e) => e.tagName.toLowerCase() + '.' + String(e.className).slice(0, 40) + '[' + (e.textContent ?? '').slice(0, 30) + ']' + ' right=' + Math.round(e.getBoundingClientRect().right))
    .slice(0, 12).join('; '), client)
  expect(scroll, label + ': horizontal scroll (' + wide + ')' + chain + clipped).toBeLessThanOrEqual(client)
}

// WCAG 1.4.4: at 200% text every piece of text in main measures twice its 100% size, so nothing in the type scale is
// fixed in px. Measures the same nodes before and after html { font-size: 200% }, then takes the style off again.
// Hero and tile Money figures (data-money-fit) fit their tile instead: they must not shrink, and grow at most 2x.
// Returns how many text elements were measured (h1, card titles and rows among them).
export async function expectTextScales(page: Page, label: string) {
  const result = await page.evaluate(async () => {
    const main = document.querySelector('main')
    if (!main) return { measured: 0, headings: 0, wrong: ['no main'] }
    const texts = [...main.querySelectorAll('*')].filter((e) =>
      [...e.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? '').trim() !== '') && e.getClientRects().length > 0)
    const size = (e: Element) => parseFloat(getComputedStyle(e).fontSize)
    const before = texts.map(size)
    const s = document.createElement('style')
    s.textContent = 'html { font-size: 200% !important }'
    document.head.append(s)
    await new Promise((r) => requestAnimationFrame(() => r(null)))
    const wrong: string[] = []
    texts.forEach((e, i) => {
      if (e.getClientRects().length === 0) return
      const after = size(e)
      // A stat figure follows the page's tile and hero figures (MoneyScope): it does not shrink, and grows at most 2x.
      // A page title fits its longest word (PageHeader) in the same way.
      if (e.closest('[data-money-fit], [data-money="stat"], [data-title-fit]')) {
        if (after < before[i]! - 0.01 || after > 2 * before[i]! + 0.01) wrong.push(e.tagName.toLowerCase() + '[' + (e.textContent ?? '').trim().slice(0, 30) + '] (fitted figure) ' + before[i] + 'px -> ' + after + 'px')
        return
      }
      if (Math.abs(after - 2 * before[i]!) > 0.01) wrong.push(e.tagName.toLowerCase() + '[' + (e.textContent ?? '').trim().slice(0, 30) + '] ' + before[i] + 'px -> ' + after + 'px')
    })
    s.remove()
    return { measured: texts.length, headings: texts.filter((e) => /^H[1-3]$/.test(e.tagName)).length, wrong }
  })
  expect(result.wrong, label + ': text that does not double at 200%').toEqual([])
  expect(result.headings, label + ': at least the h1 is measured').toBeGreaterThan(0)
  return result.measured
}

// The breadcrumb comes before the page header, beside the shell's floated top bar: what it draws (its text and chevron)
// never runs under the search field, the pill, the theme toggle or the avatar. When the room beside them is too narrow
// it moves under them. Glyphs are measured, not boxes, since text can run out of a squeezed box without any scroll.
export async function expectBreadcrumbClear(page: Page, label: string) {
  const crumb = page.getByRole('navigation', { name: 'Breadcrumb' })
  await expect(crumb, label + ': the breadcrumb').toBeVisible()
  const under = await crumb.evaluate((nav) => {
    const drawn: DOMRect[] = [...nav.querySelectorAll('svg')].map((e) => e.getBoundingClientRect())
    const walker = document.createTreeWalker(nav, NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const range = document.createRange()
      range.selectNodeContents(n)
      drawn.push(...range.getClientRects())
    }
    return [...document.querySelectorAll('[data-shell-topbar] > *')]
      .filter((c) => c.getClientRects().length > 0)
      .filter((c) => {
        const t = c.getBoundingClientRect()
        return drawn.some((d) => d.left < t.right - 0.5 && d.right > t.left + 0.5 && d.top < t.bottom - 0.5 && d.bottom > t.top + 0.5)
      })
      .map((c) => (c.getAttribute('aria-label') ?? c.textContent ?? '').trim())
  })
  expect(under, label + ': top bar controls the breadcrumb runs under').toEqual([])
}

// Every hero or tile figure (data-money-fit) stays inside its parent's content box. A fitted figure takes its size
// from the nearest size container; without one, 100cqi falls back to the viewport and the figure can outgrow its card
// without the page scrolling sideways, which expectNoSideways cannot see. Measures the figure's glyphs (a Range over
// its visual text), not its box, since a block figure's text can run past a box that fits.
export async function expectFittedInside(page: Page, label: string) {
  const outside = await page.evaluate(() =>
    [...document.querySelectorAll('[data-money-fit]')].flatMap((e) => {
      const visual = e.querySelector('[data-amount="visual"]')
      const parent = e.parentElement
      if (!visual || !parent || e.getClientRects().length === 0) return []
      const range = document.createRange()
      range.selectNodeContents(visual)
      const rects = [...range.getClientRects()].filter((r) => r.width > 0)
      if (rects.length === 0) return []
      const cs = getComputedStyle(parent)
      const box = parent.getBoundingClientRect()
      const left = box.left + parseFloat(cs.borderLeftWidth) + parseFloat(cs.paddingLeft)
      const right = box.right - parseFloat(cs.borderRightWidth) - parseFloat(cs.paddingRight)
      const l = Math.min(...rects.map((r) => r.left))
      const r = Math.max(...rects.map((x) => x.right))
      if (l >= left - 0.5 && r <= right + 0.5) return []
      return [(visual.textContent ?? '').trim() + ' at ' + getComputedStyle(e).fontSize + ': ' + Math.round(l) + '-' + Math.round(r) + ' px, its parent ' + Math.round(left) + '-' + Math.round(right) + ' px']
    }),
  )
  expect(outside, label + ': fitted figures that run out of their parent').toEqual([])
}

// Every amount's glyphs (each [data-amount=visual], at any size) stay inside its card's padding box and the viewport:
// a row amount that runs out of its card is clipped at the screen edge without the page scrolling sideways, which
// expectNoSideways cannot see. An amount in a horizontal scroll box (a wide table) is reachable by scrolling, and one
// in screen-reader-only text is not drawn: both are left out.
export async function expectAmountsInside(page: Page, label: string) {
  const outside = await page.evaluate(() =>
    [...document.querySelectorAll('main [data-amount="visual"]')].flatMap((visual) => {
      if (visual.getClientRects().length === 0) return []
      const card = visual.closest('.rounded-card') ?? document.querySelector('main')!
      for (let p = visual.parentElement; p && p !== card; p = p.parentElement) {
        // Text for screen readers only (sr-only: a 1 px clipped box) is not drawn.
        if (p.getBoundingClientRect().width <= 1) return []
        // A scroll box: its visible area is checked by expectScrollBoxes, not the card.
        const x = getComputedStyle(p).overflowX
        if (x === 'auto' || x === 'scroll') return []
      }
      const range = document.createRange()
      range.selectNodeContents(visual)
      const rects = [...range.getClientRects()].filter((r) => r.width > 0)
      if (rects.length === 0) return []
      const cs = getComputedStyle(card)
      const box = card.getBoundingClientRect()
      const left = Math.max(0, box.left + parseFloat(cs.borderLeftWidth))
      const right = Math.min(document.documentElement.clientWidth, box.right - parseFloat(cs.borderRightWidth))
      const l = Math.min(...rects.map((r) => r.left))
      const r = Math.max(...rects.map((x) => x.right))
      if (l >= left - 0.5 && r <= right + 0.5) return []
      return [(visual.textContent ?? '').trim() + ': ' + Math.round(l) + '-' + Math.round(r) + ' px, its card ' + Math.round(left) + '-' + Math.round(right) + ' px']
    }),
  )
  expect(outside, label + ': amounts that run out of their card').toEqual([])
}

// Decisions C-UI-TS-2 and C-UI-TS-3: no tile or stat figure is larger than the page's hero figure, and no stat figure
// is larger than a primary tile figure or the hero (a stat keeps at least its 100 % size, 20 px). A figure of a
// secondary-currency well inside a tile (data-money-secondary) is held to the hero only: it does not lower the stat cap.
// Sizes are the computed font sizes of the visible figures (data-money), read after MoneyScope has measured the page
// (two frames).
export async function expectMoneyOrder(page: Page, label: string) {
  const wrong = await page.evaluate(async () => {
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null))))
    const sizes = (kind: string) =>
      [...document.querySelectorAll('main [data-money="' + kind + '"]')]
        .filter((e) => e.getClientRects().length > 0)
        .map((e) => ({ text: (e.querySelector('[data-amount="visual"]')?.textContent ?? '').trim(), px: parseFloat(getComputedStyle(e).fontSize), secondary: e.hasAttribute('data-money-secondary') }))
    const hero = Math.min(...sizes('hero').map((s) => s.px))
    const tiles = sizes('tile')
    const tile = Math.min(hero, ...tiles.filter((s) => !s.secondary).map((s) => s.px))
    const out: string[] = []
    for (const t of tiles) if (t.px > hero + 0.01) out.push('tile ' + t.text + ' at ' + t.px + 'px, the hero at ' + hero + 'px')
    for (const s of sizes('stat')) if (s.px > Math.max(20, tile) + 0.01) out.push('stat ' + s.text + ' at ' + s.px + 'px, the smallest primary tile or hero at ' + tile + 'px')
    return out
  })
  expect(wrong, label + ': money figures larger than the hero or tile figures above them').toEqual([])
}

// The More sheet (outside main, so expectTextScales does not see it): in every row the label, the count and the
// chevron sit side by side, none drawn over another, at any text size. Opens the sheet and closes it again.
export async function expectMoreSheetClear(page: Page, label: string) {
  await page.getByRole('button', { name: /^More/ }).click()
  const sheet = page.getByRole('dialog', { name: 'More' })
  await expect(sheet).toBeVisible()
  const overlaps = await sheet.evaluate((root) =>
    [...root.querySelectorAll('nav a')].flatMap((a) => {
      const parts = [...a.children].filter((c) => c.getClientRects().length > 0).map((c) => {
        const range = document.createRange()
        range.selectNodeContents(c)
        const rects = c.tagName.toLowerCase() === 'svg' ? [c.getBoundingClientRect()] : [...range.getClientRects()].filter((r) => r.width > 0)
        return { name: c.tagName.toLowerCase() + '[' + (c.textContent ?? '').trim() + ']', rects }
      })
      const out: string[] = []
      for (let i = 0; i < parts.length; i++)
        for (let j = i + 1; j < parts.length; j++)
          for (const x of parts[i]!.rects)
            for (const y of parts[j]!.rects) {
              const w = Math.min(x.right, y.right) - Math.max(x.left, y.left)
              const h = Math.min(x.bottom, y.bottom) - Math.max(x.top, y.top)
              if (w > 0.5 && h > 0.5) out.push(parts[i]!.name + ' x ' + parts[j]!.name)
            }
      return out
    }),
  )
  expect(overlaps, label + ': More sheet parts drawn over each other').toEqual([])
  await page.keyboard.press('Escape')
  await expect(sheet).toBeHidden()
}


// Glyph boxes of a node's text, cut to the visible area of every ancestor that clips its overflow (a truncated name, a
// scroll box). Text in a 1 px box (screen-reader-only) is not drawn and gives nothing. Defined inside each evaluate below.

// No text is drawn over a figure: no other text (a chip, a header, a name, another figure) has a drawn glyph box that
// intersects a [data-amount=visual] glyph box, at any text size, width or scroll position. Covers the sheets and panels
// in main too. A chip over a figure reads as one figure, and a figure under a chip is wrong, so both fail.
export async function expectNoAmountOverlap(page: Page, label: string) {
  const overlaps = await page.evaluate(() => {
    function drawnRects(node: Node, stop?: Element): { left: number; top: number; right: number; bottom: number }[] {
    const range = document.createRange()
    range.selectNodeContents(node)
    let rects: { left: number; top: number; right: number; bottom: number }[] = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0)
    for (let p = (node as Node).parentElement; p && p !== document.body; p = p.parentElement) {
      if (p === stop) break
      const cs = getComputedStyle(p)
      const b = p.getBoundingClientRect()
      if (b.width <= 1 || b.height <= 1) return []
      if (cs.overflowX === 'visible' && cs.overflowY === 'visible') continue
      rects = rects.flatMap((r) => {
        const l = Math.max(r.left, b.left), t = Math.max(r.top, b.top), rt = Math.min(r.right, b.right), bt = Math.min(r.bottom, b.bottom)
        return rt - l > 0.5 && bt - t > 0.5 ? [{ left: l, top: t, right: rt, bottom: bt }] : []
      })
    }
    return rects
  }
    const main = document.querySelector('main')
    if (!main) return ['no main']
    const amounts = [...main.querySelectorAll('[data-amount="visual"]')].filter((a) => a.getClientRects().length > 0)
    const texts: Text[] = []
    const walker = document.createTreeWalker(main, NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode(); n; n = walker.nextNode()) if ((n.textContent ?? '').trim() !== '') texts.push(n as Text)
    // Every drawn border side in main, as a strip cut to the visible area of the boxes that clip it.
    const bordered = [...main.querySelectorAll('*')].flatMap((e) => {
      if (e.getClientRects().length === 0) return []
      const cs = getComputedStyle(e)
      const b = e.getBoundingClientRect()
      const side = (s: 'Top' | 'Right' | 'Bottom' | 'Left') => {
        const width = parseFloat(cs.getPropertyValue('border-' + s.toLowerCase() + '-width'))
        const style = cs.getPropertyValue('border-' + s.toLowerCase() + '-style')
        const color = cs.getPropertyValue('border-' + s.toLowerCase() + '-color')
        return width > 0 && style !== 'none' && style !== 'hidden' && !/rgba\(.*,\s*0\)$|transparent/.test(color) ? width : 0
      }
      const [t, r, bt, l] = [side('Top'), side('Right'), side('Bottom'), side('Left')]
      const strips = [
        ...(t ? [{ left: b.left, top: b.top, right: b.right, bottom: b.top + t }] : []),
        ...(bt ? [{ left: b.left, top: b.bottom - bt, right: b.right, bottom: b.bottom }] : []),
        ...(l ? [{ left: b.left, top: b.top, right: b.left + l, bottom: b.bottom }] : []),
        ...(r ? [{ left: b.right - r, top: b.top, right: b.right, bottom: b.bottom }] : []),
      ]
      if (strips.length === 0) return []
      let cut = strips
      for (let p = e.parentElement; p && p !== document.body; p = p.parentElement) {
        const ps = getComputedStyle(p)
        if (ps.overflowX === 'visible' && ps.overflowY === 'visible') continue
        const pb = p.getBoundingClientRect()
        cut = cut.flatMap((s) => {
          const l2 = Math.max(s.left, pb.left), t2 = Math.max(s.top, pb.top), r2 = Math.min(s.right, pb.right), b2 = Math.min(s.bottom, pb.bottom)
          return r2 - l2 > 0 && b2 - t2 > 0 ? [{ left: l2, top: t2, right: r2, bottom: b2 }] : []
        })
      }
      return cut.length ? [{ name: e.tagName.toLowerCase() + '[' + (e.textContent ?? '').trim().slice(0, 30) + ']', strips: cut }] : []
    })
    const out: string[] = []
    for (const a of amounts) {
      const mine = drawnRects(a)
      if (mine.length === 0) continue
      const name = (a.textContent ?? '').trim()
      for (const t of texts) {
        if (a.contains(t)) continue
        for (const x of drawnRects(t)) {
          for (const y of mine) {
            const w = Math.min(x.right, y.right) - Math.max(x.left, y.left)
            const h = Math.min(x.bottom, y.bottom) - Math.max(x.top, y.top)
            if (w > 1 && h > 1) {
              out.push(name + ' under "' + (t.textContent ?? '').trim().slice(0, 40) + '"')
              break
            }
          }
        }
      }
      // Borders too: a drawn border line (a chip's outline, a divider) that runs through the figure's glyphs. A border is
      // a strip as thick as its width along each side of its element's box, cut to the visible area like the text.
      for (const e of bordered) {
        for (const s of e.strips) {
          for (const y of mine) {
            const w = Math.min(s.right, y.right) - Math.max(s.left, y.left)
            const h = Math.min(s.bottom, y.bottom) - Math.max(s.top, y.top)
            if (w > 0.5 && h > 0.5) {
              out.push(name + ' crossed by the border of ' + e.name)
              break
            }
          }
        }
      }
    }
    return [...new Set(out)]
  })
  expect(overlaps, label + ': text drawn over an amount').toEqual([])
}

// A scroll box (a wide table in a card) shows its amounts only inside its visible area: an amount is either fully
// inside the box or fully beyond its edge (reached by scrolling), never cut by the edge; and at scrollLeft 0 the first
// amount of each row is in view. A failure names the figure and the box.
export async function expectScrollBoxes(page: Page, label: string) {
  const problems = await page.evaluate(() => {
    function drawnRects(node: Node, stop?: Element): { left: number; top: number; right: number; bottom: number }[] {
    const range = document.createRange()
    range.selectNodeContents(node)
    let rects: { left: number; top: number; right: number; bottom: number }[] = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0)
    for (let p = (node as Node).parentElement; p && p !== document.body; p = p.parentElement) {
      if (p === stop) break
      const cs = getComputedStyle(p)
      const b = p.getBoundingClientRect()
      if (b.width <= 1 || b.height <= 1) return []
      if (cs.overflowX === 'visible' && cs.overflowY === 'visible') continue
      rects = rects.flatMap((r) => {
        const l = Math.max(r.left, b.left), t = Math.max(r.top, b.top), rt = Math.min(r.right, b.right), bt = Math.min(r.bottom, b.bottom)
        return rt - l > 0.5 && bt - t > 0.5 ? [{ left: l, top: t, right: rt, bottom: bt }] : []
      })
    }
    return rects
  }
    const out: string[] = []
    const boxes = [...document.querySelectorAll('main *')].filter((e) => {
      const x = getComputedStyle(e).overflowX
      return (x === 'auto' || x === 'scroll') && e.scrollWidth > e.clientWidth + 1 && e.getClientRects().length > 0
    })
    for (const box of boxes) {
      const b = box.getBoundingClientRect()
      const cs = getComputedStyle(box)
      const left = b.left + parseFloat(cs.borderLeftWidth)
      const right = b.right - parseFloat(cs.borderRightWidth)
      const seenRow = new Set<Element>()
      for (const a of box.querySelectorAll('[data-amount="visual"]')) {
        if (a.getClientRects().length === 0) continue
        // Cut by the boxes below this scroll box only: the box's own edge is the line the figure is checked against.
        const rects = drawnRects(a, box)
        if (rects.length === 0) continue
        const text = (a.textContent ?? '').trim()
        const row = a.closest('tr') ?? box
        const first = !seenRow.has(row)
        seenRow.add(row)
        const inside = rects.every((r) => r.left >= left - 0.5 && r.right <= right + 0.5)
        const beyond = rects.every((r) => r.right <= left + 0.5 || r.left >= right - 0.5)
        if (!inside && !beyond) out.push(text + ' is cut by the edge of its scroll box')
        else if (first && !inside && box.scrollLeft < 1) out.push(text + ' (the first figure of its row) is out of view at the start of the scroll box')
      }
    }
    return out
  })
  expect(problems, label + ': figures in a scroll box that are cut or out of view').toEqual([])
}

// On the Commitments table every name keeps room to read (6rem: about eight characters at 200 % text). Truncated names
// (the 100 % layout) are fine; a name squeezed to a sliver is not.
export async function expectCommitmentNamesShown(page: Page, label: string) {
  const narrow = await page.evaluate(() => {
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize)
    return [...document.querySelectorAll('[data-testid="commitments-table"] tbody tr')].flatMap((tr) => {
      const link = tr.querySelector('td a')
      if (!link) return []
      const w = link.getBoundingClientRect().width
      return w < 6 * rem ? [(link.textContent ?? '').trim() + ' is ' + Math.round(w) + ' px wide (6rem is ' + Math.round(6 * rem) + ' px)'] : []
    })
  })
  expect(narrow, label + ': commitment names squeezed out of the Name column').toEqual([])
}


// Every button and control group in a card stays inside the card's padding box at any text size, unless it sits in a
// scroll box (reached by scrolling). A toggle that runs past its card is clipped at the card edge, and expectNoSideways
// sees only the page edge, so this fails where that cannot.
export async function expectControlsInside(page: Page, label: string) {
  const outside = await page.evaluate(() =>
    [...document.querySelectorAll('main .rounded-card button, main .rounded-card [role="group"]')].flatMap((el) => {
      if (el.getClientRects().length === 0) return []
      const card = el.closest('.rounded-card')!
      for (let p = el.parentElement; p && p !== card; p = p.parentElement) {
        const x = getComputedStyle(p).overflowX
        if (x === 'auto' || x === 'scroll') return []
      }
      const box = el.getBoundingClientRect()
      const c = card.getBoundingClientRect()
      const cs = getComputedStyle(card)
      const left = c.left + parseFloat(cs.borderLeftWidth)
      const right = c.right - parseFloat(cs.borderRightWidth)
      if (box.left >= left - 0.5 && box.right <= right + 0.5) return []
      return [(el.textContent ?? '').trim().slice(0, 30) + ' (' + el.tagName.toLowerCase() + ') at ' + Math.round(box.left) + '-' + Math.round(box.right) + ' px, its card ' + Math.round(left) + '-' + Math.round(right) + ' px']
    }),
  )
  expect(outside, label + ': controls that run out of their card').toEqual([])
}

// Every row of the Home lists (Overdue, Next due), of the Monthly list, of the Commitments list and table, and every
// Outlook currency card keeps its text and figures inside the row's box at any text size: a figure or a chip that runs
// past the row's edge is cut or spills onto the card (320 px at 200 % text: 3 px; a partly paid 1 200.00 of 2 318.45 EUR
// row on the Monthly view: 80 px).
export async function expectRowsInside(page: Page, label: string) {
  const outside = await page.evaluate(() =>
    [...document.querySelectorAll('main [data-testid="overdue-list"] > li, main [data-testid="next-due-list"] > li, main [data-testid="occurrence-row"], main li[data-commitment], main [data-testid="commitments-table"] tbody tr, main li[data-testid^="outlook-"]')].flatMap((li) => {
      if (li.getClientRects().length === 0) return []
      const r = li.getBoundingClientRect()
      return [...li.querySelectorAll('*')]
        .filter((k) => k.getClientRects().length > 0 && k.getBoundingClientRect().width > 0)
        .filter((k) => {
          const b = k.getBoundingClientRect()
          return b.right > r.right + 0.5 || b.left < r.left - 0.5
        })
        .slice(0, 3)
        .map((k) => (li.getAttribute('data-testid') ?? (li.hasAttribute('data-commitment') ? 'commitment' : 'row')) + ': ' + (k.textContent ?? '').trim().slice(0, 30) + ' at ' + Math.round(k.getBoundingClientRect().left) + '-' + Math.round(k.getBoundingClientRect().right) + ' px, its row ' + Math.round(r.left) + '-' + Math.round(r.right) + ' px')
    }),
  )
  expect(outside, label + ': rows that run past their box').toEqual([])
}

// A chip's outline (a border, or the edge of its tint) never runs through its words, and the words keep the chip's inline
// padding on both sides, at any text size. Checks every chip in main ([data-chip]) and every other pill-shaped box (a
// border or a background, with a corner radius of at least half its height or width): each glyph box of its text lies
// inside its content box on the inline axis (1 px slack), inside its border box on the block axis (1 px slack), and inside
// the curve of every rounded corner (the radii as the browser draws them, scaled down when they do not fit). A fully
// rounded chip whose words wrap is an oval, and its outline crosses the first and last words: this fails it. So does a
// chip of fixed height whose words wrap and spill out above and below its tint, and lines set closer than the glyphs
// (a px line height at 200 % text), which push the first and last lines past the box. The border check reads CSS borders
// only (the border-top width and style of each element): an outline, a box-shadow or an SVG stroke is not seen, so a
// chip drawn with one of those is not checked for its outline. Its words are still checked against the padding box and
// the corner curves.
export async function expectChipOutlines(page: Page, label: string) {
  const wrong = await page.evaluate(() => {
    const out: string[] = []
    const main = document.querySelector('main')
    if (!main) return ['no main']
    for (const e of main.querySelectorAll('*')) {
      if (e.getClientRects().length !== 1) continue
      const b = e.getBoundingClientRect()
      if (b.width <= 1 || b.height <= 1) continue
      const cs = getComputedStyle(e)
      const border = parseFloat(cs.borderTopWidth) > 0 && cs.borderTopStyle !== 'none'
      const tint = !/rgba\(.*,\s*0\)$|transparent/.test(cs.backgroundColor)
      if (!border && !tint) continue
      const radius = (v: string) => { const [x, y] = v.split(' ').map(parseFloat); return [x ?? 0, y ?? x ?? 0] as const }
      const [tl0, tl1] = radius(cs.borderTopLeftRadius), [tr0, tr1] = radius(cs.borderTopRightRadius)
      const [br0, br1] = radius(cs.borderBottomRightRadius), [bl0, bl1] = radius(cs.borderBottomLeftRadius)
      if (Math.max(tl0, tr0, br0, bl0) < 2) continue
      if (!e.hasAttribute('data-chip') && Math.max(tl0, tr0, br0, bl0) < Math.min(b.width, b.height) / 2 - 0.5) continue
      // CSS Backgrounds 5.5: when the radii of a side add up to more than the side, all are scaled down by one factor.
      const f = Math.min(1, b.width / (tl0 + tr0), b.width / (bl0 + br0), b.height / (tl1 + bl1), b.height / (tr1 + br1))
      const [tlx, tly, trx, try_, brx, bry, blx, bly] = [tl0 * f, tl1 * f, tr0 * f, tr1 * f, br0 * f, br1 * f, bl0 * f, bl1 * f]
      const left = b.left + parseFloat(cs.borderLeftWidth) + parseFloat(cs.paddingLeft)
      const right = b.right - parseFloat(cs.borderRightWidth) - parseFloat(cs.paddingRight)
      const outside = (x: number, y: number, cx: number, cy: number, rx: number, ry: number) => rx > 0 && ry > 0 && ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 > 1.02
      const range = document.createRange()
      const walker = document.createTreeWalker(e, NodeFilter.SHOW_TEXT)
      const name = (e.textContent ?? '').trim().slice(0, 30)
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if ((n.textContent ?? '').trim() === '') continue
        // Screen-reader-only text (a 1 px clipped box) is not drawn.
        let hidden = false
        for (let p = n.parentElement; p && p !== e; p = p.parentElement) if (p.getBoundingClientRect().width <= 1) hidden = true
        if (hidden) continue
        range.selectNodeContents(n)
        for (const r of [...range.getClientRects()].filter((x) => x.width > 0 && x.height > 0)) {
          const top = r.top
          const bottom = r.bottom
          const bad =
            r.left < left - 1 || r.right > right + 1 ||
            top < b.top + parseFloat(cs.borderTopWidth) - 1 || bottom > b.bottom - parseFloat(cs.borderBottomWidth) + 1 ||
            outside(r.left, top, b.left + tlx, b.top + tly, tlx, tly) && r.left < b.left + tlx && top < b.top + tly ||
            outside(r.right, top, b.right - trx, b.top + try_, trx, try_) && r.right > b.right - trx && top < b.top + try_ ||
            outside(r.right, bottom, b.right - brx, b.bottom - bry, brx, bry) && r.right > b.right - brx && bottom > b.bottom - bry ||
            outside(r.left, bottom, b.left + blx, b.bottom - bly, blx, bly) && r.left < b.left + blx && bottom > b.bottom - bly
          if (bad) {
            out.push('"' + (n.textContent ?? '').trim().slice(0, 30) + '" in "' + name + '" (' + Math.round(b.width) + 'x' + Math.round(b.height) + ' px, radius ' + Math.round(tlx) + ' px) class ' + String(e.className).slice(0, 160))
            break
          }
        }
      }
    }
    return [...new Set(out)]
  })
  expect(wrong, label + ': chip words crossed by the outline or touching its edge').toEqual([])
}

// Home "Outlook through …": the box scrolls sideways only when a figure is out of view, so the edge fade and "Scroll
// sideways for every currency" never show while every currency is already in view; and every row of the table is laid
// out the same way (all stacked, or one column per currency), whatever the length of its figures.
export async function expectOutlookTable(page: Page, label: string) {
  const wrong = await page.evaluate(() => {
    const box = document.querySelector('[data-testid="home-outlook-scroll"]')
    if (!box || box.getClientRects().length === 0) return []
    const out: string[] = []
    const b = box.getBoundingClientRect()
    const hidden = [...box.querySelectorAll('[data-amount="visual"]')].some((a) => a.getBoundingClientRect().right > b.right + 0.5)
    if (box.scrollWidth > box.clientWidth + 1 && !hidden) out.push('the box scrolls sideways (' + box.scrollWidth + ' > ' + box.clientWidth + ' px) with every figure in view')
    if (document.querySelector('[data-testid="home-outlook-scroll-cue"]') && !hidden) out.push('"Scroll sideways" shows with every figure in view')
    const shapes = [...box.querySelectorAll('tbody tr')].map((tr) => new Set([...tr.querySelectorAll('td')].map((td) => Math.round(td.getBoundingClientRect().top))).size)
    if (new Set(shapes).size > 1) out.push('rows laid out differently: ' + shapes.join(', ') + ' lines of figures')
    return out
  })
  expect(wrong, label + ': the Outlook table').toEqual([])
}

// No two buttons in main are drawn over each other: a button laid over a pill hides its count. Only `main button` is
// compared (links drawn as buttons are not in the list); nested controls are left out.
export async function expectControlsApart(page: Page, label: string) {
  const overlaps = await page.evaluate(() => {
    const els = [...document.querySelectorAll('main button')].filter((e) => {
      const r = e.getBoundingClientRect()
      return e.getClientRects().length > 0 && r.width > 1 && r.height > 1
    })
    const out: string[] = []
    for (let i = 0; i < els.length; i++)
      for (let j = i + 1; j < els.length; j++) {
        const a = els[i]!, c = els[j]!
        if (a.contains(c) || c.contains(a)) continue
        const x = a.getBoundingClientRect(), y = c.getBoundingClientRect()
        const w = Math.min(x.right, y.right) - Math.max(x.left, y.left)
        const h = Math.min(x.bottom, y.bottom) - Math.max(x.top, y.top)
        if (w > 1 && h > 1) out.push((a.textContent ?? '').trim().slice(0, 30) + ' x ' + (c.textContent ?? '').trim().slice(0, 30))
      }
    return out
  })
  expect(overlaps, label + ': controls drawn over each other').toEqual([])
}

// Every piece of text drawn in the root (main, or a sheet) stays inside its card (or the root, outside a card) and no two pieces of text are drawn
// over each other: text that runs out of a squeezed column does not scroll the page, so expectNoSideways cannot see it.
// Measures the glyph boxes as laid out: they are not cut to clipping ancestors (overflow hidden or clip), so text that a
// clipping box hides is still measured. Ancestors that are hidden or have no size leave their text out. Charts (svg) and
// screen-reader-only text are left out.
export async function expectTextInCards(root: Locator, label: string) {
  const wrong = await root.evaluate((main) => {
    const drawn: { text: string; card: Element; rects: DOMRect[] }[] = []
    const walker = document.createTreeWalker(main, NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const text = (n.textContent ?? '').trim()
      const parent = n.parentElement!
      if (text === '' || parent.closest('svg')) continue
      let hidden = false
      for (let p: Element | null = parent; p && p !== main; p = p.parentElement) {
        const b = p.getBoundingClientRect()
        const cs = getComputedStyle(p)
        if (cs.visibility === 'hidden' || (cs.display !== 'inline' && cs.display !== 'contents' && (b.width <= 1 || b.height <= 1))) hidden = true
      }
      if (hidden) continue
      const range = document.createRange()
      range.selectNodeContents(n)
      const rects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0)
      if (rects.length) drawn.push({ text: text.slice(0, 30), card: parent.closest('.rounded-card') ?? main, rects })
    }
    const out: string[] = []
    for (const [i, a] of drawn.entries()) {
      const box = a.card.getBoundingClientRect()
      const left = Math.min(...a.rects.map((r) => r.left))
      const right = Math.max(...a.rects.map((r) => r.right))
      if (left < box.left - 0.5 || right > box.right + 0.5) out.push('"' + a.text + '" ' + Math.round(left) + '-' + Math.round(right) + ' px runs out of its card ' + Math.round(box.left) + '-' + Math.round(box.right) + ' px')
      for (const b of drawn.slice(i + 1)) {
        // Line boxes of neighbouring lines may touch by a pixel or two.
        const over = a.rects.some((x) => b.rects.some((y) => Math.min(x.right, y.right) - Math.max(x.left, y.left) > 2 && Math.min(x.bottom, y.bottom) - Math.max(x.top, y.top) > 4))
        if (over) out.push('"' + a.text + '" is drawn over "' + b.text + '"')
      }
    }
    return out
  })
  expect(wrong, label + ': text outside its card or over other text').toEqual([])
}

// Every sighted amount (Money's figure, with its sign and currency code) is whole: inside the screen, not cut by any box
// that hides what does not fit, and not drawn over or under other text. A box that scrolls sideways is not a cut: what
// runs out of it can be scrolled to. Nor does it run out of its card, and no box without text covers it (coveredAmounts).
// Returns how many amounts were measured.
// `known` names findings that are another task's, for the caller to say why.
export async function expectAmountsWhole(page: Page, label: string, known?: RegExp) {
  const { measured, wrong } = await amountsNotWhole(page)
  expect.soft(known ? wrong.filter((w) => !known.test(w)) : wrong, label + ': amounts that are not whole').toEqual([])
  return measured
}

/** What expectAmountsWhole finds wrong, and how many amounts it measured (e2e/reflow-guard.spec.ts tests it). */
export async function amountsNotWhole(page: Page) {
  const { measured, wrong } = await page.evaluate(() => {
    // Each text node's line boxes, cut down to what its clipping ancestors leave visible.
    const drawn: { node: Text; rects: DOMRect[]; seen: DOMRect[]; cut: number; cutUpDown: number; outOfCard: number; scrolled: boolean }[] = []
    const width = document.documentElement.clientWidth
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
      const parent = n.parentElement!
      if ((n.textContent ?? '').trim() === '' || parent.closest('svg') || !parent.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue
      const range = document.createRange()
      range.selectNodeContents(n)
      const rects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0)
      let left = 0
      let right = width
      let top = -Infinity
      let bottom = Infinity
      let hidden = false
      let scrolled = false
      let scrolledDown = false
      let outOfCard = 0
      for (let p: Element | null = parent; p && p !== document.body; p = p.parentElement) {
        const b = p.getBoundingClientRect()
        const s = getComputedStyle(p)
        if (s.display === 'inline' || s.display === 'contents') continue
        // The nearest card (a bordered box with round corners, as wide as a card): the amount stays within its sides.
        if (!scrolled && outOfCard === 0 && parseFloat(s.borderRightWidth) > 0 && parseFloat(s.borderTopRightRadius) >= 12 && b.width > 60)
          outOfCard = Math.max(0, ...rects.map((r) => Math.max(b.left - r.left, r.right - b.right)))
        // Text for screen readers only is in a 1 px box.
        if (b.width <= 1 || b.height <= 1) hidden = true
        if (s.overflowX === 'auto' || s.overflowX === 'scroll') scrolled = true
        // Past a box that scrolls, only its own frame is on the screen: an outer box does not cut what can be scrolled to.
        if (s.overflowX !== 'visible' && !scrolled) { left = Math.max(left, b.left); right = Math.min(right, b.right) }
        if (s.overflowY === 'auto' || s.overflowY === 'scroll') scrolledDown = true
        if ((s.overflowY === 'hidden' || s.overflowY === 'clip') && !scrolledDown) { top = Math.max(top, b.top); bottom = Math.min(bottom, b.bottom) }
      }
      if (hidden || rects.length === 0) continue
      const seen = rects.map((r) => new DOMRect(Math.max(r.left, left), Math.max(r.top, top), Math.max(0, Math.min(r.right, right) - Math.max(r.left, left)), Math.max(0, Math.min(r.bottom, bottom) - Math.max(r.top, top))))
      // How many px of a line are cut off at its sides.
      const cut = scrolled ? 0 : Math.max(0, ...rects.map((r) => Math.max(left - r.left, r.right - right)))
      // The same from above and below. A line box is taller than its figures, so a little of it may be hidden.
      const cutUpDown = Math.max(0, ...rects.map((r) => { const c = Math.max(top - r.top, r.bottom - bottom); return c > 0.15 * r.height ? c : 0 }))
      drawn.push({ node: n, rects, seen: seen.filter((r) => r.width > 0 && r.height > 0), cut, cutUpDown, outOfCard, scrolled })
    }
    const out = new Set<string>()
    const amounts = new Set<Element>()
    for (const a of drawn) {
      const amount = a.node.parentElement!.closest('[data-amount="visual"]')
      if (!amount) continue
      amounts.add(amount)
      const text = '"' + (amount.textContent ?? '').trim() + '"'
      if (a.cut > 0.5) out.add(text + ' is cut by ' + Math.ceil(a.cut) + ' px')
      if (a.cutUpDown > 0) out.add(text + ' is cut from above or below by ' + Math.ceil(a.cutUpDown) + ' px')
      if (a.outOfCard > 0.5) out.add(text + ' runs out of its card by ' + Math.ceil(a.outOfCard) + ' px')
      // The sentence an inline amount stands in is its own neighbour; its own Money span's other parts are too.
      for (const b of drawn) {
        if (amount.contains(b.node)) continue
        const over = a.seen.some((x) => b.seen.some((y) => Math.min(x.right, y.right) - Math.max(x.left, y.left) > 2 && Math.min(x.bottom, y.bottom) - Math.max(x.top, y.top) > 4))
        // A bar that stays in place while the page scrolls under it covers no amount for good.
        const stuck = (e: Element) => { for (let p: Element | null = e; p; p = p.parentElement) if (['fixed', 'sticky'].includes(getComputedStyle(p).position)) return p; return null }
        if (over && stuck(amount) === stuck(b.node.parentElement!)) out.add(text + ' and "' + (b.node.textContent ?? '').trim().slice(0, 30) + '" are drawn over each other')
      }
    }
    // A figure is on one line, and a currency code that moved under it starts or ends where the figure does. A code that
    // is far from both edges went on with its sentence.
    for (const amount of amounts) {
      const figure: DOMRect[] = []
      const code: DOMRect[] = []
      const inside = document.createTreeWalker(amount, NodeFilter.SHOW_TEXT)
      for (let n = inside.nextNode() as Text | null; n; n = inside.nextNode() as Text | null) {
        for (let i = 0; i < n.length; i++) {
          const c = n.data[i]!
          // A sign belongs to the figure.
          if (!/[0-9A-Z+−]/.test(c)) continue
          const range = document.createRange()
          range.setStart(n, i)
          range.setEnd(n, i + 1)
          const r = range.getBoundingClientRect()
          // Text for screen readers only takes no room.
          if (r.width > 0 && r.height > 0) (/[A-Z]/.test(c) ? code : figure).push(r)
        }
      }
      if (figure.length === 0) continue
      const text = '"' + (amount.textContent ?? '').trim() + '"'
      const middle = (r: DOMRect) => r.top + r.height / 2
      if (figure.some((r) => Math.abs(middle(r) - middle(figure[0]!)) > r.height / 2)) {
        out.add(text + ' has its figure on two lines')
        continue
      }
      if (code.some((r) => Math.abs(middle(r) - middle(code[0]!)) > r.height / 2)) out.add(text + ' has its code split over two lines')
      if (code.length === 0 || middle(code[0]!) - middle(figure[0]!) <= figure[0]!.height / 2) continue
      // The figure's own edges, with a sign before its first digit.
      const range = document.createRange()
      range.selectNodeContents(amount)
      const line = [...range.getClientRects()].filter((r) => r.width > 0 && Math.abs(middle(r) - middle(figure[0]!)) < figure[0]!.height / 2)
      const left = Math.min(...line.map((r) => r.left))
      const right = Math.max(...figure.map((r) => r.right))
      const off = Math.min(Math.abs(Math.min(...code.map((r) => r.left)) - left), Math.abs(Math.max(...code.map((r) => r.right)) - right))
      // A word after the code on its line ("EUR left") ends where the figure does in its place.
      let lineEnd = Math.max(...code.map((r) => r.right))
      for (let after = amount.parentElement?.nextSibling; after; after = after.nextSibling) {
        const word = document.createRange()
        word.selectNodeContents(after)
        for (const r of word.getClientRects()) if (r.width > 0 && Math.abs(middle(r) - middle(code[0]!)) < code[0]!.height / 2) lineEnd = Math.max(lineEnd, r.right)
      }
      // In a sentence ("(12 341.00" and "EUR" on the next line, or "≈ 12 341.00") the code goes on where the line starts:
      // words stand before the amount, beside it or beside an inline box around it.
      let inSentence = false
      for (let el = amount.parentElement; el && getComputedStyle(el).display === 'inline'; el = el.parentElement)
        for (let before = el.previousSibling; before; before = before.previousSibling)
          inSentence ||= /\S/.test(before.textContent ?? '') && (!(before instanceof Element) || getComputedStyle(before).display.startsWith('inline'))
      if (!inSentence && off > 2 && Math.abs(lineEnd - right) > 2) out.add(text + ' has its code ' + Math.round(off) + ' px off the edge of its figure')
    }
    return { measured: amounts.size, wrong: [...out].slice(0, 12) }
  })
  return { measured, wrong: [...wrong, ...(await coveredAmounts(page))] }
}

// The amounts a box covers, with text or without: each amount is brought to the middle of the window (the page only is
// scrolled, so no box that hides its content moves) and asked what is drawn on top at points across it. A box counts when it
// paints something; one that only takes presses (a stretched link) does not.
async function coveredAmounts(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const [x0, y0] = [window.scrollX, window.scrollY]
    const style = document.createElement('style')
    // A box that lets presses through covers all the same.
    style.textContent = '* { pointer-events: auto !important; scroll-behavior: auto !important }'
    document.head.append(style)
    const clear = (c: string) => c === 'transparent' || /(,|\/)\s*0\)$/.test(c)
    const paints = (e: Element) => {
      if (['IMG', 'svg', 'CANVAS', 'VIDEO', 'INPUT'].includes(e.tagName)) return true
      return [null, '::before', '::after'].some((pseudo) => {
        const s = getComputedStyle(e, pseudo)
        if (pseudo && s.content === 'none') return false
        return !clear(s.backgroundColor) || s.backgroundImage !== 'none' || (parseFloat(s.borderTopWidth) > 0 && !clear(s.borderTopColor) && parseFloat(s.height) < 4)
      })
    }
    const stays = (e: Element) => { for (let p: Element | null = e; p; p = p.parentElement) if (['fixed', 'sticky'].includes(getComputedStyle(p).position)) return true; return false }
    const out = new Set<string>()
    for (const amount of document.querySelectorAll('[data-amount="visual"]')) {
      if (!amount.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue
      // Text for screen readers only is in a 1 px box.
      let forReaders = false
      for (let p = amount.parentElement; p && p !== document.body; p = p.parentElement) {
        const b = p.getBoundingClientRect()
        const d = getComputedStyle(p).display
        if (d !== 'inline' && d !== 'contents' && (b.width <= 1 || b.height <= 1)) forReaders = true
      }
      if (forReaders) continue
      const first = amount.getBoundingClientRect()
      window.scrollTo(x0, window.scrollY + first.top + first.height / 2 - window.innerHeight / 2)
      for (const r of amount.getClientRects()) {
        if (r.width <= 1 || r.height <= 1) continue
        // Every few px, so that a narrow box is not missed.
        const across = Math.ceil(r.width / 8)
        for (let i = 0; i <= across; i++) {
          const x = r.left + 2 + (i * (r.width - 4)) / across
          for (const y of [r.top + r.height * 0.3, r.top + r.height / 2, r.top + r.height * 0.7]) {
            for (const hit of document.elementsFromPoint(x, y)) {
              if (amount.contains(hit) || hit.contains(amount)) break
              // A bar that stays in place while the page scrolls under it covers no amount for good.
              if (stays(hit) && !stays(amount)) continue
              if (paints(hit)) out.add('"' + (amount.textContent ?? '').trim() + '" is covered by ' + hit.tagName.toLowerCase() + '.' + String(hit.getAttribute('class')).slice(0, 60))
            }
          }
        }
      }
    }
    style.remove()
    window.scrollTo(x0, y0)
    return [...out].slice(0, 8)
  })
}

// No text is cut by its own box ("Emergency fu…"): every box that hides what does not fit holds all of its words. `but`
// names what may be cut: text that is not Ledger's own, such as a bank's name for a payee.
export async function expectNothingCut(page: Page, label: string, but: string) {
  const cut = await page.evaluate((but) =>
    [...document.querySelectorAll('body *')]
      .filter((e) => {
        // Text for screen readers only is in a 1 px box.
        if (e.clientWidth <= 2 || !(e.textContent ?? '').trim() || e.matches(but) || !e.checkVisibility()) return false
        const s = getComputedStyle(e)
        const hides = (o: string) => o === 'hidden' || o === 'clip'
        return (hides(s.overflowX) && e.scrollWidth > e.clientWidth + 1) || (hides(s.overflowY) && e.scrollHeight > e.clientHeight + 1)
      })
      .map((e) => (e.textContent ?? '').trim().slice(0, 40) + ' ' + e.scrollWidth + '>' + e.clientWidth), but)
  expect(cut, label + ': cut text').toEqual([])
}

// The session notice's button lies over no words: it stands on a solid strip as wide as the notice, and words that are
// scrolled behind the strip are hidden by it altogether. Returns how many pieces of text are behind it now.
export async function expectNoticeButtonClear(page: Page, label: string) {
  const { behind, wrong } = await page.locator('[data-session-ended]').evaluate((notice) => {
    const strip = notice.querySelector('[data-notice-action]')!
    const button = strip.querySelector('button')!.getBoundingClientRect()
    const s = strip.getBoundingClientRect()
    const n = notice.getBoundingClientRect()
    const wrong: string[] = []
    let behind = 0
    const walker = document.createTreeWalker(notice, NodeFilter.SHOW_TEXT)
    for (let t = walker.nextNode(); t; t = walker.nextNode()) {
      if (strip.contains(t)) continue
      const range = document.createRange()
      range.selectNodeContents(t)
      for (const r of range.getClientRects()) {
        if (r.bottom <= s.top + 0.5 || r.top >= s.bottom - 0.5) {
          if (r.bottom > button.top + 0.5 && r.top < button.bottom - 0.5) wrong.push('beside the strip: ' + t.textContent)
          continue
        }
        behind++
        const y = (Math.max(r.top, s.top) + Math.min(r.bottom, s.bottom)) / 2
        if (y > window.innerHeight) continue
        for (const x of [r.left + 1, (r.left + r.right) / 2, r.right - 1]) if (!strip.contains(document.elementFromPoint(x, y))) wrong.push('not hidden: ' + t.textContent)
      }
    }
    // An opaque colour computes to rgb(), one with an alpha to rgba() or a slash.
    const fill = getComputedStyle(strip).backgroundColor
    if (behind > 0 && !/^rgb\([^/]*\)$/.test(fill)) wrong.push('the strip is not solid: ' + fill)
    if (behind > 0 && s.width < n.width - 5) wrong.push('the strip is narrower than the notice')
    return { behind, wrong }
  })
  expect(wrong, label).toEqual([])
  return behind
}
