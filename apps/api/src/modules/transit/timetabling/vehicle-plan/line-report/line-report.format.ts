import type { BandDirection } from './line-bands'

export const DIRECTION_LABEL: Record<BandDirection, string> = { OUTBOUND: 'Ida', INBOUND: 'Volta', CIRCULAR: 'Circular' }

export const number = (v: number, digits = 0) => v.toLocaleString('pt-BR', { minimumFractionDigits: digits, maximumFractionDigits: digits })
export const clock  = (m: number) => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
export const range  = (from: number, to: number, show: (v: number) => string, separator: string) => (from === to ? show(from) : `${show(from)}${separator}${show(to)}`)
// @db.Date: midnight UTC
export const date   = (d: Date) => d.toLocaleDateString('pt-BR', { timeZone: 'UTC' })
export const signed = (v: number) => (v === 0 ? '0' : `${v > 0 ? '+' : '−'}${number(Math.abs(v))}`)
