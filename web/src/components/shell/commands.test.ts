import { describe, expect, it } from 'vitest'
import { ALL_GRANTS } from '@/test/fake-api'
import { commandsFor, find, groups } from './commands'

const READ_ONLY = ['commitments:read', 'organisation:read']
const FULL = [...ALL_GRANTS, 'decisions:read', 'decisions:write', 'rules:read', 'rules:write']
const labels = (grants: string[], typed: string) => groups(commandsFor(grants, 'system'), typed).map((g) => [g.title, g.hits.map((h) => h.c.label)])

describe('what the palette offers', () => {
  it('lists the pages and actions of a full session in the order of the spec', () => {
    const list = Object.fromEntries(labels(FULL, ''))
    expect(list['Go to']).toEqual(['Home', 'Month', 'Outlook', 'Accounts', 'Transactions', 'Commitments', 'Payment matches'])
    expect(list.Actions).toEqual(['Record a payment', 'New commitment', 'Connect a bank', 'Refresh all banks', 'Keyboard shortcuts'])
    expect(list['More pages']).toEqual(expect.arrayContaining(['Bank connections', 'Suggestions', 'Alerts', 'Merchants', 'Users', 'Security']))
    expect(list['More actions']).toEqual([
      'Add category', 'Add label', 'Add bucket', 'Add merchant', 'New matching rule', 'Add user', 'Create an API token', 'Use the light theme', 'Use the dark theme', 'Hide amounts', 'Sign out',
    ])
  })

  it('leaves out what a read-only session may not use', () => {
    expect(labels(READ_ONLY, '').flatMap(([, l]) => l)).toEqual([
      'Home', 'Month', 'Outlook', 'Commitments', 'Payment matches', 'Keyboard shortcuts', 'Categories & labels', 'Security', 'Sessions', 'Your API tokens',
      'Create an API token', 'Use the light theme', 'Use the dark theme', 'Hide amounts', 'Sign out',
    ])
  })

  it.each([
    ['commitments:write', ['Record a payment', 'New commitment']],
    ['connections:write', ['Connect a bank', 'Refresh all banks']],
    ['organisation:write', ['Add category', 'Add label', 'Add bucket']],
    ['merchants:write', ['Add merchant']],
    ['rules:write', ['New matching rule']],
    ['users:write', ['Add user']],
  ])('%s decides on %j', (grant, actions) => {
    const names = (grants: string[]) => commandsFor(grants, 'system').map((c) => c.label)
    expect(names([grant])).toEqual(expect.arrayContaining(actions))
    for (const a of actions) expect(names(FULL.filter((g) => g !== grant))).not.toContain(a)
  })

  it('gives every key to one command only, and G then S to the first settings page the grants allow', () => {
    const keys = commandsFor(FULL, 'system').flatMap((c) => (c.keys ? [c.keys.join(' ')] : []))
    expect(new Set(keys).size).toBe(keys.length)
    const settings = commandsFor(['rates:read'], 'system').find((c) => c.keys?.join('') === 'GS')
    expect(settings?.to).toBe('/rates')
  })
})

describe('typing', () => {
  const all = commandsFor(FULL, 'system')
  const names = (typed: string) => find(all, typed).map((h) => h.c.label)
  it('matches the start of words, in the name, the area or other words, whatever the case and accents', () => {
    expect(names('MATCH')).toEqual(expect.arrayContaining(['Payment matches', 'Matching rules', 'New matching rule']))
    expect(names('atch')).toEqual([])
    expect(names('sét rat')).toEqual(['Exchange rates'])
    expect(find(all, 'currency')).toMatchObject([{ c: { label: 'Exchange rates' }, by: 'currency' }])
  })
  it('puts the group with the best match first, and pages on a tie', () => {
    expect(labels(FULL, 'record')[0]).toEqual(['Actions', ['Record a payment']])
    expect(labels(FULL, 'connect')[0]![0]).toBe('Actions')
    expect(labels(FULL, 'user')[0]).toEqual(['Pages', ['Users']])
  })
})
