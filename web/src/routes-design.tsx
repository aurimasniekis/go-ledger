import { useState, type ReactNode } from 'react'
import { CircleCheck, ArrowDownLeft, ArrowUpRight, CalendarDays, Landmark, PiggyBank, Plus, Repeat, TriangleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Mono } from '@/components/mono'
import { COMMITMENT_STATUSES, DATA_STATES, STATUSES, StatusBadge, type Status } from '@/components/status-badge'
import { PageHeader } from '@/components/page-header'
import { Card, CardLink, Section } from '@/components/card'
import { StatTile, type Tone } from '@/components/stat-tile'
import { Money } from '@/components/money'
import { RelativeTime } from '@/components/relative-time'
import { ProgressSplit } from '@/components/progress-split'
import { EmptyState } from '@/components/state-panels'
import { Skeleton } from '@/components/skeleton'
import { useToast } from '@/components/toast'
import { DateText } from '@/components/formatted'
import { TOKEN_GROUPS } from '@/lib/tokens'

// /design: the design-system gallery (direction B, Bento). Static samples with invented demo data only: no request is
// made and nothing here is a real account. The clock is fixed so the relative times read the same in every capture.
const NOW = Date.parse('2026-11-18T09:00:00Z')
const ago = (ms: number) => new Date(NOW - ms).toISOString()
const MIN = 60_000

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

/** The fetch-state line used in the samples: freshness (our clock) and the bank's own date, never merged. */
function Freshness({ fetched, bankDate }: { fetched: string; bankDate: string }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-1">
      <span className="inline-flex items-center gap-1 text-status-paid">
        <CircleCheck aria-hidden className="size-3.5" />
        Fresh
      </span>
      <span aria-hidden>·</span>
      <span>
        fetched <RelativeTime value={fetched} now={NOW} />
      </span>
      <span aria-hidden>·</span>
      <span>
        bank date <DateText value={bankDate} />
      </span>
    </span>
  )
}

function BentoSample() {
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-12 [&>*]:min-w-0">
      <StatTile
        variant="hero"
        level={3}
        className="lg:col-span-7"
        icon={Landmark}
        label="Bank balances"
        action={<CardLink href="#bento">Accounts</CardLink>}
        value={<Money amount="17473.56" currency="EUR" size="hero" />}
        meta={
          <>
            5 day-to-day accounts · <Freshness fetched={ago(18 * 60 * MIN)} bankDate="2026-11-17" />
          </>
        }
        footer={<>As each bank last reported · not money that is safe to spend.</>}
      >
        <div className="mt-auto grid gap-3 pt-4 sm:grid-cols-2">
          <div className="rounded-xl bg-muted p-3">
            <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
              <span>GBP</span>
              <StatusBadge status="stale" label="Stale, 3 days" />
            </div>
            <div className="mt-1">
              <Money amount="1284.90" currency="GBP" size="figure-sm" />
            </div>
            <div className="mt-0.5 text-label text-muted-foreground">
              1 account · bank date <DateText value="2026-11-14" />
            </div>
          </div>
          <div className="rounded-xl border border-dashed border-border-control p-3">
            <div className="text-xs text-muted-foreground">Converted, for reference</div>
            <div className="mt-1">
              ≈ <Money amount="18939.89" currency="EUR" size="figure-sm" />
            </div>
            <div className="mt-0.5 text-label text-muted-foreground">
              1 GBP = 1.1412 EUR · rate date <DateText value="2026-11-17" />
            </div>
          </div>
        </div>
      </StatTile>
      <div className="grid gap-4 sm:grid-cols-2 lg:col-span-5 lg:grid-cols-1">
        <StatTile
          level={3}
          icon={ArrowDownLeft}
          tone="paid"
          label="Money in · November"
          value={<Money amount="3412.00" currency="EUR" size="figure" />}
          delta={{ direction: 'up', value: '+2.1%', detail: '+70.00 EUR vs same point last month' }}
          footer={
            <span className="flex justify-between">
              <span>GBP</span>
              <Money amount="0.00" currency="GBP" className="text-foreground" />
            </span>
          }
        />
        <StatTile
          level={3}
          icon={ArrowUpRight}
          tone="neutral"
          label="Money out · November"
          value={<Money amount="2186.45" currency="EUR" size="figure" />}
          delta={{ direction: 'down', value: '8.4%', detail: '-199.65 EUR vs same point last month' }}
          footer={
            <span className="flex justify-between">
              <span>GBP</span>
              <Money amount="118.40" currency="GBP" className="text-foreground" />
            </span>
          }
        />
      </div>
      <Section level={3} title="November commitments" icon={CalendarDays} className="lg:col-span-7" action={<CardLink href="#bento">Monthly view</CardLink>}>
        <p className="flex items-baseline gap-2">
          <span className="text-figure font-semibold tabular-nums">2</span>
          <span className="text-sm text-muted-foreground">of 6 paid in EUR · 1 GBP still to come</span>
        </p>
        <ProgressSplit className="mt-3" currency="EUR" paid="969.99" overdue="65.00" upcoming="92.29" />
        <p className="mt-2 text-label text-muted-foreground">Overdue includes 45.00 EUR carried in from October.</p>
      </Section>
      <Section level={3} title="Upcoming and overdue" className="lg:col-span-5" action={<CardLink href="#bento">View all</CardLink>}>
        <ul className="space-y-2">
          {(
            [
              ['Home insurance', 'Planned for 2026-11-25', '45.00', 'overdue'],
              ['Server hosting', 'Due 2026-11-12', '20.00', 'overdue'],
              ['Electricity', 'Due 2026-11-22', '64.30', 'upcoming'],
            ] as const
          ).map(([name, sub, amount, status]) => (
            <li key={name} className={`flex items-center gap-3 rounded-xl p-2.5 ${status === 'overdue' ? 'bg-status-overdue-bg' : 'bg-muted'}`}>
              <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-lg bg-surface text-muted-foreground">
                <Repeat aria-hidden className="size-4" />
              </span>
              <div className="min-w-0 flex-1">
                <div className="truncate text-small font-semibold">{name}</div>
                <div className="text-label text-muted-foreground">{sub}</div>
              </div>
              <div className="text-right text-small">
                <Money amount={amount} currency="EUR" />
                <div className="mt-0.5">
                  <StatusBadge status={status} />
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
      <p className="min-w-0 flex-1 text-sm">
        Rent, 2026-11-01: <StatusBadge status={paid ? 'paid' : 'upcoming'} />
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
        onClick={() => toast({ title: 'Could not save', description: 'Nothing was changed. Try again.', tone: 'error' })}
      >
        Show a failure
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
            Direction B (Bento): tokens, type and primitives in the active theme. Switch the theme in the header; every sample follows it. See{' '}
            <Mono>docs/design-system.md</Mono>. Demo data only.
          </>
        }
      />

      <Entry id="bento" title="Bento sample" note="The primitives together, as on the B prototype's Home: a hero balance tile, money in and out tiles, a month card and a list card.">
        <BentoSample />
      </Entry>

      <Entry id="type" title="Type" note="Inter Variable (latin and latin-ext, self-hosted) with cv11 and ss01; amounts use tabular figures.">
        <Card className="space-y-2 p-5">
          <p className="text-display font-semibold tracking-tight tabular-nums">17 473.56</p>
          <p className="text-figure font-semibold tracking-tight tabular-nums">3 412.00</p>
          <p className="text-page font-semibold tracking-tight">Page title 26/32</p>
          <p className="text-heading font-semibold">Card title 15/20</p>
          <p className="text-sm">Body and table cells 14/20. Lithuanian: ąčęėįšųūž ĄČĘĖĮŠŲŪŽ.</p>
          <p className="text-small text-muted-foreground">Secondary text 13/18</p>
          <p className="text-xs text-muted-foreground">Caption and timestamps 12/16</p>
          <p className="text-label font-semibold tracking-wider text-muted-foreground uppercase">Stat label 11/16</p>
          <p className="text-sm tabular-nums">
            Tabular: <span className="inline-block">1 111.11</span> · <span className="inline-block">8 888.88</span>
          </p>
        </Card>
      </Entry>

      <Entry id="money" title="Money" note="Sizes hero, figure, figure-sm, row and inline. Exact decimal text, grouped with a narrow no-break space, the ISO code after it. Never parsed into a number.">
        <Card className="flex flex-wrap items-end gap-x-8 gap-y-4 p-5">
          <Money amount="17473.56" currency="EUR" size="hero" />
          <Money amount="3412.00" currency="EUR" size="figure" />
          <Money amount="1284.90" currency="GBP" size="figure-sm" />
          <span className="text-sm">
            <Money amount="-23.40" currency="EUR" />
          </span>
          <span className="text-sm">
            <Money amount="250.00" currency="EUR" signed direction />
          </span>
          <span className="text-sm">
            Inline: you paid <Money amount="1200.00" currency="EUR" size="inline" /> on 2026-11-01.
          </span>
        </Card>
      </Entry>

      <Entry id="relative-time" title="RelativeTime" note="Our fetch clock as relative text, refreshed every 30 s; the exact UTC instant is the tooltip and is read out. The bank's own date is a separate DateText.">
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

      <Entry id="stat-tile" title="StatTile" note="Hero and small. The tone colours the icon tile only, never the figure.">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {TONES.map(([tone, name]) => (
            <StatTile
              key={tone}
              level={3}
              tone={tone}
              icon={tone === 'overdue' || tone === 'stale' || tone === 'error' ? TriangleAlert : PiggyBank}
              label={name + ' tone'}
              value={<Money amount="14590.55" currency="EUR" size="figure-sm" />}
              meta="2 savings accounts"
            />
          ))}
        </div>
      </Entry>

      <Entry id="page-header" title="PageHeader" note="Title (26 px, 22 px on phones), one quiet sub-line, actions on the right. Shown here as h2; on a page it is the h1.">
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

      <Entry id="card" title="Card and Section" note="Card is the 16 px surface with the soft shadow; Section adds a named heading, an optional icon and count, and a right-hand link.">
        <div className="grid gap-4 md:grid-cols-2">
          <Card className="p-5 text-sm">A plain Card with padding 20.</Card>
          <Section level={3} title="Needs your attention" count={5} icon={TriangleAlert} action={<CardLink href="#card">View all</CardLink>}>
            <p className="text-sm text-muted-foreground">Section body.</p>
          </Section>
        </div>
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
              <Skeleton className="size-8 rounded-lg" />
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

      <Entry id="toast" title="Toast with Undo" note="The outcome of an action, with Undo where it can be reversed. Polite for outcomes, assertive for failures; pauses on hover and focus; F8 moves to it.">
        <ToastDemo />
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
                  <StatusBadge status={s} />{' '}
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
          <div className="rounded-sm border border-border bg-surface p-3 shadow-sm">radius 4px, elevation 1</div>
          <div className="rounded-md border border-border bg-surface-raised p-3 shadow-md">radius 6px, elevation 2</div>
          <div className="rounded-lg border border-border bg-surface p-3">radius 8px, flat</div>
          <div className="rounded-xl border border-border bg-muted p-3">radius 12px, inner tile</div>
          <div className="rounded-card border border-border bg-surface p-3 shadow-card">radius 16px, card shadow</div>
        </div>
        <p>
          Identifier: <Mono>tx_01HZX4K9</Mono>
        </p>
      </section>
    </div>
  )
}
