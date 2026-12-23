import { useId, useState, type ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { ExternalLink, KeyRound, Search } from 'lucide-react'
import { ApiError } from '@/lib/api'
import { cn } from '@/lib/utils'
import { Band } from '@/components/band'
import { Field } from '@/components/field'
import { FormError } from '@/components/form-error'
import { Mono } from '@/components/mono'
import { Sub } from '@/components/records'
import { Sheet, SheetContent } from '@/components/sheet'
import { Skeleton } from '@/components/skeleton'
import { FailedState } from '@/components/state-panels'
import { Button } from '@/components/ui/button'
import { Input, Select } from '@/components/ui/input'
import { plural } from './answer'
import { listInstitutions, startConnection, useApplications } from './api'
import { COUNTRIES, countryName } from './countries'
import { goToBank } from './redirect'
import { MODE, providerCode } from './words'
import type { BankApplication, BankInstitution } from './types'

const REACH: Record<BankApplication['account_access'], string> = {
  all: 'Every account you approve at the bank can be connected.',
  linked_only: 'Only accounts linked to this application at the provider can be connected; other accounts will not appear.',
}
const modeWords = (a: BankApplication) => MODE[a.mode] + (a.environment === 'sandbox' ? ', sandbox with simulated banks' : '')

/** The banks of one country as native radios under a filter: a country can have hundreds, too many for a closed select. */
function BankPicker({ banks, value, onChange, error, disabled }: { banks: BankInstitution[]; value: string; onChange: (id: string) => void; error?: string; disabled: boolean }) {
  const id = useId()
  const [text, setText] = useState('')
  const wanted = text.trim().toLowerCase()
  const hits = banks.filter((b) => b.name.toLowerCase().includes(wanted))
  // A chosen bank the filter hides is still the one that opens: say so.
  const hidden = value && !hits.some((b) => b.id === value) ? banks.find((b) => b.id === value) : undefined
  return (
    <fieldset aria-describedby={error ? id + '-error' : undefined} disabled={disabled} className="min-w-0">
      <legend className="mb-1 text-sm font-medium">Bank</legend>
      <div className="relative">
        <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input aria-label="Find your bank" placeholder="Find your bank" autoComplete="off" className="pl-9" value={text} onChange={(e) => setText(e.target.value)} />
      </div>
      <p role="status" className="mt-1 text-xs text-muted-foreground">
        {wanted ? hits.length + ' of ' + plural(banks.length, 'bank') : plural(banks.length, 'bank') + ' available'}
        {hidden && '. ' + hidden.name + ' is chosen.'}
      </p>
      <ul className="mt-2 max-h-72 divide-y divide-border overflow-y-auto rounded-xl border border-border-control max-lg:max-h-none">
        {hits.map((b) => (
          <li key={b.id}>
            <label className="flex min-h-11 cursor-pointer items-center gap-3 px-3 py-2 text-sm has-checked:bg-secondary has-focus-visible:outline-2 has-focus-visible:-outline-offset-2 has-focus-visible:outline-ring">
              <input type="radio" name={id + '-bank'} value={b.id} checked={value === b.id} onChange={() => onChange(b.id)} className="size-4 shrink-0 accent-primary outline-none" />
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                <span className={cn(value === b.id && 'font-semibold')}>{b.name}</span>
                {b.max_consent_validity_days > 0 && <Sub>access up to {plural(b.max_consent_validity_days, 'day')}</Sub>}
              </span>
            </label>
          </li>
        ))}
        {hits.length === 0 && <li className="px-3 py-3 text-small text-muted-foreground">No bank here has that in its name.</li>}
      </ul>
      {error && (
        <p id={id + '-error'} role="alert" className="mt-1 text-xs font-medium text-status-error">
          {error}
        </p>
      )}
    </fieldset>
  )
}

function problem(e: unknown, doing: string): string {
  if (!(e instanceof ApiError)) return e instanceof Error ? e.message : 'Something went wrong.'
  if (e.code === 'bank_connect_unavailable') return 'Connecting a bank is not set up on this server: its administrator must set banking.redirect_url.'
  if (e.code === 'bank_unavailable' || e.code === 'bank_rate_limited') {
    const why = e.code === 'bank_unavailable' ? 'the provider is not available right now' : 'the bank asked for a pause'
    return `${doing}: ${why}${providerCode(e)}. Nothing was lost; try again ${e.retryAfter ? `in about ${plural(e.retryAfter, 'second')}` : 'later'}.`
  }
  return e.message
}

/**
 * The connect flow: choose the bank application, a country and a bank, then go to the bank to approve access.
 * Ledger never asks for or sees the bank login: the person signs in at the bank. Nothing is connected until they return
 * from the bank and the redirect is completed (the return page).
 */
export function ConnectSheet({ onClose }: { onClose: () => void }) {
  const apps = useApplications()
  const [appName, setAppName] = useState('')
  const [country, setCountry] = useState('')
  const [banks, setBanks] = useState<BankInstitution[]>()
  const [bankId, setBankId] = useState('')
  const [pending, setPending] = useState<'finding' | 'opening'>()
  const [error, setError] = useState<string>()
  const [local, setLocal] = useState<{ application?: string; country?: string; bank?: string }>({})

  const only = apps.data?.length === 1 ? apps.data[0] : undefined
  const app = only ?? apps.data?.find((a) => a.name === appName)
  // Another application or country has other banks.
  const again = () => {
    setBanks(undefined)
    setBankId('')
    setLocal({})
    setError(undefined)
  }

  async function find() {
    const l = { application: app ? undefined : 'Choose a bank application.', country: country ? undefined : 'Choose the country of the bank.' }
    setLocal(l)
    if (!app || !country) return
    setPending('finding')
    setError(undefined)
    try {
      const found = await listInstitutions(app.name, country)
      if (found.length === 0) setError(`The provider lists no banks for ${countryName(country)} with this application. Check the country${only ? '.' : ', or choose another application.'}`)
      else setBanks(found)
    } catch (e) {
      setError(problem(e, 'The banks could not be listed'))
    } finally {
      setPending(undefined)
    }
  }

  async function open() {
    if (!app) return
    setLocal(bankId ? {} : { bank: 'Choose a bank.' })
    if (!bankId) return
    setPending('opening')
    setError(undefined)
    try {
      goToBank((await startConnection({ application: app.name, institution_id: bankId, country })).authorization_url)
    } catch (e) {
      setError(problem(e, 'Your bank could not be opened'))
      setPending(undefined)
    }
  }

  let body: ReactNode
  let main: ReactNode
  if (apps.isPending)
    body = (
      <div role="status" className="space-y-3">
        <span className="sr-only">Loading the bank applications…</span>
        <Skeleton className="h-10 w-full rounded-xl" />
        <Skeleton className="h-10 w-2/3 rounded-xl" />
      </div>
    )
  else if (!apps.data) body = <FailedState bare title="Bank applications not loaded" error={apps.error} onRetry={() => void apps.refetch()} />
  else if (apps.data.length === 0) {
    body = (
      <Band tone="neutral" icon={KeyRound} title="Ledger needs a bank application first" className="mb-0">
        Banks are reached through an Enable Banking application. None is turned on here. An administrator adds or turns one on in Settings.
      </Band>
    )
    main = (
      <Button asChild>
        <Link to="/admin/bank-applications">Bank applications</Link>
      </Button>
    )
  } else {
    body = (
      <div className="space-y-5">
        <FormError message={error} />
        {only ? (
          <p className="text-small text-muted-foreground">
            Through <Mono>{only.name}</Mono> ({modeWords(only)}). {REACH[only.account_access]}
          </p>
        ) : (
          <Field label="Bank application" name="application" error={local.application} hint={app ? REACH[app.account_access] : 'Each application has its own mode and sees different accounts.'}>
            {(p) => (
              <Select {...p} data-autofocus value={appName} disabled={!!pending} onChange={(e) => (setAppName(e.target.value), again())}>
                <option value="">Choose…</option>
                {apps.data.map((a) => (
                  <option key={a.name} value={a.name}>
                    {a.name} ({modeWords(a)})
                  </option>
                ))}
              </Select>
            )}
          </Field>
        )}
        <Field label="Country of the bank" name="country" error={local.country} hint="Every country is listed. The provider says which banks it has when you look for them.">
          {(p) => (
            <Select {...p} data-autofocus={only ? true : undefined} value={country} disabled={!!pending} onChange={(e) => (setCountry(e.target.value), again())}>
              <option value="">Choose…</option>
              {COUNTRIES.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        {banks && (
          <BankPicker
            banks={banks}
            value={bankId}
            error={local.bank}
            disabled={!!pending}
            onChange={(id) => {
              setBankId(id)
              setLocal({})
            }}
          />
        )}
      </div>
    )
    main = banks ? (
      <Button type="submit" disabled={!!pending}>
        {pending === 'opening' ? (
          'Opening your bank…'
        ) : (
          <>
            Continue to your bank <ExternalLink aria-hidden className="size-4 shrink-0" />
          </>
        )}
      </Button>
    ) : (
      <Button type="submit" disabled={!!pending}>
        {pending === 'finding' ? 'Finding banks…' : 'Find banks'}
      </Button>
    )
  }
  return (
    <Sheet open onOpenChange={(o) => !o && onClose()}>
      <SheetContent
        title="Connect a bank"
        description="You approve access at your bank. Ledger never asks for or sees your bank login, and only reads accounts, balances and transactions."
        form={{
          onSubmit: (e) => {
            e.preventDefault()
            if (!pending && apps.data?.length) void (banks ? open() : find())
          },
        }}
        footer={
          <>
            <Button type="button" variant="outline" disabled={pending === 'opening'} onClick={onClose}>
              {apps.data?.length ? 'Cancel' : 'Close'}
            </Button>
            {main}
          </>
        }
      >
        {body}
      </SheetContent>
    </Sheet>
  )
}
