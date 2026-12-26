import type { Locator, Page } from '@playwright/test'

export type Box = { x: number; y: number; width: number; height: number }

/**
 * The boxes of several elements, read in one page.evaluate: one layout, so that a notice that appears, a scroll or a move
 * between two reads cannot put the boxes out of step. Read one after the other (two boundingBox calls), a 16 px move
 * between them made a gap of -12 px where at least 4 was expected. An element that is
 * not on the page, hidden or replaced meanwhile throws.
 */
export async function boxesTogether<T extends Locator[]>(page: Page, ...locators: T): Promise<{ [K in keyof T]: Box }> {
  const handles = await Promise.all(locators.map((l) => l.elementHandle()))
  try {
    return (await page.evaluate((els) =>
      els.map((el) => {
        // Hidden, or replaced since it was found: its box would read as zeros.
        if (!el || el.getClientRects().length === 0) throw new Error('an element is not drawn on the page')
        const r = el.getBoundingClientRect()
        return { x: r.x, y: r.y, width: r.width, height: r.height }
      }), handles)) as { [K in keyof T]: Box }
  } finally {
    await Promise.all(handles.map((h) => h?.dispose()))
  }
}
