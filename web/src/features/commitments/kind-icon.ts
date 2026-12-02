import { Globe, HandCoins, Repeat, Server, Wrench, type LucideIcon } from 'lucide-react'

/** The icon box's icon for a commitment's kind (ADR-0096); an unknown or missing kind keeps the recurring icon. */
const KIND_ICON: Record<string, LucideIcon> = { server: Server, domain: Globe, subscription: Repeat, service: Wrench, debt_repayment: HandCoins }
export const kindIcon = (kind: string | null | undefined): LucideIcon => (kind && KIND_ICON[kind]) || Repeat
