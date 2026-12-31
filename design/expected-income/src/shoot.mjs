// node design/expected-income/src/shoot.mjs [screen ...]  ->  captures/<screen>-<width>-<theme>.png (whole page) and checks.
// PAGE_FOLD=1 captures the first screenful only. Checks: axe (WCAG A and AA), sideways overflow, cut text.
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { mkdirSync, readdirSync } from 'node:fs'
const here = fileURLToPath(new URL('.', import.meta.url)), need = createRequire(here + '../../../web/package.json')
const { chromium } = need('@playwright/test'), axePath = createRequire(need.resolve('@axe-core/playwright')).resolve('axe-core/axe.min.js')
const dist = here + '../dist/', out = here + '../captures/'
mkdirSync(out, { recursive: true })
const names = process.argv.slice(2).length ? process.argv.slice(2) : readdirSync(dist).filter((f) => f.endsWith('.html')).map((f) => f.slice(0, -5))
const b = await chromium.launch({ args: (process.env.E2E_CHROMIUM_ARGS || '--no-sandbox --disable-gpu --disable-dev-shm-usage --no-zygote').split(' ') })
const problems = []
await Promise.all([[1440, 900], [390, 844]].map(async ([w, h]) => {
  for (const theme of ['light', 'dark']) {
    const p = await b.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: w === 390 ? 2 : 1 })
    for (const n of names) {
      await p.goto('file://' + dist + n + '.html')
      await p.evaluate(async (t) => { document.documentElement.dataset.theme = t; await document.fonts.ready }, theme)
      const id = n + '-' + w + '-' + theme
      const bad = await p.evaluate(() => {
        const r = [], doc = document.scrollingElement
        if (doc.scrollWidth > innerWidth) r.push('sideways ' + doc.scrollWidth)
        for (const e of document.querySelectorAll('.truncate, [data-chip], button, h1, h2, h3, [data-whole]')) if (e.getClientRects().length && e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== 'inline') r.push('cut: ' + e.textContent.trim().slice(0, 50))
        for (const e of document.querySelectorAll('select')) { const c = document.createElement('canvas').getContext('2d'), s = getComputedStyle(e); c.font = s.font; if (c.measureText(e.selectedOptions[0]?.text ?? '').width > e.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight)) r.push('cut choice: ' + e.value) }
        // Hidden amounts: no figure with two decimals may be left anywhere, also not in a label.
        if (location.pathname.includes('amounts-hidden')) for (const m of document.body.innerHTML.replace(/<svg.*?<\/svg>|style="[^"]*"/g, '').match(/\d\.\d\d\b(?!rem)/g) ?? []) r.push('amount shown: ' + m)
        return r
      })
      await p.addScriptTag({ path: axePath })
      const v = await p.evaluate(async () => (await axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag22aa'] })).violations.flatMap((x) => x.nodes.slice(0, 4).map((k) => x.id + ' ' + k.target + ' ' + (k.any[0]?.message ?? '').slice(0, 130))))
      for (const x of [...bad, ...v]) problems.push(id + ': ' + x)
      // A dialog or a menu is captured as one screenful; any other page whole, in a window as tall as the page.
      const tall = await p.evaluate(() => ([...document.querySelectorAll('[role=dialog], [data-anchor]')].some((e) => e.getClientRects().length) ? 0 : document.scrollingElement.scrollHeight))
      if (tall > h && !process.env.PAGE_FOLD) await p.setViewportSize({ width: w, height: tall })
      await p.screenshot({ path: out + id + '.png' })
      await p.setViewportSize({ width: w, height: h })
    }
    await p.close()
  }
}))
await b.close()
console.log(problems.length ? problems.join('\n') : 'no problems in ' + names.length * 4 + ' captures')