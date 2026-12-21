// Entry of the S10 mocks: the real App, router and shell with a stubbed API. No server, no network, synthetic data only.
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from '@/App'
import '@/index.css'

const RESOURCES = ['commitments', 'connections', 'decisions', 'integrations', 'merchants', 'organisation', 'rates', 'rules', 'settings', 'tokens', 'users']
const q = new URLSearchParams(window.location.search)
const reader = q.get('role') === 'reader'
const grants = reader ? ['commitments:read', 'organisation:read'] : [...RESOURCES.flatMap((r) => [r + ':read', r + ':write']), 'audit:read', 'banking:read']
const at = '2026-12-21T17:40:00Z'
const ROUTES: Record<string, unknown> = {
  '/auth/session': {
    user_id: 'u1', csrf_token: 'mock', recent_auth_until: at, two_factor: { enabled: true, required: false, enrollment_required: false },
    session: { id: 's1', current: true, created_at: at, last_seen_at: at, authenticated_at: at, idle_expires_at: at, expires_at: at, user_agent: '', address: '' },
  },
  '/me': { kind: 'user', user_id: 'u1', token_id: null, role: reader ? 'read-only' : 'administrator', grants, username: reader ? 'bob' : 'alice', display_name: reader ? 'Bob Example' : 'Alice Example', reporting: { timezone: 'Europe/Vilnius', currency: 'EUR', today: '2026-12-21' } },
  '/attention': { as_of: at, matches: { suggested: 3, needs_review: 0, to_review: 3 }, suggestions_pending: 0, alerts_open: [], connections: { needs_action: 0, consent_expiring: 0 }, unmatched_outgoing: null, overdue: [] },
  '/bank-connections': {
    items: [{ id: 'c1', status: 'active', freshness: 'fresh', needs_reconnect: false, last_error: null, accounts: [{ id: 'a1', no_longer_reported: false, freshness: { state: 'fresh', stale: false, last_success_at: at }, balances: [{ type: 'booked', amount: { amount: '0', currency: 'EUR' }, reference_date: '2026-12-20', obtained_at: at }] }] }],
    next_cursor: null,
  },
}
window.fetch = async (input) => {
  const path = new URL(String(input instanceof Request ? input.url : input), window.location.origin).pathname.replace('/api/v1', '')
  const hit = ROUTES[path]
  return new Response(JSON.stringify(hit ?? { code: 'not_found', message: 'mock: ' + path, request_id: 'mock' }), { status: hit ? 200 : 404, headers: { 'Content-Type': 'application/json' } })
}
createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>)
