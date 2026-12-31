import { describe, expect, it } from 'vitest'
import { planLineChanges, readGenerationLog, type ChangePlan, type ChangePlanLine, type LineGeneration } from './plan-changes.utils'

const oso  = (id: string, notes: string | null = null) => ({ id, approvalRef: id, status: 'APPROVED', notes })
const line = (lineId: string, extra: Partial<ChangePlanLine> = {}): ChangePlanLine =>
  ({ lineId, isDrifted: false, summary: { fleetSize: 5, dailyKm: 100 }, line: { code: lineId, name: `Linha ${lineId}` }, lineSchedule: oso(`${lineId}S01`), ...extra })
const plan = (lines: ChangePlanLine[], departures: Record<string, number[]>): ChangePlan =>
  ({ lines, trips: Object.entries(departures).flatMap(([lineId, d]) => d.map(departureMinutes => ({ lineId, routeId: `r${lineId}`, departureMinutes }))) })
const none = new Map<string, LineGeneration>()

describe('planLineChanges', () => {
  const previous = plan([line('301'), line('410')], { 301: [300, 360, 420], 410: [300] })

  it('leaves out the lines with the same OSO and departures, whatever the trips\' order', () => {
    expect(planLineChanges(plan([line('301'), line('410')], { 301: [420, 300, 360], 410: [300] }), previous, none)).toEqual([])
  })

  it('finds a drifted line before its OSO is made', () => {
    const current = plan([line('301', { isDrifted: true }), line('410')], { 301: [300, 400], 410: [300] })
    expect(planLineChanges(current, previous, none)).toMatchObject([
      { code: '301', before: { trips: 3, approvalRef: '301S01' }, after: { trips: 2, approvalRef: '301S01' }, osoPending: true, notes: null },
    ])
  })

  it('still finds it once the new OSO is pinned, with its description', () => {
    const current = plan([line('301', { lineSchedule: oso('301S02', 'Redução no entrepico') }), line('410')], { 301: [300, 400], 410: [300] })
    expect(planLineChanges(current, previous, none)).toMatchObject([
      { code: '301', before: { approvalRef: '301S01' }, after: { approvalRef: '301S02' }, osoPending: false, notes: 'Redução no entrepico' },
    ])
  })

  it('doesn\'t show the previous OSO\'s description as the change\'s', () => {
    const pinned  = { lineSchedule: oso('301S01', 'Motivo antigo') }
    const current = plan([line('301', { ...pinned, isDrifted: true })], { 301: [300] })
    expect(planLineChanges(current, plan([line('301', pinned)], { 301: [300, 360] }), none)[0].notes).toBeNull()
  })

  it('lists lines that entered and left the plan', () => {
    const current = plan([line('301'), line('99')], { 301: [300, 360, 420], 99: [500] })
    const changes = planLineChanges(current, previous, none)
    expect(changes.map(c => c.code)).toEqual(['99', '410'])
    expect(changes[0].before).toBeNull()
    expect(changes[1].after).toBeNull()
  })
})

describe('readGenerationLog', () => {
  const goal = (splits: number[]) => ({ kind: 'KM_REDUCE', amount: 0.5, splits }) as any

  it('tells the adherence suggestion from a goal asked for', () => {
    expect(readGenerationLog({ goal: goal([6, 8]), fromAdherence: true })).toMatchObject({ fromAdherence: true, goal: { kind: 'KM_REDUCE', amount: 0.5 } })
    // analyzed again: the band limits stay, the cuts are the goal's own
    expect(readGenerationLog({ goal: goal([6, 8]), fromAdherence: false }).fromAdherence).toBe(false)
  })

  it('reads the logs from before the flag by their band limits', () => {
    expect(readGenerationLog({ goal: goal([6, 8]) }).fromAdherence).toBe(true)
    expect(readGenerationLog({ goal: goal([]) }).fromAdherence).toBe(false)
    expect(readGenerationLog(null)).toEqual({ trips: null, goal: null, fromAdherence: false, changes: [] })
  })
})
