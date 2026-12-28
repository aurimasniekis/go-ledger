import { useState, type ReactNode } from 'react'
import { ArrowDownLeft, ArrowUpRight, Landmark, PiggyBank, Plus, Repeat, Server, ShieldCheck, Zap, Wallet } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Mono } from '@/components/mono'
import { COMMITMENT_STATUSES, DATA_STATES, STATUSES, StatusBadge, type Status } from '@/components/status-badge'
import { PageHeader } from '@/components/page-header'
import { Card, CardLink, IconBox, Section } from '@/components/card'
import { StatTile, type Tone } from '@/components/stat-tile'
import { Money } from '@/components/money'
import { RelativeTime } from '@/components/relative-time'
import { ProgressSplit } from '@/components/progress-split'
import { EmptyState } from '@/components/state-panels'
import { Skeleton } from '@/components/skeleton'
import { useToast } from '@/components/toast'
import { Chip, CorrectionChip, FreshnessChip, FreshnessLine, StatusPill, SuggestionChip } from '@/components/chips'
import { Caveat } from '@/components/caveat'
import { CategoryChip, CategoryMark, LabelChip, MerchantMark } from '@/components/marks'
import { TONES as COLOURS } from '@/lib/tones'
import { Kbd } from '@/components/kbd'
import { AreaChart, Bars, CompareBars, SameScaleBars, Spark } from '@/components/charts'
import { DateText } from '@/components/formatted'
import { TOKEN_GROUPS } from '@/lib/tokens'
import { AttentionStrip } from '@/components/attention-strip'
import { Sheet, SheetContent } from '@/components/sheet'
import { Input } from '@/components/ui/input'
import { SettingRow, ValueWell } from '@/features/settings/shared'
import { SegmentedControl } from '@/components/segmented-control'
import { AboutThis } from '@/components/about-this'
import { ActionsMenu } from '@/components/actions-menu'
import type { AttentionChip } from '@/features/home/home-model'
import { FreshnessPillView, type PillReading } from '@/components/shell/freshness-pill'
import { SearchTrigger } from '@/components/shell/palette'
import { PurposeControl, PurposeSummary } from '@/features/bank-data/purpose-control'
import { account as demoAccount, purposeSettings } from '@/features/bank-data/fixtures'

// /design: the design-system gallery (spec v2, direction B). Static samples with invented demo data only: no request is
// made and nothing here is a real account. The clock is fixed so the relative times read the same in every capture.
const NOW = Date.parse('2026-11-18T09:00:00Z')
const ago = (ms: number) => new Date(NOW - ms).toISOString()
const MIN = 60_000
// The PurposeControl sample: a savings account the person set as their emergency fund.
const DEMO_ACCOUNT = demoAccount('demo', { name: 'Emergency fund', identifier_hint: '0388', provider_account_type: 'SVGS', purpose: 'emergency_fund', purpose_source: 'user', default_purpose: 'savings', purpose_version: 1 })
const DEMO_PURPOSES = purposeSettings()
const HOUR = 60 * MIN

// The pill's wordings for each state (spec v2 3.3), as pillReading words them; demo dates only.
const PILL_SAMPLES: PillReading[] = [
  { state: 'fresh', tone: 'fresh', short: 'Bank data fetched 18 h ago', spoken: 'Bank data fetched 18 hours ago' },
  { state: 'stale', tone: 'stale', short: '1 of 2 banks stale', detail: 'oldest bank date 2026-11-14', spoken: '1 of 2 banks stale. Oldest bank date 2026-11-14' },
  { state: 'old-bank-date', tone: 'stale', short: 'Fetched 12 min ago', detail: 'oldest bank date 2020-07-07', spoken: 'Bank data fetched 12 minutes ago, but the oldest bank date is 2020-07-07' },
  { state: 'failed', tone: 'error', short: 'Bank refresh failed', spoken: 'Bank refresh failed' },
  { state: 'reconnect', tone: 'error', short: 'Reconnect needed', spoken: 'Reconnect needed' },
  { state: 'never', tone: 'neutral', short: 'Not fetched yet', spoken: 'Bank data not fetched yet' },
  { state: 'offline', tone: 'neutral', short: 'Offline', detail: 'data from 18 h ago', spoken: 'Offline. Data from 18 hours ago' },
]

function Entry({ id, title, note, children }: { id: string; title: string; note?: ReactNode; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="space-y-3">
      <div>
        <h2 id={id} className="text-heading font-semibold">
          {title}
        </h2>
        {note && <p className="mt-0.5 text-small text-muted-foreground">{note}</p>}
      </div>
      {children}
    </section>
  )
}

// Invented attention items for the gallery (the same shape Home builds from GET /attention).
const DEMO_CHIPS: AttentionChip[] = [
  { key: 'r', kind: 'needs-review', tone: 'error', to: '/matches', text: '1 payment match lost its bank transaction' },
  { key: 'o', kind: 'overdue', tone: 'overdue', to: '/month', text: '2 overdue', amount: { amount: '65.00', currency: 'EUR' } },
  { key: 's', kind: 'suggested', tone: 'upcoming', to: '/matches', text: '2 payment matches to review' },
  { key: 'b', kind: 'stale-bank', tone: 'stale', to: '/connections', text: 'North Bank: fetched', since: new Date(NOW - 3 * 24 * HOUR).toISOString() },
  { key: 'c', kind: 'consent', tone: 'stale', to: '/connections', text: '1 bank consent ends soon' },
  { key: 'u', kind: 'unmatched', tone: 'neutral', to: '/transactions', text: '6 outgoing payments not matched, 30 days' },
  { key: 'g', kind: 'suggestions', tone: 'neutral', to: '/suggestions', text: '1 suggestion to review' },
]

function OrganiseSample() {
  const [kind, setKind] = useState<'category' | 'label' | 'bucket'>('category')
  return (
    <div className="space-y-3">
      <SegmentedControl
        label="Show"
        value={kind}
        onChange={setKind}
        segments={[
          { key: 'category', label: 'Categories', count: 12 },
          { key: 'label', label: 'Labels', count: 4 },
          { key: 'bucket', label: 'Buckets', count: 2 },
        ]}
      />
      <AboutThis>
        <p>Archiving keeps a definition and everything assigned to it, and only stops new use. Deleting is for one that nothing uses.</p>
      </AboutThis>
      <Card className="flex items-center gap-3 px-4 py-2.5">
        <span className="min-w-0 flex-1 text-small font-semibold">Groceries</span>
        <span className="text-small text-muted-foreground">Under Food</span>
        <ActionsMenu
          id="design-actions"
          name="Groceries"
          actions={[
            { key: 'rename', label: 'Rename or move' },
            { key: 'archive', label: 'Archive' },
            { key: 'delete', label: 'Delete', destructive: true },
          ]}
        />
      </Card>
    </div>
  )
}

function SheetDemo() {
  const [open, setOpen] = useState(false)
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <Button variant="outline" onClick={() => setOpen(true)}>
        Open a sheet
      </Button>
      {open && (
        <SheetContent
          title="Record a payment"
          description="A sample form; nothing is saved."
          form={{
            onSubmit: (e) => {
              e.preventDefault()
              setOpen(false)
            },
          }}
          footer={
            <>
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
              <Button type="submit">Done</Button>
            </>
          }
        >
          <label className="grid gap-1 text-sm">
            Amount paid (EUR)
            <input data-autofocus defaultValue="64.30" className="h-11 rounded-xl border border-border-control bg-surface px-3 lg:h-9" />
          </label>
        </SheetContent>
      )}
    </Sheet>
  )
}

function BentoSample() {
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-12 [&>*]:min-w-0">
      <StatTile
        variant="hero"
        level={3}
        className="lg:col-span-6"
        icon={Wallet}
        label="Balance"
        caption="day-to-day accounts"
        action={<CardLink href="#bento">Accounts</CardLink>}
        value={<Money amount="3295.38" currency="EUR" size="hero" />}
        sub={
          <>
            <Caveat short />
            <p>
              2 accounts · <FreshnessLine state="fresh" fetchedAt={ago(18 * HOUR)} bankDate="2026-11-17" now={NOW} />
            </p>
          </>
        }
        footer={<>Savings, emergency fund and cards are not counted.</>}
      >
        <div className="mt-4 space-y-3">
          <div className="rounded-xl bg-muted p-3">
            <div className="flex flex-wrap items-center gap-2">
              <Money amount="1284.90" currency="GBP" size="stat" />
              <FreshnessChip state="stale" fetchedAt={ago(3 * 24 * HOUR)} now={NOW} />
            </div>
            <div className="mt-0.5 text-label text-muted-foreground">
              1 account · bank date <DateText value="2026-11-14" />
            </div>
          </div>
          <div className="rounded-xl border border-dashed border-border-control px-3 py-2 text-xs text-muted-foreground">
            ≈ <Money amount="4761.71" currency="EUR" className="text-foreground" /> both currencies, converted for reference at{' '}
            <DateText value="2026-11-17" /> rates · includes the stale GBP balance
          </div>
        </div>
      </StatTile>
      <div className="grid gap-4 sm:grid-cols-2 lg:col-span-6">
        <StatTile
          level={3}
          icon={ArrowDownLeft}
          tone="paid"
          label="Money in"
          caption="Nov so far"
          value={<Money amount="3412.00" currency="EUR" size="tile" />}
          sub={
            <>
              1-18 Oct: <Money amount="3342.00" currency="EUR" size="inline" />
            </>
          }
          footer={
            <>
              <CompareBars weeks={[[0, 1200, 2012, 200], [1500, 1842, 0]]} labels={['Nov', 'Oct']} className="mb-3" />
              <span className="flex justify-between">
                <span>GBP</span>
                <Money amount="0.00" currency="GBP" className="text-foreground" />
              </span>
            </>
          }
        />
        <StatTile
          level={3}
          icon={ArrowUpRight}
          tone="neutral"
          label="Money out"
          caption="Nov so far"
          value={<Money amount="2186.45" currency="EUR" size="tile" />}
          sub={
            <>
              1-18 Oct: <Money amount="2386.10" currency="EUR" size="inline" />
            </>
          }
          footer={
            <>
              <CompareBars weeks={[[12.45, 900, 1000, 274], [400.1, 986, 1000]]} labels={['Nov', 'Oct']} className="mb-3" />
              <span className="flex justify-between">
                <span>GBP</span>
                <Money amount="118.40" currency="GBP" className="text-foreground" />
              </span>
            </>
          }
        />
      </div>
      <Section level={3} title="November commitments" className="lg:col-span-7" action={<CardLink href="#bento">Monthly view</CardLink>}>
        <ProgressSplit currency="EUR" paid="969.99" overdue="65.00" upcoming="92.29" />
        <p className="mt-2 text-label text-muted-foreground">Also 34.00 GBP upcoming. Currencies are never added together.</p>
      </Section>
      <Section level={3} title="Upcoming and overdue" className="lg:col-span-5" action={<CardLink href="#bento">View all</CardLink>}>
        <ul className="space-y-2">
          {(
            [
              ['Server hosting', <>Due 12 Nov · suggestion waiting</>, '20.00', 'overdue', Server],
              [
                'Home insurance',
                <>
                  From October · planned <DateText value="2026-11-25" />
                </>,
                '45.00',
                'overdue',
                ShieldCheck,
              ],
              ['Electricity', <>Due 22 Nov</>, '64.30', 'upcoming', Zap],
            ] as const
          ).map(([name, sub, amount, status, icon]) => (
            <li key={name} className={`flex items-center gap-3 rounded-xl p-2.5 ${status === 'overdue' ? 'bg-status-overdue-bg' : 'bg-muted'}`}>
              <IconBox icon={icon} size="md" className={`bg-surface ${status === 'overdue' ? 'text-status-overdue' : 'text-muted-foreground'}`} />
              <div className="min-w-0 flex-1">
                <div className="truncate text-small font-semibold">{name}</div>
                <div className="text-label text-muted-foreground">{sub}</div>
              </div>
              <div className="text-right text-small">
                <Money amount={amount} currency="EUR" />
                <div className="mt-0.5">
                  <StatusPill timing={null} status={status} size="xs" />
                </div>
              </div>
            </li>
          ))}
        </ul>
      </Section>
    </div>
  )
}

const TONES: [Tone, string][] = [
  ['primary', 'Primary'],
  ['neutral', 'Neutral'],
  ['paid', 'Paid'],
  ['upcoming', 'Upcoming'],
  ['overdue', 'Overdue'],
  ['stale', 'Stale'],
  ['error', 'Error'],
]

function ToastDemo() {
  const toast = useToast()
  const [paid, setPaid] = useState(false)
  return (
    <Card className="flex flex-wrap items-center gap-3 p-4">
      <p className="min-w-0 flex-1 basis-48 text-sm">
        Rent, <DateText value="2026-11-01" />: <StatusPill timing={null} status={paid ? 'paid' : 'upcoming'} />
      </p>
      <Button
        disabled={paid}
        onClick={() => {
          setPaid(true)
          toast({ title: 'Marked Rent as paid', description: 'Recorded by you for 2026-11-01.', undo: () => setPaid(false) })
        }}
      >
        Mark as paid
      </Button>
      <Button
        variant="outline"
        onClick={() => toast({ title: 'Could not save', description: 'Nothing was changed.', tone: 'error', retry: () => undefined })}
      >
        Show a failed save
      </Button>
    </Card>
  )
}

export function DesignPage() {
  return (
    <div className="space-y-10">
      <PageHeader
        title="Design system"
        description={
          <>
            Spec v2, direction B (Bento): tokens, type and primitives in the active theme. Switch the theme in the header; every sample follows it.
            See <Mono className="whitespace-nowrap">docs/design-system.md</Mono>. Demo data only.
          </>
        }
      />

      <Entry id="bento" title="Bento sample" note="The primitives together, as on the spec v2 Home: the Balance with its caveat and two clocks, money in and out with the server's previous-period figure, the month split and a list card.">
        <BentoSample />
      </Entry>

      <Entry id="type" title="Type" note="Inter Variable (latin and latin-ext, self-hosted) with cv11 and ss01; amounts use tabular figures.">
        <Card className="space-y-2 p-5">
          <p className="text-hero-sm font-semibold tracking-tight tabular-nums lg:text-hero">3 295.38</p>
          <p className="text-tile-sm font-semibold tracking-tight tabular-nums lg:text-tile">3 412.00</p>
          <p className="text-stat font-semibold tracking-tight tabular-nums">969.99</p>
          <p className="text-page-sm font-semibold tracking-tight lg:text-page">Page title 26/32, 22/28 on phones</p>
          <p className="text-heading font-semibold">Card title 15/20</p>
          <p className="text-sm">Body and table cells 14/20. Lithuanian: ąčęėįšųūž ĄČĘĖĮŠŲŪŽ.</p>
          <p className="text-small text-muted-foreground">Secondary text 13/18</p>
          <p className="text-xs text-muted-foreground">Sub-line and meta 12/16</p>
          <p className="text-label font-semibold tracking-wider text-muted-foreground uppercase">Group label 11/16</p>
          <p className="text-sm tabular-nums">
            Tabular: <span className="inline-block">1 111.11</span> · <span className="inline-block">8 888.88</span>
          </p>
        </Card>
      </Entry>

      <Entry id="money" title="Money" note="Sizes hero, tile, stat, row and inline; the code is muted at about 0.4x. Exact decimal text, grouped with a narrow no-break space, the ISO code after it. Never parsed into a number.">
        <Card className="flex flex-wrap items-end gap-x-8 gap-y-4 p-5">
          <Money amount="3295.38" currency="EUR" size="hero" />
          <Money amount="3412.00" currency="EUR" size="tile" />
          <Money amount="969.99" currency="EUR" size="stat" />
          <span className="text-sm">
            <Money amount="-23.40" currency="EUR" />
          </span>
          <span className="text-sm">
            <Money amount="250.00" currency="EUR" signed direction />
          </span>
          <span className="text-sm">
            Inline: you paid <Money amount="1200.00" currency="EUR" size="inline" /> on <DateText value="2026-11-01" />.
          </span>
        </Card>
      </Entry>

      <Entry id="freshness" title="Freshness: two clocks" note="Our fetch and the bank's own date, worded apart. Fresh only when the fetch is fresh and the bank date is at most 3 days behind it; otherwise the age of the bank date is named.">
        <Card className="space-y-3 p-5 text-xs text-muted-foreground">
          <p>
            <FreshnessLine state="fresh" fetchedAt={ago(18 * HOUR)} bankDate="2026-11-17" now={NOW} />
          </p>
          <p>
            <FreshnessLine state="fresh" fetchedAt={ago(12 * MIN)} bankDate="2020-07-07" now={NOW} />
          </p>
          <p>
            <FreshnessLine state="stale" fetchedAt={ago(3 * 24 * HOUR)} bankDate="2026-11-14" now={NOW} />
          </p>
          <div className="flex flex-wrap gap-2">
            <FreshnessChip state="fresh" fetchedAt={ago(18 * HOUR)} bankDate="2026-11-17" now={NOW} />
            <FreshnessChip state="fresh" fetchedAt={ago(12 * MIN)} bankDate="2020-07-07" now={NOW} />
            <FreshnessChip state="stale" fetchedAt={ago(3 * 24 * HOUR)} now={NOW} />
            <FreshnessChip state="failed" />
            <FreshnessChip state="reconnect" />
            <FreshnessChip state="disconnected" />
            <FreshnessChip state="never" />
          </div>
        </Card>
      </Entry>

      <Entry id="chips" title="Chips" note="Pills h-6, icon and words. Status pills keep the status icons. Your changes are dashed violet; suggestions are dashed blue and ask a question.">
        <Card className="space-y-3 p-5">
          <div className="flex flex-wrap gap-2">
            {(['paid', 'upcoming', 'due', 'partially_paid', 'overdue', 'deferred', 'not_recorded', 'stale', 'error', 'pending'] as Status[]).map((s) => (
              <StatusPill timing={null} key={s} status={s} />
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            <Chip>All 48</Chip>
            <Chip icon={Repeat}>Own transfer</Chip>
            <CorrectionChip bankValue="Software">Health</CorrectionChip>
            <CorrectionChip kind="recorded">Recorded by you</CorrectionChip>
            <SuggestionChip>Server hosting</SuggestionChip>
          </div>
        </Card>
      </Entry>

      <Entry id="marks" title="Categories, labels and merchants" note="A category is filled and a label is outlined, in one of twelve colours. The tile keeps its size while an icon or a logo loads, and shows a letter when there is none.">
        <Card className="grid gap-4 p-4">
          <div className="flex flex-wrap gap-2">
            {COLOURS.map((color) => (
              <CategoryChip key={color} category={{ name: color, color }} />
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <LabelChip label={{ name: 'Weekly', color: 'blue' }} />
            <LabelChip label={{ name: 'Shared', color: 'pink' }} onRemove={() => {}} />
          </div>
          <div className="flex flex-wrap items-center gap-3">
            {(['sm', 'md', 'lg'] as const).map((size) => (
              <CategoryMark key={size} size={size} category={{ name: 'Groceries', color: 'green', icon: 'mdi:basket' }} />
            ))}
            <MerchantMark merchant={{ name: 'Fresh Market' }} category={{ name: 'Groceries', color: 'green' }} />
          </div>
        </Card>
      </Entry>

      <Entry id="relative-time" title="RelativeTime" note="Our fetch clock as relative text, refreshed every 30 s; the exact UTC instant is the tooltip and is read out.">
        <Card className="p-5">
          <ul className="grid gap-2 text-sm sm:grid-cols-3">
            {[0.5, 12, 180, 30 * 60, 4 * 24 * 60, 20 * 24 * 60].map((m) => (
              <li key={m}>
                Fetched <RelativeTime value={ago(m * MIN)} now={NOW} />
              </li>
            ))}
          </ul>
        </Card>
      </Entry>

      <Entry id="progress-split" title="ProgressSplit" note="Paid, overdue and upcoming for one currency. Geometry only from the amounts; the legend and the image name carry the values. A non-zero part is at least 2 px.">
        <Card className="space-y-6 p-5">
          <ProgressSplit currency="EUR" paid="969.99" overdue="65.00" upcoming="92.29" />
          <ProgressSplit currency="GBP" paid="12.00" overdue="0.00" upcoming="118.40" />
          <ProgressSplit currency="EUR" paid="1200.00" overdue="0.00" upcoming="0.00" size="sm" legend={false} />
        </Card>
      </Entry>

      <Entry id="charts" title="Spark, Bars and CompareBars" note="Hand-drawn SVG and bars, decorative: the values they draw are always beside them as text. CompareBars draws two server figures, never their difference.">
        <div className="grid gap-4 sm:grid-cols-3">
          <Card className="p-5">
            <Spark values={[3510, 3490, 3300, 3310, 3295, 3280, 3420, 3295]} fill fluid height={48} />
            <p className="mt-2 text-xs text-muted-foreground">
              Everyday account, last 30 days: <Money amount="3295.38" currency="EUR" size="inline" /> on <DateText value="2026-11-17" />
            </p>
          </Card>
          <Card className="p-5">
            <Bars values={[120, 140, 600, 90, 210, 480, 130, 240]} />
            <p className="mt-2 text-xs text-muted-foreground">Money out by week, last 8 weeks; this week 240.00 EUR.</p>
          </Card>
          <Card className="p-5">
            <CompareBars current={3412} previous={3342} />
            <p className="mt-2 text-xs text-muted-foreground">
              CompareBars: Nov so far <Money amount="3412.00" currency="EUR" size="inline" />; 1-18 Oct <Money amount="3342.00" currency="EUR" size="inline" />.
            </p>
            <CompareBars weeks={[[0, 1200, 2012, 200], [1500, 1842, 0]]} labels={['Nov', 'Oct']} className="mt-4" />
            <p className="mt-2 text-xs text-muted-foreground">With weeks: the server's weeks of each span, named by month, in equal slots per week; a zero week is a 1 px line, a short week is narrower and a single outlier is cut with a break mark. The amounts go beside them as a table and, with a name and read-outs, on hover and focus.</p>
          </Card>
        </div>
      </Entry>

      <Entry id="stat-tile" title="StatTile" note="Hero and small. The tone colours the icon box or the 8 px dot only, never the figure; a status tone takes the status icon. No percentage chips: a comparison is the server's previous-period figure.">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {TONES.map(([tone, name]) => (
            <StatTile
              key={tone}
              level={3}
              tone={tone}
              // Status tones take their icon from the status map (Overdue a triangle, Stale History, Error OctagonX).
              icon={tone === 'primary' || tone === 'neutral' ? PiggyBank : undefined}
              label={name + ' tone'}
              value={<Money amount="14590.55" currency="EUR" size="tile" />}
              sub="2 savings accounts"
            />
          ))}
          <StatTile level={3} dot tone="overdue" label="Overdue" value={<Money amount="65.00" currency="EUR" size="stat" />} sub={
              <>
                2 · since <DateText value="2026-10-15" />
              </>
            }
          />
        </div>
      </Entry>

      <Entry id="page-header" title="PageHeader" note="Title (26 px, 22 px on phones), one quiet sub-line, actions on the right; below lg the actions take their own row, 44 px tall. Shown here as h2; on a page it is the h1.">
        <Card className="p-5">
          <PageHeader
            level={2}
            className="mb-0"
            title="Accounts"
            description="A balance is what the bank reported; it is not money that is safe to spend."
            actions={
              <Button variant="outline">
                <Plus aria-hidden className="size-4" />
                Connect a bank
              </Button>
            }
          />
        </Card>
      </Entry>

      <Entry id="card" title="Card, Section and IconBox" note="Card is the 16 px surface with the soft shadow; Section adds a named heading, an optional icon box and count, and a right-hand link.">
        <div className="grid gap-4 md:grid-cols-2">
          <Card className="p-5 text-sm">A plain Card with padding 20.</Card>
          <Section level={3} title="Bank balances" count={5} icon={Landmark} action={<CardLink href="#card">View all</CardLink>}>
            <p className="text-sm text-muted-foreground">Section body.</p>
          </Section>
        </div>
      </Entry>

      <Entry id="caveat" title="Caveat and Kbd" note="The one caveat sentence, unchanged wherever it appears, and its short form next to the Balance. Key caps for shortcut hints.">
        <Card className="space-y-3 p-5">
          <Caveat />
          <Caveat short />
          <p className="text-sm">
            Find a page or action <Kbd>Ctrl K</Kbd>
          </p>
        </Card>
      </Entry>

      <Entry id="empty" title="EmptyState" note="In the card that would hold the data, with the next step.">
        <EmptyState
          id="empty-sample"
          title="No commitments yet"
          action={
            <Button>
              <Plus aria-hidden className="size-4" />
              Add a commitment
            </Button>
          }
        >
          Add rent, subscriptions and other recurring payments to see what is paid, upcoming and overdue.
        </EmptyState>
      </Entry>

      <Entry id="skeleton" title="Skeleton" note="Shapes of the content while it loads, with the loading text for screen readers. Static when reduced motion is on.">
        <div className="grid gap-4 sm:grid-cols-2">
          <Card role="status" className="space-y-3 p-5">
            <span className="sr-only">Loading balances…</span>
            <div className="flex items-center gap-2">
              <Skeleton className="size-8 rounded-xl" />
              <Skeleton className="h-4 w-28" />
            </div>
            <Skeleton className="h-10 w-48" />
            <Skeleton className="h-3 w-64 max-w-full" />
          </Card>
          <Card role="status" className="space-y-2 p-5">
            <span className="sr-only">Loading transactions…</span>
            {[0, 1, 2].map((i) => (
              <div key={i} className="flex items-center gap-3">
                <Skeleton className="size-9 rounded-full" />
                <div className="flex-1 space-y-1.5">
                  <Skeleton className="h-3.5 w-2/3" />
                  <Skeleton className="h-3 w-1/3" />
                </div>
                <Skeleton className="h-3.5 w-16" />
              </div>
            ))}
          </Card>
        </div>
      </Entry>

      <Entry
        id="shell"
        title="Shell: rail, tab bar, More sheet, top bar"
        note="Around this page: the icon rail from lg (88 px, one item per area, Settings at its foot, the current area filled), the tab bar and More sheet below lg, and the top-bar tools on the title's row. Review carries its count in its name. The FreshnessPill words both clocks, worst state first, and never says Fresh."
      >
        <Card className="space-y-4 p-5">
          <ul aria-label="FreshnessPill states" className="flex flex-wrap gap-2">
            {PILL_SAMPLES.map((r) => (
              <li key={r.state + r.short} className="max-w-full min-w-0">
                <FreshnessPillView reading={r} />
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap items-center gap-2">
            <FreshnessPillView reading={PILL_SAMPLES[1]!} compact />
            <span className="text-small text-muted-foreground">Compact on phones: the first clause only; the whole sentence stays in the name.</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <SearchTrigger />
          </div>
        </Card>
      </Entry>

      <Entry
        id="segmented"
        title="SegmentedControl, AboutThis and the ⋯ menu"
        note="A segmented control switches what one card shows (it replaces tabs): pressed-state buttons in a rounded-xl group, counts only when known, scrolling sideways on a phone. AboutThis keeps a page's longer explanation in a closed disclosure under the header. The ⋯ menu holds a row's secondary actions, named Actions for <name>."
      >
        <OrganiseSample />
      </Entry>

      <Entry id="toast" title="Toast with Undo" note="The outcome of an action, with Undo where it can be reversed. A failed save stays until dismissed, with Retry. Pauses on hover and focus; F8 moves to it.">
        <ToastDemo />
      </Entry>

      <Entry
        id="attention-strip"
        title="AttentionStrip"
        note="Home's Needs attention (S1a): one link per thing that needs the person, most urgent first, each with a tone icon and words. Pills from lg, full-width 44 px rows below. Each link appears only when its count is above zero; with none it says: Nothing needs you right now."
      >
        <AttentionStrip chips={DEMO_CHIPS} now={NOW} />
      </Entry>

      <Entry id="sheet" title="Sheet" note="A dialog from the right, 440 px from lg and full screen below. Focus is trapped inside, starts on the field marked data-autofocus, Escape closes it and focus returns to what opened it. Its footer keeps the actions in view: below lg the header scrolls away and the footer stays.">
        <SheetDemo />
      </Entry>
      <Entry id="setting-row" title="SettingRow and SourceChip" note="One setting (S10a): label and hint, the control, and where the value comes from. Dashed with a pen is stored here, solid with a lock is pinned by the configuration, the outline is the default. A pinned value is text, and a changed one says what it was, with Undo.">
        <Card className="max-w-4xl">
          <ul className="@container divide-y divide-border">
            <SettingRow name="demo-changed" label="Refresh interval" source="api" was="6h" labelsControl control={(ids) => <Input id={ids.id} defaultValue="4h" className="@min-[46rem]:max-w-44" />} />
            <SettingRow name="demo-pinned" label="Treat data as stale after" hint="Set outside Ledger. Change it there and restart." source="environment" group control={() => <ValueWell>24h</ValueWell>} />
            <SettingRow name="demo-default" label="Consent lifetime" source="default" group control={() => <ValueWell>1h</ValueWell>} />
          </ul>
        </Card>
      </Entry>

      <Entry
        id="purpose-control"
        title="PurposeControl and AreaChart"
        note="An account's purpose (S4): seven radios, the bank default named, the chosen one dashed violet when it is your change. On an account page a choice saves at once with Saving…, then a Toast with Undo; here it stays on the page. The phone line opens the same control in the Sheet. AreaChart is the stepped 90-day balance; its Table view lists the same points."
      >
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_380px]">
          <div className="space-y-4">
            <PurposeSummary account={DEMO_ACCOUNT} settings={DEMO_PURPOSES} canWrite={false} canAudit={false} />
            <Section level={3} title="Booked balance, last 90 days">
              <AreaChart points={[500, 500, 1500, 2500, 2500, 3500, 5000].map((y, i) => ({ x: i, y }))} />
            </Section>
          </div>
          <PurposeControl account={DEMO_ACCOUNT} settings={DEMO_PURPOSES} canWrite canAudit={false} demo />
        </div>
      </Entry>

      <Entry
        id="same-scale-bars"
        title="SameScaleBars"
        note="The outlook's comparison (S7): the bank balance and the commitments still due as two bars on one scale, named by the same figures. Bare fills from a shared zero line with no track behind them, so the space beside the shorter bar is never a remainder; a balance at or below zero draws an empty dashed track that says so in words, and an amount that cannot be read draws no bars."
      >
        <Card className="max-w-md space-y-3 p-4">
          <SameScaleBars
            label="Bank balance 3 295.38 and commitments still due 1 335.00 EUR, drawn on one scale"
            bars={[
              { key: 'balance', label: 'Bank balance', amount: '3295.38', fill: 'chart-1' },
              { key: 'still-due', label: 'Still due', amount: '1335.00', fill: 'neutral' },
            ]}
          />
          <SameScaleBars
            label="Bank balance minus 20.00 and commitments still due 7.50 GBP, drawn on one scale"
            bars={[
              { key: 'balance', label: 'Bank balance', amount: '-20.00', fill: 'chart-1' },
              { key: 'still-due', label: 'Still due', amount: '7.50', fill: 'neutral' },
            ]}
          />
        </Card>
      </Entry>

      {TOKEN_GROUPS.map((g) => (
        <section key={g.title} aria-labelledby={`tok-${g.id}`} className="space-y-3">
          <h2 id={`tok-${g.id}`} className="text-heading font-semibold">
            {g.title}
          </h2>
          <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {g.tokens.map((t) => (
              <li key={t.name} className="flex items-center gap-3 rounded-md border border-border bg-surface p-2 shadow-sm">
                <span aria-hidden className={`size-8 shrink-0 rounded-sm border border-border-control ${t.swatch}`} />
                <span className="min-w-0">
                  <Mono>--{t.name}</Mono>
                  <span className="block text-xs text-muted-foreground">{t.note}</span>
                </span>
              </li>
            ))}
          </ul>
        </section>
      ))}

      <section aria-labelledby="tok-status-badges" className="space-y-3">
        <h2 id="tok-status-badges" className="text-heading font-semibold">
          Status badges
        </h2>
        <p className="text-sm text-muted-foreground">
          Icon and label always travel together; colour is reinforcement only. Emphasis tiers: strong (solid), default
          (tint), quiet (plain). Commitment status and data state are separate axes.
        </p>
        {(
          [
            ['Commitment status', COMMITMENT_STATUSES],
            ['Data state', DATA_STATES],
          ] as const
        ).map(([title, group]) => (
          <div key={title} className="space-y-2">
            <h3 className="text-sm font-semibold">{title}</h3>
            <ul className="flex flex-wrap gap-2">
              {(Object.keys(group) as Status[]).map((s) => (
                <li key={s}>
                  <StatusBadge timing={null} status={s} />{' '}
                  <span className="text-xs text-muted-foreground">{STATUSES[s].tier}</span>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </section>

      <section aria-labelledby="tok-controls" className="space-y-3">
        <h2 id="tok-controls" className="text-heading font-semibold">
          Controls, radii and elevation
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          <Button>Primary</Button>
          <Button variant="secondary">Secondary</Button>
          <Button variant="outline">Outline</Button>
          <Button variant="ghost">Ghost</Button>
        </div>
        <div className="flex flex-wrap gap-3">
          <div className="rounded-md border border-border bg-surface p-3 shadow-sm">radius 6px, small badges</div>
          <div className="rounded-xl border border-border bg-muted p-3">radius 12px, wells, rows, controls</div>
          <div className="rounded-card border border-border bg-surface p-3 shadow-card">radius 16px, card and its shadow</div>
          <div className="rounded-full border border-border bg-surface px-3 py-1.5">full, pills and avatars</div>
          <div className="rounded-chip border border-border bg-surface px-3 py-1.5">chip, 0.75rem: a pill on one line, a rounded box when it wraps</div>
        </div>
        <p>
          Identifier: <Mono>tx_01HZX4K9</Mono>
        </p>
      </section>
    </div>
  )
}
