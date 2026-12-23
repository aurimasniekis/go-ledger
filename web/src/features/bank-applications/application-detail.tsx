import type { ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Mono } from '@/components/mono'
import { Sub } from '@/components/records'
import { Sheet, SheetContent } from '@/components/sheet'
import { Facts } from '@/components/facts'
import { SOURCE_LABEL } from '@/features/settings/shared'
import type { SettingsSource } from '@/features/settings/types'
import { ComesFrom, ENVIRONMENT, KeyState, MODE, State, UsedBy, type Uses } from './shared'
import type { ManagedApplication } from './types'

/** Everything about one application, the parts the table leaves out included. A configured one is read-only and says where it is set. */
export function ApplicationDetail({
  a,
  shadowed,
  layer,
  uses,
  canWrite,
  focusInstead,
  onClose,
  onChange,
  onDisable,
}: {
  a: ManagedApplication
  shadowed: boolean
  layer: SettingsSource | undefined
  uses: Uses
  canWrite: boolean
  focusInstead: () => boolean
  onClose: () => void
  onChange: () => void
  onDisable: () => void
}) {
  const stored = a.source === 'api'
  const inUse = uses.count(a.name) > 0 && !shadowed
  const disable = canWrite && stored && a.enabled
  const change = canWrite && stored && !shadowed
  return (
    <Sheet open onOpenChange={(o) => !o && onClose()}>
      <SheetContent
        title={a.name}
        description={stored ? 'Bank application stored in Ledger' : 'Bank application set by the configuration'}
        focusInstead={focusInstead}
        footer={
          disable || change ? (
            <>
              {disable && <Button type="button" variant="outline" onClick={onDisable}>Disable</Button>}
              {change && <Button type="button" onClick={onChange}>Change</Button>}
            </>
          ) : undefined
        }
      >
        <Facts
          items={[
            [
              'State',
              <>
                <State a={a} shadowed={shadowed} />
                {shadowed && (
                  <Sub>
                    The configured application of the same name is used. When the name is free, this one is built only if its mode and environment match the connections that record the name (otherwise <Mono>adoption_refused</Mono>).
                  </Sub>
                )}
              </>,
            ],
            [
              'Mode',
              <>
                {MODE[a.mode]}
                <Sub>
                  {a.mode === 'app' ? 'An unrestricted production application.' : 'A restricted production application.'}{' '}
                  {a.account_access === 'all' ? 'It reaches every account you approve at the bank.' : 'It reaches only accounts linked to it at the provider.'} It does not mean sandbox.
                </Sub>
              </>,
            ],
            ['Environment', ENVIRONMENT[a.environment]],
            ['Application id', a.app_id ? <span className="font-mono text-xs">{a.app_id}</span> : <span className="text-muted-foreground">Set in the configuration, not shown here</span>],
            ...(stored ? [['API address', a.base_url ? <span className="font-mono text-xs">{a.base_url}</span> : 'The shared banking address'] as [string, ReactNode]] : []),
            ['Private key', <><KeyState a={a} /><Sub>The value is never shown</Sub></>],
            ...(a.public_key_sha256 ? [['Public key fingerprint', <><span className="font-mono text-xs">{a.public_key_sha256}</span><Sub>SHA-256. It tells which key this application holds.</Sub></>] as [string, ReactNode]] : []),
            [
              'Used by',
              <>
                <UsedBy a={a} shadowed={shadowed} uses={uses} />
                {inUse && stored && <Sub>It can’t be deleted while a connection uses it. Disable it instead.</Sub>}
                {shadowed && <Sub>Connections made with this stored application’s own mode and environment block deleting it</Sub>}
              </>,
            ],
            [
              'Comes from',
              <>
                <ComesFrom a={a} layer={layer} />
                {!stored && (
                  <Sub className="mt-1">
                    Defined by the {layer ? SOURCE_LABEL[layer] : 'configuration'} (<Mono>banking.enable_banking.{a.mode}</Mono>). It cannot be changed or deleted here; change it there and restart Ledger.
                  </Sub>
                )}
              </>,
            ],
          ]}
        />
      </SheetContent>
    </Sheet>
  )
}
