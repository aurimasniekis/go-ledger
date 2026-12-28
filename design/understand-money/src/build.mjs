// node design/understand-money/src/build.mjs  ->  dist/<screen>.html, one page per screen, both themes by data-theme.
// Tailwind and the fonts come from web/node_modules (pnpm install in web first). Missing icons are fetched from
// Iconify once and kept in icons.json; the app itself loads them through Iconify's React component.
import { readFileSync, writeFileSync, mkdirSync, copyFileSync, readdirSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
const here = fileURLToPath(new URL('.', import.meta.url)), root = here + '../../../', dist = here + '../dist/'
const need = createRequire(createRequire(root + 'web/package.json').resolve('@tailwindcss/vite'))
const { compile } = await import(need.resolve('@tailwindcss/node'))
const { Scanner } = need('@tailwindcss/oxide')
const { SCREENS, iconCache, wanted } = await import('./kit.mjs')
for (const f of readdirSync(here + 'screens').sort()) await import('./screens/' + f)
const { css } = await import('./colours.mjs')
const render = () => Object.fromEntries(Object.entries(SCREENS).map(([n, f]) => [n, f()]))
const pages = render()
const missing = [...wanted].filter((i) => !iconCache[i])
for (const set of new Set(missing.map((i) => i.split(':')[0]))) {
  const names = missing.filter((i) => i.startsWith(set + ':')).map((i) => i.split(':')[1])
  const r = await (await fetch('https://api.iconify.design/' + set + '.json?icons=' + names.join(','))).json()
  for (const n of names) {
    const i = r.icons[n] ?? r.icons[r.aliases?.[n]?.parent]
    if (!i) { console.error('no icon', set + ':' + n); continue }
    iconCache[set + ':' + n] = { body: i.body, w: i.width ?? r.width ?? 24, h: i.height ?? r.height ?? 24 }
  }
}
if (missing.length) {
  writeFileSync(here + 'icons.json', '{\n' + Object.keys(iconCache).sort().map((k) => JSON.stringify(k) + ': ' + JSON.stringify(iconCache[k])).join(',\n') + '\n}\n')
  // Parts made while the modules load were made without these icons: build again from the start.
  execFileSync(process.execPath, [fileURLToPath(import.meta.url)], { stdio: 'inherit' })
  process.exit(0)
}
mkdirSync(dist, { recursive: true })
const fonts = root + 'web/node_modules/@fontsource-variable/inter/files/'
for (const s of ['latin', 'latin-ext']) copyFileSync(fonts + 'inter-' + s + '-wght-normal.woff2', dist + 'inter-' + s + '-wght-normal.woff2')
const app = readFileSync(root + 'web/src/index.css', 'utf8').replaceAll('../node_modules/@fontsource-variable/inter/files/', './').replace("@import 'tailwindcss';", "@import 'tailwindcss' source(none);")
const c = await compile(app + '\n' + css, { base: root + 'web', onDependency() {} })
writeFileSync(dist + 'mock.css', c.build(new Scanner({ sources: [{ base: here, pattern: '**/*.mjs', negated: false }] }).scan()))
for (const [n, html] of Object.entries(pages)) writeFileSync(dist + n + '.html', '<!doctype html>\n<html lang="en" data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>' + n + ' - Ledger mock</title><link rel="stylesheet" href="mock.css"></head><body>' + html + '</body></html>\n')
console.log(Object.keys(pages).join(' '))
