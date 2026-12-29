export type Look = [name: string, icon: string, color: string, parent?: string]
export type By = 'user' | 'rule' | 'model' | 'asked' | 'waiting'
export type Row = [id: string, date: string, shop: string | null, title: string, category: string | null, labels: string[], amount: string, account: string, by: By, kind: string, branch: string, bank: string]

export const GROUPS: Record<string, Look>
export const CATEGORIES: Record<string, Look>
export const LABELS: Record<string, Look>
export const SHOPS: Record<string, string>
export const ROWS: Row[]
export const ICONS: Record<string, string>
export const LOGOS: Record<string, string>
/** What api.iconify.design answers for the icons of these tables. */
export function iconify(address: string): object
