import { useEffect, useId, useRef, useState } from 'react'
import { Link, useNavigate, useRouterState } from '@tanstack/react-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { LogOut, Monitor, Moon, Search, Sun } from 'lucide-react'
import { SIGN_OUT_UNKNOWN, SignOutDialog } from '@/components/sign-out-dialog'
import { lostAnswer, notConfirmedText } from '@/lib/saves'
import { askBeforeLeaving } from '@/components/leave-guard'
import { releasePerson } from '@/lib/page-person'
import { keepLateSaves, useSignOutRequest, useWaitingSaves } from '@/lib/sign-out'
import { useSessionEnd } from '@/lib/session-end'
import { apiFetch, setCsrfToken } from '@/lib/api'
import { api, useMe, useSession } from '@/lib/auth'
import { cn } from '@/lib/utils'
import { nextTheme, setThemePreference, useThemePreference, type ThemePreference } from '@/lib/theme'
import { ACCOUNT_PAGES } from './nav-model'

const FOCUS = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring'
const THEME_LABEL: Record<ThemePreference, string> = { light: 'Light', dark: 'Dark', system: 'System' }
const THEME_ICON = { light: Sun, dark: Moon, system: Monitor } as const

/**
 * "Search or jump to" (spec v2 3.1). The command palette behind it is slice S12; until then the field is visibly
 * disabled (C-UI-S2B, C-UI-S2B-2): muted surface, dashed border, no shadow, dimmed text and no shortcut hint, with the
 * tooltip "Search comes later". aria-disabled rather than disabled, so it stays focusable and the reason can be read.
 * Where the bar has no room for the words (1024 px with 200 % text) only the icon is drawn, never a cut label.
 */
export function SearchPlaceholder({ className }: { className?: string }) {
  const hint = useId()
  return (
    <button
      type="button"
      aria-disabled="true"
      aria-describedby={hint}
      title="Search comes later"
      onClick={(e) => e.preventDefault()}
      className={cn(
        '@container relative flex h-10 w-48 max-w-full shrink cursor-not-allowed items-center gap-2 rounded-xl border border-dashed border-border bg-muted px-3 text-small text-muted-foreground/70 xl:w-66',
        FOCUS,
        className,
      )}
    >
      <Search aria-hidden className="size-4 shrink-0 @max-[8.5rem]:mx-auto" />
      <span className="flex-1 text-left whitespace-nowrap @max-[8.5rem]:sr-only">Search or jump to</span>
      <span id={hint} className="sr-only">
        Search comes later
      </span>
    </button>
  )
}

/**
 * One icon button that cycles the theme: light, dark, system (spec v2 3.1). Its name says the current state; the
 * account menu holds the same three choices as a group, for phones and for anyone who prefers to pick directly.
 */
export function ThemeToggle({ className }: { className?: string }) {
  const pref = useThemePreference()
  const Icon = THEME_ICON[pref]
  const next = nextTheme(pref)
  return (
    <button
      type="button"
      aria-label={`Theme: ${THEME_LABEL[pref]}`}
      title={`Theme: ${THEME_LABEL[pref]}. Switch to ${THEME_LABEL[next].toLowerCase()}`}
      onClick={() => setThemePreference(next)}
      className={cn('grid size-11 shrink-0 place-items-center rounded-xl border border-border bg-surface text-muted-foreground shadow-card hover:bg-muted hover:text-foreground lg:size-10', FOCUS, className)}
    >
      <Icon aria-hidden className="size-4" />
    </button>
  )
}

function ThemeChoice() {
  const pref = useThemePreference()
  const name = useId()
  return (
    <fieldset className="px-1">
      <legend className="px-1 pb-1 text-label font-semibold tracking-wider text-muted-foreground uppercase">Theme</legend>
      <div className="grid grid-cols-3 gap-1 rounded-xl bg-muted p-1">
        {(['light', 'dark', 'system'] as const).map((t) => {
          const Icon = THEME_ICON[t]
          return (
            <label
              key={t}
              className={cn(
                'flex min-h-11 cursor-pointer items-center justify-center gap-1.5 rounded-lg text-small has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-ring lg:min-h-9',
                pref === t ? 'bg-surface font-semibold text-foreground shadow-card' : 'text-muted-foreground',
              )}
            >
              <input type="radio" name={name} value={t} checked={pref === t} onChange={() => setThemePreference(t)} className="sr-only" />
              <Icon aria-hidden className="size-4" />
              {THEME_LABEL[t]}
            </label>
          )
        })}
      </div>
    </fieldset>
  )
}

const initialsOf = (name: string) =>
  name
    .split(/[\s._-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('') || '·'

const MENU_LINK = cn('flex min-h-11 items-center rounded-lg px-2 text-sm hover:bg-muted lg:min-h-9', FOCUS)

/**
 * The avatar menu (spec v2 1.1): the account pages, the theme and sign out. A disclosure of plain links rather than an
 * ARIA menu: it works with Tab, closes with Escape (focus back on the avatar), on a click elsewhere, when focus leaves
 * it and when the page changes. The panel is anchored to the avatar's corner and fits at 320 px and 200 % zoom.
 */
export function AccountMenu({ className }: { className?: string }) {
  const session = useSession()
  const me = useMe()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const [openAt, setOpenAt] = useState<string | null>(null)
  // A session that ends closes the menu, so it does not lie over the notice (lib/session-end).
  const { over } = useSessionEnd()
  if (over && openAt !== null) setOpenAt(null)
  const open = !over && openAt === pathname
  const wrap = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const panelId = useId()
  const waiting = useWaitingSaves()
  const [asking, setAsking] = useState(false)
  const signOut = useSignOutRequest()
  const out = useMutation({
    // Sent also when the browser reports no network, so that signing out does not wait for one (ADR-0116).
    networkMode: 'always',
    mutationFn: () => signOut(() => apiFetch(api('/auth/sign-out'), { method: 'POST' })),
    onSuccess: async (unsaved) => {
      setCsrfToken(null)
      releasePerson()
      keepLateSaves({ count: unsaved() })
      qc.clear()
      await navigate({ to: '/sign-in', search: { notice: 'signed_out' } })
    },
    // The menu was closed by the question about unsaved changes: the failure is shown in it.
    onError: () => setOpenAt(pathname),
  })
  useEffect(() => {
    if (!open) return
    const away = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpenAt(null)
    }
    document.addEventListener('pointerdown', away)
    return () => document.removeEventListener('pointerdown', away)
  }, [open])
  if (asking && over) setAsking(false)
  if (!session.data) return null
  const confined = session.data.two_factor.enrollment_required
  const who = me.data?.display_name || me.data?.username || ''
  return (
    <div
      ref={wrap}
      className={cn('relative shrink-0', className)}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open) {
          setOpenAt(null)
          button.current?.focus()
        }
      }}
      onBlur={(e) => {
        const next = e.relatedTarget
        if (open && next instanceof Node && !wrap.current?.contains(next)) setOpenAt(null)
      }}
    >
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpenAt(open ? null : pathname)}
        className={cn('grid size-11 place-items-center rounded-full bg-secondary text-small font-semibold text-secondary-foreground hover:ring-2 hover:ring-border lg:size-10', FOCUS)}
      >
        <span aria-hidden>{initialsOf(who)}</span>
        <span className="sr-only">Account menu</span>
      </button>
      <div
        id={panelId}
        hidden={!open}
        className="absolute top-full right-0 z-30 mt-2 w-[min(18rem,calc(100vw-2rem))] space-y-3 rounded-2xl border border-border bg-surface-raised p-2 shadow-card"
      >
        {who && (
          <p className="truncate px-2 pt-1 text-small">
            <span className="font-semibold">{who}</span>
            {me.data?.role && <span className="text-muted-foreground"> · {me.data.role}</span>}
          </p>
        )}
        {!confined && (
          <nav
            aria-label="Account"
            onClick={(e) => {
              // A link to the page already shown changes nothing, so the menu would stay open: close it and keep focus on the avatar.
              const a = (e.target as Element).closest('a')
              if (!a) return
              setOpenAt(null)
              if (new URL(a.href, window.location.href).pathname === pathname) button.current?.focus()
            }}
          >
            <ul>
              {ACCOUNT_PAGES.map((p) => (
                <li key={p.to}>
                  <Link to={p.to} className={MENU_LINK}>
                    {p.label}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
        )}
        <ThemeChoice />
        <div className="space-y-1 border-t border-border pt-2">
          <button type="button" className={cn(MENU_LINK, 'w-full gap-2 font-medium')} disabled={out.isPending}
            onClick={() => {
              if (waiting === 0) {
                if (askBeforeLeaving(() => out.mutate(), () => button.current?.focus())) setOpenAt(null)
                return
              }
              setOpenAt(null)
              out.reset()
              setAsking(true)
            }}
          >
            <LogOut aria-hidden className="size-4" />
            {out.isPending ? 'Signing out…' : 'Sign out'}
          </button>
          {out.isError && (
            <p role="alert" className="px-2 text-xs text-status-error">
              {lostAnswer(out.error) ? notConfirmedText(out.error, SIGN_OUT_UNKNOWN) : `Sign-out failed: ${out.error.message}`}
            </p>
          )}
        </div>
      </div>
      <SignOutDialog
        open={asking}
        onOpenChange={setAsking}
        title="Sign out?"
        confirmLabel="Sign out"
        closeWhenNothingWaits
        onConfirm={() =>
          out.mutateAsync().catch((e: Error) => {
            // A lost answer is the dialog's to word.
            if (lostAnswer(e)) throw e
            throw new Error(`Sign-out failed: ${e.message}`, { cause: e })
          })
        }
        onCloseAutoFocus={(e) => {
          // The menu closed when the question opened.
          e.preventDefault()
          button.current?.focus()
        }}
      />
    </div>
  )
}
