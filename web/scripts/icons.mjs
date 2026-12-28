// Renders the PNG and ICO icons in public/ from public/favicon.svg with Playwright's Chromium:
//   cd web && node scripts/icons.mjs
// E2E_CHROMIUM_ARGS (space-separated) adds launch arguments, as for hosts without Chromium's sandbox.
import { readFileSync, writeFileSync } from 'node:fs'
import { chromium } from '@playwright/test'

const pub = new URL('../public/', import.meta.url)
const mark = readFileSync(new URL('favicon.svg', pub), 'utf8')
const inner = mark.slice(mark.indexOf('>') + 1, mark.lastIndexOf('</svg>'))
const tile = /<rect width="64" height="64" rx="14" fill="(#[0-9a-f]+)"\/>/
const colour = mark.match(tile)[1]
const svg = (body) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">${body}</svg>`

// iOS and maskable icons are cut to shape by the system: opaque to the corners, no rounding of their own.
const square = `<rect width="64" height="64" fill="${colour}"/>`
const apple = svg(inner.replace(tile, square))
// The maskable safe zone is a circle of radius 40 %. The mark spans y 5..53, so it is centred, then scaled into it.
const maskable = svg(`${square}<g transform="translate(32 32) scale(0.82) translate(-32 -29)">${inner.replace(tile, '')}</g>`)

const browser = await chromium.launch({ args: (process.env.E2E_CHROMIUM_ARGS ?? '').split(' ').filter(Boolean) })
const page = await browser.newPage()
async function png(source, size) {
  await page.setViewportSize({ width: size, height: size })
  await page.setContent(`<style>body{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${source}`)
  return page.screenshot({ omitBackground: true })
}
for (const [name, source, size] of [
  ['apple-touch-icon.png', apple, 180],
  ['icon-192.png', mark, 192],
  ['icon-512.png', mark, 512],
  ['icon-maskable-512.png', maskable, 512],
]) writeFileSync(new URL(name, pub), await png(source, size))

// favicon.ico: an ICO directory followed by the 16 and 32 px PNGs.
const sizes = [16, 32]
const images = []
for (const size of sizes) images.push(await png(mark, size))
const head = Buffer.alloc(6 + 16 * sizes.length)
head.writeUInt16LE(1, 2)
head.writeUInt16LE(sizes.length, 4)
let offset = head.length
images.forEach((image, i) => {
  const at = 6 + 16 * i
  head.writeUInt8(sizes[i], at)
  head.writeUInt8(sizes[i], at + 1)
  head.writeUInt16LE(1, at + 4)
  head.writeUInt16LE(32, at + 6)
  head.writeUInt32LE(image.length, at + 8)
  head.writeUInt32LE(offset, at + 12)
  offset += image.length
})
writeFileSync(new URL('favicon.ico', pub), Buffer.concat([head, ...images]))
await browser.close()
