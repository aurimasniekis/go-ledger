// Captures the mocks: node shoot.mjs <scratch web dir> <base url> <out dir> <a|b|c> [name filter]
import { createRequire } from 'node:module'
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'

const [webDir, base, out, group, filter] = process.argv.slice(2)
const { chromium } = createRequire(join(resolve(webDir), 'package.json'))('@playwright/test')
const S = '/admin/settings'
// [name, address, options]: large also captures 320 px at 200 % text; end also captures the page scrolled to its end.
const JOBS = {
  a: [
    ['index', S, { large: true }], ['index-exceptions', S + '?state=exceptions'],
    ['group-banking', S + '/banking', { large: true }], ['group-banking-unsaved', S + '/banking?state=unsaved', { large: true, end: true }],
    ['group-banking-invalid', S + '/banking?state=invalid', { end: true }], ['group-banking-readonly', S + '/banking?state=readonly'],
    ['group-reporting', S + '/reporting'], ['group-rates', S + '/rates'], ['group-auth', S + '/auth'], ['group-oidc', S + '/oidc'],
    ['group-merchant-enrichment', S + '/merchant_enrichment'], ['group-pulse', S + '/pulse'], ['group-pulse-failed', S + '/pulse?state=failed'],
    ['group-mcp', S + '/mcp'], ['group-logging', S + '/logging'], ['group-alerts', S + '/alerts'],
    ['group-oidc-steps', S + '/oidc?state=steps'],
    ['sheet-secret', S + '/oidc?state=secret', { large: true, end: true }],
    ['purposes', S + '/purposes'], ['purposes-readonly', S + '/purposes?state=readonly'], ['deployment', S + '/deployment'],
  ],
  b: [
    ['decisions-providers', '/settings/decisions'], ['decisions-providers-exception', '/settings/decisions?state=exceptions'], ['decisions-tasks', '/settings/decisions?tab=tasks'], ['decisions-consents', '/settings/decisions?tab=consents'],
    ['decisions-readonly', '/settings/decisions?state=readonly'],
    ['sheet-provider', '/settings/decisions?sheet=provider'], ['sheet-task', '/settings/decisions?tab=tasks&sheet=task', { large: true, end: true }], ['sheet-consent', '/settings/decisions?tab=consents&sheet=consent', { end: true }],
    ['bank-applications', '/admin/bank-applications'], ['bank-applications-exceptions', '/admin/bank-applications?state=exceptions'], ['bank-applications-readonly', '/admin/bank-applications?state=readonly'],
    ['sheet-application', '/admin/bank-applications?sheet=detail'], ['sheet-application-edit', '/admin/bank-applications?sheet=edit', { end: true }],
    ['rates', '/rates'], ['rates-stale', '/rates?state=stale'], ['rates-off', '/rates?state=off'], ['rates-readonly', '/rates?state=readonly'],
  ],
  c: [
    ['users', '/admin/users', { large: true }], ['users-readonly', '/admin/users?state=readonly'], ['users-menu', '/admin/users?state=menu'], ['sheet-user', '/admin/users?sheet=user'],
    ['roles', '/admin/roles'], ['tokens-all', '/admin/tokens'], ['tokens-all-readonly', '/admin/tokens?state=readonly'], ['tokens-yours', '/account/tokens'], ['sheet-token', '/account/tokens?sheet=token', { large: true, end: true }],
    ['security', '/account/security'], ['security-off', '/account/security?state=off'], ['sheet-password', '/account/security?sheet=password'], ['sessions', '/account/sessions', { large: true }], ['sessions-reader', '/account/sessions?role=reader'], ['sessions-confirm', '/account/sessions?state=confirm'], ['sessions-one', '/account/sessions?state=one'],
  ],
}
const jobs = JOBS[group].filter(([n]) => !filter || new RegExp(filter).test(n))
mkdirSync(out, { recursive: true })
const browser = await chromium.launch({ args: (process.env.SM_CHROMIUM_ARGS ?? '').split(' ').filter(Boolean) })
const metricsFile = join(out, '..', 'metrics.json')
const metrics = existsSync(metricsFile) ? JSON.parse(readFileSync(metricsFile, 'utf8')) : {}
const problems = []

const probe = () => {
  const root = document.scrollingElement
  const vw = root.clientWidth
  const inScroller = (e) => { for (let p = e.parentElement; p; p = p.parentElement) if (/auto|scroll|hidden/.test(getComputedStyle(p).overflowX)) return true; return false }
  const spill = [...document.querySelectorAll('body *')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.right > vw + 1 && !inScroller(e) && !e.closest('.sr-only') }).slice(0, 4).map((e) => e.tagName + ' ' + (e.textContent ?? '').trim().slice(0, 40))
  // Text that runs out of its own chip, button or cell, sideways or down.
  const cut = [...document.querySelectorAll('main [data-chip], main button, main td, main th, main dd, main li p, [role=dialog] [data-chip], [role=dialog] button, [role=dialog] p')].filter((e) => e.offsetWidth > 0 && !e.closest('.sr-only') && !e.classList.contains('sr-only') && getComputedStyle(e).position !== 'absolute' && (e.scrollWidth > e.clientWidth + 1 && e.clientWidth > 0 && getComputedStyle(e).display !== 'inline')).slice(0, 4).map((e) => e.tagName + ' ' + (e.textContent ?? '').trim().slice(0, 40))
  const dialog = document.querySelector('[role=dialog]')
  return { height: root.scrollHeight, overflowX: root.scrollWidth - vw, dialogOverflowX: dialog ? dialog.scrollWidth - dialog.clientWidth : 0, spill, cut, currentPages: [...document.querySelectorAll('[data-shell-after-title] [aria-current=page]')].map((e) => e.textContent.trim()) }
}
const VARIANTS = [[1440, 900, 100], [390, 844, 100], [320, 844, 200]]
async function run([name, path, opt = {}], [w, h, text], theme) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: theme, reducedMotion: 'reduce' })
  const page = await ctx.newPage()
  page.on('pageerror', (e) => problems.push(name + ': ' + e.message))
  await page.clock.setFixedTime(new Date('2026-12-21T18:10:00Z'))
  await page.addInitScript(([t, size]) => {
    localStorage.setItem('ledger.theme', t)
    if (size !== 100) document.addEventListener('DOMContentLoaded', () => { const s = document.createElement('style'); s.textContent = 'html { font-size: ' + size + '% }'; document.head.append(s) })
  }, [theme, text])
  await page.goto(base + path)
  await page.locator('main h1').waitFor()
  await page.locator(w >= 1024 ? '[data-shell=rail]' : '[data-shell=tabs]').waitFor()
  await page.evaluate(() => document.fonts.ready)
  await page.waitForTimeout(250)
  const id = [name, w, ...(text === 100 ? [] : [text]), theme].join('-')
  const m = await page.evaluate(probe)
  await page.screenshot({ path: join(out, id + '.png') })
  const sheet = await page.locator('[role=dialog]').count()
  if (opt.end) {
    if (sheet) {
      await page.evaluate(() => { for (const e of [document.querySelector('[role=dialog]'), document.querySelector('[data-sheet-body]')]) if (e) e.scrollTop = e.scrollHeight })
      m.footerClear = await page.evaluate(() => { const f = document.querySelector('[data-sheet-footer]')?.getBoundingClientRect(); const last = document.querySelector('[data-sheet-body]').lastElementChild.getBoundingClientRect(); return f ? Math.round(f.top - last.bottom) : null })
    } else {
      await page.evaluate(() => window.scrollTo(0, document.scrollingElement.scrollHeight))
      m.barClear = await page.evaluate(() => {
        const b = document.querySelector('[data-unsaved-bar]')?.getBoundingClientRect()
        const rows = [...document.querySelectorAll('main form li')]
        const tabs = document.querySelector('[data-shell=tabs]')?.getBoundingClientRect()
        return b ? { lastFieldToBar: Math.round(b.top - rows.at(-1).getBoundingClientRect().bottom), barToTabs: tabs?.height ? Math.round(tabs.top - b.bottom) : null } : null
      })
    }
    await page.waitForTimeout(80)
    await page.screenshot({ path: join(out, id + '-end.png') })
    await page.evaluate(() => window.scrollTo(0, 0))
  }
  if (!sheet && m.height > h + 24) {
    await page.setViewportSize({ width: w, height: m.height })
    await page.waitForTimeout(120)
    await page.screenshot({ path: join(out, id + '-full.png') })
  }
  metrics[id] = m
  if (m.overflowX > 0 || m.dialogOverflowX > 0 || m.spill.length || m.cut.length) problems.push(id + ': ' + JSON.stringify({ x: m.overflowX, d: m.dialogOverflowX, spill: m.spill, cut: m.cut }))
  if (m.currentPages.length > 1) problems.push(id + ': current pages ' + m.currentPages.join(', '))
  await ctx.close()
}
const queue = jobs.flatMap((j) => VARIANTS.filter((v) => v[2] === 100 || j[2]?.large).flatMap((v) => ['light', 'dark'].map((t) => () => run(j, v, t))))
const total = queue.length
await Promise.all(Array.from({ length: 8 }, async () => { while (queue.length) await queue.shift()().catch((e) => problems.push(String(e.message).slice(0, 300))) }))
await browser.close()
writeFileSync(metricsFile, JSON.stringify(Object.fromEntries(Object.entries(metrics).sort()), null, 1) + '\n')
console.log(total + ' runs; ' + problems.length + ' problems\n' + problems.join('\n'))
