import { useId, useMemo, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Check, Plus, Search } from 'lucide-react'
import { cn } from '@/lib/utils'

export interface Choice {
  id: string
  name: string
  /** Before the name, decorative. */
  mark?: ReactNode
  /** At the end of the row: "9 times here". */
  note?: ReactNode
  /** Also found by these words (its group, an alias). */
  words?: string
}
export interface ChoiceGroup {
  name?: string
  choices: Choice[]
}

/** Lower case without accents, so that "cafe" finds "Café". */
const plain = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
const CREATE = 'create'

/**
 * A search field over a list to choose from: type to narrow, ↑ and ↓ to move, Enter to choose. The focus stays in the field
 * (the combobox pattern), so a screen reader hears each choice. `chosen` has a tick; with `multiple` a press on it takes it
 * off again and the list stays open. `onCreate` offers to make what was typed and not found.
 */
export function ChoiceList({
  label,
  placeholder,
  groups,
  chosen,
  multiple,
  onChoose,
  onCreate,
  state,
}: {
  label: string
  placeholder: string
  groups: ChoiceGroup[]
  chosen: readonly string[]
  multiple?: boolean
  onChoose: (c: Choice) => void
  onCreate?: (name: string) => void
  /** Said in place of the list: loading, failed. */
  state?: ReactNode
}) {
  const [text, setText] = useState('')
  const list = useId()
  const typed = text.trim().replace(/\s+/g, ' ')
  const shown = useMemo(() => {
    const words = plain(typed).split(' ')
    const fits = (c: Choice, g: ChoiceGroup) => {
      const all = plain([c.name, c.words, g.name].filter(Boolean).join(' '))
      return words.every((w) => all.includes(w))
    }
    // While searching, a choice that two groups have shows once.
    const seen = new Set<string>()
    return groups
      .map((g) => ({ ...g, choices: typed ? g.choices.filter((c) => fits(c, g) && !seen.has(c.id) && !!seen.add(c.id)) : g.choices }))
      .filter((g) => g.choices.length > 0)
  }, [groups, typed])
  const flat = shown.flatMap((g, gi) => g.choices.map((c) => ({ key: gi + '-' + c.id, c })))
  const exact = groups.some((g) => g.choices.some((c) => plain(c.name) === plain(typed)))
  const create = onCreate && typed && !exact && !state ? typed : undefined
  const keys = [...flat.map((f) => f.key), ...(create ? [CREATE] : [])]
  const [active, setActive] = useState<string>()
  const start = flat.find((f) => chosen.includes(f.c.id))?.key
  const at = active && keys.includes(active) ? active : typed || !start ? keys[0] : start
  const idOf = (key: string) => list + '-' + key

  const move = (to: string | undefined) => {
    if (!to) return
    setActive(to)
    document.getElementById(idOf(to))?.scrollIntoView({ block: 'nearest' })
  }
  const choose = (key: string | undefined) => {
    if (key === CREATE) onCreate?.(create!)
    else {
      const f = flat.find((x) => x.key === key)
      if (f) onChoose(f.c)
    }
    if (multiple) setText('')
  }
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return
    const i = keys.indexOf(at ?? '')
    if (e.key === 'ArrowDown') move(keys[(i + 1) % keys.length])
    else if (e.key === 'ArrowUp') move(keys[(i - 1 + keys.length) % keys.length])
    // While the list loads there is nothing to choose: what was typed stays for the next Enter.
    else if (e.key === 'Enter') { if (!state) choose(at) }
    else return
    e.preventDefault()
  }

  const row = (key: string, on: boolean, content: ReactNode, tick: boolean) => (
    // The keys are the field's (aria-activedescendant); a press here is for the mouse and touch.
    <li
      key={key}
      id={idOf(key)}
      role="option"
      aria-selected={tick}
      data-active={on ? '' : undefined}
      onMouseMove={() => setActive(key)}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => choose(key)}
      className={cn('flex min-h-10 cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1 text-sm max-lg:min-h-11', on && 'bg-secondary text-secondary-foreground forced-colors:outline-2', tick && 'font-semibold')}
    >
      {content}
      {tick && <Check aria-hidden className="size-4 shrink-0" />}
    </li>
  )

  return (
    <div className="flex min-h-0 flex-col">
      <div className="relative shrink-0">
        <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
        <input
          data-autofocus
          role="combobox"
          aria-label={label}
          aria-expanded
          aria-controls={list}
          aria-autocomplete="list"
          aria-activedescendant={at && !state ? idOf(at) : undefined}
          autoComplete="off"
          spellCheck={false}
          maxLength={100}
          placeholder={placeholder}
          value={text}
          onChange={(e) => {
            setText(e.target.value)
            setActive(undefined)
          }}
          onKeyDown={onKeyDown}
          className="h-10 w-full rounded-xl border border-border-control bg-surface pr-3 pl-9 text-sm placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring max-lg:h-11"
        />
      </div>
      {state ?? (
        <>
        <div id={list} role="listbox" aria-label={label} aria-multiselectable={multiple || undefined} className="mt-1 min-h-0 flex-1 overflow-y-auto overscroll-contain">
          {shown.map((g, gi) => (
            <ul key={gi} role="group" aria-label={g.name ?? label}>
              {g.name && (
                <li role="presentation" className="px-2 pt-2.5 pb-1 text-label font-semibold tracking-wider text-muted-foreground uppercase">
                  {g.name}
                </li>
              )}
              {g.choices.map((c) => {
                const key = gi + '-' + c.id
                return row(
                  key,
                  key === at,
                  <>
                    {c.mark}
                    <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{c.name}</span>
                    {c.note && <span className="shrink-0 text-xs font-normal text-muted-foreground">{c.note}</span>}
                  </>,
                  chosen.includes(c.id),
                )
              })}
            </ul>
          ))}
          {create && (
            <ul role="group" aria-label="New">
              {row(
                CREATE,
                at === CREATE,
                <>
                  <span aria-hidden className="grid size-7 shrink-0 place-items-center rounded-lg border border-dashed border-border-control">
                    <Plus className="size-4" />
                  </span>
                  <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">Create “{create}”</span>
                </>,
                false,
              )}
            </ul>
          )}
        </div>
        {keys.length === 0 && (
          <p role="status" className="px-2 py-4 text-center text-small text-muted-foreground">
            {typed ? 'Nothing found.' : 'Nothing to choose from yet.'}
          </p>
        )}
        </>
      )}
    </div>
  )
}
