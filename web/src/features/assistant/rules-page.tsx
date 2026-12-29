import { useId, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { Lightbulb, Plus, Trash2 } from 'lucide-react'
import { Breadcrumb } from '@/components/breadcrumb'
import { Section } from '@/components/card'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { CategoryChip } from '@/components/marks'
import { NoAccess, PageState } from '@/components/page-state'
import { PageHeader } from '@/components/page-header'
import { QueryState, Unread } from '@/components/query-state'
import { Switch } from '@/components/switch'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useToast } from '@/components/toast'
import { holds, useMe } from '@/lib/auth'
import { useOnline } from '@/lib/connection'
import { mayBeSaved, maybeSavedText, useSave } from '@/lib/saves'
import { useLoadAll } from '@/features/organisation/api'
import { deleteRule, patchRule, refreshSorted, useProposals, useRules } from '@/features/sorting/api'
import { useLooks, type Looks } from '@/features/sorting/looks'
import { openRule } from '@/features/sorting/rule-store'
import { ruleName } from '@/features/sorting/rule-words'
import type { SortingRule } from '@/features/sorting/types'
import { RuleRow } from './assistant-page'

const TITLE = 'Sorting rules'

/** /assistant/rules (ADR-0123): every rule that sorts payments, those Ledger made from your choices and your own. */
export function SortingRulesPage() {
  const me = useMe()
  const grants = me.data?.grants
  const canRead = holds(grants, 'sorting:read')
  const canWrite = holds(grants, 'sorting:write') && holds(grants, 'banking:read')
  const rules = useRules(canRead)
  useLoadAll(rules)
  const proposals = useProposals(canRead)
  const looks = useLooks(canRead && holds(grants, 'organisation:read'))
  const [find, setFind] = useState('')
  if (!me.data)
    return (
      <PageState title={TITLE} loading={me.isPending}>
        <Unread query={me} label="your permissions" />
      </PageState>
    )
  if (!canRead)
    return (
      <PageState title={TITLE}>
        <NoAccess>You are not permitted to see this page: it needs sorting:read.</NoAccess>
      </PageState>
    )
  const words = find.trim().toLowerCase()
  return (
    <section aria-labelledby="sorting-rules-title">
      <Breadcrumb>
        <Link to="/assistant">Assistant</Link>
      </Breadcrumb>
      <PageHeader
        title={TITLE}
        titleId="sorting-rules-title"
        description="A rule sorts payments before the assistant reads them, and the assistant never changes what it sets. What you set on a payment always stays."
        actions={
          canWrite && (
            <Button onClick={() => openRule({ rules: [{ match: {}, set: {} }], replaces: [] })}>
              <Plus aria-hidden className="size-4" />
              New rule
            </Button>
          )
        }
      />
      <div className="grid gap-4">
        {canWrite && (proposals.data?.items.length ?? 0) > 0 && (
          <Section title="From your earlier choices" icon={Lightbulb}>
            <ul>
              {proposals.data!.items.map((p) => {
                const category = looks.category(p.set.category_id)
                return (
                  <li key={p.match.merchant_id} className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-border py-2.5 text-sm">
                    <span className="min-w-0 flex-1 basis-48">
                      You chose {category ? <CategoryChip category={category} size="sm" /> : 'the same category'} {p.choices} times at <b className="font-semibold">{p.merchant_name}</b>.
                    </span>
                    <Button variant="secondary" size="sm" onClick={() => openRule({ merchant: { id: p.match.merchant_id!, name: p.merchant_name }, rules: [{ match: p.match, set: p.set }], replaces: [] })}>
                      Always do this…
                    </Button>
                  </li>
                )
              })}
            </ul>
          </Section>
        )}
        <Section title="Rules" count={rules.hasNextPage ? undefined : rules.data?.length} action={<Input type="search" aria-label="Find a rule" placeholder="Shop, words or category" value={find} onChange={(e) => setFind(e.target.value)} className="w-56" />}>
          <QueryState bare query={rules} label="rules" stamp="none">
            {(all) => {
              const shown = all.filter((r) => !words || [r.merchant_name, r.match.words, r.set.title, r.set_merchant_name, looks.category(r.set.category_id)?.name].some((x) => x?.toLowerCase().includes(words)))
              return shown.length === 0 ? (
                <p className="text-small text-muted-foreground">{words ? 'No rule has these words.' : 'No rules yet. Set a category on a payment, and Ledger offers to do the same for later ones.'}</p>
              ) : (
                <ul>
                  {shown.map((r) => (
                    <RuleRow key={r.id} rule={r} all={all} looks={looks} canWrite={canWrite}>
                      <span className="text-xs text-muted-foreground max-sm:hidden">{r.made_by === 'learned' ? 'From your choice' : 'Made by you'}</span>
                      {canWrite && <RuleActions rule={r} looks={looks} />}
                    </RuleRow>
                  ))}
                </ul>
              )
            }}
          </QueryState>
        </Section>
      </div>
    </section>
  )
}

function RuleActions({ rule: r, looks }: { rule: SortingRule; looks: Looks }) {
  const qc = useQueryClient()
  const toast = useToast()
  const online = useOnline()
  const id = useId()
  const name = ruleName(r, r.merchant_name)
  const [deleting, setDeleting] = useState(false)
  const flip = useSave<SortingRule, boolean>({ what: 'The rule', mutationFn: (enabled) => patchRule(r, { enabled }), onSuccess: () => refreshSorted(qc), onError: () => void refreshSorted(qc) })
  const remove = useSave<void, void>({ what: 'The deletion', deletes: 'The rule', mutationFn: () => deleteRule(r) })
  return (
    <>
      <span id={id} className="sr-only">
        Use the rule for {name}
      </span>
      <Switch checked={r.enabled} disabled={!online || flip.isPending} labelledBy={id} onChange={(on) => flip.mutate(on)} />
      <Button variant="ghost" size="icon" disabled={!online} aria-label={'Delete the rule for ' + name} onClick={() => setDeleting(true)}>
        <Trash2 aria-hidden className="size-4" />
      </Button>
      {flip.error && (
        <p role="alert" className="basis-full text-small text-status-error">
          {mayBeSaved(flip.error) ? 'Not confirmed: ' + maybeSavedText(flip.error.message) : 'Not saved: ' + flip.error.message}
        </p>
      )}
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        destructive
        title="Delete this rule?"
        description={name + (looks.category(r.set.category_id) ? ' → ' + looks.category(r.set.category_id)!.name : '') + '. Payments it sorted stay as they are. Later ones are left to the assistant or to you.'}
        confirmLabel="Delete"
        check="look whether the rule is still in the list"
        reread={() => refreshSorted(qc)}
        save={remove}
        onConfirm={async () => {
          await remove.mutateAsync()
          toast({ title: 'Rule deleted' })
          await refreshSorted(qc)
        }}
      />
    </>
  )
}
