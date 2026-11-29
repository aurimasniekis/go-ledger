import { defineConfig } from 'vitepress'

// Project Pages site: https://aurimasniekis.github.io/go-ledger/ (ADR-0086). The base path is the repository name.
const repo = 'https://github.com/aurimasniekis/go-ledger'

export default defineConfig({
  title: 'Ledger',
  description: 'A personal finance application for recurring commitments, bank balances and payment matching.',
  lang: 'en',
  base: '/go-ledger/',
  cleanUrls: true,
  // The build lands in site/dist, outside the content directory, so the Pages artifact is exactly the built site.
  outDir: '../dist',
  // Dead links fail the build (the default); nothing is excluded.
  head: [['link', { rel: 'icon', href: '/go-ledger/favicon.svg', type: 'image/svg+xml' }]],
  themeConfig: {
    nav: [
      { text: 'Guide', link: '/getting-started' },
      { text: 'Operate', link: '/operations' },
      { text: 'Reference', link: '/api' },
      { text: 'GitHub', link: repo },
    ],
    sidebar: [
      {
        text: 'Start here',
        items: [
          { text: 'What Ledger is', link: '/' },
          { text: 'Getting started', link: '/getting-started' },
          { text: 'Install', link: '/install' },
          { text: 'Configuration', link: '/configuration' },
          { text: 'Connect Enable Banking', link: '/enable-banking' },
        ],
      },
      {
        text: 'Using Ledger',
        items: [
          { text: 'Sign in and two-factor', link: '/guides/sign-in' },
          { text: 'Accounts and transactions', link: '/guides/accounts-transactions' },
          { text: 'Commitments', link: '/guides/commitments' },
          { text: 'The monthly view', link: '/guides/monthly-view' },
          { text: 'The outlook', link: '/guides/outlook' },
          { text: 'Payment matches and corrections', link: '/guides/payment-matches' },
          { text: 'Merchants and organisation', link: '/guides/merchants-organisation' },
          { text: 'Exchange rates', link: '/guides/rates' },
          { text: 'Settings and rules', link: '/guides/settings' },
        ],
      },
      {
        text: 'Running it',
        items: [
          { text: 'Operations, metrics and health', link: '/operations' },
          { text: 'Backup and restore', link: '/backup-restore' },
          { text: 'Authentication and OIDC', link: '/auth' },
        ],
      },
      {
        text: 'Reference',
        items: [
          { text: 'API and OpenAPI', link: '/api' },
          { text: 'Terraform provider', link: '/terraform' },
          { text: 'MCP server', link: '/mcp' },
          { text: 'Architecture decisions', link: '/decisions' },
          { text: 'Known limitations', link: '/limitations' },
          { text: 'Licence', link: '/licence' },
        ],
      },
    ],
    socialLinks: [{ icon: 'github', link: repo }],
    editLink: { pattern: repo + '/edit/main/site/content/:path', text: 'Edit this page on GitHub' },
    search: { provider: 'local' },
    outline: [2, 3],
    footer: {
      message: 'Released under the Apache License 2.0. Ledger is an outlook against recorded commitments, never a guarantee of money that is safe to spend.',
    },
  },
})
