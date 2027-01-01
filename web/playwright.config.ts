import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defineConfig, devices } from '@playwright/test'
import { CHOOSE_LEDGER_PORT, HOME_READER, INCOME_LEDGER_PORT, PENDING_LEDGER_PORT, SPENDING_LEDGER_PORT } from './e2e/journey-data.mjs'

// E2E scaffold (F7). It drives a real `ledger serve` with the embedded UI, so build
// the frontend and the binary first (`make build-full`). Tests are offline.
// Run: E2E_LEDGER_BIN=../bin/ledger pnpm test:e2e
const port = 18080
const journeyPort = 18081 // journey-server.mjs
const deferralPort = 18083 // journey-server.mjs, deferral scenario (its bank double is on the next port)
const commitmentsPort = 18085 // journey-server.mjs, commitments scenario (CM-UI; its bank double is on the next port)
const a11yPort = 18101 // journey-server.mjs, accessibility checks (U2; its bank double is on the next port, management on 18111)
const homePort = 18105 // journey-server.mjs, Home (S1a, e2e/home.spec.ts; its bank double is on the next port, management on 18115)
const askPort = 18211 // journey-server.mjs, "Ask for suggestions" (ask.spec.ts; bank +1, model proxy +2, management on 18221)
// home.spec.ts seeds the demo data as site/scripts/screenshots.mjs does, which backdates two commitments in the throwaway
// database: the Home server keeps its temporary files in a directory the spec can name. Set once here, so the test
// workers (which load this file again) inherit the same directory.
process.env.E2E_HOME_TMP ??= mkdtempSync(join(tmpdir(), 'ledger-home-e2e-'))
// One instant for all test data, so that the simulated banks and the specs agree on the month (e2e/journey-data.mjs).
process.env.E2E_RUN_START ??= new Date().toISOString()
// The date of the Home bank's balance, fixed when the run starts: yesterday (UTC). Home calls a bank date more than three
// days old "Old bank date" and adds a note that moves the content down, so the date keeps room for a run that goes past
// midnight: a date three days back became four days old there. Not today: the seed's payment recorded today must be
// after the balance's date.
process.env.E2E_HOME_BALANCE_DATE ??= new Date(Date.parse(process.env.E2E_RUN_START) - 864e5).toISOString().slice(0, 10)
// Each journey server also listens for management on its port + 10 (18090-18096). e2e/callback-signed-out.spec.ts runs
// its own instance on 18087 (+10 = 18097): keep new ports clear of all of these.
// Opt-in for sandboxed hosts where Chromium crashes: PLAYWRIGHT_SINGLE_PROCESS=1
// starts it with --single-process. Off by default; see CONTRIBUTING.md.
const singleProcess = process.env.PLAYWRIGHT_SINGLE_PROCESS === '1'
// SM_CHROMIUM_ARGS (space-separated) appends extra Chromium arguments for environments where Chromium's sandbox is
// unavailable, e.g. "--no-sandbox --disable-gpu --disable-dev-shm-usage --no-zygote". Unset means none; see CONTRIBUTING.md.
const chromiumArgs = [...(singleProcess ? ['--single-process'] : []), ...(process.env.SM_CHROMIUM_ARGS ?? '').split(' ').filter(Boolean)]
const chromiumUse = { ...devices['Desktop Chrome'], ...(chromiumArgs.length > 0 ? { launchOptions: { args: chromiumArgs } } : {}) }
export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  // Single-process Chromium dies when its first browser context closes, so a worker can run one test only. With
  // the opt-in flag every test gets its own worker (the count is an upper bound, not a number of processes started).
  forbidOnly: !!process.env.CI,
  reporter: 'list',
  use: { baseURL: `http://127.0.0.1:${port}`, trace: 'retain-on-failure' },
  projects: [
    {
      name: 'chromium',
      // The accessibility checks run in their own projects below, after their setup.
      testIgnore: /accessibility\.spec\.ts/,
      use: chromiumUse,
    },
    // The accessibility checks (accessibility.spec.ts) need the simulated bank's data, which its setup test seeds. A project
    // dependency runs that setup once, before any check, whatever the worker count and whichever checks a -g filter picks.
    // The setup test is selected by its @a11y-setup tag (not its title), so renaming it cannot move it out of this project.
    { name: 'a11y-setup', testMatch: /accessibility\.spec\.ts/, grep: /@a11y-setup/, use: chromiumUse },
    { name: 'a11y', testMatch: /accessibility\.spec\.ts/, grepInvert: /@a11y-setup/, dependencies: ['a11y-setup'], use: chromiumUse },
  ],
  webServer: [
    {
    command: `${process.env.E2E_LEDGER_BIN ?? '../bin/ledger'} serve`,
    // Synthetic values for a throwaway server: no real key, no real data. The store
    // needs a file path (not :memory:), so each run gets its own temporary database.
    env: {
      LEDGER_HTTP_LISTEN: `127.0.0.1:${port}`,
      LEDGER_KEK_VALUE: 'e2e-only-not-a-secret-0123456789abcdef',
      LEDGER_DATABASE_PATH: join(mkdtempSync(join(tmpdir(), 'ledger-e2e-')), 'ledger.db'),
    },
    url: `http://127.0.0.1:${port}/`,
    reuseExistingServer: false,
    timeout: 30_000,
    },
    // The offline main journey (U3, e2e/journey.spec.ts): the same binary with a simulated Enable Banking API.
    {
      command: `node e2e/journey-server.mjs ${process.env.E2E_LEDGER_BIN ?? '../bin/ledger'}`,
      url: `http://127.0.0.1:${journeyPort}/`,
      reuseExistingServer: false,
      timeout: 30_000,
    },
    // The deferral journey (DF3, e2e/deferral.spec.ts): its own instance, ports, simulated bank data and database.
    {
      command: `node e2e/journey-server.mjs ${process.env.E2E_LEDGER_BIN ?? '../bin/ledger'}`,
      env: { JOURNEY_LEDGER_PORT: String(deferralPort), JOURNEY_BANK_PORT: String(deferralPort + 1), JOURNEY_SCENARIO: 'deferral' },
      url: `http://127.0.0.1:${deferralPort}/`,
      reuseExistingServer: false,
      timeout: 30_000,
    },
    // The commitment forms (CM-UI, e2e/commitments.spec.ts): its own instance and database, so creating commitments cannot change the journeys' figures.
    {
      command: `node e2e/journey-server.mjs ${process.env.E2E_LEDGER_BIN ?? '../bin/ledger'}`,
      env: { JOURNEY_LEDGER_PORT: String(commitmentsPort), JOURNEY_BANK_PORT: String(commitmentsPort + 1), JOURNEY_SCENARIO: 'commitments' },
      url: `http://127.0.0.1:${commitmentsPort}/`,
      reuseExistingServer: false,
      timeout: 30_000,
    },
    // The accessibility checks (U2, e2e/accessibility.spec.ts): its own instance and database; the spec imports a simulated bank first.
    {
      command: `node e2e/journey-server.mjs ${process.env.E2E_LEDGER_BIN ?? '../bin/ledger'}`,
      env: { JOURNEY_LEDGER_PORT: String(a11yPort), JOURNEY_BANK_PORT: String(a11yPort + 1) },
      url: `http://127.0.0.1:${a11yPort}/`,
      reuseExistingServer: false,
      timeout: 30_000,
    },
    // "Ask for suggestions" (e2e/ask.spec.ts): its own instance, with a model double behind the provider's address.
    {
      command: `node e2e/journey-server.mjs ${process.env.E2E_LEDGER_BIN ?? '../bin/ledger'}`,
      env: { JOURNEY_LEDGER_PORT: String(askPort), JOURNEY_BANK_PORT: String(askPort + 1), JOURNEY_SCENARIO: 'ask' },
      url: `http://127.0.0.1:${askPort}/`,
      reuseExistingServer: false,
      timeout: 30_000,
    },
    // Spending (e2e/spending.spec.ts): a year of invented payments.
    {
      command: `node e2e/journey-server.mjs ${process.env.E2E_LEDGER_BIN ?? '../bin/ledger'}`,
      env: { JOURNEY_LEDGER_PORT: String(SPENDING_LEDGER_PORT), JOURNEY_BANK_PORT: String(SPENDING_LEDGER_PORT + 1), JOURNEY_SCENARIO: 'spending' },
      url: `http://127.0.0.1:${SPENDING_LEDGER_PORT}/`,
      reuseExistingServer: false,
      timeout: 30_000,
    },
    // Expected income and the estimate (e2e/income.spec.ts): salaries that came, one in two parts, and one still ahead.
    {
      command: `node e2e/journey-server.mjs ${process.env.E2E_LEDGER_BIN ?? '../bin/ledger'}`,
      env: { JOURNEY_LEDGER_PORT: String(INCOME_LEDGER_PORT), JOURNEY_BANK_PORT: String(INCOME_LEDGER_PORT + 1), JOURNEY_SCENARIO: 'income' },
      url: `http://127.0.0.1:${INCOME_LEDGER_PORT}/`,
      reuseExistingServer: false,
      timeout: 30_000,
    },
    // Choosing a payment by hand (e2e/choose-payment.spec.ts): its own instance, since it decides matches.
    {
      command: `node e2e/journey-server.mjs ${process.env.E2E_LEDGER_BIN ?? '../bin/ledger'}`,
      env: { JOURNEY_LEDGER_PORT: String(CHOOSE_LEDGER_PORT), JOURNEY_BANK_PORT: String(CHOOSE_LEDGER_PORT + 1), JOURNEY_SCENARIO: 'choose' },
      url: `http://127.0.0.1:${CHOOSE_LEDGER_PORT}/`,
      reuseExistingServer: false,
      timeout: 30_000,
    },
    // Payments pending at the bank and a changed schedule (e2e/pending-and-schedule.spec.ts): its own
    // instance, since the bank changes and drops payments.
    {
      command: `node e2e/journey-server.mjs ${process.env.E2E_LEDGER_BIN ?? '../bin/ledger'}`,
      env: { JOURNEY_LEDGER_PORT: String(PENDING_LEDGER_PORT), JOURNEY_BANK_PORT: String(PENDING_LEDGER_PORT + 1), JOURNEY_SCENARIO: 'pending' },
      url: `http://127.0.0.1:${PENDING_LEDGER_PORT}/`,
      reuseExistingServer: false,
      timeout: 30_000,
    },
    // Home (S1a, e2e/home.spec.ts): its own instance and database, seeded with the documentation's demo data.
    {
      command: `node e2e/journey-server.mjs ${process.env.E2E_LEDGER_BIN ?? '../bin/ledger'}`,
      env: {
        JOURNEY_LEDGER_PORT: String(homePort),
        JOURNEY_BANK_PORT: String(homePort + 1),
        JOURNEY_BALANCE_DATE: process.env.E2E_HOME_BALANCE_DATE,
        // Six accounts in two currencies, transfers and a pending payment (S1b: savings, money in and out, purposes).
        JOURNEY_SCENARIO: 'home',
        // A member with the read-only role, which may not read bank connections.
        JOURNEY_SECOND_USER: HOME_READER,
        JOURNEY_SECOND_ROLE: 'read-only',
        TMPDIR: process.env.E2E_HOME_TMP,
      },
      url: `http://127.0.0.1:${homePort}/`,
      reuseExistingServer: false,
      timeout: 30_000,
    },
  ],
})
