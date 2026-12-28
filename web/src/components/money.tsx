import { createContext, Fragment, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { fitRowSize, FIT_TENTHS_EM_PER_CHARACTER, FIT_TENTHS_EM_SEPARATOR } from '@/lib/fit'
import { ghostOn, useGhost } from '@/lib/ghost'
import { formatAmount, GROUP_SEPARATOR, spokenAmount } from '@/lib/format'

export type MoneySize = 'hero' | 'tile' | 'stat' | 'row' | 'inline'

// Number and currency-code sizes per use (spec v2 2.2): the code is about 0.4x the number, medium weight and muted,
// after a narrow no-break space. Hero 40 px on phones and 44 px from lg; tile 22 px on phones and 30 px from lg.
// The figure is tracked tight (-0.025em); the group separators and the code reset that to normal (see Grouped and the code span).
const SIZE: Record<MoneySize, { value: string; code: string }> = {
  hero: { value: 'text-hero-sm lg:text-hero font-semibold tracking-tight', code: 'text-base lg:text-lg font-medium' },
  tile: { value: 'text-tile-sm lg:text-tile font-semibold tracking-tight', code: 'text-label lg:text-xs font-medium' },
  stat: { value: 'text-stat leading-none font-semibold tracking-tight', code: 'text-label font-medium' },
  row: { value: 'font-semibold', code: 'text-label font-medium' },
  inline: { value: '', code: '' },
}

// Hero and tile figures fit their container (WCAG 1.4.4 with 1.4.10): they grow with the text size like every other
// size, up to the width the figure has. The font size is the smaller of the size token (--money-size, rem) and the
// container's inline size, less the room for the currency code at its own size (--money-code, rem: three letters),
// divided by the figure's width in em (about 0.6 em per character with tabular digits, 0.3 em for the separator), so a
// 320 px phone at 200 % text never scrolls sideways and the amount stays on one line. When that would make the figure
// smaller than at 100 % text (--money-base, px), the figure keeps its 100 % size (or the whole width, if less) and the
// currency code moves under it instead (a <wbr> after its separator). A hero or tile figure never breaks
// inside its digits: U+202F, digits, the point and a leading sign give no break opportunity. Below hero and tile sizes an
// amount stays on one line, as before (a stat figure may break after a group separator as a last resort, see Grouped).
// The nearest @container is the tile's figure slot (StatTile). Every other place that shows a hero or tile figure must give it a
// size container of its own (a block wrapper with @container): without one, cqi falls back to the small viewport
// width and the figure can outgrow its box (the e2e type-scale guard checks that each fitted figure stays inside its
// parent).
// Hierarchy at any text size: a tile figure is never larger than the hero at 100 % (40 px, 44 px from lg), so a tile
// does not outgrow the Balance at 200 %; tiles in one row share one size through MoneyFitRow (the row's longest figure);
// MoneyScope caps tiles at the rendered hero and stats at the smallest primary tile (decisions C-UI-TS-2 and C-UI-TS-3,
// see STAT_BASE). A secondary-currency well inside a tile is fitted and capped like a tile, but does not lower the stat cap.
// The line height is the token's own ratio (48/40, 48/44, 28/22, 36/30), so at 100 % it is the token's px value and
// at 200 % it follows the fitted size: a currency code that wraps under the figure sits close under it.
// --money-base and the tile cap repeat the px value of the tokens at 100 % (index.css): money.test.ts ties them together.
const FIT: Partial<Record<MoneySize, { value: string }>> = {
  hero: { value: '[--money-size:var(--text-hero-sm)] [--money-base:40px] [--money-code:2.25rem] leading-[1.2] lg:[--money-size:var(--text-hero)] lg:[--money-base:44px] lg:[--money-code:2.5rem] lg:leading-[calc(48/44)]' },
  tile: { value: '[--money-size:min(var(--text-tile-sm),40px)] [--money-base:22px] [--money-code:1.75rem] leading-[calc(28/22)] lg:[--money-size:min(var(--text-tile),44px)] lg:[--money-base:30px] lg:[--money-code:2rem] lg:leading-[1.2]' },
}

// The figure length the fitted size is worked out for: a row of tiles (MoneyFitRow) gives its longest figure, so the
// tiles of one row share one size.
const FitChars = createContext(0)

/** The sighted figure text without the code: an optional "+", the grouped amount (U+2212 for a negative). */
function shownFigure(amount: string, signed: boolean) {
  if (ghostOn()) return formatAmount(amount)
  const negative = amount.trim().startsWith('-')
  const zero = /^[-+]?0*(\.0*)?$/.test(amount.trim())
  return (signed && !negative && !zero ? '+' : '') + formatAmount(amount.trim().replace(/^\+/, ''))
}

/**
 * A row of tiles whose hero or tile figures share one fitted size: each is fitted as if it were as long as the row's
 * longest amount, so siblings never differ in size (docs/design-system.md, Type).
 */
export function MoneyFitRow({ amounts, signed = false, children }: { amounts: (string | null | undefined)[]; signed?: boolean; children: ReactNode }) {
  useGhost()
  const n = Math.max(0, ...amounts.filter((a): a is string => !!a).map((a) => shownFigure(a, signed).length))
  return <FitChars.Provider value={n}>{children}</FitChars.Provider>
}

// The page's money hierarchy at any text size (decision C-UI-TS-2): no tile or stat figure is larger than the page's
// hero figure, and no stat figure is larger than a primary tile figure, as at 100 % text (hero 40/44 px, tile 22/30 px, stat
// 20 px). A fitted figure's size depends on its own container, so CSS alone cannot compare two of them: MoneyScope (the
// app shell's main) measures the rendered hero and tile figures and caps the smaller sizes at what it measured. A stat
// never goes below its 100 % size (STAT_BASE), so 100 % text is unchanged; the e2e type-scale guard checks the order.
// Decision C-UI-TS-3: a figure of a secondary-currency well (`secondary`) is measured out of the stat cap, so a well's
// smaller size never pulls the page's stat figures down; only the hero and the primary tile figures count.
const STAT_BASE = '20px'
type MoneyCaps = { hero?: number; tile?: number }
type Tracked = 'hero' | 'tile'
type Scope = { caps: MoneyCaps; track: (kind: Tracked, el: HTMLElement) => () => void; remeasure: () => void }
const ScopeContext = createContext<Scope | null>(null)

/** Measures the hero and tile figures under it, so tile and stat figures never outgrow them (see STAT_BASE). */
export function MoneyScope({ children }: { children: ReactNode }) {
  const [caps, setCaps] = useState<MoneyCaps>({})
  const tracked = useRef(new Map<HTMLElement, Tracked>())
  const observer = useRef<ResizeObserver | null>(null)
  const frame = useRef(0)
  const measure = useCallback(() => {
    const next: MoneyCaps = {}
    tracked.current.forEach((kind, el) => {
      if (el.getClientRects().length === 0) return
      const px = parseFloat(getComputedStyle(el).fontSize)
      // Rounded down, so a capped figure is never a fraction of a pixel above the figure it follows.
      if (px > 0) next[kind] = Math.min(next[kind] ?? Infinity, Math.floor(px * 100) / 100)
    })
    if (next.tile !== undefined && next.hero !== undefined) next.tile = Math.min(next.tile, next.hero)
    setCaps((c) => (c.hero === next.hero && c.tile === next.tile ? c : next))
  }, [])
  useLayoutEffect(
    () => () => {
      observer.current?.disconnect()
      // Reset too: a StrictMode re-run must create a new observer and observe the document again.
      observer.current = null
      cancelAnimationFrame(frame.current)
    },
    [],
  )
  const track = useCallback(
    (kind: Tracked, el: HTMLElement) => {
      tracked.current.set(el, kind)
      if (!observer.current && typeof ResizeObserver !== 'undefined') {
        // A resize or a new text size changes a figure's container or line box; measuring in the next frame keeps the
        // observer from resizing what it observes in its own callback.
        observer.current = new ResizeObserver(() => {
          cancelAnimationFrame(frame.current)
          frame.current = requestAnimationFrame(measure)
        })
        observer.current.observe(document.documentElement)
      }
      const box = el.parentElement ?? el
      observer.current?.observe(box)
      measure()
      return () => {
        tracked.current.delete(el)
        if (![...tracked.current.keys()].some((e) => (e.parentElement ?? e) === box)) observer.current?.unobserve(box)
        measure()
      }
    },
    [measure],
  )
  const value = useMemo(() => ({ caps, track, remeasure: measure }), [caps, track, measure])
  return <ScopeContext.Provider value={value}>{children}</ScopeContext.Provider>
}

/** The fitted font size of a figure of n characters (see FIT). */
function fitSize(n: number) {
  const withCode = (n * FIT_TENTHS_EM_PER_CHARACTER + FIT_TENTHS_EM_SEPARATOR) / 10
  const alone = (n * FIT_TENTHS_EM_PER_CHARACTER) / 10
  return 'max(min(var(--money-size), (100cqi - var(--money-code)) / ' + withCode + '), min(var(--money-size), 100cqi / ' + alone + ', max(var(--money-base), 1rem)))'
}

// Where a fitted amount without wrapCode may break before its code: only in a narrow @container. (A wbr breaks even in a
// no-break run, so it is taken out of the layout.)
const FIT_BREAK = 'hidden @max-[11rem]:inline'

// A U+202F separator in its own span: normal tracking, and 0.07em of space before it, so the separator reads apart when
// the figure is tracked tight (tile and hero sizes). Used between groups and before the currency code. The characters
// are unchanged; only the spacing differs.
const SEPARATOR_CLASS = 'tracking-normal pl-[0.07em]'

/**
 * The grouped figure text, with each U+202F group separator in its own span (see SEPARATOR_CLASS).
 */
// Each digit group is a no-break run (data-money-group): the figure never breaks inside a group. With breakAt (a stat figure)
// a <wbr> after each group separator is the last-resort break, taken only when the figure is wider than its box.
function Grouped({ text, breakAt = false }: { text: string; breakAt?: boolean }) {
  return text.split(GROUP_SEPARATOR).map((part, i) => (
    <Fragment key={i}>
      {i > 0 && (
        <>
          <span className={SEPARATOR_CLASS}>{GROUP_SEPARATOR}</span>
          {breakAt && <wbr />}
        </>
      )}
      <span data-money-group className="whitespace-nowrap break-normal">
        {part}
      </span>
    </Fragment>
  ))
}

/**
 * A money amount in one currency, with tabular figures. The server's exact decimal string is grouped as text and
 * never parsed into a number. The sighted text is "17 473.56 EUR"; the spoken text is "17 473.56 Euro".
 *
 * - `size`: hero (the Balance), tile (stat tiles), stat (inline stats such as Paid / Upcoming), row (lists), inline (in a sentence).
 * - `signed`: show "+" before a positive amount (money in). A negative amount is shown with U+2212 and spoken as "minus".
 * - `code`: false leaves the currency code out of the sighted text ("of 2 318.45" under "1 200.00 EUR"), where the code
 *   is already beside it; the spoken text keeps it.
 * - `wrapCode`: let a row or inline amount's code move under (or after) its figure when the two do not fit (outside
 *   tables only): a long amount in a sentence on a phone at 200 % text.
 * - `fit`: a row or inline amount shrinks, never below 13 px, when its figure does not fit the nearest @container: the
 *   figure stays one number on one line. It never grows past the size around it, so it is unchanged where it fits. Its
 *   code may move under the figure; without `wrapCode` only in a @container under 11rem (large text, or a very narrow column),
 *   so that a flex row or a table does not squeeze the amount into two lines where there is room.
 * - `secondary`: a figure of a further-currency well inside a tile (not the lead figure); it does not lower the stat cap.
 * - `direction`: tint incoming amounts in the paid colour, for transaction lists only. Outgoing amounts are never
 *   coloured as an error: money direction is not good or bad.
 * In Ghost mode (lib/ghost.ts) the figure is the same dots for every amount, without a sign or a tint.
 * Amounts in different currencies are never combined here.
 */
export function Money({
  amount,
  currency,
  size = 'row',
  signed = false,
  direction = false,
  code = true,
  wrapCode = false,
  fit: fitRow = false,
  alignEnd = false,
  secondary = false,
  className,
}: {
  amount: string
  currency: string
  size?: MoneySize
  signed?: boolean
  direction?: boolean
  code?: boolean
  wrapCode?: boolean
  /** A row or inline amount that must stay inside a narrow box at large text sizes (see lib/fit.ts). */
  fit?: boolean
  /** The amount stands in an end-aligned box: a code that moves under its figure ends where the figure ends. */
  alignEnd?: boolean
  /** A figure of a secondary-currency well inside a tile: it is fitted and capped as a tile, but is left out of the
   *  stat cap (decision C-UI-TS-3). */
  secondary?: boolean
  className?: string
}) {
  const ghost = useGhost()
  const negative = amount.trim().startsWith('-')
  const zero = /^[-+]?0*(\.0*)?$/.test(amount.trim())
  const shown = shownFigure(amount, signed)
  const incoming = direction && !ghost && !negative && !zero
  const rowChars = useContext(FitChars)
  const scope = useContext(ScopeContext)
  const s = SIZE[size]
  const fit = FIT[size]
  const ref = useRef<HTMLSpanElement>(null)
  const track = scope?.track
  useLayoutEffect(() => {
    if (!track || !ref.current || secondary || (size !== 'hero' && size !== 'tile')) return
    return track(size, ref.current)
  }, [track, size, secondary])
  // A tile follows the hero; a stat follows the smallest tile (or the hero), never below its 100 % size.
  const heroCap = scope?.caps.hero
  const statCap = scope?.caps.tile ?? heroCap
  let fontSize: string | undefined
  if (fit) fontSize = fitSize(Math.max(shown.length, rowChars))
  if (size === 'tile' && heroCap !== undefined) fontSize = 'min(' + fontSize + ', ' + heroCap + 'px)'
  if (size === 'stat' && statCap !== undefined) fontSize = 'max(' + STAT_BASE + ', min(var(--text-stat), ' + statCap + 'px))'
  // A tile whose size changed (the hero cap reached it) changes the tile cap in turn: measured again before the paint.
  const remeasure = scope?.remeasure
  const tileSize = size === 'tile' ? fontSize : undefined
  useLayoutEffect(() => {
    if (tileSize !== undefined) remeasure?.()
  }, [remeasure, tileSize])
  // A stat amount (and a row amount given wrapCode) stays on one line, but its code may move under the figure when the
  // two do not fit (a phone at 200 % text); the figure itself never breaks. Other row amounts and inline amounts never
  // break: in an auto-layout table a break opportunity would let the column shrink and wrap the code at 100 % text.
  const codeBreak = !!fit || size === 'stat' || ((size === 'row' || size === 'inline') && (wrapCode || fitRow))
  // Where a fitted row's code may move under its figure (see FIT_BREAK).
  const breakClass = wrapCode || size === 'stat' ? undefined : FIT_BREAK
  return (
    <span
      ref={ref}
      className={cn('tabular-nums', fit ? fit.value : !codeBreak && 'whitespace-nowrap', s.value, incoming && 'text-status-paid', className)}
      data-money={size === 'hero' || size === 'tile' || size === 'stat' ? size : undefined}
      data-money-fit={fit || fitRow ? '' : undefined}
      data-money-secondary={secondary ? '' : undefined}
      style={fontSize ? { fontSize } : undefined}
    >
      <span aria-hidden data-amount="visual" style={fitRow ? { fontSize: fitRowSize(shown.length, code) } : undefined}>
        {size === 'stat' ? (
          // The figure keeps the stat line height (28/20); the amount's own line height is 1, so a currency code that
          // wraps under the figure sits close under it instead of a full stat line below.
          <span className="leading-[1.4]">
            {fitRow ? (
              <span className="whitespace-nowrap">
                <Grouped text={shown} />
              </span>
            ) : (
              <Grouped text={shown} breakAt />
            )}
          </span>
        ) : // A row amount given wrapCode keeps its figure whole (the groups and the separators between them): only its code
        // may move under it.
        fitRow || (size === 'row' && wrapCode) ? (
          <span className="whitespace-nowrap">
            <Grouped text={shown} />
          </span>
        ) : (
          <Grouped text={shown} />
        )}
        {code && (
          <>
            {/* Where the code may move under its figure, the separator stays on the side that is not aligned, so that the two
                share the aligned edge: it goes down with the code in an end-aligned box (alignEnd). */}
            {codeBreak && alignEnd && <wbr className={fitRow ? breakClass : undefined} />}
            <span className={SEPARATOR_CLASS}>
              {GROUP_SEPARATOR}
              {codeBreak && !fitRow && !alignEnd && <wbr />}
            </span>
            {fitRow && !alignEnd && <wbr className={breakClass} />}
            {/* A currency code is never split, also in a box that breaks long words. */}
            <span className={cn('tracking-normal whitespace-nowrap break-normal', s.code, size !== 'inline' && !incoming && 'text-muted-foreground')}>
              {currency}
            </span>
          </>
        )}
      </span>
      <span className="sr-only">
        {spokenAmount(shown, currency)}
      </span>
    </span>
  )
}
