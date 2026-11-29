import { posix } from 'node:path'
import { defineConfig } from 'vitepress'

// Project Pages site: https://aurimasniekis.github.io/go-ledger/ with no custom domain (ADR-0086).
const repo = 'https://github.com/aurimasniekis/go-ledger'

// Engineering docs that are pulled into site pages with <!--@include: ../../docs/X.md-->. Their relative links are
// rewritten here: a doc that has a page on the site links to that page, everything else to the file on GitHub.
const routes: Record<string, string> = {
  'auth.md': '/security/auth',
  'oidc.md': '/security/oidc',
  'operations.md': '/operators/operations',
  'backup-restore.md': '/operators/backup-restore',
  'enable-banking.md': '/guide/enable-banking',
  'mcp.md': '/reference/mcp',
}

function rewriteDocLinks(md: import('markdown-it').default) {
  md.core.ruler.push('ledger-doc-links', (state) => {
    for (const block of state.tokens) {
      for (const tok of block.children ?? []) {
        if (tok.type !== 'link_open') continue
        const href = tok.attrGet('href') ?? ''
        // Only relative links come from the included docs; the site's own pages use absolute paths and URLs.
        if (!href || /^([a-z][a-z0-9+.-]*:|#|\/)/i.test(href)) continue
        const [path, frag] = href.split('#')
        const target = posix.normalize(posix.join('docs', path))
        const route = routes[posix.basename(target)]
        if (route && posix.dirname(target) === 'docs') tok.attrSet('href', route + (frag ? '#' + frag : ''))
        else tok.attrSet('href', repo + '/blob/main/' + target + (frag ? '#' + frag : ''))
      }
    }
  })
}

export default defineConfig({
  title: 'Ledger',
  description: 'A personal finance application for recurring commitments, bank balances and payment matching.',
  lang: 'en',
  base: '/go-ledger/',
  cleanUrls: true,
  lastUpdated: false,
  srcExclude: ['README.md'],
  head: [['link', { rel: 'icon', href: '/go-ledger/logo.svg', type: 'image/svg+xml' }]],
  markdown: {
    theme: { light: 'github-light', dark: 'night-owl' },
    config: rewriteDocLinks,
  },
  themeConfig: {
    logo: '/logo.svg',
    nav: [
      { text: 'Guide', link: '/guide/getting-started' },
      { text: 'Operators', link: '/operators/operations' },
      { text: 'Reference', link: '/reference/api' },
      { text: 'Security', link: '/security/auth' },
      { text: 'Development', link: '/development/decisions' },
    ],
    sidebar: [
      {
        text: 'Start here',
        items: [
          { text: 'What Ledger is', link: '/' },
          { text: 'Known limitations', link: '/development/limitations' },
          { text: 'Install', link: '/guide/install' },
          { text: 'Getting started', link: '/guide/getting-started' },
          { text: 'Configuration', link: '/guide/configuration' },
          { text: 'Connect Enable Banking', link: '/guide/enable-banking' },
        ],
      },
      {
        text: 'Using Ledger',
        items: [
          { text: 'Sign in and two-factor', link: '/guide/sign-in' },
          { text: 'Accounts and transactions', link: '/guide/accounts-transactions' },
          { text: 'Commitments', link: '/guide/commitments' },
          { text: 'The monthly view', link: '/guide/monthly-view' },
          { text: 'The outlook', link: '/guide/outlook' },
          { text: 'Payment matches and corrections', link: '/guide/payment-matches' },
          { text: 'Suggestions and alerts', link: '/guide/suggestions' },
          { text: 'Merchants and organisation', link: '/guide/merchants-organisation' },
          { text: 'Exchange rates', link: '/guide/rates' },
          { text: 'Settings and rules', link: '/guide/settings' },
        ],
      },
      {
        text: 'Operators',
        items: [
          { text: 'Operations, metrics and health', link: '/operators/operations' },
          { text: 'Backup and restore', link: '/operators/backup-restore' },
        ],
      },
      {
        text: 'Reference',
        items: [
          { text: 'API and OpenAPI', link: '/reference/api' },
          { text: 'Terraform provider', link: '/reference/terraform' },
          { text: 'MCP server', link: '/reference/mcp' },
        ],
      },
      {
        text: 'Security',
        items: [
          { text: 'Authentication, tokens and recovery', link: '/security/auth' },
          { text: 'Single sign-on (OIDC)', link: '/security/oidc' },
        ],
      },
      {
        text: 'Development',
        items: [
          { text: 'Architecture decisions', link: '/development/decisions' },
          { text: 'Licence', link: '/development/licence' },
        ],
      },
    ],
    socialLinks: [{ icon: 'github', link: repo }],
    editLink: { pattern: repo + '/edit/main/site/:path', text: 'Edit this page on GitHub' },
    search: { provider: 'local' },
    outline: [2, 3],
    footer: {
      message: 'Released under the Apache License 2.0. Ledger is an outlook against recorded commitments, never a guarantee of money that is safe to spend.',
    },
  },
})
