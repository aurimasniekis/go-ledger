import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link, useNavigate, useRouterState, useSearch } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CircleOff, KeyRound, Link2, ShieldCheck } from 'lucide-react'
import { apiFetch } from '@/lib/api'
import { useSaysMeUnread } from '@/components/me-unread'
import { api, useMe, useSession } from '@/lib/auth'
import { formatInstant } from '@/lib/format'
import { methodsQuery, navigation, oidcErrorMessage } from '@/lib/oidc'
import type { OIDCLinkStatus, RecoveryCodes, TwoFactorStatus } from '@/lib/types'
import { Section } from '@/components/card'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { FormError } from '@/components/form-error'
import { InstantText } from '@/components/formatted'
import { Notice } from '@/components/notice'
import { PageHeader } from '@/components/page-header'
import { QueryState } from '@/components/query-state'
import { Settled } from '@/components/records'
import { ShowOnceDialog } from '@/components/show-once-dialog'
import { Button } from '@/components/ui/button'
import { Facts } from '@/components/facts'
import { Outcome } from '@/features/settings/shared'
import { factorBody } from './current-factor'
import { EnrolmentSheet } from './enrolment-sheet'
import { OwnPasswordSheet } from './password-sheet'
import { SecondFactorDialog } from './second-factor'

const TITLE = 'security-heading'
const Off = ({ children }: { children: ReactNode }) => (
  <Settled icon={CircleOff} off>
    {children}
  </Settled>
)
const Hint = ({ id, children }: { id?: string; children: ReactNode }) => (
  <p id={id} className="text-xs text-muted-foreground">
    {children}
  </p>
)

/** One way to sign in: its state in words at the top right, the facts, and what can be done about it at the bottom. */
function Panel({ icon, title, status, children, actions }: { icon: typeof KeyRound; title: string; status: ReactNode; children: ReactNode; actions?: ReactNode }) {
  return (
    <Section title={title} icon={icon} action={status && <span className="text-small">{status}</span>} className="flex flex-col px-[min(1rem,5vw)] sm:px-5" bodyClassName="flex flex-1 flex-col">
      <div className="flex-1 space-y-3">{children}</div>
      {actions && <div className="mt-4 flex flex-wrap gap-2 max-lg:*:min-h-11">{actions}</div>}
    </Section>
  )
}

/**
 * Account security (ADR-0110): two-factor, the password and single sign-on, each in a card. Under required
 * 2FA with no authenticator the session is confined to enrolment, and this page shows only that.
 * While two-factor is on, replacing the authenticator, turning it off and replacing the recovery
 * codes also ask for a current code from the authenticator or a recovery code (decision D26-1a).
 */
export function SecurityPage() {
  const session = useSession()
  const confined = session.data?.two_factor.enrollment_required === true
  // Set by the session gate when a bank's return reached a session that is confined to enrolment (the code itself is never kept).
  const returned = useRouterState({ select: (r) => (r.location.state as { bankIncomplete?: boolean }).bankIncomplete === true })
  // Once two-factor setup is out of the way the notice is for this visit only: the mark leaves the history entry, so going back
  // to it later (perhaps with the bank connected by then) does not say it again.
  const [told, setTold] = useState(false)
  if (returned && !confined && !told) setTold(true)
  const bankIncomplete = returned || told
  const navigate = useNavigate()
  useEffect(() => {
    if (returned && !confined) void navigate({ to: '.', search: true, replace: true, state: {} })
  }, [returned, confined, navigate])
  // Recovery codes live only in this state while their dialog is open.
  const [codes, setCodes] = useState<string[] | null>(null)
  const [notice, setNotice] = useState<string>()
  const titleRef = useRef<HTMLHeadingElement>(null)
  const toTitle = () => titleRef.current?.focus()
  return (
    <section aria-labelledby={TITLE}>
      <PageHeader title="Account security" titleId={TITLE} titleRef={titleRef} description="How you sign in to Ledger. Changes here ask you to confirm it is you." />
      {(confined || bankIncomplete) && (
        <div className="mb-4 space-y-3">
          {confined && <Notice className="rounded-xl border">This Ledger requires two-factor authentication. Set up an authenticator below to continue; nothing else is available until you do.</Notice>}
          {bankIncomplete && (
            <Notice className="rounded-xl border">
              {confined ? (
                'The bank connection was not completed because two-factor setup is required first. Set up an authenticator, then start connecting the bank again from Connections.'
              ) : (
                <>
                  The bank connection was not finished and has to be started again from{' '}
                  <Link to="/connections" className="font-semibold underline underline-offset-4">
                    Connections
                  </Link>
                  .
                </>
              )}
            </Notice>
          )}
        </div>
      )}
      <Outcome
        text={notice}
        onDismiss={() => {
          setNotice(undefined)
          toTitle()
        }}
      />
      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-2 xl:grid-cols-3">
        <TwoFactor onCodes={setCodes} toTitle={toTitle} />
        {!confined && <Password onNotice={setNotice} />}
        {!confined && <SingleSignOn toTitle={toTitle} />}
      </div>
      {codes && (
        <ShowOnceDialog
          title="Your recovery codes"
          description="Each code signs you in once if you lose your authenticator. Earlier codes no longer work."
          lines={codes}
          kind="recovery-codes"
          listLabel="Recovery codes"
          filename="ledger-recovery-codes.txt"
          returnFocusId={TITLE}
          onDone={() => setCodes(null)}
        />
      )}
    </section>
  )
}

function TwoFactor({ onCodes, toTitle }: { onCodes: (codes: string[]) => void; toTitle: () => void }) {
  const qc = useQueryClient()
  const turnedOff = useRef(false)
  const status = useQuery({ queryKey: ['two-factor'], queryFn: () => apiFetch<TwoFactorStatus>(api('/auth/two-factor')) })
  const [open, setOpen] = useState<'enrol' | 'disable' | 'codes' | null>(null)
  const close = () => setOpen(null)
  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: ['two-factor'] }), qc.invalidateQueries({ queryKey: ['session'] })])
  const s = status.data
  return (
    <>
      <Panel
        icon={ShieldCheck}
        title="Two-factor"
        status={s && (s.enabled ? <Settled icon={ShieldCheck}>On</Settled> : <Off>Off</Off>)}
        actions={
          s &&
          (s.enabled ? (
            <>
              <Button variant="outline" onClick={() => setOpen('enrol')}>
                Replace authenticator
              </Button>
              <Button variant="outline" onClick={() => setOpen('codes')}>
                New recovery codes
              </Button>
              {!s.required && (
                <Button variant="outline" onClick={() => setOpen('disable')}>
                  Turn off two-factor
                </Button>
              )}
            </>
          ) : (
            <Button onClick={() => setOpen('enrol')}>Set up an authenticator</Button>
          ))
        }
      >
        <QueryState bare query={status} label="two-factor status" stamp="none">
          {(s) =>
            s.enabled ? (
              <div>
                <Facts
                  items={[
                    ['Authenticator app', s.enabled_at ? <>Since <InstantText value={s.enabled_at} wrap="whole-date" /></> : 'On'],
                    ['Recovery codes', `${s.recovery_codes_remaining} left`],
                  ]}
                />
                {s.required && <Hint>This Ledger requires two-factor, so it can’t be turned off.</Hint>}
              </div>
            ) : (
              <p className="text-sm">
                Signing in has no second step. An authenticator app adds one.
                {s.required && ' This Ledger requires it.'}
              </p>
            )
          }
        </QueryState>
      </Panel>
      {open === 'enrol' && s && (
        <EnrolmentSheet
          replacing={s.enabled}
          onClose={close}
          onEnabled={(c) => {
            close()
            onCodes(c)
            void refresh()
          }}
        />
      )}
      <SecondFactorDialog
        open={open === 'disable'}
        onOpenChange={(o) => !o && close()}
        title="Turn off two-factor authentication?"
        description="Signing in will no longer ask for a code, and your recovery codes stop working. You can set it up again at any time."
        confirmLabel="Turn off"
        check="It is not known whether two-factor was turned off: check this page before you try again."
        reread={refresh}
        onConfirm={async (factor) => {
          await apiFetch(api('/auth/two-factor'), { method: 'DELETE', json: factorBody(factor) })
          turnedOff.current = true
          await refresh()
        }}
        onCloseAutoFocus={(e) => {
          // The button that asked is gone with two-factor.
          if (!turnedOff.current) return
          turnedOff.current = false
          e.preventDefault()
          toTitle()
        }}
      />
      <SecondFactorDialog
        open={open === 'codes'}
        onOpenChange={(o) => !o && close()}
        title="Replace your recovery codes?"
        description="You get ten new codes, shown once. Every earlier code stops working at once."
        confirmLabel="Replace codes"
        check="It is not known whether your codes were replaced, and new ones cannot be shown again. Replace them again before you rely on a recovery code."
        reread={refresh}
        onConfirm={async (factor) => {
          const r = await apiFetch<RecoveryCodes>(api('/auth/two-factor/recovery-codes'), { method: 'POST', json: factorBody(factor) })
          onCodes(r.recovery_codes)
          await refresh()
        }}
      />
    </>
  )
}

/** The person's single-sign-on link. Shared by the cards: without a password it is the only way to sign in. */
const useLink = () => useQuery({ queryKey: ['oidc-link'], queryFn: () => apiFetch<OIDCLinkStatus>(api('/auth/oidc/link')) })

function Password({ onNotice }: { onNotice: (text: string | undefined) => void }) {
  const qc = useQueryClient()
  const me = useMe()
  useSaysMeUnread(!me.data)
  const link = useLink()
  const [open, setOpen] = useState(false)
  const at = me.data?.password_changed_at
  return (
    <>
      <Panel
        icon={KeyRound}
        title="Password"
        status={me.data && (at ? <Settled>Set</Settled> : <Off>Not set</Off>)}
        actions={
          me.data && (
            <Button
              variant="outline"
              onClick={() => {
                onNotice(undefined)
                setOpen(true)
              }}
            >
              {at ? 'Change password' : 'Set a password'}
            </Button>
          )
        }
      >
        <QueryState bare query={me} label="your account" stamp="none">
          {() =>
            at ? (
              <div>
                <Facts items={[['Changed', formatInstant(at)]]} />
                <Hint>Changing it signs out your other sessions.</Hint>
              </div>
            ) : (
              <p className="text-sm">{link.data?.linked ? 'You sign in with single sign-on only.' : 'You have no password to sign in with.'}</p>
            )
          }
        </QueryState>
      </Panel>
      {open && (
        <OwnPasswordSheet
          first={!at}
          onClose={() => setOpen(false)}
          onDone={(n) => {
            setOpen(false)
            void qc.invalidateQueries({ queryKey: ['me'] })
            void qc.invalidateQueries({ queryKey: ['sessions'] })
            onNotice(`Password ${at ? 'changed' : 'set'}. ${n === 0 ? 'No other sessions were open.' : n === 1 ? '1 other session was signed out.' : n + ' other sessions were signed out.'}`)
          }}
        />
      )}
    </>
  )
}

/**
 * Single sign-on: link or unlink the identity provider's account. The provider leg is a full-page
 * round trip; it comes back here with oidc=linked or oidc_error in the address (ADR-0033).
 */
function SingleSignOn({ toTitle }: { toTitle: () => void }) {
  const qc = useQueryClient()
  const search = useSearch({ strict: false }) as { oidc?: unknown; oidc_error?: unknown }
  const me = useMe()
  const status = useLink()
  const methods = useQuery(methodsQuery)
  const navigate = useNavigate()
  const [unlinking, setUnlinking] = useState(false)
  const unlinked = useRef(false)
  const link = useMutation({
    meta: { what: 'The link to single sign-on' },
    mutationFn: async () => {
      const r = await apiFetch<{ authorization_url: string }>(api('/auth/oidc/link'), { method: 'POST', json: { return_to: '/account/security' } })
      navigation.goTo(r.authorization_url)
    },
  })
  if (status.data && !status.data.configured) return null
  const outcome =
    typeof search.oidc_error === 'string'
      ? { error: true, text: oidcErrorMessage(search.oidc_error) }
      : search.oidc === 'linked'
        ? { error: false, text: 'Your single-sign-on account is linked.' }
        : null
  // Off only for what is known here. When either answer is missing the button stays on, and the server's own check decides.
  const only = methods.data?.password.enabled === false ? 'Password sign-in is turned off on this Ledger, so this is your only way to sign in.' : me.data?.password_changed_at === null ? 'Set a password first: this is your only way to sign in.' : undefined
  const s = status.data
  return (
    <>
      <Panel
        icon={Link2}
        title="Single sign-on"
        status={s && (s.linked ? <Settled icon={Link2}>Linked</Settled> : <Off>Not linked</Off>)}
        actions={
          s &&
          (s.linked ? (
            <Button variant="outline" disabled={only !== undefined} aria-describedby={only ? 'unlink-why' : undefined} onClick={() => setUnlinking(true)}>
              Unlink
            </Button>
          ) : (
            <Button onClick={() => link.mutate()} disabled={link.isPending}>
              {link.isPending ? 'Starting…' : 'Link single sign-on'}
            </Button>
          ))
        }
      >
        {outcome?.error && <FormError message={outcome.text} />}
        {outcome && !outcome.error && (
          <p role="status" className="text-sm">
            {outcome.text}
          </p>
        )}
        <QueryState bare query={status} label="single sign-on status" stamp="none">
          {(s) =>
            s.linked ? (
              <div>
                <Facts
                  items={[
                    ['Provider', s.provider ?? 'The identity provider'],
                    ...(s.email ? [['Account', s.email] as [string, string]] : []),
                    ['Linked', formatInstant(s.created_at)],
                  ]}
                />
                {only && <Hint id="unlink-why">{only}</Hint>}
              </div>
            ) : (
              <p className="text-sm">Link your account to sign in with {s.provider ?? 'the identity provider'}.</p>
            )
          }
        </QueryState>
        <FormError message={link.error?.message} />
      </Panel>
      <ConfirmDialog
        open={unlinking}
        onOpenChange={setUnlinking}
        title="Unlink single sign-on?"
        description="You will no longer be able to sign in through the identity provider. You need another sign-in method."
        confirmLabel="Unlink"
        check="It is not known whether single sign-on was unlinked: check this page before you try again."
        reread={() => qc.invalidateQueries({ queryKey: ['oidc-link'] })}
        onCloseAutoFocus={(e) => {
          // The Unlink button is gone with the link.
          if (!unlinked.current) return
          unlinked.current = false
          e.preventDefault()
          toTitle()
        }}
        onConfirm={async () => {
          await apiFetch(api('/auth/oidc/link'), { method: 'DELETE' })
          unlinked.current = true
          await qc.invalidateQueries({ queryKey: ['oidc-link'] })
          // The earlier link outcome no longer describes the account.
          await navigate({ to: '/account/security', search: {}, replace: true })
        }}
      />
    </>
  )
}
