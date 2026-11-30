// Checks the screenshots against the pages and the inventory (docs/SCREENSHOTS.md); runs as part of `pnpm build`.
// It fails when:
//   - a page shows a screenshot whose light or dark file is missing;
//   - a page uses a screenshot that is not in the inventory;
//   - a <Shot> has alt text under 10 characters;
//   - the inventory marks a row `current` but its files are missing;
//   - the inventory lists a screenshot that no page shows.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const site = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const shots = join(site, 'public/screenshots')
const inventory = readFileSync(join(site, '../docs/SCREENSHOTS.md'), 'utf8')
const errors = []

const listed = new Map()
for (const m of inventory.matchAll(/^\|\s*`([a-z0-9-]+)`\s*\|.*\|\s*([a-z-]+)\s*\|\s*$/gm)) listed.set(m[1], m[2])

const used = new Map()
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walk(p)
    else if (name.endsWith('.md') && name !== 'README.md') {
      const text = readFileSync(p, 'utf8')
      for (const m of text.matchAll(/<Shot\b([^>]*?)\/>/gs)) {
        const attrs = m[1]
        const shot = /name="([^"]+)"/.exec(attrs)?.[1]
        const alt = /alt="([^"]*)"/.exec(attrs)?.[1] ?? ''
        const where = relative(site, p)
        const full = /full="([^"]+)"/.exec(attrs)?.[1]
        if (full) {
          used.set(full, where)
          if (!listed.has(full)) errors.push(where + ': screenshot "' + full + '" is not in docs/SCREENSHOTS.md')
          for (const theme of ['light', 'dark']) if (!existsSync(join(shots, full + '-' + theme + '.webp'))) errors.push(where + ': ' + full + '-' + theme + '.webp is missing')
        }
        if (!shot) errors.push(where + ': a <Shot> has no name')
        else {
          used.set(shot, where)
          if (alt.length < 10) errors.push(where + ': <Shot name="' + shot + '"> has alt text under 10 characters')
          if (!listed.has(shot)) errors.push(where + ': screenshot "' + shot + '" is not in docs/SCREENSHOTS.md')
          for (const theme of ['light', 'dark']) if (!existsSync(join(shots, shot + '-' + theme + '.webp'))) errors.push(where + ': ' + shot + '-' + theme + '.webp is missing')
        }
      }
    }
  }
}
walk(site)

for (const [shot, status] of listed) {
  if (!used.has(shot)) errors.push('docs/SCREENSHOTS.md lists "' + shot + '" but no page shows it')
  if (status === 'current') for (const theme of ['light', 'dark']) if (!existsSync(join(shots, shot + '-' + theme + '.webp'))) errors.push('docs/SCREENSHOTS.md marks "' + shot + '" current but ' + shot + '-' + theme + '.webp is missing')
}

if (errors.length) {
  console.error('check-shots failed:\n  ' + errors.join('\n  '))
  process.exit(1)
}
console.log('check-shots: ' + used.size + ' screenshots used, ' + listed.size + ' inventoried')
