import { CircleOff, Link2, ShieldCheck } from 'lucide-react'
import { useNow, RelativeTime } from '@/components/relative-time'
import { Settled, Sub } from '@/components/records'
import { formatInstant } from '@/lib/format'

/** Said by every form here whose save the server guards with a recent sign-in. */
export const CONFIRM = 'Saving asks you to confirm it is you, unless you signed in recently.'

// Off and Not linked are quiet, not warnings: neither is an error.
export const TwoFactor = ({ on }: { on: boolean }) => (on ? <Settled icon={ShieldCheck}>On</Settled> : <Settled icon={CircleOff} off>Off</Settled>)
export const SingleSignOn = ({ on }: { on: boolean }) => (on ? <Settled icon={Link2}>Linked</Settled> : <Settled icon={CircleOff} off>Not linked</Settled>)

/** The latest recorded sign-in: how long ago with the full time under it, and after a week the full time alone. */
export function LastSignIn({ at }: { at: string | null }) {
  const now = useNow()
  if (!at) return <span className="text-muted-foreground">Never signed in</span>
  if (now - Date.parse(at) >= 7 * 86_400_000) return <span className="tabular-nums">{formatInstant(at)}</span>
  return (
    <>
      <span className="block tabular-nums">
        <RelativeTime value={at} className="!whitespace-normal" />
      </span>
      <Sub>{formatInstant(at)}</Sub>
    </>
  )
}
