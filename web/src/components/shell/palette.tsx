import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { useNavigate, useRouter, useRouterState } from '@tanstack/react-router'
import { Dialog as Radix } from 'radix-ui'
import { Search, WifiOff, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useAnnounce } from '@/components/announcer'
import { ghostOn, setGhost, useGhost } from '@/lib/ghost'
import { Dialog, DialogClose, DialogContent, ReturningContent } from '@/components/ui/dialog'
import { Kbd } from '@/components/kbd'
import { Switch } from '@/components/switch'
import { useToast } from '@/components/toast'
import { holds, useMe } from '@/lib/auth'
import { useOnline } from '@/lib/connection'
import { setThemePreference, useThemePreference, type ThemePreference } from '@/lib/theme'
import { cn } from '@/lib/utils'
import { sessionEnd, useSessionEnd } from '@/lib/session-end'
import { setLetterKeys, useLetterKeys } from '@/lib/letter-keys'
import { commandsFor, groups, type Command, type Hit } from './commands'
import { forgetPress, pressWhenShown } from './press'

const NAME = 'Find a page or action'
const isMac = /Mac|iPhone|iPad/.test(navigator.userAgent)
const MOD = isMac ? '⌘ K' : 'Ctrl K'
const OPEN = 'ledger:palette'
export const openPalette = () => window.dispatchEvent(new Event(OPEN))

/**
 * The way into the palette: the field of the top bar, and the first entry of the phone's More sheet. The top bar shows
 * the key hint, then the label, only where they fit (1024 px, 200 % text): below that the icon alone, never a cut label.
 */
export function SearchTrigger({ className, inSheet, onClick = openPalette }: { className?: string; inSheet?: boolean; onClick?: () => void }) {
  return (
    <button
      type="button"
      aria-haspopup="dialog"
      aria-keyshortcuts={isMac ? 'Meta+K' : 'Control+K'}
      onClick={onClick}
      className={cn(
        '@container relative flex h-10 w-48 max-w-full shrink items-center gap-2 rounded-xl border border-border bg-surface px-3 text-small text-muted-foreground shadow-card hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring xl:w-66',
        className,
      )}
    >
      <Search aria-hidden className={cn('size-4 shrink-0', !inSheet && '@max-[10rem]:mx-auto')} />
      <span className={cn('flex-1 text-left', !inSheet && 'whitespace-nowrap @max-[10rem]:sr-only')}>{NAME}</span>
      {!inSheet && <span aria-hidden className="@max-[13rem]:hidden"><Kbd>{MOD}</Kbd></span>}
    </button>
  )
}

function Marked({ text, at }: { text: string; at?: [number, number][] }) {
  const out: ReactNode[] = []
  let end = 0
  for (const [a, b] of at ?? []) {
    if (a < end) continue
    out.push(text.slice(end, a), <mark key={a} className="bg-transparent font-semibold text-link">{text.slice(a, b)}</mark>)
    end = b
  }
  return <>{out}{text.slice(end)}</>
}

function Keys({ keys }: { keys: string[] }) {
  return (
    <span className="flex shrink-0 items-center gap-1 text-label text-muted-foreground">
      {keys.map((k, i) => (
        <span key={i} className="flex items-center gap-1">
          {i > 0 && <span>then</span>}
          <Kbd>{k}</Kbd>
        </span>
      ))}
    </span>
  )
}

function Row({ hit, id, active, off, here, single, onPick, onPoint }: { hit: Hit; id: string; active: boolean; off: boolean; here: boolean; single: boolean; onPick: () => void; onPoint: () => void }) {
  const { c } = hit
  const side = off ? 'Not available offline' : here ? 'You are here' : c.area
  return (
    <div
      id={id}
      role="option"
      aria-selected={active}
      aria-disabled={off || undefined}
      onClick={onPick}
      onPointerMove={onPoint}
      className={cn(
        'relative flex min-h-12 cursor-pointer scroll-mt-9 scroll-mb-2 items-center gap-3 rounded-lg px-3 py-1.5 text-sm lg:min-h-10',
        active && 'bg-secondary text-secondary-foreground before:absolute before:inset-y-2 before:left-0 before:w-[3px] before:rounded-full before:bg-primary forced-colors:border-l-4 forced-colors:border-l-[Highlight]',
        off && 'cursor-not-allowed text-muted-foreground',
      )}
    >
      <c.icon aria-hidden className={cn('size-[1.125rem] shrink-0 @max-[17rem]:hidden', active && !off ? 'text-secondary-foreground' : 'text-muted-foreground', off && 'opacity-60')} />
      {/* The words on the right go under the label when there is no room beside it (200 % text on a phone). */}
      <span className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-3">
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
          <span className="break-words"><Marked text={c.label} at={hit.at} /></span>
          {hit.by && <span className="text-small text-muted-foreground">{hit.by}</span>}
        </span>
        {side && <span className="text-small text-muted-foreground">{side}</span>}
      </span>
      {c.keys && single && !off && <span aria-hidden className="max-lg:hidden"><Keys keys={c.keys} /></span>}
    </div>
  )
}

function Palette({ onRun, single, onClosed }: { onRun: (c: Command, e?: KeyboardEvent) => void; single: boolean; onClosed: () => void }) {
  const grants = useMe().data?.grants
  const theme = useThemePreference()
  const ghost = useGhost()
  const online = useOnline()
  const path = useRouterState({ select: (s) => s.location.pathname.replace(/(.)\/+$/, '$1') })
  const tab = useRouterState({ select: (s) => (s.location.search as { tab?: string }).tab })
  const [typed, setTyped] = useState('')
  const [at, setAt] = useState(0)
  const uid = useId()
  const list = useRef<HTMLDivElement>(null)
  const all = useMemo(() => commandsFor(grants ?? [], theme, ghost), [grants, theme, ghost])
  const found = groups(all, typed)
  const flat = found.flatMap((g) => g.hits)
  const cur = Math.min(at, flat.length - 1)
  const offAt = (h: Hit) => !!h.c.network && !online
  const move = (to: number) => {
    const n = (to + flat.length) % flat.length
    setAt(n)
    requestAnimationFrame(() => (n === 0 ? list.current?.scrollTo({ top: 0 }) : document.getElementById(uid + '-' + n)?.scrollIntoView({ block: 'nearest' })))
  }
  const pick = (h: Hit | undefined, e?: KeyboardEvent) => h && !offAt(h) && onRun(h.c, e)
  // Alerts is a tab of Suggestions: on that tab, only Alerts is the page shown.
  const tabbed = all.some((c) => c.to === path && c.search?.tab === tab && tab !== undefined)
  const isHere = (c: Command) => c.kind === 'page' && c.to === path && (c.search ? c.search.tab === tab : !tabbed)
  let n = -1
  return (
    <Radix.Portal>
      <Radix.Overlay className="fixed inset-0 z-50 bg-scrim/50" />
      <ReturningContent
        // The focus goes back to where it was first: from there the chosen page takes it, or a question gives it back.
        focusInstead={() => {
          setTimeout(onClosed)
          return false
        }}
        aria-describedby={undefined}
        data-palette
        className="fixed inset-0 z-50 flex flex-col overflow-hidden bg-surface focus:outline-none sm:inset-x-0 sm:top-[12vh] sm:bottom-auto sm:mx-auto sm:max-h-[calc(76vh+0.5rem)] sm:w-[calc(100vw-2rem)] sm:max-w-[40rem] sm:rounded-card sm:border sm:border-border sm:shadow-md"
      >
        <Radix.Title className="sr-only">{NAME}</Radix.Title>
        <div className="@container border-b border-border">
        <div className="flex items-center gap-3 py-1 pr-1 pl-4 sm:pr-3">
          <Search aria-hidden className="size-5 shrink-0 text-muted-foreground @max-[17rem]:hidden" />
          <input
            role="combobox"
            aria-expanded="true"
            aria-autocomplete="list"
            aria-controls={uid + '-list'}
            aria-activedescendant={flat.length ? uid + '-' + cur : undefined}
            aria-label={NAME}
            placeholder={NAME}
            autoComplete="off"
            spellCheck={false}
            enterKeyHint="go"
            value={typed}
            onChange={(e) => {
              setTyped(e.target.value)
              setAt(0)
              list.current?.scrollTo({ top: 0 })
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              if (e.key === 'ArrowDown' && flat.length) move(cur + 1)
              else if (e.key === 'ArrowUp' && flat.length) move(cur - 1)
              else if (e.key === 'Enter') pick(flat[cur], e.nativeEvent)
              else return
              e.preventDefault()
            }}
            className="h-12 min-w-0 flex-1 bg-transparent text-base text-ellipsis placeholder:text-muted-foreground focus:outline-none"
          />
          <Radix.Close aria-label="Close" className="grid size-11 shrink-0 place-items-center rounded-xl text-muted-foreground hover:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring lg:size-9">
            <X aria-hidden className="size-5" />
          </Radix.Close>
        </div>
        </div>
        {!online && (
          <p className="flex items-start gap-2 border-b border-border bg-status-stale-bg px-4 py-2 text-small text-status-stale">
            <WifiOff aria-hidden className="mt-px size-4 shrink-0" />
            You are offline. Pages keep the data they last loaded.
          </p>
        )}
        <p role="status" className="sr-only">{typed.trim() ? (flat.length === 0 ? 'No page or action found' : flat.length + ' found') : ''}</p>
        <div ref={list} id={uid + '-list'} role="listbox" aria-label="Pages and actions" className={cn('min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-2 @container', flat.length === 0 && 'hidden')}>
          {found.map((g) => (
            <div key={g.title} role="group" aria-label={g.title}>
              <p aria-hidden className="sticky top-0 z-10 bg-surface px-3 pt-3 pb-1 text-label font-semibold tracking-wider text-muted-foreground uppercase">{g.title}</p>
              {g.hits.map((h) => {
                const i = ++n
                return <Row key={h.c.id} hit={h} id={uid + '-' + i} active={i === cur} off={offAt(h)} single={single} here={isHere(h.c)} onPick={() => pick(h)} onPoint={() => i !== cur && setAt(i)} />
              })}
            </div>
          ))}
        </div>
        {flat.length === 0 && (
          <div className="px-6 py-10 text-center">
            <p className="text-heading font-semibold break-words">No page or action for “{typed.trim()}”</p>
            <p className="mx-auto mt-1 max-w-[26rem] text-small text-muted-foreground">
              This finds pages and actions, not your records.
              {holds(grants, 'connections:read') && holds(grants, 'banking:read') && ' To find a transaction, use the search field on Transactions.'}
            </p>
          </div>
        )}
        <div aria-hidden className="flex items-center gap-4 border-t border-border bg-surface-raised px-4 py-2 text-small text-muted-foreground max-lg:hidden">
          <span className="flex items-center gap-1.5"><Kbd>↑</Kbd><Kbd>↓</Kbd> move</span>
          <span className="flex items-center gap-1.5"><Kbd>Enter</Kbd> open</span>
          <span className="flex items-center gap-1.5"><Kbd>Esc</Kbd> close</span>
        </div>
      </ReturningContent>
    </Radix.Portal>
  )
}

function KeyGroup({ title, note, rows }: { title: string; note?: string; rows: { label: string; keys: ReactNode }[] }) {
  if (rows.length === 0) return null
  return (
    <section className="break-inside-avoid">
      <h3 className="text-label font-semibold tracking-wider text-muted-foreground uppercase">{title}</h3>
      {note && <p className="mt-0.5 text-small text-muted-foreground">{note}</p>}
      <dl className="mt-1 divide-y divide-border">
        {rows.map((r) => (
          <div key={r.label} className="flex min-h-9 flex-wrap items-center justify-between gap-x-3 gap-y-1 py-1">
            <dt className="min-w-0 text-sm">{r.label}</dt>
            <dd className="flex shrink-0 items-center">{r.keys}</dd>
          </div>
        ))}
      </dl>
    </section>
  )
}

function Shortcuts({ single }: { single: boolean }) {
  const grants = useMe().data?.grants ?? []
  const all = commandsFor(grants, useThemePreference())
  const go = all.filter((c) => c.keys?.[0] === 'G')
  const act = all.filter((c) => c.kind === 'action' && c.keys && c.id !== 'do:keys')
  const review = holds(grants, 'commitments:read')
  const decides = holds(grants, 'commitments:write')
  const label = useId()
  const help = useId()
  const pair = (a: string, b: string) => <span className="flex items-center gap-1"><Kbd>{a}</Kbd><Kbd>{b}</Kbd></span>
  return (
    <DialogContent title="Keyboard shortcuts" description={`In a text field, letters are typed as usual. ${MOD} works there too.`} className="max-w-2xl" onOpenAutoFocus={(e) => { e.preventDefault(); (e.currentTarget as HTMLElement).focus() }}>
      <div className={cn('space-y-5', single && 'sm:columns-2 sm:gap-8 sm:space-y-0 sm:[&>section]:mb-5')}>
        <KeyGroup title="Anywhere" rows={[{ label: NAME, keys: <Kbd>{MOD}</Kbd> }, ...(single ? [{ label: 'This list', keys: <Kbd>?</Kbd> }] : []), { label: 'Close what is open', keys: <Kbd>Esc</Kbd> }]} />
        {single && <KeyGroup title="Actions" note="Each opens a form to fill in." rows={act.map((c) => ({ label: c.label, keys: <Keys keys={c.keys!} /> }))} />}
        {review && (
          <KeyGroup
            title="On Payment matches"
            rows={[
              ...(single ? [{ label: 'Next or previous card', keys: pair('J', 'K') }] : []),
              ...(decides ? [{ label: 'Choose a transaction', keys: pair('↑', '↓') }] : []),
              ...(decides && single ? [{ label: 'Confirm the card', keys: <Kbd>C</Kbd> }, { label: 'Reject the card', keys: <Kbd>X</Kbd> }] : []),
            ]}
          />
        )}
        {single && <KeyGroup title="Go to a page" rows={go.map((c) => ({ label: c.area === 'Settings' ? 'Settings' : c.label, keys: <Keys keys={c.keys!} /> }))} />}
      </div>
      <div className="flex flex-wrap items-start gap-3 rounded-xl border border-border bg-surface p-3">
        <div className="min-w-[min(11rem,100%)] flex-1">
          <p id={label} className="text-sm font-medium">Letter shortcuts</p>
          <p id={help} className="text-small text-muted-foreground">When off, letters and ? do nothing. {MOD}, Esc and the arrow keys still work. Saved in this browser.</p>
        </div>
        <Switch checked={single} onChange={setLetterKeys} labelledBy={label} describedBy={help} />
      </div>
      <div className="flex flex-wrap justify-end gap-2">
        <DialogClose asChild><Button variant="outline">Close</Button></DialogClose>
      </div>
    </DialogContent>
  )
}

/** Letters are typed here, and a notification keeps its keys. */
const TYPING = 'input:not([type="radio"], [type="checkbox"]), textarea, select, [contenteditable]:not([contenteditable="false"]), [data-toast]'
/** While one of these is open no shortcut acts, so that a half-filled form is never covered or left. */
const OVER = '[role="dialog"], [role="alertdialog"], [role="menu"], [data-account-menu]:not([hidden])'
/** The second letter counts this long after G. */
const THEN_MS = 2000

/**
 * The command palette, the list of shortcuts and the keys that open pages and forms (ADR-0091, point 11). The letters are
 * read before the page sees them: the one after G never reaches a match card, where C would confirm it.
 */
export function CommandHost() {
  const [state, setOpen] = useState<'palette' | 'keys' | null>(null)
  // A session that ends closes both, so they do not lie over the notice (lib/session-end).
  const { over } = useSessionEnd()
  if (over && state !== null) setOpen(null)
  const open = over ? null : state
  const single = useLetterKeys()
  const toast = useToast()
  const announce = useAnnounce()
  const navigate = useNavigate()
  const router = useRouter()
  const grants = useMe().data?.grants
  const theme = useThemePreference()
  const ghost = useGhost()
  // What was chosen in the palette, done once it has closed and given the focus back.
  const chosen = useRef<Command | null>(null)
  // The key that ran something: while it is held down, its repeats do not reach the form it opened.
  const held = useRef<string | null>(null)
  const run = (c: Command) => {
    if (sessionEnd().over) return
    if (c.id === 'do:keys') return setOpen('keys')
    if (c.id.startsWith('do:theme-')) return setThemePreference(c.id.slice(9) as ThemePreference)
    if (c.id === 'do:ghost') {
      setGhost(!ghostOn())
      return announce(ghostOn() ? 'Amounts hidden.' : 'Amounts shown.')
    }
    const now = () => router.state.location
    const here = () => !c.to || (now().pathname.replace(/(.)\/+$/, '$1') === c.to && (now().search as { kind?: string }).kind === c.search?.kind)
    if (c.press) pressWhenShown(c.press, here, (why) => toast({ title: 'Nothing was refreshed', description: why }))
    // A press on the page already shown changes no address.
    if (c.to && !(c.press && here())) void navigate({ to: c.to, search: (c.search ?? {}) as never })
  }
  const latest = useRef(run)
  useEffect(() => void (latest.current = run))
  // An action still on its way ends with the session, and with the shell.
  useEffect(() => forgetPress, [over])
  useEffect(() => {
    let g = 0
    const show = () => {
      if (!sessionEnd().over) setOpen('palette')
    }
    const key = (e: KeyboardEvent) => {
      const stop = () => {
        e.preventDefault()
        e.stopPropagation()
      }
      if (e.repeat && held.current === e.key) {
        // A G held down counts from its last repeat: the letter after it is still G's.
        if (g && e.key.toLowerCase() === 'g') g = Date.now()
        return stop()
      }
      if (!e.repeat) held.current = null
      const k = e.key.toLowerCase()
      const mod = isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey
      // On a keyboard with other letters the K key is known by its place.
      if (mod && !e.altKey && !e.shiftKey && (k === 'k' || (k > '~' && e.code === 'KeyK'))) {
        e.preventDefault()
        g = 0
        if (e.repeat) return
        if (document.querySelector('[data-palette]')) setOpen(null)
        else if (!document.querySelector(OVER)) show()
        return
      }
      if (['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) return
      const waiting = Date.now() - g < THEN_MS
      g = 0
      // Space, Tab, Enter and the arrows are the page's own.
      if (!single || sessionEnd().over || k.length !== 1 || k === ' ' || e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return
      if (e.target instanceof Element && e.target.closest(TYPING)) return
      if (document.querySelector(OVER)) return
      if (k === 'g') {
        g = Date.now()
        held.current = e.key
        return stop()
      }
      const all = commandsFor(grants ?? [], theme, ghost)
      const c = all.find((x) => (waiting ? x.keys?.[0] === 'G' && x.keys[1] === k.toUpperCase() : x.keys?.length === 1 && x.keys[0]!.toLowerCase() === k))
      // The letter after G belongs to G, also when it leads nowhere.
      if (waiting) stop()
      if (!c || (c.network && !navigator.onLine)) return
      stop()
      held.current = e.key
      latest.current(c)
    }
    window.addEventListener(OPEN, show)
    document.addEventListener('keydown', key, true)
    return () => {
      window.removeEventListener(OPEN, show)
      document.removeEventListener('keydown', key, true)
    }
  }, [single, grants, theme, ghost])
  return (
    <>
      <Radix.Root open={open === 'palette'} onOpenChange={(o) => setOpen(o ? 'palette' : null)}>
        {open === 'palette' && (
          <Palette
            single={single}
            onRun={(c, e) => {
              if (e) held.current = e.key
              chosen.current = c
              setOpen(null)
            }}
            onClosed={() => {
              const c = chosen.current
              chosen.current = null
              if (c) latest.current(c)
            }}
          />
        )}
      </Radix.Root>
      <Dialog open={open === 'keys'} onOpenChange={(o) => setOpen(o ? 'keys' : null)}>
        <Shortcuts single={single} />
      </Dialog>
    </>
  )
}
