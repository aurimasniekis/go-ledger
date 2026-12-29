import { useEffect, useId, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Check, Contrast, Search } from 'lucide-react'
import { CategoryChip, CategoryMark, LabelChip, NamedIcon } from '@/components/marks'
import { Input, Select } from '@/components/ui/input'
import { ICON_HOST, useIconsOn } from '@/lib/icons'
import { TONES, toneOf, type ToneName } from '@/lib/tones'
import { cn } from '@/lib/utils'

// The colour and icon of a category or a label (mock 8, ADR-0121). The colours are Ledger's twelve; the icons come from
// Iconify, straight from its host, and only their names are stored. Without a network, or with the icons turned off, the
// colour is still chosen here and the marks show a letter.

export interface Look {
  color: string
  icon: string | null
}

/** Round the wheel, the greys last. */
const COLOURS: ToneName[] = [...TONES.filter((t) => t !== 'slate'), 'slate']
const colourName = (t: string) => t.charAt(0).toUpperCase() + t.slice(1)

const SETS = [
  ['', 'All sets'],
  ['lucide', 'Lucide'],
  ['tabler', 'Tabler'],
  ['ph', 'Phosphor'],
  ['mdi', 'Material Design'],
  ['material-symbols', 'Material Symbols'],
  ['simple-icons', 'Brands'],
] as const

/** Offered before anything is typed, and what "Surprise me" takes from. */
const COMMON =
  'house shopping-basket car fuel utensils cup-soda coffee server globe app-window clapperboard music plug-zap shield-check shirt heart-pulse tram-front plane hand-coins receipt gift banknote book-open graduation-cap baby dog dumbbell gamepad-2 hammer flower-2 wrench smartphone wifi droplet flame piggy-bank briefcase rocket party-popper tent-tree users repeat scissors palette camera bike pizza wine'
    .split(' ')
    .map((n) => 'lucide:' + n)
const SHOWN = 24

const pick = <T,>(from: readonly T[], not: T): T => {
  const others = from.filter((x) => x !== not)
  return others[Math.floor(Math.random() * others.length)]!
}
/** Another colour, and another icon where icons are shown. */
export const surprise = (now: Look, icons: boolean): Look => ({ color: pick(COLOURS, now.color as ToneName), icon: icons ? pick(COMMON, now.icon ?? '') : now.icon })

/** "fuel pump" for "mdi:fuel-pump": what a screen reader says for an icon. */
const said = (name: string) => name.slice(name.indexOf(':') + 1).replace(/-/g, ' ')

function useIconSearch(text: string, set: string, on: boolean) {
  const [query, setQuery] = useState(text)
  useEffect(() => {
    const wait = setTimeout(() => setQuery(text), 300)
    return () => clearTimeout(wait)
  }, [text])
  return useQuery({
    queryKey: ['iconify', query, set],
    enabled: on && query.length > 1,
    staleTime: Infinity,
    retry: false,
    queryFn: async ({ signal }) => {
      const q = new URLSearchParams({ query, limit: '48', ...(set ? { prefixes: set } : {}) })
      // Not apiFetch: another host, which gets neither the session nor a referrer.
      const res = await fetch(ICON_HOST + '/search?' + q.toString(), { signal, credentials: 'omit', referrerPolicy: 'no-referrer' })
      if (!res.ok) throw new Error('The icon search answered ' + res.status)
      const found = ((await res.json()) as { icons?: unknown }).icons
      return Array.isArray(found) ? found.filter((x): x is string => typeof x === 'string') : []
    },
  })
}

const RING = 'has-checked:outline-2 has-checked:outline-offset-2 has-checked:outline-primary has-focus-visible:outline-3 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring'

export function LookPicker({ look, onChange, disabled }: { look: Look; onChange: (l: Look) => void; disabled?: boolean }) {
  const id = useId()
  const on = useIconsOn()
  const [text, setText] = useState('')
  const [set, setSet] = useState('')
  const typed = text.trim()
  const q = useIconSearch(typed, set, on)
  const searching = typed.length > 1
  const found = searching ? (q.data ?? []) : COMMON.slice(0, SHOWN)
  // The chosen one stays in reach, first, whatever is searched for.
  const icons = [...(look.icon && !found.includes(look.icon) ? [look.icon] : []), ...found]
  return (
    <div className="space-y-5">
      <fieldset disabled={disabled}>
        <legend className="mb-2 text-small font-semibold">
          Colour <span className="ml-1 font-normal text-muted-foreground">{colourName(look.color)}</span>
        </legend>
        <div className="grid grid-cols-6 gap-2 sm:grid-cols-12">
          {COLOURS.map((c) => (
            <label key={c} className={cn('grid aspect-square min-h-6 cursor-pointer place-items-center rounded-xl text-surface', toneOf(c).fill, RING)}>
              <input type="radio" name={id + '-colour'} value={c} aria-label={colourName(c)} checked={look.color === c} onChange={() => onChange({ ...look, color: c })} className="sr-only" />
              {look.color === c && <Check aria-hidden className="size-5" />}
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset disabled={disabled} className="min-w-0">
        <legend className="mb-2 text-small font-semibold">Icon</legend>
        {!on ? (
          <p className="text-small text-muted-foreground">Icons are off (Settings, Appearance), so the first letter stands on the colour.{look.icon && ' The icon chosen before is kept.'}</p>
        ) : (
          <>
            <div className="flex flex-wrap gap-2">
              <span className="relative min-w-[min(12rem,100%)] flex-1">
                <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  type="search"
                  aria-label="Find an icon"
                  placeholder="fuel, coffee, train"
                  autoComplete="off"
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  // Enter looks for icons; it does not save the form around it.
                  onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()}
                  className="pl-9"
                />
              </span>
              <Select aria-label="Icon set" value={set} onChange={(e) => setSet(e.target.value)} className="w-auto">
                {SETS.map(([k, name]) => (
                  <option key={k} value={k}>
                    {name}
                  </option>
                ))}
              </Select>
            </div>
            <div className="mt-3 grid max-h-[13.5rem] grid-cols-6 gap-1.5 overflow-y-auto p-1 sm:grid-cols-8" data-testid="icon-grid">
              {icons.map((name) => (
                <label
                  key={name}
                  title={name}
                  className={cn('grid h-13 cursor-pointer place-items-center rounded-xl bg-muted hover:bg-secondary has-checked:outline-2 has-checked:outline-primary has-focus-visible:outline-3 has-focus-visible:outline-ring', look.icon === name && toneOf(look.color).chip)}
                >
                  <input type="radio" name={id + '-icon'} value={name} aria-label={said(name)} checked={look.icon === name} onChange={() => onChange({ ...look, icon: name })} className="sr-only" />
                  <NamedIcon name={name} className="size-6" fallback={<span aria-hidden className="size-6 rounded-md bg-border" />} />
                </label>
              ))}
            </div>
            <p role="status" className="mt-1 text-xs text-muted-foreground">
              {searching && q.isError
                ? 'Icons could not be searched: there is no connection to Iconify. The rest works, and the first letter stands in.'
                : searching && q.data?.length === 0
                  ? 'No icon fits these words. Icon names are English.'
                  : searching && !q.data
                    ? 'Searching…'
                    : ''}
            </p>
            <p className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
              <span>
                {look.icon ? 'Chosen: ' + look.icon + '.' : 'No icon chosen.'} Icons come from Iconify when a page shows them. Without a connection the first letter stands in.
              </span>
              {look.icon && (
                <button type="button" onClick={() => onChange({ ...look, icon: null })} className="min-h-6 rounded-sm font-medium text-link hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
                  Use no icon
                </button>
              )}
            </p>
          </>
        )}
      </fieldset>
    </div>
  )
}

/** How the category or label will look: alone, on a transaction and in a chart. */
export function LookPreview({ name, look, kind }: { name: string; look: Look; kind: 'category' | 'label' }) {
  const shown = { name: name || 'Name', ...look }
  const chip: ReactNode = kind === 'category' ? <CategoryChip category={shown} /> : <LabelChip label={shown} />
  return (
    <section aria-label="How it will look">
      <p className="mb-3 text-small font-semibold">How it will look</p>
      <div className="flex flex-wrap items-center gap-3">
        <CategoryMark category={shown} size="lg" className="size-14 rounded-2xl" />
        {chip}
      </div>
      <div className="mt-4 space-y-3 max-lg:hidden">
        <div className="rounded-xl border border-border bg-surface p-3">
          <p className="flex items-center gap-2.5 text-sm font-semibold">
            <CategoryMark category={shown} size="sm" className="size-8" />A payment
          </p>
          <div className="mt-2">{kind === 'category' ? <CategoryChip category={shown} size="sm" /> : <LabelChip label={shown} />}</div>
        </div>
        <div className="rounded-xl border border-border bg-surface p-3">
          <p className="text-small">In a chart</p>
          <div className="mt-2 h-2.5 overflow-hidden rounded-xs bg-muted">
            <div className={cn('h-full w-3/5', toneOf(look.color).fill)} />
          </div>
        </div>
        <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
          <Contrast aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          Each colour has its own shade for light and dark, so the words stay easy to read.
        </p>
      </div>
    </section>
  )
}
