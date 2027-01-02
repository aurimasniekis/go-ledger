import { useEffect, useId, useLayoutEffect, useRef, useState, type ChangeEvent, type ReactNode } from 'react'
import { useForm, useStore } from '@tanstack/react-form'
import { Button } from '@/components/ui/button'
import { AmountInput } from '@/components/amount-input'
import { TextWithAmounts } from '@/components/formatted'
import { Input, Select } from '@/components/ui/input'
import { Field } from '@/components/field'
import { FormError } from '@/components/form-error'
import { useAnnounce } from '@/components/announcer'
import { StoredNote } from '@/components/stored-note'
import { StatusBadge } from '@/components/status-badge'
import { ApiError } from '@/lib/api'
import { ChangedElsewhere, type Change } from '@/lib/sheet-form'
import { MONTH_NAMES } from '@/lib/format'
import { cn } from '@/lib/utils'
import { isVersionConflict } from '@/lib/optimistic-save'
import { type FormValues, changesOccurrences, formFieldOf, patchBody, scheduleSentence, toValues, validate } from './form-model'
import { PreviewList, previewCounts, repricedOf, sameEffect, usePreviewOf } from './edit-preview'
import type { EditPreviewAnswer } from './due-dates'
import { sentFrom } from '@/lib/session-end'
import { useLeaveGuard } from '@/components/leave-guard'
import { maybeOwnText, mayBeSaved, maybeSavedText, storedText, Unanswered } from '@/lib/saves'
import { carryOver, chosen, fromDraft, givenUp, holds, holdsEdit, loadedFor, MEMBERS, same, sentOf, toDraft, type Draft, isMoney } from './conflict'
import { KINDS, PRIORITIES, type Commitment } from './types'

const MONTHS = MONTH_NAMES
/** A whole currency code; anything shorter is still being typed. */
const CODE = /^[A-Z]{3}$/
const codeOf = (s: string) => (CODE.test(s.trim()) ? s.trim() : undefined)
/** A tolerance the form emptied because the currency was changed by hand, with the currency it was entered for and the new one. */
interface Removed {
  amount: string
  currency: string
  to: string
}
/** Said when a conflict put a currency in the field in place of a half-typed one, which the list of changes does not name. */
const restoredText = (half: string, to: string, last: string | undefined) =>
  `The currency ${to === last ? 'went back to' : 'became'} ${to}: ${half ? `“${half}” was not a currency code of three capital letters` : 'the field was left empty'}.`
const removedText = (r: Removed) => `Match tolerance ${r.amount} ${r.currency} was removed because the currency changed. Enter one in ${r.to} if you need it.`
const LEEWAY_LABEL = { '': 'Nothing recorded', unknown: 'I do not know', none: 'No grace', period: 'A number of days after each due date', deadline: 'Until a fixed date' } as const

/** Why a press of Save did not save: the due dates it would touch are first to be seen. */
const HELD = {
  changed: 'Not saved yet. Look at what happens to each due date, then press Save changes again.',
  unknown: 'Not saved yet: what this does to the due dates is not known. Press Save changes again to save without knowing it.',
  ticks: 'Not saved: the due dates you ticked cannot be checked, so the change is not saved until they can.',
  tick: 'Not saved yet: a due date you ticked is not offered any more, so its tick is off. Look, then press Save changes again.',
}

/** What the server did with a failed save, as the form shows it: a message per field and a message for the form. */
function explain(err: unknown): { fields: Partial<Record<keyof FormValues, string>>; form?: string } {
  const out: Partial<Record<keyof FormValues, string>> = {}
  if (!(err instanceof ApiError)) return { fields: out, form: err instanceof Error ? err.message : 'Something went wrong.' }
  const other: string[] = []
  for (const e of err.errors) {
    const f = formFieldOf(e.field)
    if (f) out[f] ??= e.message
    // An error the form has no field for stays visible as the form message.
    else other.push(e.message)
  }
  // A refusal with no field at all (a conflict, a rate limit) is shown as the form message.
  if (err.errors.length === 0) return { fields: out, form: err.message }
  return { fields: out, form: other.length ? other.join(' ') : undefined }
}

export interface CommitmentFormProps {
  /** What a new commitment's form starts with. */
  initial?: FormValues
  /** Edit: the latest commitment the server sent. The form says which one its entries were made on. */
  commitment?: Commitment
  mode: 'create' | 'edit'
  /** Saves; rejects with the server's error. The form keeps every entry when it does. An edit answers with the saved commitment. */
  onSave: (v: FormValues, on?: Commitment, lefts?: FormValues[], remove?: string[], apply?: string[]) => Promise<Commitment | void>
  /** Disables every control (a role without commitments:write). */
  readOnly?: boolean
  /** In edit mode: whether the entries differ from what was loaded, from the caller's point of view (drives the note about occurrences). */
  occurrenceNote?: (v: FormValues, on: Commitment) => string | null
  /** In edit mode: a warning (and the need to confirm it) when this edit removes overdue unpaid occurrences. */
  consequenceWarning?: (v: FormValues, on: Commitment) => string | null
  /** Reports whether the entries differ from what was loaded. */
  onDirtyChange?: (dirty: boolean) => void
  /** Fetches the commitment again, after a refused save that the latest version has not arrived for. */
  onReload?: () => void
  /** An earlier save whose answer was lost turned out to be stored. */
  onStored?: () => void
  /** `unasked`: Cancel is the person's explicit choice and drops what was typed, unless a save may have gone through (ADR-0109). */
  onCancel: (unasked: boolean) => void
  /** What the page shows under the form's cards (desktop) or after the Preview (phone): Stop this commitment. */
  after?: ReactNode
  /** Notices the page shows above the cards, in the form column (Saved, read-only, could not refresh). */
  before?: ReactNode
  /** A card over the Preview (the commitment's contract). */
  aside?: ReactNode
}

export function CommitmentForm(p: CommitmentFormProps) {
  const [serverErrors, setServerErrors] = useState<Partial<Record<keyof FormValues, string>>>({})
  const [formError, setFormError] = useState<string>()
  /** The last save got no answer, or a 5xx: it may be saved. */
  const [unconfirmed, setUnconfirmed] = useState(false)
  /** The version conflict the last save was refused with, until the latest commitment has been taken over. */
  const [refusal, setRefusal] = useState<ApiError>()
  /** The server's version conflict message is about the last save, also once the latest is here. */
  const [conflict, setConflict] = useState(false)
  /** This form's saves that got no answer, and whether a refusal showed that one of them was stored (ADR-0116, point 8). */
  const [unanswered] = useState(() => new Unanswered<Partial<Draft>>())
  const [stored, setStored] = useState(false)
  /** The commitment the entries were made on: a reload behind typed entries changes nothing, so the save is refused. */
  const [on, setOn] = useState<{ held?: Commitment; entries: Partial<FormValues>; n: number }>({ held: p.commitment, entries: {}, n: 0 })
  const { held } = on
  /** What changed elsewhere, listed until the form next follows the server. Apart from `on`, which resets the form. */
  const [changes, setChanges] = useState<Change<Draft>[]>([])
  const [restored, setRestored] = useState<string>()
  /** Puts the form on `next`, with `entries` as the fields that differ from it. */
  const show = (next: Commitment, entries: Partial<FormValues>, listed: Change<Draft>[] = []) => {
    sawCode(entries.currency ?? next.amount.currency)
    setOn((o) => ({ held: next, entries, n: o.n + 1 }))
    setChanges(listed)
    setRestored(undefined)
  }
  const changesView = useRef<HTMLDivElement>(null)
  const base = held ? toValues(held) : p.initial!
  /** The last whole code the currency field held. A half-typed code is not a currency yet, so it never replaces this. */
  const [lastCode, setLastCode] = useState(() => codeOf(base.currency))
  /** A tolerance typed while the code was half typed waits for the next whole one. */
  const [waiting, setWaiting] = useState(false)
  /** The currency the tolerance in the field was entered or loaded under; unset while it has none yet. */
  const toleranceCurrency = waiting ? undefined : lastCode
  /** The field holds, or was given, `typed`: a whole code is now the currency of whatever tolerance is there. */
  const sawCode = (typed: string) => {
    const code = codeOf(typed)
    if (!code) return
    setLastCode(code)
    setWaiting(false)
  }
  const [removed, setRemoved] = useState<Removed>()
  const [invalid, setInvalid] = useState(0)
  const [attempt, setAttempt] = useState(0)
  const [confirmedFor, setConfirmedFor] = useState<string>()
  const [confirmMissing, setConfirmMissing] = useState(false)
  /** The left-over due dates the person wants gone with this save. */
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set())
  /** The due dates the person ticked or unticked to take the new amount. */
  const [choices, setChoices] = useState<ReadonlyMap<string, boolean>>(new Map())
  /** The last preview that was on screen. */
  const seen = useRef<EditPreviewAnswer>(undefined)
  /** Why the last press did not save, and the patch it was about. */
  const [notYet, setNotYet] = useState<{ why: keyof typeof HELD; patch: string }>()
  const notYetView = useRef<HTMLDivElement>(null)
  const [checking, setChecking] = useState(false)
  const here = useRef(true)
  useEffect(() => {
    here.current = true
    return () => {
      here.current = false
    }
  }, [])
  const formEl = useRef<HTMLFormElement>(null)
  const showEffect = useRef<HTMLDivElement>(null)
  const form = useForm({
    defaultValues: base,
    validators: {
      onSubmit: ({ value }) => {
        const e = validate(value)
        return Object.keys(e).length ? { fields: e } : undefined
      },
    },
    onSubmit: async ({ value }) => {
      setServerErrors({})
      setFormError(undefined)
      setUnconfirmed(false)
      setRefusal(undefined)
      setConflict(false)
      setStored(false)
      setNotYet(undefined)
      // What is saved is what was shown: a change to amounts or dates waits for its preview (C-SCHED-3).
      let shownFrom: string | undefined
      let remove: string[] = []
      let apply: string[] = []
      if (held) {
        const patch = patchBody(held, value)
        const hold = (why: keyof typeof HELD) => setNotYet({ why, patch: JSON.stringify(patch) })
        const ticks = [...picked]
        const wanted = 'amount' in patch ? [...choices].flatMap(([id, on]) => (on ? [id] : [])) : []
        if (changesOccurrences(patch)) {
          const p = preview
          let answer = p.old ? undefined : p.answer
          if (!answer && p.error) {
            // Its failure is on screen. With another's version the server refuses the save anyway.
            if ((ticks.length || wanted.length) && !isVersionConflict(p.error)) return hold('ticks')
          } else if (!answer) {
            const was = seen.current
            setChecking(true)
            try {
              answer = await p.check()
            } catch (e) {
              if (!isVersionConflict(e)) return hold(ticks.length || wanted.length ? 'ticks' : 'unknown')
            } finally {
              setChecking(false)
            }
            if (!here.current) return
            if (answer && (was ? !sameEffect(was, answer) : answer.occurrences.length > 0)) return hold('changed')
          }
          if (answer) {
            const offered = new Set(answer.occurrences.flatMap((x) => (x.left_over && x.occurrence_id ? [x.occurrence_id] : [])))
            if (ticks.some((id) => !offered.has(id))) {
              setPicked(new Set(ticks.filter((id) => offered.has(id))))
              return hold('tick')
            }
            const kept = new Set(answer.occurrences.flatMap((x) => (x.kept_amount && x.occurrence_id ? [x.occurrence_id] : [])))
            if (wanted.some((id) => !kept.has(id))) {
              setChoices(new Map([...choices].filter(([id]) => kept.has(id))))
              return hold('tick')
            }
          }
          apply = [...repricedOf(answer, choices, 'amount' in patch)]
          remove = ticks
          shownFrom = answer?.effective_from
        } else if (ticks.length) {
          setPicked(new Set())
          return hold('tick')
        }
      }
      try {
        const sent = removed
        // As each save without an answer would have left it: a value put back since is sent, not taken for unchanged.
        const lefts = held ? unanswered.lefts<Partial<Draft>>(held.version, toDraft(toValues(held))) as Draft[] : []
        // The day the shown preview counted from, so that a form left open past midnight saves what it showed.
        const asShown = shownFrom ? { ...value, effectiveFrom: shownFrom } : value
        const save = () => p.onSave(asShown, held, lefts.map(fromDraft), remove, apply)
        const saved = held ? await unanswered.send({ version: held.version, values: sentOf(held, value, lefts) }, save) : await save()
        if (saved) {
          // What was removed before the save is settled by it.
          setRemoved((r) => (r === sent ? undefined : r))
          // The entries are now made on the save's answer. What was typed while it ran is newer than what was sent.
          const now = form.state.values
          show(saved, Object.fromEntries(Object.entries(now).filter(([k, v]) => v !== value[k as keyof FormValues])))
          setConfirmedFor(undefined)
          setPicked(new Set())
          setChoices(new Map())
          seen.current = undefined
        }
      } catch (e) {
        if (isVersionConflict(e)) {
          setRefusal(e)
          setConflict(true)
          return
        }
        const x = explain(e)
        setServerErrors(x.fields)
        const lost = mayBeSaved(e)
        setUnconfirmed(lost)
        setFormError(
          lost
            ? `${maybeSavedText(x.form)} What you entered is still here.`
            : (x.form ?? (Object.keys(x.fields).length ? 'The server did not accept the commitment. Nothing was saved; fix the marked fields and save again.' : undefined)),
        )
      }
    },
  })
  const values = useStore(form.store, (s) => s.values)
  const announce = useAnnounce()
  // A tolerance is a number in one currency: a currency changed by hand does not take it along.
  const currencyTyped = (typed: string) => {
    const to = codeOf(typed)
    if (!to) return
    const from = toleranceCurrency
    sawCode(to)
    const amount = form.state.values.tolerance
    let next: Removed | undefined
    if (amount.trim()) {
      if (!from || from === to) return
      next = { amount: amount.trim(), currency: from, to }
      form.setFieldValue('tolerance', '')
    } else if (removed?.currency === to) {
      form.setFieldValue('tolerance', removed.amount)
    } else if (removed && removed.to !== to) {
      next = { ...removed, to }
    } else return
    clear('tolerance')
    setRemoved(next)
    if (next) announce(removedText(next))
  }
  const toleranceTyped = () => {
    setWaiting(!codeOf(form.state.values.currency))
    setRemoved(undefined)
  }
  const dirty = useStore(form.store, (s) => !s.isDefaultValue)
  // What the change would do to each due date, from the server, while the fields can be read.
  const readable = !!held && !p.readOnly && Object.keys(validate(values)).length === 0
  const preview = usePreviewOf(held, readable ? patchBody(held, values) : undefined)
  const going = new Set(preview.answer?.occurrences.flatMap((x) => (x.left_over && x.occurrence_id && picked.has(x.occurrence_id) ? [x.occurrence_id] : [])))
  useEffect(() => {
    if (preview.answer) seen.current = preview.answer
  })
  const newAmount = !!held && !!preview.answer && 'amount' in patchBody(held, values)
  const repriced = repricedOf(preview.answer, choices, newAmount)
  // Said while it is about what is in the form now; one about a failed preview goes when the preview is back.
  const heldBack = notYet && held && notYet.patch === JSON.stringify(patchBody(held, values)) && ((notYet.why !== 'ticks' && notYet.why !== 'unknown') || preview.error) ? notYet.why : undefined
  // Enter in a field far from the button presses it too, so the reason is brought into view.
  useEffect(() => {
    if (notYet) notYetView.current?.scrollIntoView?.({ block: 'nearest' })
  }, [notYet])
  const submitting = useStore(form.store, (s) => s.isSubmitting)
  const current = toDraft(values)
  const using = (c: Change<Draft>) => holds(c, current)
  // A value of theirs that is still beside the form is not saved either.
  const offered = changes.some((c) => c.mine && !using(c))

  /** Whether the form holds the server's value of a change: while it holds a third one there is no newer value to keep. */
  const formHoldsNewer = (c: Change<Draft>) =>
    same(c.member, current[c.member], toDraft(base)[c.member]) && ((c.mine!.value as { tolerance?: string }).tolerance === undefined || current.tolerance.trim() === base.tolerance.trim())
  /** Gives up the person's waiting value of a change: the newer one is in the form and stays. */
  const keepNewer = (c: Change<Draft>) => {
    setChanges((all) => givenUp(all, c.member, base))
    const fields = Object.keys(chosen(c, false, base, current)) as (keyof FormValues)[]
    if (fields.includes('tolerance') || fields.includes('amount')) setRemoved(undefined)
    // The button goes away with the offer.
    formEl.current?.querySelector<HTMLElement>(`[name="${fields[0]}"]`)?.focus()
  }

  const latest = p.commitment
  if (latest && held && latest !== held) {
    if (refusal) {
      // After a refusal the latest is taken over once, with the entries on top and what changed listed.
      if (loadedFor(refusal, held, latest)) {
        // With a half-typed code the entries go over under the last whole one.
        const typed = codeOf(current.money.currency) ? current : { ...current, money: { ...current.money, currency: lastCode ?? held.amount.currency } }
        const own = unanswered.stored(held.version, (v) => holdsEdit(v, latest))
        const next = carryOver(held, latest, typed, changes, own)
        if (own) {
          setStored(true)
          setConflict(false)
          setConfirmedFor(undefined)
          if (own.tolerance !== undefined) setRemoved(undefined)
        }
        show(latest, next.values, next.changes)
        setRefusal(undefined)
        const currency = next.values.currency ?? latest.amount.currency
        // The newer currency took the field: there is nothing left to say about the person's change.
        if (currency !== typed.money.currency) setRemoved(undefined)
        if (!codeOf(current.money.currency)) setRestored(restoredText(current.money.currency.trim(), currency, lastCode))
      }
    } else if (!dirty && !offered && !submitting && latest.version > held.version) {
      // Nothing typed, nothing waiting: the form follows the server.
      show(latest, {})
      setRemoved(undefined)
      setConflict(false)
    }
  }
  useLayoutEffect(() => {
    if (!on.held || on.n === 0) return
    form.reset(toValues(on.held))
    for (const [k, v] of Object.entries(on.entries)) form.setFieldValue(k as keyof FormValues, v as never)
  }, [on, form])
  // What changed is brought into view: the Save button that was refused can be far below it. Only when the list is new:
  // giving a value up leaves the page on its field.
  useEffect(() => {
    changesView.current?.scrollIntoView?.({ block: 'nearest' })
  }, [on.n])
  // A value put back after a save that got no answer differs from what may be stored, so it is unsaved too.
  const putBack = !!held && unanswered.lefts<Partial<Draft>>(held.version, toDraft(base)).some((l) => (Object.keys(MEMBERS) as (keyof Draft)[]).some((k) => !same(k, current[k], (l as Draft)[k])))
  // For leaving the page, and for a session that ends under it (lib/session-end). The form stays after a save, so it says itself what is unsaved.
  const leaveDialog = useLeaveGuard(!p.readOnly && (dirty || offered || putBack), () => {
    const sent = sentFrom(formEl.current) === 'sent' && (submitting || !held || unanswered.on(held.version))
    return !sent ? 'typed' : offered ? 'both' : 'sent'
  })
  const conflictMessage = !conflict
    ? undefined
    : refusal && held && unanswered.on(held.version)
      ? maybeOwnText('this commitment')
    : refusal
      ? 'Not saved: this commitment was changed elsewhere. The latest values have not loaded yet; what you typed is kept.'
      : `Not saved: this commitment was changed elsewhere. The latest values have been loaded; ${dirty ? 'review them and save again' : 'see what changed below'}.${restored ? ' ' + restored : ''}`
  const { onDirtyChange, onStored } = p
  useEffect(() => {
    if (stored) onStored?.()
    // Once, when it turned out.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stored])
  useLayoutEffect(() => {
    onDirtyChange?.(dirty)
  }, [dirty, onDirtyChange])
  const ro = !!p.readOnly

  // After a failed check: focus the first invalid control, so the keyboard and a screen reader land on the problem.
  useEffect(() => {
    if (attempt > 0) formEl.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus()
  }, [attempt])

  // A field's message: the client check first, else what the server said. Typing in the field clears the server's message.
  function err(name: keyof FormValues, meta: { errors: unknown[] }): string | undefined {
    const m = meta.errors.find((x) => typeof x === 'string') as string | undefined
    return m ?? serverErrors[name]
  }
  const clear = (name: keyof FormValues) => {
    if (serverErrors[name]) setServerErrors((s) => ({ ...s, [name]: undefined }))
  }

  const text = (name: keyof FormValues, label: string, opts: { hint?: ReactNode; mode?: 'amount' | 'numeric'; max?: number; className?: string; autoFocus?: boolean; placeholder?: string; typed?: (value: string) => void } = {}) => (
    <form.Field name={name}>
      {(f) => (
        <Field label={label} name={name} hint={opts.hint} error={err(name, f.state.meta)} className={opts.className}>
          {(c) => {
            const props = {
              ...c,
              value: f.state.value as string,
              disabled: ro,
              autoComplete: 'off',
              maxLength: opts.max,
              autoFocus: opts.autoFocus,
              placeholder: opts.placeholder,
              onBlur: f.handleBlur,
              onChange: (e: ChangeEvent<HTMLInputElement>) => {
                clear(name)
                f.handleChange(e.target.value as never)
                opts.typed?.(e.target.value)
              },
            }
            return opts.mode === 'amount' ? <AmountInput as={Input} {...props} /> : <Input {...props} inputMode={opts.mode} />
          }}
        </Field>
      )}
    </form.Field>
  )

  const select = (name: keyof FormValues, label: string, options: { value: string; label: string }[], hint?: string) => (
    <form.Field name={name}>
      {(f) => (
        <Field label={label} name={name} hint={hint} error={err(name, f.state.meta)}>
          {(c) => (
            <Select
              {...c}
              value={f.state.value as string}
              disabled={ro}
              onChange={(e) => {
                clear(name)
                f.handleChange(e.target.value as never)
              }}
            >
              {options.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
          )}
        </Field>
      )}
    </form.Field>
  )

  const card = 'min-w-0 rounded-card border border-border bg-surface p-4 shadow-card sm:p-5'
  const legend = 'mb-3 text-heading font-semibold'
  const pair = 'grid gap-3 sm:grid-cols-2'
  const formId = useId()

  return (
    // Phone: the two cards, the Preview with the buttons, then whatever the page adds (Stop this commitment).
    // Desktop: the cards on the left, the Preview sticky on the right with the buttons, the page's extra under the cards.
    // The form column stops at 45rem (about 720 px), so single fields read as a form rather than a stretched sheet at 1440.
    <div className="flex flex-col gap-4 lg:grid lg:grid-cols-[minmax(0,45rem)_320px] lg:items-start lg:gap-5 xl:grid-cols-[minmax(0,45rem)_340px]">
      {p.before && <div className="min-w-0 space-y-3 lg:col-start-1">{p.before}</div>}
      <form
        id={formId}
        ref={formEl}
        noValidate
        data-own-unsaved
        aria-label={p.mode === 'create' ? 'New commitment' : 'Edit commitment'}
        className="min-w-0 space-y-4 lg:col-start-1"
        onSubmit={(e) => {
          e.preventDefault()
          e.stopPropagation()
          const count = Object.keys(validate(form.state.values)).length
          const warning = (held && p.consequenceWarning?.(form.state.values, held)) ?? null
          setConfirmMissing(false)
          if (count === 0 && warning && confirmedFor !== warning) {
            // Nothing is sent until the warning is confirmed.
            setInvalid(0)
            setConfirmMissing(true)
            setAttempt((a) => a + 1)
            return
          }
          void form.handleSubmit().then(() => {
            setInvalid(count)
            if (count > 0) setAttempt((a) => a + 1)
          })
        }}
      >
        {invalid > 0 && (
          <div role="alert" className="rounded-xl border border-status-error bg-status-error-bg p-3 text-small font-medium text-status-error">
            {invalid === 1 ? '1 field needs attention' : `${invalid} fields need attention`}. Nothing was sent; the first one is focused.
          </div>
        )}
        {(formError || conflictMessage) && <StatusBadge status="save_failed" label={unconfirmed && !conflictMessage ? 'Not confirmed' : undefined} />}
        <FormError message={conflictMessage ?? formError} />
        {stored && <StoredNote>{storedText(dirty, changes.length > 0)}</StoredNote>}
        {refusal && p.onReload && (
          <Button type="button" variant="outline" onClick={p.onReload}>
            Load the latest version
          </Button>
        )}
        {changes.length > 0 && (
          <div ref={changesView} className="scroll-my-4">
            <ChangedElsewhere
              heading="h2"
              since="you started editing"
              changes={changes}
              label={(k) => MEMBERS[k].label}
              amounts={isMoney}
              using={using}
              pending={submitting}
              canKeep={formHoldsNewer}
              onKeep={keepNewer}
              onChoose={(c, mine) => {
                const side = chosen(c, mine, base, current)
                for (const [k, v] of Object.entries(side)) {
                  clear(k as keyof FormValues)
                  form.setFieldValue(k as keyof FormValues, v as never)
                }
                // A side brings its own tolerance, in the currency the form now has.
                if ('tolerance' in side) setRemoved(undefined)
                if ('tolerance' in side || 'currency' in side) sawCode(form.state.values.currency)
              }}
            />
          </div>
        )}

        <div className={card}>
          <fieldset className="min-w-0 space-y-3">
            <legend className={legend}>What it is</legend>
            {text('name', 'Name', { max: 100, autoFocus: p.mode === 'create' && !ro })}
            <div className={pair}>
              {select('kind', 'Kind', KINDS)}
              {select('priority', 'Priority', [{ value: '', label: 'Not prioritised yet' }, ...PRIORITIES.map((x) => ({ value: x, label: x.charAt(0).toUpperCase() + x.slice(1) }))])}
            </div>
            <div className={pair}>
              {text('amount', 'Amount per due date', { mode: 'amount', hint: 'A plain decimal such as 12.50. It is kept exactly as you type it.' })}
              {text('currency', 'Currency', { max: 3, hint: 'Three capital letters, for example EUR. Amounts are never converted.', placeholder: 'EUR', typed: currencyTyped })}
            </div>
            {text('tolerance', 'Match tolerance (optional)', {
              mode: 'amount',
              typed: toleranceTyped,
              hint: (
                <>
                  How far short of the amount a bank payment may fall and still be confirmed automatically. Same currency. Empty means only the exact amount is confirmed automatically.
                  {removed && !values.tolerance.trim() && (
                    <span data-testid="tolerance-removed" className="mt-1 block text-small font-medium text-foreground">
                      <TextWithAmounts text={removedText(removed)} />
                    </span>
                  )}
                </>
              ),
            })}
            <form.Field name="notes">
              {(f) => (
                <Field label="Notes (optional)" name="notes" hint="Up to 2000 characters." error={err('notes', f.state.meta)}>
                  {(c) => (
                    <textarea
                      {...c}
                      rows={3}
                      disabled={ro}
                      value={f.state.value}
                      className="w-full rounded-xl border border-border-control bg-surface px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-50 aria-[invalid=true]:border-status-error"
                      onChange={(e) => {
                        clear('notes')
                        f.handleChange(e.target.value)
                      }}
                    />
                  )}
                </Field>
              )}
            </form.Field>
          </fieldset>
        </div>

        <div className={card}>
          <fieldset className="min-w-0 space-y-3">
            <legend className={legend}>When it falls due</legend>
            {select('frequency', 'Repeats', [{ value: 'monthly', label: 'Every so many months, on a day of the month' }, { value: 'annual', label: 'Once a year, on a date' }])}
            <form.Subscribe selector={(s) => s.values.frequency}>
              {(freq) => (
                <div className={pair}>
                  {freq === 'monthly' ? text('interval', 'Every how many months', { mode: 'numeric', hint: '1 is every month. Months are counted from the start date’s month.' }) : select('month', 'Month', MONTHS.map((m, i) => ({ value: String(i + 1), label: m })))}
                  {text('day', 'Day of the month', { mode: 'numeric', hint: 'A day past the end of a shorter month falls on its last day; 29 February falls on 28 February in other years.' })}
                </div>
              )}
            </form.Subscribe>
            <div className={pair}>
              {text('startDate', 'Start date', { hint: 'YYYY-MM-DD. A due date before it is not an occurrence.', placeholder: 'YYYY-MM-DD' })}
              {text('endDate', 'End date (optional)', { hint: 'YYYY-MM-DD, the last day it applies, inclusive. Empty runs on.', placeholder: 'YYYY-MM-DD' })}
            </div>
            <fieldset className="min-w-0 space-y-3 border-t border-border pt-4">
              <legend className="float-left mb-1 w-full text-small font-semibold">Grace after the due date (optional)</legend>
              <p className="clear-left text-label text-muted-foreground">What you know about the grace the creditor allows. Ledger never guesses it; “nothing recorded” is different from “I do not know” and from “no grace”.</p>
              {select('leewayKind', 'Grace', Object.entries(LEEWAY_LABEL).map(([value, label]) => ({ value, label })))}
              <form.Subscribe selector={(s) => s.values.leewayKind}>
                {(k) => (
                  <>
                    {k === 'period' && text('leewayDays', 'Days of grace', { mode: 'numeric', hint: '1 to 365 days after each due date.' })}
                    {k === 'deadline' && text('leewayUntil', 'Grace lasts until', { hint: 'YYYY-MM-DD', placeholder: 'YYYY-MM-DD' })}
                    {k !== '' && (
                      <>
                        {text('conditions', 'Conditions (optional)', { max: 500 })}
                        {text('consequences', 'Consequences of paying late (optional)', { max: 500 })}
                        {text('source', 'Where you know this from (optional)', { max: 200 })}
                      </>
                    )}
                  </>
                )}
              </form.Subscribe>
            </fieldset>
          </fieldset>
        </div>

        {p.mode === 'edit' && p.occurrenceNote && held && (
          <form.Subscribe selector={(s) => s.values}>
            {(v) => {
              const note = p.occurrenceNote!(v, held)
              const warning = p.consequenceWarning?.(v, held) ?? null
              return (
                <div ref={showEffect} className={cn(card, 'scroll-mt-4')}>
                  <fieldset className="min-w-0 space-y-3" disabled={ro}>
                    <legend className={legend}>What this change does to the due dates</legend>
                    {preview.asked ? (
                      <PreviewList
                        commitment={held}
                        preview={preview}
                        picked={going}
                        repriced={newAmount ? repriced : undefined}
                        onReprice={(id, on) => setChoices((was) => new Map(was).set(id, on))}
                        ticked={picked.size > 0}
                        disabled={submitting}
                        onReload={p.onReload}
                        onPick={(id, on) =>
                          setPicked((was) => {
                            const next = new Set(was)
                            if (on) next.add(id)
                            else next.delete(id)
                            return next
                          })
                        }
                      />
                    ) : null}
                    {preview.asked ? (
                      <details className="text-small text-muted-foreground">
                        <summary className="min-h-11 cursor-pointer py-3 font-medium lg:min-h-0 lg:py-1">The rules behind it</summary>
                        <p data-testid="occurrence-note" className="pt-1">{note}</p>
                      </details>
                    ) : (
                      <p className="text-small text-muted-foreground" data-testid="occurrence-note">
                        {note}
                      </p>
                    )}
                    {warning && (
                      <div className="space-y-2 rounded-xl border border-status-error bg-status-error-bg p-3 text-small" data-testid="removal-warning">
                        <p className="font-medium text-status-error">{warning}</p>
                        <label className="flex items-start gap-2">
                          <input
                            type="checkbox"
                            className="mt-1 size-4"
                            checked={confirmedFor === warning}
                            aria-invalid={confirmMissing && confirmedFor !== warning ? true : undefined}
                            onChange={(e) => {
                              setConfirmedFor(e.target.checked ? warning : undefined)
                              setConfirmMissing(false)
                            }}
                          />
                          <span>I understand that these occurrences will be removed.</span>
                        </label>
                        {confirmMissing && confirmedFor !== warning && <p className="font-medium text-status-error">Confirm this before saving.</p>}
                      </div>
                    )}
                    {text('effectiveFrom', 'Apply changed terms from (optional)', {
                      hint: 'YYYY-MM-DD. Empty means today in the reporting time zone: changed amounts or schedule then reach only occurrences from today on (a new start or end date still removes unpaid ones outside it, overdue included). An earlier date also rewrites earlier unpaid occurrences. Paid ones keep their amount unless you tick them above.',
                      placeholder: 'YYYY-MM-DD',
                    })}
                  </fieldset>
                </div>
              )
            }}
          </form.Subscribe>
        )}
      </form>

      <aside aria-labelledby={formId + '-preview'} className={cn('min-w-0 lg:sticky lg:top-4 lg:col-start-2 lg:row-start-1', p.before ? 'lg:row-span-3' : 'lg:row-span-2')}>
        {p.aside}
        <div className={cn(card, 'space-y-3')}>
          <h2 id={formId + '-preview'} className="text-heading font-semibold">
            Preview
          </h2>
          <form.Subscribe selector={(s) => scheduleSentence(s.values)}>
            {(sentence) => (
              <p className={cn('text-small', !sentence && 'text-muted-foreground')} data-testid="schedule-preview">
                {sentence ? keepDatesWhole(sentence) : 'The schedule appears here once it can be read: a day of the month, and how often it repeats.'}
              </p>
            )}
          </form.Subscribe>
          {preview.asked ? (
            <div data-testid="preview-counts" className="space-y-1 rounded-xl bg-muted p-3 text-small" aria-busy={preview.old || undefined}>
              <p className="font-semibold">Due dates</p>
              {preview.answer ? (
                <ul className={cn('text-muted-foreground', preview.old && 'opacity-60')}>
                  {previewCounts(preview.answer, going, repriced).map((t) => (
                    <li key={t}>{t}</li>
                  ))}
                </ul>
              ) : (
                <p className="text-muted-foreground">{preview.error ? 'Not known: see “What this change does”.' : 'Working it out…'}</p>
              )}
              <button type="button" className="min-h-11 rounded-sm font-medium text-link underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring lg:min-h-0" onClick={() => showEffect.current?.scrollIntoView?.({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })}>
                See each date
              </button>
            </div>
          ) : (
            <p className="text-label text-muted-foreground">The server makes the due dates from this schedule when you save. They appear on the monthly view, where payments are recorded.</p>
          )}
          {heldBack && (
            <div ref={notYetView} role="alert" data-testid="save-held" className="space-y-2 rounded-xl border border-status-overdue bg-status-overdue-bg p-3 text-small">
              <p className="font-medium">{HELD[heldBack]}</p>
              {heldBack === 'ticks' && (
                <Button type="button" size="sm" variant="outline" className="bg-surface" onClick={preview.retry}>
                  Try again
                </Button>
              )}
            </div>
          )}
          {!ro && (
            <form.Subscribe selector={(s) => s.isSubmitting}>
              {(saving) => (
                <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
                  <Button type="submit" form={formId} disabled={saving}>
                    {checking ? 'Checking the due dates…' : saving ? 'Saving…' : p.mode === 'create' ? 'Create commitment' : 'Save changes'}
                  </Button>
                  <Button type="button" variant="outline" disabled={saving} onClick={() => p.onCancel(sentFrom(formEl.current) !== 'sent')}>
                    Cancel
                  </Button>
                  {saving && !checking && <StatusBadge status="pending" />}
                </div>
              )}
            </form.Subscribe>
          )}
        </div>
      </aside>
      {p.after && <div className="min-w-0 space-y-4 lg:col-start-1">{p.after}</div>}
      {leaveDialog}
    </div>
  )
}

/** The sentence with each YYYY-MM-DD date kept on one line (a narrow Preview would otherwise break it at a hyphen). */
function keepDatesWhole(sentence: string): ReactNode[] {
  return sentence.split(/(\d{4}-\d{2}-\d{2})/).map((part, i) =>
    i % 2 === 1 ? (
      <span key={i} className="whitespace-nowrap">
        {part}
      </span>
    ) : (
      part
    ),
  )
}
