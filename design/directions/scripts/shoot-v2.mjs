// Renders the spec v2 screens (direction B) at 1440x900 and 390x844 in both themes, and runs axe colour-contrast.
// Usage: node scripts/shoot-v2.mjs <outDir> [baseURL] [filter]
import { chromium } from '@playwright/test';
import { mkdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const axeSource = await readFile(require.resolve('axe-core/axe.min.js'), 'utf8');
const out = process.argv[2];
const base = process.argv[3] || 'http://127.0.0.1:4179/';
const filter = process.argv[4] || '';
const screens = ['home', 'accounts', 'account', 'transactions', 'month', 'matches'];
await mkdir(out, { recursive: true });
const args = ['--single-process', '--no-zygote', '--no-sandbox'];
let failures = 0;
for (const s of screens) for (const [w, h] of [[1440, 900], [390, 844]]) for (const t of ['light', 'dark']) {
  const name = s + '-' + w + '-' + t;
  if (filter && !name.includes(filter)) continue;
  const browser = await chromium.launch({ args });
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: w < 500 ? 2 : 1, colorScheme: t });
  const page = await ctx.newPage();
  await page.goto(base + '?v=2&s=' + s + '&theme=' + t, { waitUntil: 'networkidle' });
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: out + '/' + name + '.png' });
  await page.screenshot({ path: out + '/full/' + name + '-full.png', fullPage: true });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  await page.addScriptTag({ content: axeSource });
  const res = await page.evaluate(() => window.axe.run(document, { runOnly: ['color-contrast'] }));
  const nodes = res.violations.flatMap((v) => v.nodes);
  failures += nodes.length;
  console.log(name, 'overflow', overflow, nodes.length ? 'contrast ' + nodes.length + ' ' + nodes.slice(0, 3).map((n) => n.target.join(' ') + ' ' + (n.any[0] && n.any[0].message || '')).join(' | ') : 'contrast ok');
  await browser.close();
}
console.log('total contrast issues:', failures);
