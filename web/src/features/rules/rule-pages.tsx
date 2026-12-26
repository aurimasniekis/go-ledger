import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Link, useNavigate, useParams, useSearch } from '@tanstack/react-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useLeaveGuard } from '@/components/leave-guard'
import { useOnPage } from '@/lib/on-page'
import { apiFetch, ApiError, splitErrors } from '@/lib/api'
import { holds, useMe } from '@/lib/auth'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { Field } from '@/components/field'
import { FormError } from '@/components/form-error'
import { Notice } from '@/components/notice'
import { Mono } from '@/components/mono'
import { InstantText } from '@/components/formatted'
import { QueryState, UpdatedStamp, Unread } from '@/components/query-state'
import { Switch } from '@/components/switch'
import { useAnnounce } from '@/components/announcer'
import { Badge } from '@/features/merchants/merchants-page'
import { archiveRule, createRule, deleteRule, patchRule, ruleKey, rulePath, rulesKey, useRule, evaluateRule } from './api'
import { DryRun } from './dry-run'
import { compilePosition, isConflict, isSensitive, offsetOf, ruleProblem, checkProblem } from './problems'
import { NoRulesAccess, RULES_DESCRIPTION } from './rules-page'
import { MAX_EXPRESSION, MAX_NAME, MAX_PRIORITY, type MatchingRule } from './types'
import { changedSince, goneToast, isGone, maybeOwnText, storedText, Unanswered, useSave, lostAnswer, mayBeSaved, type Standing } from '@/lib/saves'
import { useToast } from '@/components/toast'
import { holdsSent } from '@/lib/same-value'
import { RuleLastRun } from './last-run'
import { Archive, Braces, ListFilter } from 'lucide-react'
import { Breadcrumb } from '@/components/breadcrumb'
import { StoredNote } from '@/components/stored-note'
import { Section } from '@/components/card'
import { PageHeader } from '@/components/page-header'
import { PageState } from '@/components/page-state'

const SENSITIVE =
  'This change is sensitive. A rule that confirms can pay an occurrence without you (still only through every safeguard), so making a rule confirming, changing a confirming rule\'s expression or priority, enabling it and unarchiving it need a recent sign-in: you will be asked for your password if you have not signed in lately. An API token needs the root token instead.'

interface Draft {
  name: string
  expression: string
  priority: string
  enabled: boolean
  confirming: boolean
}
const toDraft = (r: MatchingRule | null): Draft => ({
  name: r?.name ?? '',
  expression: r?.expression ?? '',
  priority: String(r?.priority ?? 100),
  enabled: r?.enabled ?? true,
  confirming: r?.confirming ?? false,
})
/**
 * What one press of Save sends, all read at the press: a save that waits for the network must not take what is changed
 * while it waits, which nobody has checked or confirmed.
 */
interface Press {
  draft: Draft
  body: Pick<MatchingRule, 'name' | 'expression' | 'confirming' | 'enabled' | 'priority'>
  base: MatchingRule | null
  /** The rule as each save without an answer would have left it. */
  sentAs: Partial<MatchingRule>[]
}
const byteLength = (s: string) => new TextEncoder().encode(s).length

const BACK = { to: '/admin/rules', label: 'Matching rules' }

function Back() {
  return (
    <Breadcrumb>
      <Link to={BACK.to}>{BACK.label}</Link>
    </Breadcrumb>
  )
}

/** While the permissions are read, before anything of the page is known. */
function Checking({ title, me }: { title: string; me: ReturnType<typeof useMe> }) {
  return (
    <PageState back={BACK} titleId="rule-title" title={title} loading={me.isPending}>
      <Unread query={me} label="your permissions" />
    </PageState>
  )
}

export function NewRulePage() {
  const me = useMe()
  if (!me.data) return <Checking title="New matching rule" me={me} />
  if (!holds(me.data?.grants, 'rules:read')) return <NoRulesAccess title="New matching rule" back={BACK} />
  return (
    <section aria-labelledby="rule-title">
      <Back />
      <PageHeader titleId="rule-title" title="New matching rule" description={RULES_DESCRIPTION} />
      {holds(me.data?.grants, 'rules:write') ? <RuleForm rule={null} /> : <p role="status" className="text-small">Your token or role can read rules but not create them: it lacks rules:write.</p>}
    </section>
  )
}

/** The route's component: the rule and whether it was just created come from the address. */
export function EditRuleRoutePage() {
  const { id = '' } = useParams({ strict: false }) as { id?: string }
  const { created } = useSearch({ strict: false }) as { created?: boolean }
  return <EditRulePage id={id} created={created} />
}

export function EditRulePage({ id, created }: { id: string; created?: boolean }) {
  const me = useMe()
  const q = useRule(id)
  if (!me.data) return <Checking title="Matching rule" me={me} />
  if (!holds(me.data?.grants, 'rules:read')) return <NoRulesAccess title="Matching rule" back={BACK} />
  if (q.isError && isGone(q.error)) {
    return (
      <section aria-labelledby="rule-title">
        <Back />
        <PageHeader titleId="rule-title" title="Rule not found" description="No rule has this identifier. It may have been deleted." />
      </section>
    )
  }
  return (
    <section aria-labelledby="rule-title">
      <Back />
      <QueryState query={q} label="the rule" stamp="none" head={<PageHeader titleId="rule-title" title="Matching rule" pending={q.isPending} />}>
        {(r) => <RuleForm key={r.id} rule={r} created={created} canWrite={holds(me.data?.grants, 'rules:write')} stamp={<UpdatedStamp query={q} label="the rule" inline />} />}
      </QueryState>
    </section>
  )
}

/** Create (rule null) or edit. The draft is the person's; the server's answer replaces the base only when it accepts a save or the person loads the current version. */
function RuleForm({ rule, created, canWrite = true, stamp }: { rule: MatchingRule | null; created?: boolean; canWrite?: boolean; stamp?: ReactNode }) {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const announce = useAnnounce()
  const toast = useToast()
  const latest = rule
  // The version the draft is based on. A change made elsewhere is not adopted silently: see the conflict notice.
  const [base, setBase] = useState<MatchingRule | null>(rule)
  const [draft, setDraft] = useState<Draft>(() => toDraft(rule))
  /** This form's saves that got no answer, and whether one of them turned out to be stored (ADR-0116, point 8). */
  const [unanswered] = useState(() => new Unanswered())
  const [stored, setStored] = useState(false)
  /** Whether the last save or unarchive was refused: only then is it known that nothing was saved. */
  const [refused, setRefused] = useState(false)
  const [notice, setNotice] = useState<string | undefined>(created ? 'The rule was created.' : undefined)
  const [local, setLocal] = useState<Record<string, string>>({})
  const [exprProblem, setExprProblem] = useState<string>()
  const [exprOk, setExprOk] = useState(false)
  /** The question as it was opened: the page may take the save over while it is open. */
  const [asking, setAsking] = useState<'make' | 'change'>()
  const [confirmingOn, setConfirmingOn] = useState(false)
  const [unarchiving, setUnarchiving] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [rowError, setRowError] = useState<string>()
  const area = useRef<HTMLTextAreaElement>(null)
  const formId = useId()
  const switchIds = useId()
  const deleted = useRef(false)
  const onPage = useOnPage()
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => {
    setDraft((d) => ({ ...d, [k]: v }))
    if (k === 'expression') {
      setExprProblem(undefined)
      setExprOk(false)
    }
    setNotice(undefined)
  }

  const priorityNum = /^\d+$/.test(draft.priority.trim()) ? Number(draft.priority.trim()) : NaN
  const next = { confirming: draft.confirming, expression: draft.expression, priority: priorityNum, enabled: draft.enabled }
  const sensitive = canWrite && isSensitive(base, next)
  const becomingConfirming = draft.confirming && !base?.confirming
  const conflicted = !!base && !!latest && latest.version > base.version
  const own = conflicted ? unanswered.stored(base.version, (v) => holdsSent(v, latest)) : undefined
  // Nothing but this form's own save: the draft is now made on it, and keeps what was typed since.
  if (own && holdsSent({ name: base!.name, expression: base!.expression, confirming: base!.confirming, enabled: base!.enabled, priority: base!.priority, archived: base!.archived, ...own }, latest!)) {
    const now = toDraft(latest)
    const kept = (Object.keys(own) as (keyof Draft)[]).filter((k) => k in now && String(draft[k]).trim() === String(now[k]).trim())
    setBase(latest)
    setDraft((d) => ({ ...d, ...Object.fromEntries(kept.map((k) => [k, now[k]])) }))
    setStored(true)
    // The line about the try with no answer is answered too.
    setRowError(undefined)
  }

  /** The rule as each of this form's saves without an answer would have left it. */
  const sentAs = base ? unanswered.lefts(base.version, base as MatchingRule & Record<string, unknown>) : []

  const validate = () => {
    const e: Record<string, string> = {}
    if (!draft.name.trim()) e.name = 'Enter a name for the rule.'
    else if ([...draft.name.trim()].length > MAX_NAME) e.name = `The name is at most ${MAX_NAME} characters.`
    if (!draft.expression.trim()) e.expression = 'Enter the expression.'
    if (!Number.isInteger(priorityNum) || priorityNum > MAX_PRIORITY) e.priority = `The priority is a whole number from 0 to ${MAX_PRIORITY}.`
    setLocal(e)
    return Object.keys(e).length === 0
  }

  const press = (): Press => ({ draft, base, sentAs, body: { name: draft.name.trim(), expression: draft.expression, confirming: draft.confirming, enabled: draft.enabled, priority: priorityNum } })

  /** The form moves on to the answer of its own save. `was`: the draft at its press; what was typed since stays. */
  const answered = (r: MatchingRule, was: Draft, said: string) => {
    qc.setQueryData(ruleKey(r.id), r)
    // Not waited for: the question over the page closes on the answer (ADR-0116, point 9).
    void qc.invalidateQueries({ queryKey: rulesKey })
    setBase(r)
    const now = toDraft(r)
    setDraft((d) => ({ ...now, ...Object.fromEntries((Object.keys(d) as (keyof Draft)[]).filter((k) => d[k] !== was[k]).map((k) => [k, d[k]])) }))
    setRefused(false)
    setNotice(said)
  }
  const saved = (r: MatchingRule, was: Draft) => answered(r, was, `Saved. The rule is at version ${r.version}.`)
  const archivedOrNot = (r: MatchingRule, was: Draft, to: boolean) =>
    answered(r, was, to ? 'The rule is archived: it is kept and no longer evaluated. Suggestions it made are dropped at the next matching run.' : 'The rule is active again.')

  const save = useSave<MatchingRule, Press>({
    what: 'The rule',
    // Left with the request out but still on the form (another entry of the same rule): it takes the answer all the same.
    unheard: (r, { base, draft }) => {
      if (base && onPage.current) saved(r, draft)
    },
    mutationFn: async ({ body, base, sentAs }) => {
      if (!base) return createRule(body)
      const patch: Partial<typeof body> = {}
      // Also what differs from what a save without an answer would have left: a value put back is sent.
      const differs = <K extends keyof typeof body>(k: K) => body[k] !== base[k] || sentAs.some((s) => body[k] !== s[k])
      if (differs('name')) patch.name = body.name
      if (differs('expression')) patch.expression = body.expression
      if (differs('confirming')) patch.confirming = body.confirming
      if (differs('enabled')) patch.enabled = body.enabled
      if (differs('priority')) patch.priority = body.priority
      if (Object.keys(patch).length === 0) return base
      return unanswered.send({ version: base.version, values: patch }, () => patchRule(base, patch))
    },
    onMutate: () => {
      setRowError(undefined)
      setExprProblem(undefined)
      setStored(false)
      setRefused(false)
    },
    onSuccess: async (r, { base, draft }) => {
      if (!base) {
        qc.setQueryData(ruleKey(r.id), r)
        void qc.invalidateQueries({ queryKey: rulesKey })
        announce(`Rule ${r.name} created.`)
        // Created after the person left: they are not taken back.
        if (onPage.current) await navigate({ to: '/admin/rules/$id', params: { id: r.id }, search: { created: true }, ignoreBlocker: true })
        return
      }
      saved(r, draft)
      announce(`Rule ${r.name} saved.`)
    },
    onError: (e) => {
      setRefused(!mayBeSaved(e))
      if (isConflict(e)) void qc.invalidateQueries({ queryKey: ruleKey(base?.id ?? '') })
    },
  })
  const fe = splitErrors(save.error, ['name', 'expression', 'priority', 'purpose'])
  const expressionError = exprProblem ?? local.expression ?? fe.fields.expression
  const pos = expressionError ? compilePosition(expressionError) : null
  const formError = save.isError && !(isConflict(save.error) && conflicted) && fe.form ? (isConflict(save.error) && unanswered.on(base?.version) ? maybeOwnText('this rule') : ruleProblem(save.error)) : undefined
  const { reset: forgetSave } = save
  useLayoutEffect(() => {
    if (!stored) return
    forgetSave()
    void qc.invalidateQueries({ queryKey: rulesKey })
  }, [stored, forgetSave, qc])

  const submit = () => {
    setNotice(undefined)
    if (!validate()) return
    // Every sensitive edit asks first, not only making a rule confirming.
    if (!sensitive) return save.mutate(press())
    setAsking(becomingConfirming ? 'make' : 'change')
    setConfirmingOn(true)
  }

  const check = useMutation({
    meta: { readOnly: true },
    mutationFn: () => evaluateRule({ expression: draft.expression, transaction: { amount: '', currency: '', date: '', status: 'booked', description: '', counterparty: '' }, occurrence: { commitment: '', amount: '', currency: '', due_date: '', planned_date: '' } }),
    onMutate: () => {
      setExprProblem(undefined)
      setExprOk(false)
    },
    onSuccess: () => setExprOk(true),
    onError: (e) => {
      if (e instanceof ApiError && e.status === 400) setExprProblem(e.errors.find((x) => x.field === 'expression')?.message ?? e.message)
      else setRowError(checkProblem(e))
    },
  })

  const archive = useSave<MatchingRule, { to: boolean; draft: Draft; base: MatchingRule }>({
    what: 'The rule',
    mutationFn: ({ to, base }) => unanswered.send({ version: base.version, values: { archived: to } }, () => archiveRule(base, to)),
    onMutate: () => {
      setRowError(undefined)
      setRefused(false)
    },
    // Left with the request out but still on the form (another entry of the same rule): it takes the answer all the same.
    unheard: (r, { to, draft }) => {
      if (onPage.current) archivedOrNot(r, draft, to)
    },
    onSuccess: async (r, { to, draft }) => {
      archivedOrNot(r, draft, to)
      announce(to ? 'Rule archived.' : 'Rule unarchived.')
    },
    onError: (e) => {
      setRefused(!mayBeSaved(e))
      setRowError(ruleProblem(e))
      if (isConflict(e) || lostAnswer(e)) void qc.invalidateQueries({ queryKey: ruleKey(base!.id) })
    },
  })

  // A newer version read while a save of this form is out may be that save: nothing is said until its answer is here.
  // One that got no answer may be in it too, so then nothing says that nothing was saved (ADR-0116, point 8).
  const out = [save, archive].some((s) => s.tracked.now() === 'sent')
  const perhapsSaved = !!base && unanswered.on(base.version)

  const rereadRule = () => qc.invalidateQueries({ queryKey: ruleKey(base!.id) })
  /** The page takes the rule over, as after a save of its own. */
  const takeOn = (r: MatchingRule) => {
    qc.setQueryData(ruleKey(r.id), r)
    void qc.invalidateQueries({ queryKey: rulesKey })
    setBase(r)
    setDraft(toDraft(r))
    setStored(false)
    setRefused(false)
    save.reset()
    setRowError(undefined)
  }
  /** What stands after a change to this rule was refused for a newer version. `sent`: what the action would have written. */
  const standing = async (not: string, sent: Partial<MatchingRule>, done: string): Promise<Standing> => {
    const now = await apiFetch<MatchingRule>(rulePath(base!.id))
    if (holdsSent(sent, now)) {
      takeOn(now)
      return { done }
    }
    qc.setQueryData(ruleKey(now.id), now)
    return { version: now.version, changed: changedSince(not, 'this rule', `It is ${now.archived ? 'archived' : now.confirming ? 'confirming' : 'not confirming'} now. Close this and load the current version before you try again.`) }
  }

  const goTo = () => {
    const ta = area.current
    if (!ta || !pos) return
    const at = offsetOf(draft.expression, pos.line, pos.column)
    ta.focus()
    ta.setSelectionRange(at, Math.min(at + 1, draft.expression.length))
  }
  const readOnly = !canWrite
  const archived = base?.archived ?? false
  const dirty = [base, ...sentAs].some((b) => JSON.stringify(draft) !== JSON.stringify(toDraft(b)))
  const busy = save.isPending || archive.isPending
  // Whether a save of this draft was sent and has no answer.
  const sent = () => {
    const now = save.tracked.now()
    return now === 'sent' || now === 'retrying' || (base ? unanswered.on(base.version) : now === 'unanswered')
  }
  // For leaving the page, and for a session that ends under it (lib/session-end): kept while the draft differs from what was saved.
  const leaveDialog = useLeaveGuard(!readOnly && dirty, () => (sent() ? 'sent' : 'typed'), save.tracked.drop)

  return (
    <div>
      {base && (
        <PageHeader
          titleId="rule-title"
          title={
            <span className="[overflow-wrap:anywhere]">
              {base.name}
              {archived ? <Badge>Archived</Badge> : !base.enabled ? <Badge>Disabled</Badge> : null}
              {base.confirming && <Badge>Confirming</Badge>}
            </span>
          }
          description={
            <span className="text-xs">
              Identifier <Mono className="break-all">{base.id}</Mono> · created <InstantText value={base.created_at} wrap /> · changed <InstantText value={base.updated_at} wrap /> · version {base.version}
              {stamp}
            </span>
          }
        />
      )}
      <div className="space-y-3">
        {base && (
          <p className="text-small" data-testid="rule-page-last-run">
            <RuleLastRun r={base} labelled />
          </p>
        )}
        {archived && <p role="status" className="text-small">This rule is archived: it is kept but never evaluated. Unarchive it to use it again.</p>}
        {readOnly && <p role="status" className="text-small text-muted-foreground">You can read this rule but not change it: your token or role does not hold rules:write.</p>}
        {notice && (
          <p role="status" data-testid="rule-notice" className="rounded-xl border border-border bg-surface p-3 text-sm shadow-card">
            {notice}
          </p>
        )}
        <FormError message={rowError} behind={unarchiving} />
        {stored && <StoredNote>{storedText(dirty)}</StoredNote>}
        {conflicted && !out && (
          <div role="alert" data-testid="conflict" className="space-y-2 rounded-xl border border-status-error bg-status-error-bg p-3 text-sm text-status-error">
            <p>
              {own ? 'Your earlier save was stored, and this rule has changed since too' : 'This rule has changed since you opened it'}: it is now at version {latest!.version}, and your edits were made on version {base!.version}. {!own && (perhapsSaved ? 'Your earlier save got no answer, so it may have been stored. ' : refused ? 'Nothing was saved. ' : '')}Your edits are kept below; load the current version to see what changed and
              decide again.
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setBase(latest)
                setDraft(toDraft(latest))
                setLocal({})
                setExprProblem(undefined)
                setRefused(false)
                save.reset()
              }}
            >
              Load the current version (discards my edits)
            </Button>
          </div>
        )}


        <form
          id={formId}
          data-own-unsaved
          className="grid items-start gap-4 lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)] xl:grid-cols-[minmax(0,24rem)_minmax(0,1fr)]"
          noValidate
          onSubmit={(e) => {
            e.preventDefault()
            if (!readOnly) submit()
          }}
        >
          {formError && (
            <div className="lg:col-span-2">
              <FormError message={formError} behind={confirmingOn} />
            </div>
          )}
          <Section title="Rule" icon={ListFilter}>
            <div className="space-y-4">
              <Field label="Name" name="name" hint={`At most ${MAX_NAME} characters. Names are unique; the audit log records the name, never the expression.`} error={local.name ?? fe.fields.name}>
                {(p) => <Input {...p} readOnly={readOnly} value={draft.name} onChange={(e) => set('name', e.target.value)} />}
              </Field>
              <Field label="Priority" name="priority" hint={`0 to ${MAX_PRIORITY}; rules run in ascending order, then by identifier. Default 100.`} error={local.priority ?? fe.fields.priority}>
                {(p) => <Input {...p} inputMode="numeric" readOnly={readOnly} value={draft.priority} onChange={(e) => set('priority', e.target.value)} />}
              </Field>
              <p className="text-small">
                Purpose: <strong>matching</strong> (the only purpose; categorisation rules are not supported yet).
              </p>
              <fieldset className="space-y-3" disabled={readOnly}>
                <legend className="mb-2 text-sm font-medium">Behaviour</legend>
                {/* On/off settings as switches (spec v1 4.14), the same control as Settings › Purposes. The words move under the
                    switch when they would have less than 10rem (a phone at 200 % text). */}
                <div className="flex flex-wrap items-start gap-2 text-sm">
                  <Switch checked={draft.enabled} disabled={readOnly} onChange={(v) => set('enabled', v)} labelledBy={`${switchIds}-enabled`} describedBy={`${switchIds}-enabled-hint`} />
                  <span className="min-w-[min(10rem,100%)] flex-1 pt-1 max-lg:pt-2.5">
                    <span id={`${switchIds}-enabled`}>Enabled</span>
                    <span id={`${switchIds}-enabled-hint`} className="block text-xs text-muted-foreground">
                      A disabled rule is kept but not evaluated; the suggestions it made are dropped at the next matching run.
                    </span>
                  </span>
                </div>
                <div className="flex flex-wrap items-start gap-2 text-sm">
                  <Switch checked={draft.confirming} disabled={readOnly} onChange={(v) => set('confirming', v)} labelledBy={`${switchIds}-confirming`} describedBy={`${switchIds}-confirming-hint`} />
                  <span className="min-w-[min(10rem,100%)] flex-1 pt-1 max-lg:pt-2.5">
                    <span id={`${switchIds}-confirming`}>Confirming</span>
                    <span id={`${switchIds}-confirming-hint`} className="block text-xs text-muted-foreground">
                      Lets Ledger confirm the matches this rule made, but only through the same checks as any automatic confirmation: same currency, exact amount, booked, within 3 days, one candidate on each side, nothing already assigned.
                      Without it the rule only suggests.
                    </span>
                  </span>
                </div>
              </fieldset>
              {sensitive && <Notice id="sensitive-note">{SENSITIVE}</Notice>}
            </div>
          </Section>
          <Section title="What it matches" icon={Braces}>
            <div className="space-y-3">
              <p className="text-small text-muted-foreground">
                The expression is true or false for one pair: a transaction <Mono>tx</Mono> and an open occurrence <Mono>occ</Mono>. Amounts are strings: compare them with <Mono>decimal_cmp(a, b)</Mono>. A rule only suggests; it
                never relaxes a safeguard. It is checked when you save it, and an error names the line and column. "Check that it compiles" only checks that the expression compiles; it does not run it on any pair (use the sample
                below for that).
              </p>
            <Field
              label="Expression"
              name="expression"
              hint={`${byteLength(draft.expression)} of ${MAX_EXPRESSION} bytes. Example: lowercase(tx.description) contains 'netflix' and occ.commitment == 'Streaming'`}
              error={expressionError}
            >
              {(p) => (
                <textarea
                  {...p}
                  ref={area}
                  rows={12}
                  spellCheck={false}
                  autoCapitalize="off"
                  autoCorrect="off"
                  readOnly={readOnly}
                  value={draft.expression}
                  onChange={(e) => set('expression', e.target.value)}
                  className="w-full rounded-md border border-border-control bg-surface px-3 py-2 font-mono text-sm text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring aria-[invalid=true]:border-status-error"
                />
              )}
            </Field>
              <div className="flex flex-wrap items-center gap-2">
                {!readOnly && (
                  <Button type="button" variant="outline" disabled={check.isPending || draft.expression.trim() === ''} onClick={() => check.mutate()}>
                    {check.isPending ? 'Checking…' : 'Check that it compiles'}
                  </Button>
                )}
                {pos && (
                  <Button type="button" variant="outline" onClick={goTo}>
                    Go to line {pos.line}, column {pos.column}
                  </Button>
                )}
              </div>
              {exprOk && (
                <p role="status" data-testid="expression-ok" className="text-small">
                  The expression compiles. That says nothing about which pairs it matches: try it on a sample pair below.
                </p>
              )}
            </div>
          </Section>
          {!readOnly && (
            <div className="flex flex-wrap items-center gap-2 lg:col-span-2">
              <Button type="submit" disabled={busy || (!!base && !dirty)}>
                {save.isPending ? 'Saving…' : base ? 'Save changes' : 'Create rule'}
              </Button>
              {!base && (
                <Button asChild variant="outline">
                  <Link to="/admin/rules" ignoreBlocker={!sent()}>Cancel</Link>
                </Button>
              )}
              {busy && (
                <p role="status" className="text-xs text-muted-foreground">
                  Saving… this change is not confirmed until the server answers.
                </p>
              )}
            </div>
          )}
        </form>

        <DryRun expression={draft.expression} canRun={canWrite} onCompile={setExprProblem} />

        {base && !readOnly && (
          <Section title="Archive or delete" icon={Archive}>
            <p className="text-small text-muted-foreground">
              Archiving keeps the rule and stops evaluating it. Deleting removes it: the suggestions it made stay, unattributed, and the built-in checks then decide about them.
              {base.confirming && archived ? ' Unarchiving a confirming rule is a sensitive change and asks for a recent sign-in.' : ''}
            </p>
            {dirty && <p className="mt-2 text-xs text-muted-foreground">You have unsaved changes above: save them first, so they are not lost.</p>}
            <div className="mt-3 flex flex-wrap gap-2">
              <Button type="button" variant="outline" disabled={busy || dirty} onClick={() => (archived && base.confirming ? setUnarchiving(true) : archive.mutate({ to: !archived, draft, base }))}>
                {archive.isPending ? 'Saving…' : archived ? 'Unarchive' : 'Archive'}
              </Button>
              <Button type="button" variant="destructive" disabled={busy || dirty} onClick={() => setDeleting(true)}>
                Delete
              </Button>
            </div>
          </Section>
        )}
      </div>

      <ConfirmDialog
        open={confirmingOn}
        onOpenChange={setConfirmingOn}
        title={asking === 'make' ? 'Make this rule confirming?' : 'Change this confirming rule?'}
        description={
          asking === 'make'
            ? 'A confirming rule lets Ledger confirm the payment matches that this rule made, without you, whenever every safeguard passes: same currency, exact amount, a booked transaction, a date within 3 days, one candidate on each side and nothing already assigned. A description is never proof of a payment. This is a sensitive change and may ask for your password.'
            : 'This rule confirms the payment matches it made without you, whenever every safeguard passes. Changing its expression or priority, or enabling it, changes which payments it can confirm that way. A description is never proof of a payment. This is a sensitive change and may ask for your password.'
        }
        confirmLabel={asking === 'make' ? 'Make it confirming' : 'Save the change'}
        check="It is not known whether the change was saved: check the rule before you try again."
        reread={rereadRule}
        standing={() =>
          standing(
            'Not saved',
            { name: draft.name.trim(), expression: draft.expression, confirming: draft.confirming, enabled: draft.enabled, priority: priorityNum },
            asking === 'make' ? 'This rule is already confirming.' : 'These changes are already saved.',
          )
        }
        version={base?.version}
        save={save}
        onConfirm={() => save.mutateAsync(press())}
      />
      <ConfirmDialog
        open={unarchiving}
        onOpenChange={setUnarchiving}
        title="Unarchive this confirming rule?"
        description="This rule confirms the payment matches it made without you, whenever every safeguard passes. Unarchiving it makes it evaluate again, so it can confirm payments that way. A description is never proof of a payment. This is a sensitive change and may ask for your password."
        confirmLabel="Unarchive the rule"
        check="It is not known whether the rule was unarchived: check it before you try again."
        reread={rereadRule}
        standing={() => standing('Not unarchived', { archived: false }, 'This rule is already unarchived.')}
        version={base?.version}
        save={archive}
        onConfirm={() => archive.mutateAsync({ to: false, draft, base: base! })}
      />
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title={`Delete ${base?.name ?? 'this rule'}?`}
        description="The rule is removed for good. Suggestions it made stay, unattributed: the built-in checks then decide whether each is kept. Archive it instead to keep it."
        confirmLabel="Delete rule"
        check="It is not known whether the rule was deleted: check the list of rules before you try again."
        reread={() => qc.invalidateQueries({ queryKey: rulesKey, refetchType: 'none' })}
        destructive
        // Once deleted, the list heading takes focus when it mounts: the closing dialog must not pull it back to the main region.
        onCloseAutoFocus={(e) => {
          if (deleted.current) e.preventDefault()
        }}
        onConfirm={async () => {
          let gone = false
          try {
            await deleteRule(base!)
          } catch (e) {
            if (!isGone(e)) {
              if (isConflict(e)) {
                void rereadRule()
                throw new Error(changedSince('Not deleted', 'this rule', 'It is still there. Close this and load the current version before you try again.'), { cause: e })
              }
              throw lostAnswer(e) ? e : new Error(ruleProblem(e), { cause: e })
            }
            gone = true
          }
          qc.removeQueries({ queryKey: ruleKey(base!.id) })
          await qc.invalidateQueries({ queryKey: rulesKey })
          deleted.current = true
          if (gone) toast(goneToast(base!.name))
          else announce('Rule deleted.')
          await navigate({ to: '/admin/rules', state: { focusTitle: true } as never, ignoreBlocker: true })
        }}
      />
      {leaveDialog}
    </div>
  )
}
