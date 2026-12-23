import type { BankConnection } from './types'

/**
 * A bank that reads as disconnected only because its bank application is switched off (ADR-0066 point 8). Its stored
 * status is still active, so its balances still count (ADR-0112). The server reports no_provider for exactly these
 * connections, also with background refresh off; a bank the person disconnected never carries it.
 */
export const onlyApplicationOff = (c: Pick<BankConnection, 'status' | 'schedule'>) => c.status === 'disconnected' && c.schedule?.state === 'no_provider'
