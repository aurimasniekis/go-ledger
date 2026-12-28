// node design/understand-money/src/pairs.mjs  ->  captures/pairs/<screen>-<width>.png, light and dark side by side, for a review.
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { mkdirSync, readdirSync } from 'node:fs'
const here = fileURLToPath(new URL('.', import.meta.url)), cap = here + '../captures/', need = createRequire(here + '../../../web/package.json')
const { chromium } = need('@playwright/test')
mkdirSync(cap + 'pairs', { recursive: true })
const b = await chromium.launch({ args: (process.env.E2E_CHROMIUM_ARGS || '--no-sandbox --disable-gpu --disable-dev-shm-usage --no-zygote').split(' ') })
const p = await b.newPage()
await p.goto('file://' + here + '../dist/1a-transactions.html')
for (const f of readdirSync(cap).filter((n) => n.endsWith('-light.png'))) {
  await p.evaluate(async ([l, d]) => {
    document.head.innerHTML = '<style>body{margin:0;background:#8a94a3;display:inline-flex;gap:16px;align-items:start}img{display:block}</style>'
    document.body.innerHTML = '<img src="' + l + '"><img src="' + d + '">'
    await Promise.all([...document.images].map((i) => i.decode()))
  }, [f, f.replace('-light', '-dark')].map((n) => '../captures/' + n))
  const box = await p.evaluate(() => ({ width: document.body.offsetWidth, height: document.body.offsetHeight }))
  await p.setViewportSize(box)
  await p.screenshot({ path: cap + 'pairs/' + f.replace('-light', '') })
}
await b.close()
