import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  redirect,
  useParams,
  type AnyRoute,
} from '@tanstack/react-router'
import type { QueryClient } from '@tanstack/react-query'
import { lazy, Suspense, type ComponentType } from 'react'
import { AppShell } from '@/components/app-shell'
import { forgetSaves } from '@/lib/session-end'
import { MonthPage } from '@/features/month/month-page'
import { HomePage } from '@/features/home/home-page'
import { MatchesPage } from '@/features/matches/matches-page'
import { SuggestionsPage } from '@/features/decisions/suggestions-page'
import { isMonth, monthOf } from '@/features/month/month'
import { OutlookPage } from '@/features/outlook/outlook-page'
import { SpendingPage } from '@/features/spending/spending-page'
import { BreakdownPage, type BreakdownSearch } from '@/features/spending/breakdown-page'
import { GroupPage, type GroupSearch } from '@/features/spending/group-page'
import { BudgetsPage, type BudgetsSearch } from '@/features/budgets/budgets-page'
import { RecurringPage, type RecurringSearch } from '@/features/commitments/recurring-page'
import { ContractPage } from '@/features/commitments/contract-page'
import { IncomePage } from '@/features/income/income-page'
import { IncomeNewPage } from '@/features/income/income-new-page'
import { IncomeDetailPage } from '@/features/income/income-detail-page'
import { CommitmentsPage } from '@/features/commitments/commitments-page'
import { isShow, type Show } from '@/features/commitments/list-model'
import { EditCommitmentPage, NewCommitmentPage } from '@/features/commitments/commitment-pages'
import { OrganisationPage } from '@/features/organisation/organisation-page'
import { MerchantsPage } from '@/features/merchants/merchants-page'
import { MerchantDetailPage } from '@/features/merchants/merchant-detail'
import { RequireSession, useBankReturn } from '@/features/auth/require-session'
import { isNotice, SignInPage, type Notice } from '@/features/auth/sign-in'
import { NotFoundPage } from '@/features/not-found'
import { SecurityPage } from '@/features/account/security'
import { SessionsPage } from '@/features/account/sessions'
import { MyTokensPage } from '@/features/tokens/my-tokens'
import { AlertSettingsPage } from '@/features/alerts/alert-settings'
import { JobsPage } from '@/features/jobs/jobs-page'
import { SettingsLayout } from '@/features/settings/settings-layout'
import { SETTINGS_PAGES } from '@/features/settings/nav'
import { ConnectionsPage } from '@/features/banking/connections-page'
import { ConsentCallbackPage } from '@/features/banking/callback-page'
import { AccountsPage } from '@/features/bank-data/accounts-page'
import { AccountDetailPage } from '@/features/bank-data/account-detail'
import { withoutRefusedIds } from '@/features/bank-data/address-ids'
import { KIND_WORDS } from '@/features/bank-data/transactions-model'
import { TransactionsPage } from '@/features/bank-data/transactions-page'
import { BankReadGate } from '@/features/bank-data/bank-read-gate'
import { isIsoDate } from '@/lib/format'
import { isULID } from '@/lib/ulid'
import { useGhost } from '@/lib/ghost'
import { lazyPage } from '@/lib/lazy-page'
import type { TxSearch } from '@/features/bank-data/types'

export interface RouterContext {
  queryClient: QueryClient
}

const rootRoute = createRootRouteWithContext<RouterContext>()({
  component: AppShell,
  notFoundComponent: NotFoundPage,
})

const signInRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/sign-in',
  validateSearch: (s: Record<string, unknown>): { redirect?: string; oidc_error?: string; recovery_error?: string; notice?: Notice } => ({
    redirect: typeof s.redirect === 'string' ? s.redirect : undefined,
    notice: isNotice(s.notice) ? s.notice : undefined,
    oidc_error: typeof s.oidc_error === 'string' ? s.oidc_error : undefined,
    recovery_error: typeof s.recovery_error === 'string' ? s.recovery_error : undefined,
  }),
  component: function SignIn() {
    const s = signInRoute.useSearch()
    return <SignInPage redirect={s.redirect} oidcError={s.oidc_error} recoveryError={s.recovery_error} notice={s.notice} />
  },
})
// Everything below needs a session.
const appRoute = createRoute({ getParentRoute: () => rootRoute, id: 'app', component: RequireSession })
// The design-system gallery: demo components only, no user data, no navigation link; signed-in users only (C-UI-S0).
// Loaded on demand, so the gallery stays out of the main chunk.
const DesignPage = lazy(() => import('@/routes-design').then((m) => ({ default: m.DesignPage })))
const designRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/design',
  component: function DesignRoute() {
    return (
      <Suspense fallback={<p role="status" className="text-sm text-muted-foreground">Loading the design system…</p>}>
        <DesignPage />
      </Suspense>
    )
  },
})

// The settings and administration screens, each loaded when it is opened or its link is pointed at (ADR-0108), so they
// stay out of what Home needs. The router waits for the page before it shows the route.
const RULES_BACK = { to: '/admin/rules', label: 'Matching rules' }
const RatesPage = lazyPage(() => import('@/features/rates/rates-page').then((m) => m.RatesPage), { title: 'Exchange rates' })
const DecisionSettingsPage = lazyPage(() => import('@/features/decision-settings/decision-settings-page').then((m) => m.DecisionSettingsPage), { title: 'Other model providers' })
const UsersPage = lazyPage(() => import('@/features/admin/users').then((m) => m.UsersPage), { title: 'Users' })
const RolesPage = lazyPage(() => import('@/features/admin/roles').then((m) => m.RolesPage), { title: 'Roles' })
const AdminTokensPage = lazyPage(() => import('@/features/tokens/admin-tokens').then((m) => m.AdminTokensPage), { title: 'API tokens' })
const SettingsIndexPage = lazyPage(() => import('@/features/settings/settings-index').then((m) => m.SettingsIndexPage), { title: 'Settings' })
const DeploymentSettingsPage = lazyPage(() => import('@/features/settings/settings-pages').then((m) => m.DeploymentSettingsPage), { title: 'Deployment' })
const PurposesSettingsPage = lazyPage(() => import('@/features/settings/purposes-page').then((m) => m.PurposesSettingsPage), { title: 'Account purposes' })
const BankApplicationsPage = lazyPage(() => import('@/features/bank-applications/bank-applications-page').then((m) => m.BankApplicationsPage), { title: 'Bank applications' })
const AssistantSettingsPage = lazyPage(() => import('@/features/settings/assistant-settings').then((m) => m.AssistantSettingsPage), { title: 'Assistant' })
const MerchantSettingsPage = lazyPage(() => import('@/features/settings/merchants-settings').then((m) => m.MerchantSettingsPage), { title: 'Merchants and logos' })
/** A settings page that is one group's form. */
const groupPage = (group: string, title: string) =>
  lazyPage(
    () => import('@/features/settings/group-page').then((m) => () => <m.SettingsGroupPage key={group} name={group} />),
    { title },
  )
const AssistantPage = lazyPage(() => import('@/features/assistant/assistant-page').then((m) => m.AssistantPage), { title: 'Assistant' })
const SortingRulesPage = lazyPage(() => import('@/features/assistant/rules-page').then((m) => m.SortingRulesPage), { title: 'Sorting rules', back: { to: '/assistant', label: 'Assistant' } })
const RulesPage = lazyPage(() => import('@/features/rules/rules-page').then((m) => m.RulesPage), { title: 'Matching rules' })
const NewRulePage = lazyPage(() => import('@/features/rules/rule-pages').then((m) => m.NewRulePage), { title: 'New matching rule', back: RULES_BACK })
const EditRulePage = lazyPage(() => import('@/features/rules/rule-pages').then((m) => m.EditRuleRoutePage), { title: 'Matching rule', back: RULES_BACK })

const child = <P extends string>(path: P, component: () => React.JSX.Element) =>
  createRoute({ getParentRoute: () => appRoute, path, component })

// The landing page is Home (C-UI-HOME, spec v2 5): attention, balance, this month's commitments and the outlook.
const indexRoute = createRoute({ getParentRoute: () => appRoute, path: '/', component: HomePage })

// The month comes from the address (?month=YYYY-MM); without a valid one it is the current month in the browser's zone (limitation: the server's reporting zone may differ near a month boundary).
const monthRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/month',
  validateSearch: (s: Record<string, unknown>): { month?: string } => (isMonth(s.month) ? { month: s.month } : {}),
  component: function MonthRoute() {
    const { month } = monthRoute.useSearch()
    return <MonthPage month={month ?? monthOf(new Date())} />
  },
})

// Payment matches. ?occurrence=<id> (from the Monthly view) asks the server for that occurrence's matches only;
// ?view=confirmed opens the Confirmed list (a row already paid by a bank match), ?view=closed the Closed list.
const matchesRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/matches',
  validateSearch: (s: Record<string, unknown>): { occurrence?: string; view?: 'confirmed' | 'closed' } => ({
    ...(typeof s.occurrence === 'string' && s.occurrence ? { occurrence: s.occurrence } : {}),
    ...(s.view === 'confirmed' || s.view === 'closed' ? { view: s.view } : {}),
  }),
  component: function MatchesRoute() {
    const { occurrence, view } = matchesRoute.useSearch()
    return <MatchesPage key={(occurrence ?? '') + (view ?? '')} occurrence={occurrence} view={view} />
  },
})

// Suggestions (spec v2 6.8). The alerts were a tab of it: that address leads to their own page (ADR-0125).
const suggestionsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/suggestions',
  validateSearch: (s: Record<string, unknown>): { tab?: 'alerts' } => (s.tab === 'alerts' ? { tab: 'alerts' } : {}),
  beforeLoad: ({ search }) => {
    if (search.tab === 'alerts') throw redirect({ to: '/alerts', replace: true })
  },
  component: () => <SuggestionsPage key="" />,
})
const alertsRoute = createRoute({ getParentRoute: () => appRoute, path: '/alerts', component: () => <SuggestionsPage key="alerts" tab="alerts" /> })

// Bank connections (B4). The callback is where a bank sends the user back after consent: its address carries a
// single-use state and code, which the page uses once and removes from the address.
const connectionsRoute = createRoute({ getParentRoute: () => appRoute, path: '/connections', component: ConnectionsPage })
const connectionsCallbackRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/connections/callback',
  validateSearch: (s: Record<string, unknown>): { state?: string; code?: string; error?: string } => ({
    state: typeof s.state === 'string' ? s.state : undefined,
    code: typeof s.code === 'string' ? s.code : undefined,
    error: typeof s.error === 'string' ? s.error : undefined,
  }),
  component: function ConsentCallback() {
    return <ConsentCallbackPage redirect={useBankReturn(connectionsCallbackRoute.useSearch())} />
  },
})

// Imported accounts and transactions (TXN-UI, ADR-0081 and ADR-0082). The transaction filters live in the address.
const oneOf = <T extends string>(v: unknown, allowed: readonly T[]): T | undefined => (typeof v === 'string' && (allowed as readonly string[]).includes(v) ? (v as T) : undefined)
const accountDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/accounts/$id',
  component: function AccountDetailRoute() {
    return <AccountDetailPage id={accountDetailRoute.useParams().id} />
  },
})
// /transactions is a layout so the list stays mounted while /transactions/$id selects a row (the DetailPanel); its
// search (filters and order) applies to both.
const transactionsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/transactions',
  validateSearch: (s: Record<string, unknown>): TxSearch => ({
    ...(isULID(s.account) ? { account: s.account } : {}),
    ...(typeof s.from === 'string' && isIsoDate(s.from) ? { from: s.from } : {}),
    ...(typeof s.to === 'string' && isIsoDate(s.to) ? { to: s.to } : {}),
    ...(oneOf(s.status, ['booked', 'pending'] as const) ? { status: oneOf(s.status, ['booked', 'pending'] as const) } : {}),
    ...(oneOf(s.reported, ['yes', 'no'] as const) ? { reported: oneOf(s.reported, ['yes', 'no'] as const) } : {}),
    ...(oneOf(s.match, ['confirmed', 'suggested', 'unmatched'] as const) ? { match: oneOf(s.match, ['confirmed', 'suggested', 'unmatched'] as const) } : {}),
    ...(oneOf(s.direction, ['in', 'out'] as const) ? { direction: oneOf(s.direction, ['in', 'out'] as const) } : {}),
    ...(oneOf(s.transfer, ['own_transfer', 'not_own_transfer', 'possible', 'left_out'] as const) ? { transfer: oneOf(s.transfer, ['own_transfer', 'not_own_transfer', 'possible', 'left_out'] as const) } : {}),
    ...withoutRefusedIds({ ...(typeof s.category === 'string' ? { category: s.category } : {}), ...(typeof s.label === 'string' ? { label: s.label } : {}) }),
    ...(typeof s.type === 'string' && s.type in KIND_WORDS ? { type: s.type as TxSearch['type'] } : {}),
    ...(oneOf(s.origin, ['user', 'rule', 'model'] as const) ? { origin: oneOf(s.origin, ['user', 'rule', 'model'] as const) } : {}),
    // A merchant record's "Open in Transactions" link (ADR-0105): the merchant's transactions, a filter chip the person can clear.
    ...(isULID(s.merchant_id) ? { merchant_id: s.merchant_id } : {}),
    ...(typeof s.q === 'string' && s.q.trim() ? { q: s.q.trim().slice(0, 200) } : {}),
    ...(s.order === 'oldest' ? { order: 'oldest' as const } : {}),
    ...(oneOf(s.order, ['amount_asc', 'amount_desc'] as const) ? { order: oneOf(s.order, ['amount_asc', 'amount_desc'] as const) } : {}),
  }),
  component: function TransactionsRoute() {
    const params = useParams({ strict: false }) as { id?: string }
    const search = transactionsRoute.useSearch()
    return (
      <BankReadGate title="Transactions" description="Each payment by what it was. What the bank wrote stays in each transaction." hidden="Transactions are not shown.">
        <TransactionsPage search={search} id={params.id} />
      </BankReadGate>
    )
  },
})
const transactionsIndexRoute = createRoute({ getParentRoute: () => transactionsRoute, path: '/', component: () => null })
const transactionDetailRoute = createRoute({ getParentRoute: () => transactionsRoute, path: '$id', component: () => null })

// The outlook (FX3): ?through=YYYY-MM and ?currency=XXX are optional; the server defaults them. ?bucket=<id> slices it by a bucket (O3).
const outlookRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/outlook',
  validateSearch: (s: Record<string, unknown>): { through?: string; currency?: string; bucket?: string } => ({
    ...(isMonth(s.through) ? { through: s.through } : {}),
    ...(typeof s.currency === 'string' && /^[A-Z]{3}$/.test(s.currency) ? { currency: s.currency } : {}),
    ...(isULID(s.bucket) ? { bucket: s.bucket } : {}),
  }),
  component: function OutlookRoute() {
    const { through, currency, bucket } = outlookRoute.useSearch()
    return <OutlookPage through={through} currency={currency} bucket={bucket} />
  },
})

// Spending (ADR-0124): every page keeps its month and choices in the address.
const currencyOf = (v: unknown) => (typeof v === 'string' && /^[A-Z]{3}$/.test(v) ? { currency: v } : {})
const monthParam = (v: unknown) => (isMonth(v) ? { month: v } : {})
const spendingRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/spending',
  validateSearch: (s: Record<string, unknown>): { month?: string; currency?: string } => ({ ...monthParam(s.month), ...currencyOf(s.currency) }),
  component: function SpendingRoute() {
    return <SpendingPage {...spendingRoute.useSearch()} />
  },
})
const breakdownRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/spending/by',
  validateSearch: (s: Record<string, unknown>): BreakdownSearch => ({
    ...(s.group === 'label' || s.group === 'merchant' ? { group: s.group } : {}),
    ...monthParam(s.month),
    ...(Number(s.range) === 3 || Number(s.range) === 12 ? { range: Number(s.range) as 3 | 12 } : {}),
    ...currencyOf(s.currency),
  }),
  component: function BreakdownRoute() {
    return <BreakdownPage {...breakdownRoute.useSearch()} />
  },
})
const spendingGroupRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/spending/$group/$id',
  validateSearch: (s: Record<string, unknown>): GroupSearch => ({
    ...monthParam(s.month),
    ...(isMonth(s.from) ? { from: s.from } : {}),
    ...(typeof s.currency === 'string' && /^[A-Z]{3}$/.test(s.currency) ? { currency: s.currency } : {}),
    // What the line that led here was narrowed to.
    ...(s.category_id === 'none' || isULID(s.category_id) ? { category_id: s.category_id } : {}),
    ...(isULID(s.label_id) ? { label_id: s.label_id } : {}),
    ...(isULID(s.merchant_id) ? { merchant_id: s.merchant_id } : {}),
  }),
  component: function SpendingGroupRoute() {
    const { group, id } = spendingGroupRoute.useParams()
    const search = spendingGroupRoute.useSearch()
    if ((group !== 'category' && group !== 'label' && group !== 'merchant') || (id !== 'none' && !isULID(id))) return <NotFoundPage />
    return <GroupPage key={group + id} group={group} id={id} {...search} />
  },
})
const budgetsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/spending/budgets',
  validateSearch: (s: Record<string, unknown>): BudgetsSearch => ({
    ...monthParam(s.month),
    ...(isULID(s.edit) ? { edit: s.edit } : {}),
    ...(s.add === 'new' || isULID(s.add) ? { add: s.add } : {}),
  }),
  component: function BudgetsRoute() {
    return <BudgetsPage {...budgetsRoute.useSearch()} />
  },
})
const recurringRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/spending/recurring',
  validateSearch: (s: Record<string, unknown>): RecurringSearch => ({
    ...(s.group === 'label' || s.group === 'bucket' || s.group === 'kind' ? { group: s.group } : {}),
    ...currencyOf(s.currency),
  }),
  component: function RecurringRoute() {
    return <RecurringPage {...recurringRoute.useSearch()} />
  },
})
const contractRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/commitments/$id/contract',
  component: function ContractRoute() {
    const { id } = contractRoute.useParams()
    return <ContractPage key={id} id={id} />
  },
})

// Expected income (ADR-0126): the list, the form (?offer fills it from payments Ledger found) and one income. "income" is a
// static segment, so it wins over a commitment's $id.
const incomeRoute = createRoute({ getParentRoute: () => appRoute, path: '/commitments/income', component: IncomePage })
const incomeNewRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/commitments/income/new',
  // ?parts_of adds an income that exists again as a salary paid in parts.
  validateSearch: (s: Record<string, unknown>): { offer?: string; parts_of?: string } => (typeof s.offer === 'string' && s.offer ? { offer: s.offer } : typeof s.parts_of === 'string' && s.parts_of ? { parts_of: s.parts_of } : {}),
  component: function IncomeNewRoute() {
    const { offer, parts_of: one } = incomeNewRoute.useSearch()
    return <IncomeNewPage key={(offer ?? '') + (one ?? '')} offer={offer} partsOf={one} />
  },
})
const incomeDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/commitments/income/$id',
  component: function IncomeDetailRoute() {
    const { id } = incomeDetailRoute.useParams()
    return <IncomeDetailPage key={id} id={id} />
  },
})

// Categories, labels and buckets (S9, ADR-0104): ?kind=label or ?kind=bucket picks the card; categories have no parameter.
const organisationRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/organisation',
  validateSearch: (s: Record<string, unknown>): { kind?: 'label' | 'bucket' } => (s.kind === 'label' || s.kind === 'bucket' ? { kind: s.kind } : {}),
  component: function OrganisationRoute() {
    return <OrganisationPage kind={organisationRoute.useSearch().kind ?? 'category'} />
  },
})

// Merchant records (E3): /merchants lists them, /merchants/<id> is one record.
const merchantRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/merchants/$id',
  component: function MerchantRoute() {
    return <MerchantDetailPage id={merchantRoute.useParams().id} />
  },
})

// Commitments (S8, spec v2 6.7): /commitments lists them, with the Active / Ended / All pill in the address (?show=ended|all; active is the default).
const commitmentsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/commitments',
  validateSearch: (s: Record<string, unknown>): { show?: Exclude<Show, 'active'> } => (isShow(s.show) && s.show !== 'active' ? { show: s.show } : {}),
  component: function CommitmentsRoute() {
    return <CommitmentsPage show={commitmentsRoute.useSearch().show} />
  },
})

// Commitments (CM-UI): /commitments/new creates one, /commitments/$id edits, ends or deletes it. "new" is a static segment, so it wins over $id.
const commitmentNewRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/commitments/new',
  // ?proposal fills the form from a proposed series (ADR-0124); ?contract then goes on to its contract.
  validateSearch: (s: Record<string, unknown>): { proposal?: string; contract?: boolean } => ({
    ...(isULID(s.proposal) ? { proposal: s.proposal } : {}),
    ...(s.contract === true ? { contract: true } : {}),
  }),
  component: function NewCommitmentRoute() {
    const search = commitmentNewRoute.useSearch()
    return <NewCommitmentPage key={search.proposal ?? ''} {...search} />
  },
})
const commitmentEditRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/commitments/$id',
  validateSearch: (s: Record<string, unknown>): { created?: boolean } => (s.created === true || s.created === 'true' ? { created: true } : {}),
  component: function EditRoute() {
    const { id } = commitmentEditRoute.useParams()
    return <EditCommitmentPage key={id} id={id} created={commitmentEditRoute.useSearch().created} />
  },
})

// Settings (ADR-0125): /settings and its pages share one frame, the list beside the page. The addresses the pages had
// before lead to the new ones, with their query kept.
const settingsRoute = createRoute({ getParentRoute: () => appRoute, path: '/settings', component: SettingsLayout })
const setting = <P extends string>(path: P, component: () => React.JSX.Element) => createRoute({ getParentRoute: () => settingsRoute, path, component })
const settingsPages = [
  setting('/', SettingsIndexPage),
  setting('currency', groupPage('reporting', 'Currency and time zone')),
  setting('account-purposes', PurposesSettingsPage),
  setting('bank-refresh', groupPage('banking', 'Bank refresh')),
  setting('bank-applications', BankApplicationsPage),
  setting('exchange-rates', RatesPage),
  setting('assistant', AssistantSettingsPage),
  setting('merchants', MerchantSettingsPage),
  setting('model-providers', DecisionSettingsPage),
  setting('alerts', AlertSettingsPage),
  createRoute({
    getParentRoute: () => settingsRoute,
    path: 'jobs',
    validateSearch: (s: Record<string, unknown>): { job?: string; run?: string } => ({
      job: typeof s.job === 'string' ? s.job : undefined,
      run: typeof s.run === 'string' ? s.run : undefined,
    }),
    component: JobsPage,
  }),
  setting('events', groupPage('pulse', 'Event publishing')),
  setting('users', UsersPage),
  setting('roles', RolesPage),
  setting('sign-in', groupPage('auth', 'Sign-in')),
  setting('sso', groupPage('oidc', 'Single sign-on')),
  setting('api-tokens', AdminTokensPage),
  setting('mcp', groupPage('mcp', 'MCP access')),
  setting('logging', groupPage('logging', 'Logging')),
  setting('deployment', DeploymentSettingsPage),
]

const moved = (from: string, to: string, hash?: (search: Record<string, unknown>) => string | undefined) =>
  createRoute({
    getParentRoute: () => appRoute,
    path: from,
    beforeLoad: ({ location }) => {
      const search = { ...(location.search as Record<string, unknown>) }
      const at = hash?.(search)
      if (hash) delete search.tab
      throw redirect({ to, search: search as never, hash: at ?? location.hash, replace: true })
    },
  })
const oldAddresses = [
  moved('/admin/settings', '/settings'),
  ...SETTINGS_PAGES.flatMap((p) =>
    (p.old ?? []).map((from) =>
      moved(
        from,
        p.to,
        from === '/settings/decisions' ? (s) => (s.tab === 'tasks' || s.tab === 'consents' ? s.tab : undefined) : from === '/admin/settings/rates' ? () => 'rate-provider' : undefined,
      ),
    ),
  ),
]

// Matching rules (X2c): /admin/rules lists them, /admin/rules/new creates one, /admin/rules/$id edits, archives or deletes it ("new" is static, so it wins over $id).
const ruleEditRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/admin/rules/$id',
  validateSearch: (s: Record<string, unknown>): { created?: boolean } => (s.created === true || s.created === 'true' ? { created: true } : {}),
  component: EditRulePage,
})

const routeTree = rootRoute.addChildren([
  signInRoute,
  appRoute.addChildren([
    indexRoute,
    designRoute,
    monthRoute,
    matchesRoute,
    suggestionsRoute,
    alertsRoute,
    child('/assistant', AssistantPage),
    child('/assistant/rules', SortingRulesPage),
    connectionsRoute,
    connectionsCallbackRoute,
    child('/accounts', AccountsPage),
    accountDetailRoute,
    transactionsRoute.addChildren([transactionsIndexRoute, transactionDetailRoute]),
    outlookRoute,
    spendingRoute,
    breakdownRoute,
    budgetsRoute,
    recurringRoute,
    spendingGroupRoute,
    contractRoute,
    incomeRoute,
    incomeNewRoute,
    incomeDetailRoute,
    child('/merchants', MerchantsPage),
    merchantRoute,
    organisationRoute,
    commitmentsRoute,
    commitmentNewRoute,
    commitmentEditRoute,
    child('/account/security', SecurityPage),
    child('/account/sessions', SessionsPage),
    child('/account/tokens', MyTokensPage),
    settingsRoute.addChildren(settingsPages),
    ...oldAddresses,
    child('/admin/rules', RulesPage),
    child('/admin/rules/new', NewRulePage),
    ruleEditRoute,
    // Any other address, behind the session gate like every page: signed out, nobody learns which addresses exist.
    child('/$', NotFoundPage),
  ]),
])

// The router keeps a page as it is while its route does not change, so a page draws itself again when Ghost mode is
// switched: text that was put together with an amount in it is made again. `preload` stays on the component (lazyPage).
function redrawn(Page: ComponentType & object) {
  function GhostAware() {
    useGhost()
    return <Page />
  }
  return Object.assign(GhostAware, Page)
}
function redrawOnGhost(route: AnyRoute) {
  const page = route.options.component as ComponentType | undefined
  if (page) route.update({ component: redrawn(page) } as never)
  ;((route.children ?? []) as AnyRoute[]).forEach(redrawOnGhost)
}
;[signInRoute, appRoute].forEach(redrawOnGhost)

export function makeRouter(context: RouterContext, history?: Parameters<typeof createRouter>[0]['history']) {
  const router = createRouter({ routeTree, context, history, defaultPreload: 'intent' })
  router.subscribe('onBeforeNavigate', (e) => e.pathChanged && forgetSaves())
  return router
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof makeRouter>
  }
}
