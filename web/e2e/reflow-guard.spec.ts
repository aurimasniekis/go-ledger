import { expect, test } from './fixtures'
import { amountsNotWhole } from './reflow'

// The guard of e2e/reflow.ts on made-up markup: what it has to catch, and what it has to leave alone. No server is used.
const amount = '<span data-amount="visual">12 345 678.00 EUR</span>'
const cases: [string, string, RegExp | null][] = [
  ['a whole amount', '<p>' + amount + '</p>', null],
  ['cut at its side', '<div style="width:60px;overflow:hidden;white-space:nowrap">' + amount + '</div>', /is cut by/],
  ['cut from below', '<div style="height:10px;overflow:hidden">' + amount + '</div>', /cut from above or below/],
  ['cut from above', '<div style="height:20px;overflow:hidden"><div style="margin-top:-10px">' + amount + '</div></div>', /cut from above or below/],
  ['covered by a box without text', '<p>' + amount + '</p><div style="position:absolute;top:0;left:40px;width:30px;height:80px;background:#888"></div>', /is covered by/],
  ['covered by a box that lets presses through', '<p>' + amount + '</p><div style="position:absolute;inset:0;pointer-events:none;background:#888"></div>', /is covered by/],
  ['under a stretched link that paints nothing', '<p>' + amount + '</p><a href="#x" style="position:absolute;inset:0"></a>', null],
  ['past its card', '<div style="width:60px;border:1px solid;border-radius:16px;white-space:nowrap;margin-left:8px;padding-left:180px">' + amount + '</div>', /runs out of its card/],
  ['a figure on two lines', '<p style="width:100px;font-size:20px"><span data-amount="visual">12 341 562.40 EUR</span></p>', /figure on two lines/],
  ['a code under its figure', '<p><span data-amount="visual">12 341 562.40<br>EUR</span></p>', null],
  ['a code under the end of its figure', '<p style="width:200px;text-align:right"><span data-amount="visual">12 341 562.40<br>EUR</span></p>', null],
  ['a code a few pixels off its figure', '<p><span data-amount="visual">12 341 562.40<br><span style="margin-left:6px">EUR</span></span></p>', /px off the edge/],
  ['past a small box', '<div style="width:120px;border:1px solid;border-radius:16px;white-space:nowrap;margin-left:8px;padding-left:40px">' + amount + '</div>', /runs out of its card/],
  ['a code split over two lines', '<p><span data-amount="visual">12 341 562.40 KW<br>D</span></p>', /code split/],
  ['a minus sign alone on a line', '<p><span data-amount="visual">−<br>12 341 562.40 EUR</span></p>', /figure on two lines/],
  ['a code far off its figure', '<p><span data-amount="visual">12 341 562.40<br><span style="margin-left:40px">EUR</span></span></p>', /px off the edge/],
  ['a code under the sign of an approximation', '<p><span>≈ </span><span><span data-amount="visual">12 341 562.40<br>EUR</span></span></p>', null],
  ['a code and a word under the end of its figure', '<p style="width:200px;text-align:right"><span><span data-amount="visual">12 341 562.40<br>EUR</span></span> left</p>', null],
  ['a code far down a sentence', '<p><span>planned · </span><span><span><span data-amount="visual">12 341 562.40<br>EUR</span></span> paid</span></p>', null],
  ['text for screen readers only', '<div style="width:1px;height:1px;overflow:hidden">' + amount + '</div><div style="height:80px;background:#888"></div>', null],
]

for (const [name, body, found] of cases)
  test('the amount guard: ' + name, async ({ page }) => {
    await page.setContent('<body style="margin:0;font:16px/24px sans-serif">' + body + '</body>')
    const { wrong } = await amountsNotWhole(page)
    if (found) expect(wrong.join('; ')).toMatch(found)
    else expect(wrong).toEqual([])
  })
