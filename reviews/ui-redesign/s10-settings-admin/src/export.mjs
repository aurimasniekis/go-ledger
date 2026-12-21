// Writes every mock as one static page plus a shared stylesheet: node export.mjs <scratch web dir> <base url> <html dir> <a|b|c>
import { createRequire } from 'node:module'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const [webDir, base, out, group] = process.argv.slice(2)
const { chromium } = createRequire(join(resolve(webDir), 'package.json'))('@playwright/test')
const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'shoot.mjs'), 'utf8')
const S = '/admin/settings'
const JOBS = new Function('S', 'return ' + src.slice(src.indexOf('const JOBS = ') + 13, src.indexOf('\nconst jobs =')))(S)
mkdirSync(out, { recursive: true })
const browser = await chromium.launch({ args: (process.env.SM_CHROMIUM_ARGS ?? '').split(' ').filter(Boolean) })
let css = ''
for (const [name, path] of JOBS[group]) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  await page.clock.setFixedTime(new Date('2026-12-21T18:10:00Z'))
  await page.goto(base + path)
  await page.locator('main h1').waitFor()
  await page.waitForTimeout(300)
  const r = await page.evaluate(() => {
    for (const e of document.querySelectorAll('input')) { if (e.type === 'checkbox' || e.type === 'radio') e.toggleAttribute('checked', e.checked); else e.setAttribute('value', e.value) }
    for (const e of document.querySelectorAll('textarea')) e.textContent = e.value
    for (const e of document.querySelectorAll('option')) e.toggleAttribute('selected', e.selected)
    const css = [...document.querySelectorAll('style')].map((s) => s.textContent).sort((a, b) => b.length - a.length)[0]
    for (const e of document.querySelectorAll('script, style, link')) e.remove()
    for (const a of document.querySelectorAll('a[href]')) a.setAttribute('href', '#')
    return { css, title: document.title, body: document.body.outerHTML }
  })
  await page.close()
  css = r.css
  writeFileSync(join(out, name + '.html'), '<!doctype html>\n<html lang="en">\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>' + r.title + '</title>\n<link rel="stylesheet" href="mock.css">\n<script>document.documentElement.dataset.theme = new URLSearchParams(location.search).get("theme") === "dark" ? "dark" : "light"</script>\n' + r.body + '\n</html>\n')
}
css = css.replace(/url\((["']?)[^)"']*node_modules\//g, 'url($1../../../../web/node_modules/')
writeFileSync(join(out, 'mock.css'), css)
await browser.close()
console.log(JOBS[group].length + ' pages')
