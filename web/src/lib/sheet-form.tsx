import { useEffect, useRef, useState, type FocusEvent } from 'react'
import { useAnnounce } from '@/components/announcer'
import { focusFirstInvalid } from '@/components/form-parts'
import { useCloseGuard } from '@/components/leave-guard'
import { Button } from '@/components/ui/button'
import { ApiError } from '@/lib/api'

/** One member of a form: its name there, and how its values are compared and said. */
export interface FormMember<S, V> {
  label: string
  /** The value in words, for "Now … (was …)". */
  show?: (v: V) => string
  /** Whether two values mean the same. Text is compared without the spaces around it. */
  same?: (a: V, b: V) => boolean
  /** A set of names: what each side added or removed is merged name by name. */
  set?: V extends string[] ? true : never
  /** A write-only value: something that differs once it was written again. Its value is never shown. */
  written?: (s: S) => unknown
}
export type FormMembers<S, D> = { [K in keyof D]-?: FormMember<S, D[K]> }

/** What someone else changed under an open form. `mine` is set when the person had changed the same member to something else. */
export interface Change<D> {
  member: keyof D
  text: string
  mine?: { value: D[keyof D]; text: string }
}

type Any = FormMember<unknown, unknown>
const spec = <S, D>(members: FormMembers<S, D>, k: keyof D) => members[k] as unknown as Any
const same = (m: Any, a: unknown, b: unknown) => (m.same ? m.same(a, b) : typeof a === 'string' && typeof b === 'string' ? a.trim() === b.trim() : a === b)
const words = (m: Any, v: unknown) => (m.show ? m.show(v) : typeof v === 'boolean' ? (v ? 'on' : 'off') : String(v).trim() || 'empty')

/** What became of a value. A set of names is said by what was added and removed, not as two lists to compare. */
function said(m: Any, was: unknown, now: unknown) {
  const [a, b] = [was, now] as string[][]
  // An empty set can mean the default, which "removed" would not say.
  if (m.set && a!.length > 0 && b!.length > 0) {
    const part = (names: string[], verb: string) => (names.length > 0 ? [words(m, names) + (names.length > 1 ? ' were ' : ' was ') + verb + '.'] : [])
    return [...part(b!.filter((x) => !a!.includes(x)), 'added'), ...part(a!.filter((x) => !b!.includes(x)), 'removed')].join(' ')
  }
  return 'Now ' + words(m, now) + ' (was ' + words(m, was) + ').'
}

/**
 * The person's edits on a newer object. A member they did not touch takes the server's value. One that only they changed
 * keeps their value. One that both changed takes the server's value, and theirs is kept beside it to choose; a set is
 * merged name by name instead, so nothing either side removed comes back. An empty set can mean something else than
 * "nothing" (the provider's default), so a merge never starts from one or ends in one.
 */
export function takeOver<S, D extends object>(was: D, now: D, edits: Partial<D>, members: FormMembers<S, D>, locked: (k: keyof D) => boolean): { edits: Partial<D>; changes: Change<D>[] } {
  const kept: Partial<D> = {}
  const changes: Change<D>[] = []
  for (const k of Object.keys(members) as (keyof D)[]) {
    const m = spec(members, k)
    if (m.written) {
      if (k in edits) kept[k] = edits[k]
      continue
    }
    const edited = k in edits && !same(m, edits[k], was[k])
    if (same(m, was[k], now[k])) {
      if (edited) kept[k] = edits[k]
      continue
    }
    const text = said(m, was[k], now[k])
    if (!edited || locked(k) || same(m, edits[k], now[k])) {
      changes.push({ member: k, text })
      continue
    }
    if (m.set) {
      const [a, mine, b] = [was[k], edits[k], now[k]] as unknown as [string[], string[], string[]]
      const merged = [...b.filter((x) => mine.includes(x) || !a.includes(x)), ...mine.filter((x) => !a.includes(x) && !b.includes(x))]
      if ([a, mine, b, merged].every((x) => x.length > 0)) {
        kept[k] = merged as unknown as D[keyof D]
        changes.push({ member: k, text: text + ' With your changes: ' + words(m, merged) + '.' })
        continue
      }
    }
    changes.push({ member: k, text, mine: { value: edits[k] as D[keyof D], text: words(m, edits[k]) } })
  }
  return { edits: kept, changes }
}

/** The list of what `takeOver` found, with the person's own value to put back where both changed one. */
export function ChangedElsewhere<D>({
  heading: Heading = 'h3',
  since,
  changes,
  label,
  using,
  pending,
  onChoose,
}: {
  /** The level under the page's or the Sheet's title. */
  heading?: 'h2' | 'h3'
  since: string
  changes: Change<D>[]
  label: (k: keyof D) => string
  /** Whether the form holds the person's value of this change. */
  using: (c: Change<D>) => boolean
  pending: boolean
  onChoose: (c: Change<D>, mine: boolean) => void
}) {
  const announce = useAnnounce()
  return (
    <section aria-label="Changed elsewhere" className="rounded-xl border border-border bg-muted p-3 text-small">
      <Heading className="font-semibold">Changed elsewhere since {since}</Heading>
      <ul className="mt-2 space-y-2">
        {changes.map((c) => {
          const name = label(c.member)
          return (
            <li key={String(c.member)} data-changed={String(c.member)} className="[overflow-wrap:anywhere]">
              <span className="font-medium">{name}.</span> {c.text}
              {c.mine && (
                <>
                  {' '}
                  {using(c) ? 'Saving replaces that with yours: ' : 'You had: '}
                  {c.mine.text}.
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="mt-1.5 flex bg-surface"
                    disabled={pending}
                    aria-label={(using(c) ? 'Use the newer value for ' : 'Use mine for ') + name}
                    onClick={() => {
                      const mine = !using(c)
                      onChoose(c, mine)
                      announce(name + (mine ? ': your value is in the form.' : ': the newer value is in the form.'))
                    }}
                  >
                    {using(c) ? 'Use the newer value' : 'Use mine'}
                  </Button>
                </>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}

/**
 * What the forms in a Sheet share (ADR-0109).
 *
 * The form is about the object it was opened with (`s`): a reload behind it changes nothing, so a save over someone
 * else's change is refused by the server instead of quietly winning. After such a refusal the latest object is taken over
 * once: a later reload waits for the next refusal. `takeOver` says what happens to the edits, and `changedElsewhere`
 * lists every member that changed, with the person's own value to put back where both changed one, so a second save never
 * undoes a change they have not seen. A refusal about a field focuses that field (`refused` does it for a problem the
 * form itself found).
 *
 * Closing with unsaved changes asks first (useCloseGuard). Put `closeQuestion` in the Sheet, `onOpenChange` on it, and
 * `form` on SheetContent's form. The save itself passes `leaveTold` to the API client. A form that creates something has no
 * `latest`: `draftOf(undefined)` is then what it starts with.
 */
export function useSheetForm<S extends object, D extends object>({
  latest,
  draftOf,
  members,
  locked = () => false,
  error,
  pending,
  onClose,
}: {
  /** Undefined for a new object, and once the object is gone: the form keeps the last one. */
  latest: S | undefined
  draftOf: (s: S | undefined) => D
  members: FormMembers<S, D>
  /** Members nobody can change here: an edit of one is neither shown nor sent. */
  locked?: (k: keyof D, s: S | undefined) => boolean
  error: unknown
  pending: boolean
  onClose: () => void
}) {
  const announce = useAnnounce()
  const [s, setS] = useState(latest)
  const [edits, setEdits] = useState<Partial<D>>({})
  const [changes, setChanges] = useState<Change<D>[]>([])
  /** The refusal the latest object was already taken over for. */
  const [settled, setSettled] = useState<unknown>(null)
  const [problems, setProblems] = useState(0)
  const formRef = useRef<HTMLFormElement>(null)
  const lastField = useRef<HTMLElement | null>(null)
  const api = error instanceof ApiError ? error : undefined
  const conflict = api?.code === 'version_conflict'
  const outdated = (conflict || api?.code === 'setting_pinned') && error !== settled
  // The refusal can name the version it was refused for: a reload that is still older is not taken for the latest.
  const wanted = api?.reconciliation?.current_version
  const version = (latest as { version?: number | null } | undefined)?.version
  if (outdated && s && latest && latest !== s && !(typeof wanted === 'number' && typeof version === 'number' && version < wanted)) {
    const next = takeOver<S, D>(draftOf(s), draftOf(latest), edits, members, (k) => locked(k, latest))
    const written = (Object.keys(members) as (keyof D)[]).flatMap((k): Change<D>[] => {
      const w = members[k].written
      if (!w || w(s) === w(latest)) return []
      return [{ member: k, text: 'It was written again or cleared elsewhere.' + (k in edits && edits[k] !== '' ? ' Saving replaces that with what you typed.' : '') }]
    })
    setS(latest)
    setEdits(next.edits)
    setChanges([...next.changes, ...written])
    setSettled(error)
  }
  useEffect(() => {
    if (error || problems) focusFirstInvalid(formRef.current)
  }, [error, problems])

  const base = draftOf(s)
  const v = { ...base, ...edits }
  const keys = Object.keys(members) as (keyof D)[]
  for (const k of keys) if (locked(k, s)) v[k] = base[k]
  const changed = (k: keyof D) => !same(spec(members, k), v[k], base[k])
  const dirty = keys.some(changed)
  const using = (c: Change<D>) => c.mine !== undefined && same(spec(members, c.member), v[c.member], c.mine.value)
  const set = (e: Partial<D>) => setEdits((x) => ({ ...x, ...e }))
  const guard = useCloseGuard({
    // A value of theirs that is still beside the form is not saved either.
    unsaved: dirty || changes.some((c) => c.mine && !using(c)),
    pending,
    onClose,
    onKeep: () => (lastField.current?.isConnected ? lastField.current : formRef.current?.querySelector<HTMLElement>('input, select, textarea'))?.focus(),
  })

  return {
    /** The object the form is about. */
    s,
    /** What the fields show: the object with the person's edits. */
    v,
    set,
    changed,
    dirty,
    /** The form's message for a version conflict. */
    conflict: !conflict
      ? undefined
      : outdated
        ? 'Not saved: this changed elsewhere. The latest values have not loaded yet; what you typed is kept.'
        : 'Not saved: this changed elsewhere. The latest values have been loaded; review them and save again.',
    changedElsewhere: changes.length > 0 && (
      <ChangedElsewhere
        since="you opened this"
        changes={changes}
        label={(k) => members[k].label}
        using={using}
        pending={pending}
        onChoose={(c, mine) => set({ [c.member]: mine ? c.mine!.value : base[c.member] } as Partial<D>)}
      />
    ),
    form: {
      ref: formRef,
      // Keep editing goes back to the field, not to the close button that was pressed.
      onFocus: (e: FocusEvent<HTMLFormElement>) => {
        if (e.target.closest('[data-sheet-body]')) lastField.current = e.target
      },
    },
    onOpenChange: (o: boolean) => {
      if (!o) guard.request()
    },
    closeQuestion: guard.question,
    refused: () => setProblems((n) => n + 1),
    saved: (message: string, close: () => void = onClose) => {
      announce(message)
      close()
    },
  }
}
