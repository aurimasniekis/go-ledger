// Shared pieces of the S10 mocks. Each one names the component the build should create or extend (see README.md).
import { useId, type ComponentType, type ReactNode } from 'react'
import { Dialog as DialogPrimitive } from 'radix-ui'
import { CircleCheck, ChevronRight, Eye, Lock, OctagonX, PenLine, RotateCcw, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { ReturningContent } from '@/components/ui/dialog'

export const param = (k: string) => new URLSearchParams(window.location.search).get(k)
export const state = () => param('state') ?? ''
export const readOnly = () => state() === 'readonly'

export type IconType = ComponentType<{ className?: string; 'aria-hidden'?: boolean }>
export type Source = 'default' | 'api' | 'captured' | 'yaml' | 'environment' | 'dotenv' | 'flag' | 'file'
export const LAYER: Record<Source, string> = {
  default: 'Default', api: 'Stored here', captured: 'Captured at first start', flag: 'Command-line flag',
  environment: 'Environment', dotenv: '.env file', yaml: 'YAML file', file: 'Secret file',
}
export const isPinned = (s: Source) => s !== 'default' && s !== 'api' && s !== 'captured'

// Chips here may wrap: at 200 % text a one-line chip is wider than a phone's column. rounded-chip keeps a box, not an oval.
const CHIP = 'inline-flex min-h-6 max-w-full items-center gap-1 rounded-chip px-2 py-0.5 text-label font-semibold'

/** Where a value comes from. Three looks: pinned (solid, lock), stored here (dashed violet, pen: your change), default (quiet). */
export function SourceChip({ source, plain = false, className }: { source: Source; /** Deployment: every key is configuration, so no lock. */ plain?: boolean; className?: string }) {
  if (source === 'api')
    return (
      <span data-chip className={cn(CHIP, 'border border-dashed border-manual text-manual', className)}>
        <PenLine aria-hidden className="size-3 shrink-0" />
        Stored here
      </span>
    )
  if (isPinned(source))
    return (
      <span data-chip className={cn(CHIP, 'bg-secondary text-secondary-foreground', className)}>
        {!plain && <Lock aria-hidden className="size-3 shrink-0" />}
        <span>{plain ? LAYER[source] : 'Pinned · ' + LAYER[source]}</span>
      </span>
    )
  return <span data-chip className={cn(CHIP, 'border border-border font-medium text-muted-foreground', className)}>{LAYER[source]}</span>
}

/** A neutral chip that may wrap. */
export function Tag({ icon: Icon, children, className }: { icon?: IconType; children: ReactNode; className?: string }) {
  return (
    <span data-chip className={cn(CHIP, 'bg-muted text-muted-foreground', className)}>
      {Icon && <Icon aria-hidden className="size-3 shrink-0" />}
      <span className="min-w-0">{children}</span>
    </span>
  )
}
const TONE = { error: 'bg-status-error-bg text-status-error', stale: 'bg-status-stale-bg text-status-stale' }
/** An exception: shown only when something needs the person. */
export function Flag({ tone, icon: Icon = OctagonX, children }: { tone: keyof typeof TONE; icon?: IconType; children: ReactNode }) {
  return (
    <span data-chip className={cn(CHIP, TONE[tone])}>
      <Icon aria-hidden className="size-3.5 shrink-0" />
      <span className="min-w-0">{children}</span>
    </span>
  )
}
/** A settled state in words with a neutral tick: never the paid green, which means a payment. */
export function Settled({ icon: Icon = CircleCheck, children, off = false }: { icon?: IconType; children: ReactNode; off?: boolean }) {
  return (
    <span className={cn('inline-flex items-center gap-1.5', off ? 'text-muted-foreground' : 'text-foreground')}>
      <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0">{children}</span>
    </span>
  )
}

/** An error or warning band above the content it is about. */
export function Band({ tone = 'error', icon: Icon = OctagonX, title, children, action }: { tone?: 'error' | 'stale' | 'neutral'; icon?: IconType; title: ReactNode; children?: ReactNode; action?: ReactNode }) {
  const look = tone === 'neutral' ? 'border-border bg-surface text-foreground' : tone === 'error' ? 'border-status-error bg-status-error-bg text-status-error' : 'border-status-stale bg-status-stale-bg text-status-stale'
  return (
    <div role={tone === 'neutral' ? 'note' : 'alert'} className={cn('@container mb-4 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border px-4 py-3', look)}>
      <div className="flex min-w-[min(14rem,100%)] flex-1 items-start gap-2.5">
        <Icon aria-hidden className="mt-0.5 size-4 shrink-0" />
        <div className="min-w-0">
          <p className="text-sm font-semibold">{title}</p>
          {children && <div className="mt-0.5 text-small text-foreground">{children}</div>}
        </div>
      </div>
      {action}
    </div>
  )
}
export const ReadOnlyBand = ({ grant, what }: { grant: string; what: string }) => (
  <Band tone="neutral" icon={Eye} title={'You can read ' + what + ' but not change ' + (what.endsWith('s') ? 'them' : 'it')}>
    Changing needs the <span className="font-mono text-xs">{grant}</span> grant.
  </Band>
)

/** The unsaved bar. Sticky, and the last thing in the page's flow, so its own height is reserved and the last field scrolls clear of it. */
export function UnsavedBar({ count, invalid = 0, className }: { count: number; invalid?: number; className?: string }) {
  if (count === 0) return null
  return (
    <div data-unsaved-bar className={cn('pointer-events-none sticky bottom-[calc(3.5rem+env(safe-area-inset-bottom))] z-10 bg-linear-to-t from-background from-50% to-transparent pt-4 pb-2 lg:bottom-0 lg:pb-4', className)}>
      <div role="region" aria-label="Unsaved changes" className="@container pointer-events-auto rounded-2xl border border-border-control bg-surface-raised p-2 shadow-md">
        <div className="flex flex-wrap items-center gap-2">
          <p role="status" className="min-w-0 flex-1 basis-32 px-2 text-sm font-semibold @max-[17rem]:basis-full">
            {count} unsaved {count === 1 ? 'change' : 'changes'}
            {invalid > 0 && <span className="block text-xs font-medium text-status-error">{invalid} {invalid === 1 ? 'value needs' : 'values need'} fixing before you can save</span>}
          </p>
          <div className="flex gap-2 @max-[17rem]:w-full">
            <Button type="button" variant="ghost" className="@max-[17rem]:flex-1 @max-[17rem]:px-1">Discard</Button>
            <Button type="button" className="@max-[17rem]:flex-1 @max-[17rem]:px-1">
              <span>Save<span className="@max-[24rem]:sr-only"> changes</span></span>
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}

/** The shared Sheet with a sticky action footer. From lg the header and footer stay and the body scrolls; below lg the sheet scrolls as one and only the footer stays. */
export function SheetShell({ title, description, footer, children, onClose }: { title: ReactNode; description?: ReactNode; footer?: ReactNode; children: ReactNode; onClose?: () => void }) {
  return (
    <DialogPrimitive.Root defaultOpen onOpenChange={(o) => !o && onClose?.()}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-40 bg-foreground/40" />
        <ReturningContent
          onOpenAutoFocus={(e) => e.preventDefault()}
          className="fixed inset-0 z-50 flex flex-col bg-surface-raised text-foreground shadow-card focus:outline-none max-lg:overflow-y-auto lg:inset-y-0 lg:right-0 lg:left-auto lg:w-[max(440px,27.5rem)] lg:max-w-full lg:border-l lg:border-border"
        >
          <div className="flex shrink-0 items-start gap-3 border-b border-border px-4 py-3 sm:px-5">
            <div className="min-w-0 flex-1">
              <DialogPrimitive.Title className="text-heading font-semibold">{title}</DialogPrimitive.Title>
              <DialogPrimitive.Description className={description ? 'mt-0.5 text-small text-muted-foreground' : 'sr-only'}>{description ?? title}</DialogPrimitive.Description>
            </div>
            <DialogPrimitive.Close aria-label="Close" className="-mr-1 grid size-[44px] shrink-0 place-items-center rounded-xl text-muted-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring lg:size-9">
              <X aria-hidden className="size-4" />
            </DialogPrimitive.Close>
          </div>
          <div data-sheet-body className="min-h-0 flex-1 overflow-y-auto px-4 py-4 max-lg:flex-[1_0_auto] max-lg:overflow-visible sm:px-5">{children}</div>
          {footer && (
            <div data-sheet-footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border bg-surface-raised px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] max-lg:sticky max-lg:bottom-0 max-lg:*:flex-1 max-lg:*:px-2 sm:px-5">
              {footer}
            </div>
          )}
        </ReturningContent>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}

/** One setting: label and hint, the control, its source chip in a column of its own. Stacks below 46rem of card. */
export function SettingRow({ label, hint, sensitive, source, was, error, control, children }: { label: string; hint?: ReactNode; sensitive?: boolean; source: Source; /** The saved value, when the row holds an unsaved change. */ was?: string; error?: string; control: (ids: { labelId: string; hintId: string }) => ReactNode; children?: ReactNode }) {
  const id = useId()
  const labelId = id + 'l'
  const hintId = id + 'h'
  return (
    <li
      data-changed={was !== undefined || undefined}
      className={cn(
        'relative grid gap-x-6 gap-y-2 px-4 py-3.5 sm:px-5 @min-[46rem]:grid-cols-[minmax(0,1fr)_minmax(0,22rem)_10.5rem]',
        was !== undefined && 'before:absolute before:inset-y-2 before:left-0 before:w-1 before:rounded-r-full before:bg-primary',
      )}
    >
      <div className="min-w-0 @min-[46rem]:pt-2">
        <p id={labelId} className="text-sm font-medium">{label}</p>
        {(hint || sensitive) && (
          <p id={hintId} className="mt-0.5 text-xs text-muted-foreground [overflow-wrap:anywhere]">
            {hint}
            {sensitive && <>{hint ? ' ' : ''}<span className="font-medium text-foreground">Sensitive.</span></>}
          </p>
        )}
      </div>
      <div className="min-w-0">
        {control({ labelId, hintId })}
        {error && <p className="mt-1 text-xs font-medium text-status-error">{error}</p>}
        {was !== undefined && (
          <p className="mt-1 flex flex-wrap items-center gap-x-2 text-xs">
            <span className="font-semibold text-primary">Unsaved</span>
            <span className="min-w-0 text-muted-foreground [overflow-wrap:anywhere]">was {was}</span>
            <button type="button" aria-label={'Undo the change to ' + label} className="inline-flex min-h-6 items-center gap-1 rounded-sm font-medium text-link hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring max-lg:min-h-11">
              <RotateCcw aria-hidden className="size-3" />
              Undo
            </button>
          </p>
        )}
        {children}
      </div>
      <div className="@min-[46rem]:pt-1.5"><SourceChip source={source} /></div>
    </li>
  )
}

/** A value nobody can edit here (pinned, or no write grant): text in a quiet well, readable at full contrast, never a greyed input. */
export const ValueWell = ({ children, className }: { children: ReactNode; className?: string }) => (
  <p className={cn('min-h-9 rounded-xl bg-muted px-3 py-2 text-sm [overflow-wrap:anywhere]', className)}>{children}</p>
)

/** Facts of a record: label over value on a narrow sheet, beside it when there is room. */
export function Facts({ items }: { items: [ReactNode, ReactNode][] }) {
  return (
    <dl className="@container divide-y divide-border">
      {items.map(([k, v], i) => (
        <div key={i} className="grid gap-x-4 gap-y-0.5 py-2.5 @min-[22rem]:grid-cols-[9rem_minmax(0,1fr)]">
          <dt className="text-small text-muted-foreground">{k}</dt>
          <dd className="min-w-0 text-sm [overflow-wrap:anywhere]">{v}</dd>
        </div>
      ))}
    </dl>
  )
}

export const TH = 'px-3 py-2 text-left text-label font-semibold text-muted-foreground first:pl-5 last:pr-5'
export const TD = 'px-3 py-3 align-middle first:pl-5 last:pr-5'
export const Chevron = () => <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
export const area = 'min-h-24 w-full rounded-xl border border-border-control bg-surface px-3 py-2 font-mono text-xs text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring'
export function Check({ label, hint, checked = false, mono = false }: { label: string; hint?: string; checked?: boolean; mono?: boolean }) {
  return (
    <label className="flex min-h-9 items-start gap-2.5 py-1.5 text-sm max-lg:min-h-11">
      <input type="checkbox" defaultChecked={checked} className="mt-0.5 size-4 shrink-0 accent-primary" />
      <span className="min-w-0 [overflow-wrap:anywhere]">
        <span className={mono ? 'font-mono text-xs' : undefined}>{label}</span>
        {hint && <span className="block text-xs text-muted-foreground">{hint}</span>}
      </span>
    </label>
  )
}

export interface Col<T> { head: string; /** Column width class. */ w?: string; right?: boolean; cell: (r: T) => ReactNode; /** A column of buttons: its heading is for screen readers. */ actions?: boolean }
/** A table from lg; below it one block per record (card), so nothing scrolls sideways. The first column is the row's heading. */
export function Records<T>({ caption, cols, rows, keyOf, card, top = true }: { caption: string; cols: Col<T>[]; rows: T[]; keyOf: (r: T) => string; card: (r: T) => ReactNode; top?: boolean }) {
  return (
    <>
      <table className={cn('w-full table-fixed text-sm max-lg:hidden', top && 'border-t border-border')}>
        <caption className="sr-only">{caption}</caption>
        <colgroup>{cols.map((c) => <col key={c.head} className={c.w} />)}</colgroup>
        <thead><tr>{cols.map((c) => <th key={c.head} scope="col" className={cn(TH, c.right && 'text-right')}>{c.actions ? <span className="sr-only">{c.head}</span> : c.head}</th>)}</tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={keyOf(r)} className="border-t border-border">
              {cols.map((c, i) => i === 0
                ? <th key={c.head} scope="row" className={cn(TD, 'text-left font-normal')}>{c.cell(r)}</th>
                : <td key={c.head} className={cn(TD, c.right && 'text-right')}>{c.actions ? <div className="flex items-center justify-end gap-1">{c.cell(r)}</div> : c.cell(r)}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
      <ul aria-label={caption} className={cn('divide-y divide-border lg:hidden', top && 'border-t border-border')}>
        {rows.map((r) => <li key={keyOf(r)} className="@container px-4 py-3.5 text-sm sm:px-5">{card(r)}</li>)}
      </ul>
    </>
  )
}
/** Label and value pairs inside a record's phone card. */
export const Pairs = ({ items }: { items: [string, ReactNode][] }) => (
  <dl className="mt-2.5 grid gap-x-4 gap-y-1.5 @min-[18rem]:grid-cols-[7.5rem_minmax(0,1fr)]">
    {items.map(([k, v]) => <div key={k} className="contents"><dt className="text-xs text-muted-foreground @min-[18rem]:pt-0.5">{k}</dt><dd className="min-w-0 text-small [overflow-wrap:anywhere] max-[18rem]:mb-1">{v}</dd></div>)}
  </dl>
)
export const Sub = ({ children, className }: { children: ReactNode; className?: string }) => <span className={cn('block text-xs text-muted-foreground', className)}>{children}</span>
