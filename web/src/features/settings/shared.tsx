import { useId, useLayoutEffect, useRef, type ComponentType, type ReactNode, type Ref } from 'react'
import { CircleCheck, Loader2, Lock, OctagonX, PenLine, RotateCcw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Band } from '@/components/band'
import { StatusBadge } from '@/components/status-badge'
import { formatInstant } from '@/lib/format'
import { cn } from '@/lib/utils'
import { Mono } from '@/components/mono'
import type { ApplyState, SettingsSource } from './types'

export const SOURCE_LABEL: Record<SettingsSource, string> = {
  default: 'Default',
  api: 'Stored here',
  captured: 'Captured at first start',
  flag: 'Command-line flag',
  environment: 'Environment',
  dotenv: '.env file',
  yaml: 'YAML file',
  file: 'Secret file',
}

/** A source and whether it pins the member: every configuration layer pins, the stored value, the default and the captured zone do not. */
export const isLayer = (s: SettingsSource | undefined) => s === 'flag' || s === 'environment' || s === 'dotenv' || s === 'yaml' || s === 'file'

/** Where a group's values stand after the last write: in force, not applied (with the stable code), or waiting for a restart. */
export function ApplyBadge({ state, detailed = false }: { state: ApplyState; detailed?: boolean }): ReactNode {
  if (state.state === 'failed') {
    return (
      <span className="inline-flex flex-wrap items-center gap-2">
        <StatusBadge status="error" label="Not applied" />
        {detailed && (
          <span>
            {state.code ? <Mono>{state.code}</Mono> : null}
            {state.at ? <> at {formatInstant(state.at)}</> : null}
          </span>
        )}
      </span>
    )
  }
  if (state.state === 'restart_required') return <StatusBadge status="stale" label="Restart required" />
  return <StatusBadge status="fresh" label="Applied" />
}

/** "sign-on" and "sign-in" stay on one line, where a narrow screen would break them after the hyphen. */
export const wholeSignOn = (text: string): ReactNode =>
  /\bsign-(on|in)\b/i.test(text) ? text.split(/\b(sign-(?:on|in))\b/i).map((t, i) => (i % 2 ? <span key={i} className="whitespace-nowrap">{t}</span> : t)) : text

type IconType = ComponentType<{ className?: string; 'aria-hidden'?: boolean }>

// Chips on the settings screens may wrap: at 200 % text a one-line chip is wider than a phone's column. Their side padding
// stops growing with the text, so the longest word ("Environment") still fits beside the icon there.
const CHIP = 'inline-flex min-h-6 max-w-full items-center gap-1 rounded-chip px-[min(0.5rem,10px)] py-0.5 text-label font-semibold'

/**
 * Where a value comes from (ADR-0108). Three looks: pinned by a configuration layer (solid, lock), stored here (dashed
 * violet with a pen: a change a person made) and the built-in or captured value (a quiet outline). `plain` is for the
 * Deployment page, where every key is configuration, so a lock would say nothing.
 */
export function SourceChip({ source, plain = false, label, className }: { source: SettingsSource | undefined; plain?: boolean; /** Other words for a stored value ("Set by you" on Purposes). */ label?: string; className?: string }) {
  if (source === 'api')
    return (
      <span data-chip data-source="api" className={cn(CHIP, 'border border-dashed border-manual text-manual', className)}>
        <PenLine aria-hidden className="size-3 shrink-0" />
        {label ?? SOURCE_LABEL.api}
      </span>
    )
  if (source && isLayer(source))
    return (
      <span data-chip data-source={source} className={cn(CHIP, 'bg-secondary text-secondary-foreground', className)}>
        {!plain && <Lock aria-hidden className="size-3 shrink-0" />}
        <span className="min-w-0">{plain ? SOURCE_LABEL[source] : 'Pinned · ' + SOURCE_LABEL[source]}</span>
      </span>
    )
  return (
    <span data-chip data-source={source} className={cn(CHIP, 'border border-border font-medium text-muted-foreground', className)}>
      {source ? SOURCE_LABEL[source] : 'Source unknown'}
    </span>
  )
}

/** A neutral chip for a plain fact in a table (what a role or a token may do). Never a status colour. */
export function Tag({ icon: Icon, children, className }: { icon?: IconType; children: ReactNode; className?: string }) {
  return (
    <span data-chip className={cn(CHIP, 'bg-muted text-muted-foreground', className)}>
      {Icon && <Icon aria-hidden className="size-3 shrink-0" />}
      <span className="min-w-0 [overflow-wrap:anywhere]">{children}</span>
    </span>
  )
}

const TONE = { error: 'bg-status-error-bg text-status-error', stale: 'bg-status-stale-bg text-status-stale', neutral: 'bg-secondary text-secondary-foreground' }
/** An exception on a settings row or in Status: shown only when something needs the person (a healthy row says nothing). */
export function Flag({ tone, icon: Icon = OctagonX, children }: { tone: keyof typeof TONE; icon?: IconType; children: ReactNode }) {
  return (
    <span data-chip className={cn(CHIP, TONE[tone])}>
      <Icon aria-hidden className="size-3.5 shrink-0" />
      <span className="min-w-0">{children}</span>
    </span>
  )
}

/** What the last action did, above the table it changed, until it is dismissed. The region around it stays, so it is announced; `box` lets a page move focus to it. */
export function Outcome({ text, undo, onDismiss, box }: { text: string | undefined; undo?: { run: () => void; disabled?: boolean }; onDismiss: () => void; box?: Ref<HTMLDivElement> }) {
  return (
    <div ref={box} tabIndex={box ? -1 : undefined} role="status" className="rounded-xl focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
      {text && (
        <Band
          tone="neutral"
          icon={CircleCheck}
          title={text}
          action={
            <div className="flex flex-wrap gap-2">
              {undo && (
                <Button variant="outline" size="sm" disabled={undo.disabled} onClick={undo.run}>
                  Undo
                </Button>
              )}
              <Button variant="ghost" size="sm" onClick={onDismiss}>
                Dismiss
              </Button>
            </div>
          }
        />
      )}
    </div>
  )
}

/** A value nobody can change here (pinned, locked, or no write grant): text in a quiet well at full contrast, never a greyed input. */
export const ValueWell = ({ children, className }: { children: ReactNode; className?: string }) => (
  <p data-value-well className={cn('min-h-9 rounded-xl bg-muted px-3 py-2 text-sm [overflow-wrap:anywhere]', className)}>{children}</p>
)

/** What a control needs to be named and described by its row. */
export interface RowIds {
  /** The control's id: the label points at it. */
  id: string
  labelId: string
  /** The hint and the error, in that order; undefined when the row has neither. */
  describedBy?: string
}

/**
 * One setting: its label and hint, the control, and its source chip in a column of its own (stacked below 46rem of card).
 * A row with an unsaved change gets a bar on its left edge and says "Unsaved · was … · Undo", never the colour alone.
 */
export function SettingRow({
  name,
  label,
  hint,
  sensitive,
  source,
  was,
  error,
  group = false,
  labelsControl = false,
  onUndo,
  undoDisabled,
  control,
}: {
  name: string
  label: string
  hint?: ReactNode
  /** Say that saving this value asks for a recent sign-in. */
  sensitive?: boolean
  source: SettingsSource | undefined
  /** The value in force, when the row holds an unsaved change. */
  was?: string
  error?: string
  /** A row of several parts (a secret: its state and its buttons), or of text alone, is a group named by its label. */
  group?: boolean
  /** The label is the control's own <label> (an input, a select); otherwise the control names it with aria-labelledby. */
  labelsControl?: boolean
  onUndo?: () => void
  /** A save is running: there is nothing to take back until the server has answered. */
  undoDisabled?: boolean
  control: (ids: RowIds) => ReactNode
}) {
  const id = useId()
  const labelId = id + '-label'
  const hintId = id + '-hint'
  const errorId = id + '-error'
  const changed = was !== undefined
  const hasHint = !!hint || !!sensitive
  return (
    <li
      data-member={name}
      data-changed={changed || undefined}
      className={cn('relative', changed && 'before:absolute before:inset-y-2 before:left-0 before:w-1 before:rounded-r-full before:bg-primary')}
    >
      <div
        role={group ? 'group' : undefined}
        aria-labelledby={group ? labelId : undefined}
        className="grid gap-x-6 gap-y-2 px-4 py-3.5 sm:px-5 @min-[46rem]:grid-cols-[minmax(0,1fr)_minmax(0,22rem)_10.5rem]"
      >
        <div className="min-w-0 @min-[46rem]:pt-2">
          {labelsControl ? (
            <label id={labelId} htmlFor={id} className="block text-sm font-medium">{label}</label>
          ) : (
            <p id={labelId} className="text-sm font-medium">{label}</p>
          )}
          {hasHint && (
            <p id={hintId} className="mt-0.5 text-xs text-muted-foreground [overflow-wrap:anywhere]">
              {hint}
              {sensitive && (
                <>
                  {hint ? ' ' : ''}
                  <span className="font-medium text-foreground">Sensitive.</span>
                </>
              )}
            </p>
          )}
        </div>
        <div className="min-w-0">
          {control({ id, labelId, describedBy: [hasHint && hintId, error && errorId].filter(Boolean).join(' ') || undefined })}
          {error && <p id={errorId} data-field-error className="mt-1 text-xs font-medium text-status-error [overflow-wrap:anywhere]">{error}</p>}
          {changed && (
            <p className="mt-1 flex flex-wrap items-center gap-x-2 text-xs">
              <span className="font-semibold text-primary">Unsaved</span>
              <span className="min-w-0 text-muted-foreground [overflow-wrap:anywhere]">was {was}</span>
              <button
                type="button"
                aria-label={'Undo the change to ' + label}
                onClick={onUndo}
                disabled={undoDisabled}
                className="inline-flex min-h-6 items-center gap-1 rounded-sm font-medium text-link hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50 max-lg:min-h-11"
              >
                <RotateCcw aria-hidden className="size-3" />
                Undo
              </button>
            </p>
          )}
        </div>
        <div className="min-w-0 @min-[46rem]:pt-1.5"><SourceChip source={source} /></div>
      </div>
    </li>
  )
}

/**
 * Scrolls a text area, and then the page as little as needed, until the line with the caret is between the top of the
 * screen and `floor`. A browser does not say where that line is, so a copy of the text, laid out like the area's, does.
 */
function showCaretLine(area: HTMLTextAreaElement, floor: number) {
  const style = getComputedStyle(area)
  const copy = document.createElement('div')
  for (const name of ['padding', 'font', 'letter-spacing', 'line-height', 'text-indent', 'text-transform', 'tab-size', 'white-space', 'overflow-wrap', 'word-break'])
    copy.style.setProperty(name, style.getPropertyValue(name))
  Object.assign(copy.style, { position: 'absolute', top: '0', left: '0', visibility: 'hidden', boxSizing: 'border-box', width: area.clientWidth + 'px' })
  // The text from the caret on wraps the caret's line as it does in the area; its first box is on that line.
  const rest = document.createElement('span')
  rest.textContent = area.value.slice(area.selectionEnd) || '.'
  copy.append(area.value.slice(0, area.selectionEnd), rest)
  document.body.append(copy)
  const box = rest.getClientRects()[0]!
  const height = parseFloat(style.lineHeight)
  const line = box.top + box.height / 2 - height / 2 - copy.getBoundingClientRect().top
  copy.remove()
  // A text area that changed its size may have left the line outside itself.
  area.scrollTop = Math.min(line, Math.max(area.scrollTop, line + height - area.clientHeight))
  const at = area.getBoundingClientRect().top + area.clientTop + line - area.scrollTop
  if (at < 0) window.scrollBy(0, at)
  else if (at + height > floor) window.scrollBy(0, at + height - floor)
}

/**
 * The unsaved-changes bar. Sticky and the last thing in the page's flow, so its own height is reserved and the last
 * field scrolls clear of it; on a phone it sits above the tab bar. Save submits `form`, so Enter in a field does too, and
 * keeps its width while it saves, so the bar does not change shape under the person's finger.
 */
export function UnsavedBar({ count, invalid = 0, phase, form, onDiscard, className }: { count: number; invalid?: number; /** 'unconfirmed': no answer or a 5xx, so it may be saved. */ phase: 'editing' | 'pending' | 'failed' | 'unconfirmed'; form: string; onDiscard: () => void; className?: string }) {
  const pending = phase === 'pending'
  const bar = useRef<HTMLDivElement>(null)
  // The page's scroll padding (index.css) follows the bar's height, which changes with the width, the text size and what
  // the bar says. A bar that appears or grows over what has the focus scrolls it clear.
  const setHeight = () => document.documentElement.style.setProperty('--unsaved-bar-h', bar.current!.offsetHeight + 'px')
  // After every render, so that a scroll the page makes in the same commit (to a refused value and its message) already
  // knows about a line the bar has gained. The observer below is for what no render says: the width and the text size.
  useLayoutEffect(setHeight)
  useLayoutEffect(() => {
    const el = bar.current!
    const measure = () => {
      setHeight()
      const at = document.activeElement
      if (!at || at === document.body || el.contains(at)) return
      const r = at.getBoundingClientRect()
      const top = el.getBoundingClientRect().top
      if (r.top >= window.innerHeight || r.bottom <= top) return
      // Taller than the room above the bar: a text area shows the line being typed in, anything else its start.
      if (r.height <= top) at.scrollIntoView?.({ block: 'nearest' })
      else if (at instanceof HTMLTextAreaElement) showCaretLine(at, top)
      else at.scrollIntoView?.({ block: 'start' })
    }
    measure()
    const sizes = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure)
    sizes?.observe(el)
    return () => {
      sizes?.disconnect()
      document.documentElement.style.removeProperty('--unsaved-bar-h')
    }
  }, [])
  return (
    <div
      ref={bar}
      data-unsaved-bar
      className={cn(
        'pointer-events-none sticky bottom-[calc(3.5rem+env(safe-area-inset-bottom))] z-10 bg-linear-to-t from-background from-50% to-transparent pt-4 pb-2 lg:bottom-0 lg:pb-4',
        className,
      )}
    >
      <div role="region" aria-label="Unsaved changes" className="@container pointer-events-auto rounded-2xl border border-border-control bg-surface-raised p-2 shadow-md">
        <div className="flex flex-wrap items-center gap-2">
          <div role="status" className="min-w-0 flex-1 basis-32 px-2 text-sm font-semibold @max-[17rem]:basis-full">
            {count} unsaved {count === 1 ? 'change' : 'changes'}
            {pending && <span className="block text-xs font-medium text-muted-foreground">Not confirmed yet</span>}
            {!pending && invalid > 0 && (
              // At 320 px with 200 % text this line would leave no room for the field, which says it and has the focus.
              <span className="block text-xs font-medium text-status-error @max-[12rem]:sr-only">
                {invalid} {invalid === 1 ? 'value needs' : 'values need'} fixing before you can save
              </span>
            )}
            {(phase === 'failed' || phase === 'unconfirmed') && invalid === 0 && <span className="block text-xs font-medium text-status-error">{phase === 'failed' ? 'Not saved' : 'Not confirmed'}</span>}
          </div>
          <div className="flex gap-2 @max-[17rem]:w-full">
            <Button type="button" variant="ghost" disabled={pending} onClick={onDiscard} className="@max-[17rem]:flex-1 @max-[17rem]:px-1">
              Discard
            </Button>
            <Button type="submit" form={form} disabled={pending} className="relative @max-[17rem]:flex-1 @max-[17rem]:px-1">
              {/* On a phone the word "changes" is read out, not shown, and a running save is a spinner beside "Save": "Saving…" is wider than the button. */}
              {pending && <Loader2 aria-hidden className="absolute left-[2px] size-[10px] motion-safe:animate-spin @max-[17rem]:top-[8px] @max-[17rem]:left-1/2 @max-[17rem]:-translate-x-1/2 @min-[24rem]:hidden" />}
              <span aria-hidden={pending || undefined} className={cn(pending && '@min-[24rem]:invisible')}>
                Save <span className="@max-[24rem]:sr-only">changes</span>
              </span>
              {pending && <span className="absolute @max-[24rem]:sr-only">Saving…</span>}
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}
