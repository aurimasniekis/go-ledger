import type { Locator, Page } from '@playwright/test'
import { expect } from './fixtures'

/**
 * The design system's focus ring (2 px, offset 2 px, the ring colour) on an element the page itself gave the focus after a
 * key press: drawn, and whole in a screenshot, so a ring cut by a card or a scrolling box fails. Checked at 1440x900 and
 * 390x844 in both themes (`sizes` for a page that lays itself out again between the two); FOCUS_RING_SHOTS_DIR, when set, receives a capture of each. The viewport is put back after it.
 */
export async function expectFocusRing(page: Page, target: Locator, name: string, sizes = [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  const before = page.viewportSize()!
  const dir = process.env.FOCUS_RING_SHOTS_DIR
  for (const size of sizes) {
    await page.setViewportSize(size)
    for (const theme of ['light', 'dark'] as const) {
      const label = [name, size.width, theme].join('-')
      await page.emulateMedia({ colorScheme: theme })
      await expect(target, label).toBeFocused()
      await target.evaluate((e) => e.scrollIntoView({ block: 'center' }))
      await page.mouse.move(0, 0)
      await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished)))
      const look = await target.evaluate((e) => {
        const s = getComputedStyle(e)
        const b = e.getBoundingClientRect()
        return { style: s.outlineStyle, width: parseFloat(s.outlineWidth), offset: parseFloat(s.outlineOffset), color: s.outlineColor, radius: parseFloat(s.borderTopLeftRadius), x: b.x, y: b.y, w: b.width, h: b.height }
      })
      expect({ style: look.style, width: look.width, offset: look.offset }, label + ': the ring').toEqual({ style: 'solid', width: 2, offset: 2 })
      const png = (await page.screenshot({ scale: 'css', ...(dir ? { path: `${dir}/${label}.png` } : {}) })).toString('base64')
      const seen = await page.evaluate(async ({ png, look }) => {
        const img = new Image()
        img.src = 'data:image/png;base64,' + png
        await img.decode()
        const c = document.createElement('canvas')
        c.width = img.width
        c.height = img.height
        const g = c.getContext('2d')!
        const rgb = (x: number, y: number) => [...g.getImageData(Math.floor(x), Math.floor(y), 1, 1).data.slice(0, 3)]
        g.fillStyle = look.color
        g.fillRect(0, 0, 1, 1)
        const ring = rgb(0, 0)
        g.drawImage(img, 0, 0)
        const lum = (p: number[]) => p.map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i]!, 0)
        const contrast = (a: number[], b: number[]) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05)
        const { x, y, w, h, radius: r } = look
        // The middle of the ring, this far outside the box: along each side and in each corner (on its arc where rounded).
        const d = look.offset + look.width / 2
        const corner = r > 2 ? r - (r + d) * Math.SQRT1_2 : -d
        // A corner is anti-aliased and the sample rounds to a pixel, so there the pixels beside it count too.
        const points: [string, [number, number], ...[number, number][]][] = ([['top left', 0, 0], ['top right', 1, 0], ['bottom left', 0, 1], ['bottom right', 1, 1]] as const).map(([at, right, low]) => {
          const [px, py] = [right ? x + w - corner : x + corner, low ? y + h - corner : y + corner]
          return [at, [px, py], [px - 1, py], [px + 1, py]]
        })
        for (const f of [0.25, 0.5, 0.75]) {
          const across = x + r + (w - 2 * r) * f
          const down = y + Math.min(r, h / 2) + Math.max(h - 2 * r, 0) * f
          points.push(['top', [across, y - d]], ['bottom', [across, y + h + d]], ['left', [x - d, down]], ['right', [x + w + d, down]])
        }
        const cut = points.filter(([, ...p]) => p.every(([px, py]) => contrast(rgb(px, py), ring) > 1.25)).map(([at, [px, py]]) => at + ' is ' + rgb(px, py).join(',') + ' not ' + ring.join(','))
        // Against what is just outside the ring.
        const beyond = d + look.width / 2 + 1
        return { cut, contrast: Math.min(...[rgb(x - beyond, y + h / 2), rgb(x + w + beyond, y + h / 2)].map((p) => contrast(p, ring))) }
      }, { png, look })
      expect(seen.cut, label + ': the ring is whole').toEqual([])
      expect(seen.contrast, label + ': ring contrast').toBeGreaterThanOrEqual(3)
    }
  }
  await page.setViewportSize(before)
  await page.emulateMedia({ colorScheme: null })
}

/**
 * Where the browser itself left a focused notice (no scrolling done here): it and its 4 px ring are above the phone's tab
 * bar and below the top of the screen. One taller than that room must at least start in it.
 */
export async function expectRingAboveTabBar(page: Page, target: Locator, label: string) {
  await expect(target, label).toBeFocused()
  const bar = page.locator('[data-shell="tabs"]')
  await expect(bar, label + ': the tab bar').toBeVisible()
  await expect
    .poll(async () => {
      const [box, top] = [(await target.boundingBox())!, (await bar.boundingBox())!.y]
      const fits = box.height + 8 <= top
      const seen = box.y >= 4 && (!fits || box.y + box.height + 4 <= top)
      return seen ? 'clear' : `at ${Math.round(box.y)}..${Math.round(box.y + box.height)}, bar at ${Math.round(top)}`
    }, { message: label })
    .toBe('clear')
}
