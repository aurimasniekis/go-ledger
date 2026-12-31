import { describe, expect, it } from 'vitest'
import { ALL_GRANTS } from '@/test/fake-api'
import { activeArea, documentTitle, moreAreas, phoneTabs, ROUTE_TITLES, visibleAreas } from './nav-model'

// The grants of each role as the server gives them (internal/domain/authz: the administrator holds every grant, the
// read-only role reads every resource that is not admin-only: commitments and organisation).
const ADMIN = [...ALL_GRANTS, 'decisions:read', 'decisions:write', 'rules:read', 'rules:write']
const READ_ONLY = ['commitments:read', 'organisation:read']

describe('navigation per role', () => {
  it('administrator: every area in the rail, Settings at the foot, every page in its area', () => {
    const areas = visibleAreas(ADMIN)
    expect(areas.map((a) => a.label)).toEqual(['Home', 'Month', 'Outlook', 'Spending', 'Accounts', 'Transactions', 'Commitments', 'Review', 'Organise', 'Settings'])
    expect(areas.find((a) => a.key === 'settings')!.foot).toBe(true)
    expect(areas.find((a) => a.key === 'review')!.visiblePages.map((p) => p.label)).toEqual(['Payment matches', 'Suggestions', 'Alerts'])
    expect(areas.find((a) => a.key === 'organise')!.visiblePages.map((p) => p.label)).toEqual(['Categories & labels', 'Merchants', 'Matching rules'])
    expect(areas.find((a) => a.key === 'settings')!.visiblePages.map((p) => p.label)).toEqual([
      'Settings', 'Currency and time zone', 'Account purposes', 'Bank refresh', 'Bank applications', 'Exchange rates', 'Assistant', 'Merchants and logos', 'Other model providers', 'Background jobs', 'Alerts', 'Event publishing',
      'Users', 'Roles', 'Sign-in', 'Single sign-on', 'API tokens', 'MCP access', 'Logging', 'Deployment',
    ])
    expect(phoneTabs(areas).map((a) => a.label)).toEqual(['Home', 'Spending', 'Transactions', 'Month'])
    expect(moreAreas(areas).map((a) => a.label)).toEqual(['Outlook', 'Accounts', 'Commitments', 'Review', 'Organise', 'Settings'])
  })

  it('read-only: no bank areas and no Settings at all; Organise leads to the one page it may read', () => {
    const areas = visibleAreas(READ_ONLY)
    expect(areas.map((a) => a.label)).toEqual(['Home', 'Month', 'Outlook', 'Commitments', 'Review', 'Organise'])
    expect(areas.some((a) => a.key === 'settings' || a.key === 'accounts' || a.key === 'transactions')).toBe(false)
    expect(areas.find((a) => a.key === 'organise')).toMatchObject({ to: '/organisation' })
    expect(areas.find((a) => a.key === 'review')!.visiblePages.map((p) => p.label)).toEqual(['Payment matches'])
    // The hidden tabs' places go to Outlook and Commitments, so a phone still has four tabs and More.
    expect(phoneTabs(areas).map((a) => a.label)).toEqual(['Home', 'Month', 'Outlook', 'Commitments'])
    expect(moreAreas(areas).map((a) => a.label)).toEqual(['Review', 'Organise'])
  })

  it('an area whose pages are all hidden is absent; one with a later page visible leads there', () => {
    expect(visibleAreas(['merchants:read']).find((a) => a.key === 'organise')).toMatchObject({ to: '/merchants' })
    expect(visibleAreas(['rates:read']).find((a) => a.key === 'settings')).toMatchObject({ to: '/settings' })
    expect(visibleAreas([]).map((a) => a.key)).toEqual(['home', 'month', 'outlook', 'review'])
  })

  it.each([
    ['/', 'home'],
    ['/month', 'month'],
    ['/outlook', 'outlook'],
    ['/spending', 'spending'],
    ['/spending/budgets', 'spending'],
    ['/spending/recurring', 'spending'],
    ['/spending/category/none', 'spending'],
    ['/commitments/01JD3Y4C8V9M2Q7W5R6T0XZA01/contract', 'commitments'],
    ['/commitments/income', 'commitments'],
    ['/commitments/income/01JD3Y4C8V9M2Q7W5R6T0XZA01', 'commitments'],
    ['/accounts', 'accounts'],
    ['/accounts/01JD3Y4C8V9M2Q7W5R6T0XZA01', 'accounts'],
    ['/connections', 'accounts'],
    ['/connections/callback', 'accounts'],
    ['/transactions', 'transactions'],
    ['/transactions/01JD3Y4C8V9M2Q7W5R6T0XZA01', 'transactions'],
    ['/commitments', 'commitments'],
    ['/commitments/new', 'commitments'],
    ['/commitments/01JD3Y4C8V9M2Q7W5R6T0XZA01', 'commitments'],
    ['/matches', 'review'],
    ['/suggestions', 'review'],
    ['/organisation', 'organise'],
    ['/merchants', 'organise'],
    ['/merchants/01JD3Y4C8V9M2Q7W5R6T0XZA01', 'organise'],
    ['/admin/rules', 'organise'],
    ['/admin/rules/new', 'organise'],
    ['/admin/rules/01JD3Y4C8V9M2Q7W5R6T0XZA01', 'organise'],
    ['/settings', 'settings'],
    ['/settings/deployment', 'settings'],
    ['/settings/model-providers', 'settings'],
    ['/settings/exchange-rates', 'settings'],
    ['/month/', 'month'],
  ])('%s is in the %s area (spec v2 1.1)', (path, area) => {
    expect(activeArea(path)).toBe(area)
  })

  it.each(['/account/security', '/account/sessions', '/account/tokens', '/design', '/sign-in'])('%s belongs to no area (avatar menu or outside the rail)', (path) => {
    expect(activeArea(path)).toBeUndefined()
  })
})

describe('document titles', () => {
  // One sample path per route of the router.
  const samples = [
    '/', '/month', '/outlook', '/accounts', '/accounts/x', '/transactions', '/transactions/x', '/connections', '/connections/callback',
    '/commitments', '/commitments/new', '/commitments/x', '/assistant', '/assistant/rules', '/matches', '/suggestions', '/alerts', '/organisation', '/merchants', '/merchants/x',
    '/admin/rules', '/admin/rules/new', '/admin/rules/x', '/account/security', '/account/sessions', '/account/tokens', '/design', '/sign-in',
    '/settings', '/settings/currency', '/settings/account-purposes', '/settings/bank-refresh', '/settings/bank-applications', '/settings/exchange-rates', '/settings/merchants', '/settings/assistant',
    '/settings/model-providers', '/settings/jobs', '/settings/alerts', '/settings/events', '/settings/users', '/settings/roles', '/settings/sign-in', '/settings/sso', '/settings/api-tokens',
    '/settings/mcp', '/settings/logging', '/settings/deployment',
    '/spending', '/spending/budgets', '/spending/recurring', '/spending/by', '/spending/category/x', '/commitments/x/contract',
    '/commitments/income', '/commitments/income/new', '/commitments/income/x',
  ]
  it('every route has its own "<Page> - Ledger" title', () => {
    const titles = samples.map((p) => documentTitle(p))
    for (const t of titles) expect(t).toMatch(/^[A-Z].* - Ledger$/)
    expect(new Set(titles).size).toBe(samples.length)
    expect(titles).not.toContain('Page not found - Ledger')
    expect(samples.length).toBe(ROUTE_TITLES.length)
  })
  it('an unknown address is Page not found', () => {
    expect(documentTitle('/no/such/page')).toBe('Page not found - Ledger')
    expect(documentTitle('/sign-in-foo')).toBe('Page not found - Ledger')
  })
  it('knows a page whatever the letter case and trailing slash of its address', () => {
    expect(documentTitle('/Sign-In')).toBe('Sign in - Ledger')
    expect(documentTitle('/Account/Security/')).toBe('Account security - Ledger')
  })
})
