// node design/expected-income/src/build.mjs  ->  dist/<screen>.html, one page per screen, both themes by data-theme.
// Tailwind, the fonts and the icons come from web/node_modules (pnpm install in web first). Nothing is fetched.
import { readFileSync, writeFileSync, mkdirSync, copyFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
const here = fileURLToPath(new URL('.', import.meta.url)), root = here + '../../../', dist = here + '../dist/'
const need = createRequire(createRequire(root + 'web/package.json').resolve('@tailwindcss/vite'))
const { compile } = await import(need.resolve('@tailwindcss/node')), { Scanner } = need('@tailwindcss/oxide')
const { SCREENS } = await import('./kit.mjs')
// An older icon name only leads to its new one.
const drawing = async (name) => {
  const file = root + 'web/node_modules/lucide-react/dist/esm/icons/' + name + '.mjs', now = /from '\.\/([\w-]+)\.mjs'/.exec(readFileSync(file, 'utf8'))
  return now ? drawing(now[1]) : (await import(file)).__iconData.node
}
for (const f of readdirSync(here + 'screens').sort()) await import('./screens/' + f)
const pages = Object.entries(SCREENS).map(([n, f]) => [n, f()]), icons = {}
for (const [, i] of pages.map((p) => p[1]).join('').matchAll(/\{\{([\w-]+)\}\}/g)) icons[i] ??= (await drawing(i)).map(([t, a]) => '<' + t + Object.entries(a).filter(([k]) => k !== 'key').map(([k, v]) => ' ' + k + '="' + v + '"').join('') + '/>').join('')
mkdirSync(dist, { recursive: true })
for (const s of ['latin', 'latin-ext']) copyFileSync(root + 'web/node_modules/@fontsource-variable/inter/files/inter-' + s + '-wght-normal.woff2', dist + 'inter-' + s + '-wght-normal.woff2')
const app = readFileSync(root + 'web/src/index.css', 'utf8').replaceAll('../node_modules/@fontsource-variable/inter/files/', './').replace("@import 'tailwindcss';", "@import 'tailwindcss' source(none);")
const c = await compile(app, { base: root + 'web', onDependency() {} })
writeFileSync(dist + 'mock.css', c.build(new Scanner({ sources: [{ base: here, pattern: '**/*.mjs', negated: false }] }).scan()))
for (const [n, html] of pages) writeFileSync(dist + n + '.html', '<!doctype html>\n<html lang="en" data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>' + n + ' - Ledger mock</title><link rel="stylesheet" href="mock.css"></head><body>' + html.replace(/>([^<>]*\d{4}-\d\d-\d\d[^<>]*)<(?!\/(option|textarea))/g, (m, t) => '>' + t.replace(/\d{4}-\d\d-\d\d/g, '<span class="whitespace-nowrap">$&</span>') + '<').replace(/\{\{([\w-]+)\}\}/g, (m, i) => icons[i]) + '</body></html>\n')
console.log(Object.keys(SCREENS).join(' '))
