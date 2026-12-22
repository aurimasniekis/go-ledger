/** The current second factor a change to two-factor needs while it is on (decision D26-1a). */
export type CurrentFactor = { kind: 'totp' | 'recovery'; value: string }
export const emptyFactor: CurrentFactor = { kind: 'totp', value: '' }
export const FACTOR_FIELDS = ['current_code', 'current_recovery_code'] as const

export function factorBody(f: CurrentFactor) {
  return f.kind === 'totp' ? { current_code: f.value.trim() } : { current_recovery_code: f.value.trim() }
}

export function factorMissing(f: CurrentFactor) {
  return f.kind === 'totp' ? 'Enter the current 6-digit code from your authenticator.' : 'Enter one of your recovery codes.'
}
