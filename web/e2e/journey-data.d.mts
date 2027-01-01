export const LEDGER_PORT: number
export const BANK_PORT: number
export const DEFERRAL_LEDGER_PORT: number
export const DEFERRAL_BANK_PORT: number
export const SPENDING_LEDGER_PORT: number
export const INCOME_LEDGER_PORT: number
export function incomeDates(now?: Date): { today: string; day: (n: number) => string; monthly: string[]; next: string }
export const COMMITMENTS_LEDGER_PORT: number
export const COMMITMENTS_BANK_PORT: number
export const A11Y_LEDGER_PORT: number
export const CHOOSE_LEDGER_PORT: number
export const PENDING_LEDGER_PORT: number
export function monthsBack(now?: Date): { back: (n: number) => string; number: (n: number) => number }
export const HOME_LEDGER_PORT: number
export const ASK_LEDGER_PORT: number
export const ASK_BANK_PORT: number
export const JOURNEY_USER: string
export declare const HOME_READER: string
export const JOURNEY_PASSWORD: string
export function journeyDates(now?: Date): { prevMonth: string; currentMonth: string; nextMonth: string; day: (d: number) => string; prevMonthName: string }
export function deferralDates(now?: Date): { month: string; monthName: string; laterMonth: string; laterMonthName: string; due: string; within: string; carried: string }
