import { useRef, useState } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ApiError, splitErrors } from '@/lib/api'
import { holds, useMe } from '@/lib/auth'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { Field } from '@/components/field'
import { FormError } from '@/components/form-error'
import { Notice } from '@/components/notice'
import { Mono } from '@/components/mono'
import { InstantText } from '@/components/formatted'
import { LoadingState } from '@/components/state-panels'
import { QueryState } from '@/components/query-state'
import { useAnnounce } from '@/components/announcer'
import { Badge } from '@/features/merchants/merchants-page'
import { archiveRule, createRule, deleteRule, patchRule, ruleKey, rulesKey, useRule, evaluateRule } from './api'
import { DryRun } from './dry-run'
import { compilePosition, isConflict, isSensitive, offsetOf, ruleProblem } from './problems'
import { NoRulesAccess } from './rules-page'
import { MAX_EXPRESSION, MAX_NAME, MAX_PRIORITY, type MatchingRule } from './types'
import { AfterTitle } from '@/components/shell/header-slots'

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
const byteLength = (s: string) => new TextEncoder().encode(s).length

function Back() {
  return (
    <p className="text-sm">
      <Link to="/admin/rules" className="underline underline-offset-4">All matching rules</Link>
    </p>
  )
}

export function NewRulePage() {
  const me = useMe()
  if (me.isPending) return <LoadingState label="your permissions" />
  if (!holds(me.data?.grants, 'rules:read')) return <NoRulesAccess />
  return (
    <section className="space-y-4" aria-labelledby="rule-title">
      <Back />
      <h1 id="rule-title" className="text-2xl font-semibold">New matching rule</h1>
      <AfterTitle />
      {holds(me.data?.grants, 'rules:write') ? <RuleForm rule={null} /> : <p role="status" className="text-sm">Your token or role can read rules but not create them: it lacks rules:write.</p>}
    </section>
  )
}

export function EditRulePage({ id, created }: { id: string; created?: boolean }) {
  const me = useMe()
  const q = useRule(id)
  if (me.isPending) return <LoadingState label="your permissions" />
  if (!holds(me.data?.grants, 'rules:read')) return <NoRulesAccess />
  if (q.isError && q.error instanceof ApiError && q.error.status === 404) {
    return (
      <section className="space-y-3" aria-labelledby="rule-title">
        <Back />
        <h1 id="rule-title" className="text-2xl font-semibold">Rule not found</h1>
        <p className="text-sm text-muted-foreground">No rule has this identifier. It may have been deleted.</p>
        <AfterTitle />
      </section>
    )
  }
  return (
    <section className="space-y-4" aria-labelledby="rule-title">
      <Back />
      <QueryState query={q} label="the rule">
        {(r) => <RuleForm rule={r} created={created} canWrite={holds(me.data?.grants, 'rules:write')} />}
      </QueryState>
    </section>
  )
}

/** Create (rule null) or edit. The draft is the person's; the server's answer replaces the base only when it accepts a save or the person loads the current version. */
function RuleForm({ rule, created, canWrite = true }: { rule: MatchingRule | null; created?: boolean; canWrite?: boolean }) {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const announce = useAnnounce()
  const latest = rule
  // The version the draft is based on. A change made elsewhere is not adopted silently: see the conflict notice.
  const [base, setBase] = useState<MatchingRule | null>(rule)
  const [draft, setDraft] = useState<Draft>(() => toDraft(rule))
  const [notice, setNotice] = useState<string | undefined>(created ? 'The rule was created.' : undefined)
  const [local, setLocal] = useState<Record<string, string>>({})
  const [exprProblem, setExprProblem] = useState<string>()
  const [exprOk, setExprOk] = useState(false)
  const [confirmingOn, setConfirmingOn] = useState(false)
  const [unarchiving, setUnarchiving] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [rowError, setRowError] = useState<string>()
  const area = useRef<HTMLTextAreaElement>(null)
  const deleted = useRef(false)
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
  const conflicted = !!base && !!latest && latest.version !== base.version

  const validate = () => {
    const e: Record<string, string> = {}
    if (!draft.name.trim()) e.name = 'Enter a name for the rule.'
    else if ([...draft.name.trim()].length > MAX_NAME) e.name = `The name is at most ${MAX_NAME} characters.`
    if (!draft.expression.trim()) e.expression = 'Enter the expression.'
    if (!Number.isInteger(priorityNum) || priorityNum > MAX_PRIORITY) e.priority = `The priority is a whole number from 0 to ${MAX_PRIORITY}.`
    setLocal(e)
    return Object.keys(e).length === 0
  }

  const save = useMutation({
    mutationFn: async () => {
      const body = { name: draft.name.trim(), expression: draft.expression, confirming: draft.confirming, enabled: draft.enabled, priority: priorityNum }
      if (!base) return createRule(body)
      const patch: Partial<typeof body> = {}
      if (body.name !== base.name) patch.name = body.name
      if (body.expression !== base.expression) patch.expression = body.expression
      if (body.confirming !== base.confirming) patch.confirming = body.confirming
      if (body.enabled !== base.enabled) patch.enabled = body.enabled
      if (body.priority !== base.priority) patch.priority = body.priority
      if (Object.keys(patch).length === 0) return base
      return patchRule(base, patch)
    },
    onMutate: () => {
      setRowError(undefined)
      setExprProblem(undefined)
    },
    onSuccess: async (r) => {
      qc.setQueryData(ruleKey(r.id), r)
      await qc.invalidateQueries({ queryKey: rulesKey })
      if (!base) {
        announce(`Rule ${r.name} created.`)
        await navigate({ to: '/admin/rules/$id', params: { id: r.id }, search: { created: true } })
        return
      }
      setBase(r)
      setDraft(toDraft(r))
      setNotice(`Saved. The rule is at version ${r.version}.`)
      announce(`Rule ${r.name} saved.`)
    },
    onError: (e) => {
      if (isConflict(e)) void qc.invalidateQueries({ queryKey: ruleKey(base?.id ?? '') })
    },
  })
  const fe = splitErrors(save.error, ['name', 'expression', 'priority', 'purpose'])
  const expressionError = exprProblem ?? local.expression ?? fe.fields.expression
  const pos = expressionError ? compilePosition(expressionError) : null
  const formError = save.isError && !(isConflict(save.error) && conflicted) && fe.form ? ruleProblem(save.error) : undefined

  const submit = () => {
    setNotice(undefined)
    if (!validate()) return
    // Every sensitive edit asks first, not only making a rule confirming.
    if (sensitive) setConfirmingOn(true)
    else save.mutate()
  }

  const check = useMutation({
    mutationFn: () => evaluateRule({ expression: draft.expression, transaction: { amount: '', currency: '', date: '', status: 'booked', description: '', counterparty: '' }, occurrence: { commitment: '', amount: '', currency: '', due_date: '', planned_date: '' } }),
    onMutate: () => {
      setExprProblem(undefined)
      setExprOk(false)
    },
    onSuccess: () => setExprOk(true),
    onError: (e) => {
      if (e instanceof ApiError && e.status === 400) setExprProblem(e.errors.find((x) => x.field === 'expression')?.message ?? e.message)
      else setRowError(ruleProblem(e))
    },
  })

  const archive = useMutation({
    mutationFn: (to: boolean) => archiveRule(base!, to),
    onMutate: () => setRowError(undefined),
    onSuccess: async (r, to) => {
      qc.setQueryData(ruleKey(r.id), r)
      await qc.invalidateQueries({ queryKey: rulesKey })
      setBase(r)
      setDraft(toDraft(r))
      setNotice(to ? 'The rule is archived: it is kept and no longer evaluated. Suggestions it made are dropped at the next matching run.' : 'The rule is active again.')
      announce(to ? 'Rule archived.' : 'Rule unarchived.')
    },
    onError: (e) => {
      setRowError(ruleProblem(e))
      if (isConflict(e)) void qc.invalidateQueries({ queryKey: ruleKey(base!.id) })
    },
  })

  const goTo = () => {
    const ta = area.current
    if (!ta || !pos) return
    const at = offsetOf(draft.expression, pos.line, pos.column)
    ta.focus()
    ta.setSelectionRange(at, Math.min(at + 1, draft.expression.length))
  }
  const readOnly = !canWrite
  const archived = base?.archived ?? false
  const dirty = JSON.stringify(draft) !== JSON.stringify(toDraft(base))
  const busy = save.isPending || archive.isPending

  return (
    <div className="space-y-6">
      <header className="space-y-2">
        {base ? (
          <>
            <h1 id="rule-title" className="text-2xl font-semibold break-words">
              {base.name}
              {archived ? <Badge>Archived</Badge> : !base.enabled ? <Badge>Disabled</Badge> : null}
              {base.confirming && <Badge>Confirming</Badge>}
            </h1>
            <p className="text-xs text-muted-foreground">
              Identifier <Mono>{base.id}</Mono> · created <InstantText value={base.created_at} wrap /> · changed <InstantText value={base.updated_at} wrap /> · version {base.version}
            </p>
            <AfterTitle />
          </>
        ) : null}
        <p className="text-sm text-muted-foreground">
          The expression is true or false for one pair: a transaction <Mono>tx</Mono> and an open occurrence <Mono>occ</Mono>. Amounts are strings: compare them with <Mono>decimal_cmp(a, b)</Mono>. A rule only suggests; it never relaxes a safeguard.
          It is checked when you save it, and an error names the line and column. "Check that it compiles" only checks that the expression compiles; it does not run it on any pair (use the sample below for that).
        </p>
        {archived && <p role="status" className="text-sm">This rule is archived: it is kept but never evaluated. Unarchive it to use it again.</p>}
        {readOnly && <p role="status" className="text-sm text-muted-foreground">You can read this rule but not change it: your token or role does not hold rules:write.</p>}
      </header>

      {notice && <p role="status" data-testid="rule-notice" className="rounded-md border border-border bg-muted p-3 text-sm">{notice}</p>}
      <FormError message={rowError} />
      {conflicted && (
        <div role="alert" data-testid="conflict" className="space-y-2 rounded-md border border-status-error bg-status-error-bg p-3 text-sm text-status-error">
          <p>
            This rule was changed elsewhere: it is now at version {latest!.version}, and your edits were made on version {base!.version}. Nothing was saved. Your edits are kept below; load the current version to see what changed and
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
              save.reset()
            }}
          >
            Load the current version (discards my edits)
          </Button>
        </div>
      )}

      <form
        className="space-y-4"
        noValidate
        onSubmit={(e) => {
          e.preventDefault()
          if (!readOnly) submit()
        }}
      >
        <FormError message={formError} />
        <Field label="Name" name="name" hint={`At most ${MAX_NAME} characters. Names are unique; the audit log records the name, never the expression.`} error={local.name ?? fe.fields.name}>
          {(p) => <Input {...p} readOnly={readOnly} value={draft.name} onChange={(e) => set('name', e.target.value)} />}
        </Field>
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
              rows={6}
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
        {pos && (
          <p className="text-sm">
            <Button type="button" variant="outline" size="sm" onClick={goTo}>Go to line {pos.line}, column {pos.column}</Button>
          </p>
        )}
        {exprOk && <p role="status" data-testid="expression-ok" className="text-sm">The expression compiles. That says nothing about which pairs it matches: try it on a sample pair below.</p>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Priority" name="priority" hint={`0 to ${MAX_PRIORITY}; rules run in ascending order, then by identifier. Default 100.`} error={local.priority ?? fe.fields.priority}>
            {(p) => <Input {...p} inputMode="numeric" readOnly={readOnly} value={draft.priority} onChange={(e) => set('priority', e.target.value)} />}
          </Field>
          <p className="text-sm sm:pt-6">Purpose: <strong>matching</strong> (the only purpose; categorisation rules are not supported yet).</p>
        </div>
        <fieldset className="space-y-3" disabled={readOnly}>
          <legend className="text-sm font-medium">Behaviour</legend>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={draft.enabled} onChange={(e) => set('enabled', e.target.checked)} />
            <span>
              Enabled
              <span className="block text-xs text-muted-foreground">A disabled rule is kept but not evaluated; the suggestions it made are dropped at the next matching run.</span>
            </span>
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={draft.confirming} onChange={(e) => set('confirming', e.target.checked)} />
            <span>
              Confirming
              <span className="block text-xs text-muted-foreground">
                Lets Ledger confirm the matches this rule made, but only through the same checks as any automatic confirmation: same currency, exact amount, booked, within 3 days, one candidate on each side, nothing already assigned. Without it the rule only suggests.
              </span>
            </span>
          </label>
        </fieldset>
        {sensitive && <Notice id="sensitive-note">{SENSITIVE}</Notice>}
        {!readOnly && (
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={busy || (!!base && !dirty)}>{save.isPending ? 'Saving…' : base ? 'Save changes' : 'Create rule'}</Button>
            <Button type="button" variant="outline" disabled={check.isPending || draft.expression.trim() === ''} onClick={() => check.mutate()}>
              {check.isPending ? 'Checking…' : 'Check that it compiles'}
            </Button>
            {!base && (
              <Button asChild variant="outline">
                <Link to="/admin/rules">Cancel</Link>
              </Button>
            )}
          </div>
        )}
        {busy && <p role="status" className="text-xs text-muted-foreground">Saving… this change is not saved until the server confirms it.</p>}
      </form>

      {base && !readOnly && (
        <section aria-labelledby="rule-lifecycle" className="space-y-2">
          <h2 id="rule-lifecycle" className="text-lg font-semibold">Archive or delete</h2>
          <p className="text-sm text-muted-foreground">
            Archiving keeps the rule and stops evaluating it. Deleting removes it: the suggestions it made stay, unattributed, and the built-in checks then decide about them.
            {base.confirming && archived ? ' Unarchiving a confirming rule is a sensitive change and asks for a recent sign-in.' : ''}
          </p>
          {dirty && <p className="text-xs text-muted-foreground">You have unsaved changes above: save them first, so they are not lost.</p>}
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" disabled={busy || dirty} onClick={() => (archived && base.confirming ? setUnarchiving(true) : archive.mutate(!archived))}>
              {archive.isPending ? 'Saving…' : archived ? 'Unarchive' : 'Archive'}
            </Button>
            <Button type="button" variant="outline" disabled={busy || dirty} onClick={() => setDeleting(true)}>Delete</Button>
          </div>
        </section>
      )}

      <DryRun expression={draft.expression} canRun={canWrite} onCompile={setExprProblem} />

      <ConfirmDialog
        open={confirmingOn}
        onOpenChange={setConfirmingOn}
        title={becomingConfirming ? 'Make this rule confirming?' : 'Change this confirming rule?'}
        description={
          becomingConfirming
            ? 'A confirming rule lets Ledger confirm the payment matches that this rule made, without you, whenever every safeguard passes: same currency, exact amount, a booked transaction, a date within 3 days, one candidate on each side and nothing already assigned. A description is never proof of a payment. This is a sensitive change and may ask for your password.'
            : 'This rule confirms the payment matches it made without you, whenever every safeguard passes. Changing its expression or priority, or enabling it, changes which payments it can confirm that way. A description is never proof of a payment. This is a sensitive change and may ask for your password.'
        }
        confirmLabel={becomingConfirming ? 'Make it confirming' : 'Save the change'}
        onConfirm={() => save.mutateAsync()}
      />
      <ConfirmDialog
        open={unarchiving}
        onOpenChange={setUnarchiving}
        title="Unarchive this confirming rule?"
        description="This rule confirms the payment matches it made without you, whenever every safeguard passes. Unarchiving it makes it evaluate again, so it can confirm payments that way. A description is never proof of a payment. This is a sensitive change and may ask for your password."
        confirmLabel="Unarchive the rule"
        onConfirm={() => archive.mutateAsync(false)}
      />
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title={`Delete ${base?.name ?? 'this rule'}?`}
        description="The rule is removed for good. Suggestions it made stay, unattributed: the built-in checks then decide whether each is kept. Archive it instead to keep it."
        confirmLabel="Delete rule"
        // Once deleted, the list heading takes focus when it mounts: the closing dialog must not pull it back to the main region.
        onCloseAutoFocus={(e) => {
          if (deleted.current) e.preventDefault()
        }}
        onConfirm={async () => {
          try {
            await deleteRule(base!)
          } catch (e) {
            if (isConflict(e)) void qc.invalidateQueries({ queryKey: ruleKey(base!.id) })
            throw new Error(ruleProblem(e), { cause: e })
          }
          qc.removeQueries({ queryKey: ruleKey(base!.id) })
          await qc.invalidateQueries({ queryKey: rulesKey })
          deleted.current = true
          announce('Rule deleted.')
          await navigate({ to: '/admin/rules', state: { focusTitle: true } as never })
        }}
      />
    </div>
  )
}
