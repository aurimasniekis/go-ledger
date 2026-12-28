// Renders every direction x screen x width x theme with Playwright into shots/, and runs axe-core's
// colour-contrast rule on each render. Usage: node scripts/shoot.mjs [baseURL] [filter] [fullPageDir]
import { chromium } from '@playwright/test';
import { mkdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const axeSource = await readFile(require.resolve('axe-core/axe.min.js'), 'utf8');
const base = process.argv[2] || 'http://127.0.0.1:4178/';
const filter = process.argv[3] || '';
const fullDir = process.argv[4] || '';
const dirs = ['a', 'b', 'c'];
const screens = ['home', 'accounts', 'transactions'];
const sizes = [[1440, 900], [390, 844]];
const themes = ['light', 'dark'];
const out = new URL('../shots/', import.meta.url).pathname;
await mkdir(out, { recursive: true });
if (fullDir) await mkdir(fullDir, { recursive: true });

// This sandbox needs a single-process Chromium, and a fresh browser per context.
const args = ['--single-process', '--no-zygote', '--no-sandbox'];
let failures = 0;
for (const d of dirs) for (const s of screens) for (const [w, h] of sizes) for (const t of themes) {
  const name = `${d}-${s}-${w}-${t}`;
  if (filter && !name.includes(filter)) continue;
  const browser = await chromium.launch({ args });
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: w < 500 ? 2 : 1, colorScheme: t });
  const page = await ctx.newPage();
  await page.goto(`${base}?d=${d}&s=${s}&theme=${t}`, { waitUntil: 'networkidle' });
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: out + name + '.png' });
  if (fullDir) await page.screenshot({ path: `${fullDir}/${name}-full.png`, fullPage: true });
  await page.addScriptTag({ content: axeSource });
  const res = await page.evaluate(() => window.axe.run(document, { runOnly: ['color-contrast'] }));
  const nodes = res.violations.flatMap((v) => v.nodes);
  if (nodes.length) failures += nodes.length;
  console.log(name, nodes.length ? 'contrast issues: ' + nodes.length + ' ' + nodes.slice(0, 3).map((n) => n.target.join(' ') + ' ' + (n.any[0]?.message || '')).join(' | ') : 'contrast ok');
  await browser.close();
}
console.log('total contrast issues:', failures);
process.exitCode = failures ? 1 : 0;
