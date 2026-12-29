import { useState, type FormEvent } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Globe } from 'lucide-react'
import { Section } from '@/components/card'
import { Field } from '@/components/field'
import { FormError } from '@/components/form-error'
import { useLeaveGuard } from '@/components/leave-guard'
import { MerchantMark } from '@/components/marks'
import { useToast } from '@/components/toast'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ApiError, splitErrors } from '@/lib/api'
import { cn } from '@/lib/utils'
import { kindOfUnsaved, useSave } from '@/lib/saves'
import { bankDataKey } from '@/features/bank-data/api'
import { merchantsKey, refreshMerchantLogo, removeMerchantLogo, setMerchantDomain } from './api'
import { isConflict, merchantProblem } from './problems'
import type { ListedMerchantRecord, MerchantLogo, MerchantRecord } from './types'

/** A long button breaks its words onto two lines with large text. */
const WRAPS = 'h-auto min-h-9 max-w-full whitespace-normal max-lg:min-h-11'

/** Why no logo came, in words. */
function logoProblem(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === 'logos_off') return 'Logos are turned off. An administrator turns them on, with a logo.dev key, in Settings, Company logos.'
    if (e.code === 'logos_paused') return `No logo now: ${e.message}.`
    if (e.code === 'merchant_no_domain') return 'Save the website first: the logo is looked up by it.'
    if (e.status === 503) return 'logo.dev is still preparing this logo. Look again in a minute.'
  }
  return merchantProblem(e)
}
const FOUND: Record<MerchantLogo['status'], string> = {
  stored: 'The logo is here',
  none: 'logo.dev has no logo for this website',
  failed: 'The logo could not be fetched. It is tried again in a day',
  removed: 'The logo is taken away',
}

/**
 * The merchant's website and the logo it gives (ADR-0121). Ledger's server asks logo.dev by the website, once, and keeps
 * the picture; the browser gets it from Ledger. Without a logo the first letter stands on the tile.
 */
export function MerchantWebsite({ m, canWrite, onSaved }: { m: ListedMerchantRecord; canWrite: boolean; onSaved: (r: MerchantRecord) => Promise<unknown> }) {
  const qc = useQueryClient()
  const toast = useToast()
  const [typed, setTyped] = useState<string>()
  const domain = typed ?? m.domain ?? ''
  const changed = domain.trim() !== (m.domain ?? '')
  // The tiles in the lists show the logo too.
  const reload = () => Promise.all([qc.invalidateQueries({ queryKey: merchantsKey }), qc.invalidateQueries({ queryKey: bankDataKey })])
  const save = useSave<MerchantRecord, string>({
    what: 'The website',
    mutationFn: (to) => setMerchantDomain(m, to || null),
    onSuccess: async (r) => {
      await onSaved(r)
      setTyped(undefined)
      toast({ title: r.domain ? `Website is now ${r.domain}` : 'Website taken away', description: r.domain ? 'If logos are on, its logo is looked up soon.' : undefined })
      void reload()
    },
    onError: (e) => {
      if (isConflict(e)) void reload()
    },
  })
  const look = useMutation({
    meta: { what: 'The look for a logo' },
    mutationFn: () => refreshMerchantLogo(m.id),
    onSuccess: async (l) => {
      await reload()
      toast({ title: FOUND[l.status] })
    },
  })
  const remove = useMutation({
    meta: { what: 'The removal of the logo' },
    mutationFn: () => removeMerchantLogo(m.id),
    onSuccess: async () => {
      await reload()
      toast({ title: FOUND.removed, description: 'It comes back only when you look for it again.' })
    },
  })
  const busy = save.isPending || look.isPending || remove.isPending
  const { fields } = splitErrors(save.error, ['domain'])
  const leave = useLeaveGuard(canWrite && changed, () => kindOfUnsaved([save.tracked]), save.tracked.drop)
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (changed && !save.tracked.busy()) save.mutate(domain.trim())
  }
  const problem = save.error && !fields.domain ? merchantProblem(save.error) : look.error ? logoProblem(look.error) : remove.error ? logoProblem(remove.error) : undefined
  return (
    <Section title="Website and logo" icon={Globe}>
      <div className="@container">
      <div className="flex items-start gap-4 @max-[18rem]:flex-col">
        <MerchantMark merchant={{ name: m.display_name, logo_url: m.logo_url }} size="lg" />
        <div className="min-w-0 flex-1 space-y-3 @max-[18rem]:w-full">
          <p className="text-small text-muted-foreground">
            {m.domain_origin === 'model' ? 'The assistant found this website. ' : ''}
            {m.logo_url ? 'The logo is kept in Ledger.' : m.domain ? 'No logo is stored for it, so the first letter stands in.' : 'With its website Ledger can look up its logo once and keep it.'}
          </p>
          <FormError message={problem} />
          {canWrite ? (
            <form noValidate onSubmit={submit} className="flex flex-wrap items-start gap-2">
              <Field label="Website" name="domain" hint="Its name only, such as shop.example." className="min-w-[min(12rem,100%)] grow sm:max-w-sm" error={fields.domain}>
                {(p) => <Input {...p} inputMode="url" autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={253} readOnly={save.isPending} value={domain} onChange={(e) => setTyped(e.target.value)} />}
              </Field>
              <Button type="submit" variant="outline" disabled={busy || !changed} className={cn(WRAPS, '@min-[24rem]:mt-6')}>
                {save.isPending ? 'Saving…' : 'Save website'}
              </Button>
            </form>
          ) : (
            <p className="text-sm font-medium">{m.domain ?? 'No website'}</p>
          )}
          {canWrite && m.domain && !changed && (
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" size="sm" className={WRAPS} disabled={busy} onClick={() => look.mutate()}>
                {look.isPending ? 'Looking…' : m.logo_url ? 'Get the logo again' : 'Look for a logo'}
              </Button>
              {m.logo_url && (
                <Button variant="ghost" size="sm" className={WRAPS} disabled={busy} onClick={() => remove.mutate()}>
                  Take the logo away
                </Button>
              )}
            </div>
          )}
        </div>
      </div>
      </div>
      {leave}
    </Section>
  )
}
