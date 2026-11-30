import { describe, expect, it } from 'vitest'
import type { OsoCarro, OsoEvent, OsoTripEvent } from './oso-assembler'
import { buildKmDetail, computeCycleTimes } from './oso-summary'

const ida = (departureMinutes: number, arrivalMinutes: number, routeId = 'ida'): OsoTripEvent => ({
  kind: 'trip', tripId: `t${departureMinutes}`, routeId, lineId: 'l', direction: 'OUTBOUND', sheetDirection: 'OUTBOUND',
  departureMinutes, arrivalMinutes, originLocalityId: 'A', destinationLocalityId: 'M',
})
const volta = (departureMinutes: number, arrivalMinutes: number, routeId = 'volta'): OsoTripEvent => ({
  ...ida(departureMinutes, arrivalMinutes, routeId), direction: 'INBOUND', sheetDirection: 'INBOUND', originLocalityId: 'M', destinationLocalityId: 'A',
})
const reco = (at: number): OsoEvent => ({ kind: 'deadrun', id: `r${at}`, type: 'RETURN', departureMinutes: at, arrivalMinutes: at })
const interv = (from: number, to: number): OsoEvent => ({ kind: 'interval', id: `i${from}`, intervalTypeId: 't', departureMinutes: from, arrivalMinutes: to })
const displacement = (from: number, to: number): OsoEvent => ({ kind: 'deadrun', id: `d${from}`, type: 'DISPLACEMENT', departureMinutes: from, arrivalMinutes: to })
const carro = (events: OsoEvent[]): OsoCarro => ({
  blockId: 'b', blockNumber: 0, ordinal: 1, operatorLabel: 'VPAR', operatorFullName: null, leavesForOtherLine: false, comesFromOtherLine: false, events,
})
// a round trip starting at t: 40' ida, 5' folga, 40' volta — 90' to the next departure
const cycle = (t: number) => [ida(t, t + 40), volta(t + 45, t + 85)]

describe('computeCycleTimes', () => {
  it('measures each cycle up to the next departure', () => {
    expect(computeCycleTimes([carro([...cycle(0), ...cycle(90), ...cycle(180), ...cycle(270)])])).toEqual([90])
  })

  it('does not measure a cycle across a RECO or an INTERV', () => {
    const c = carro([
      ...cycle(0), ...cycle(90), ...cycle(180), reco(265),
      ...cycle(600), interv(685, 900), ...cycle(900), ...cycle(990), ...cycle(1080),
    ])
    expect(computeCycleTimes([c])).toEqual([90])
  })

  it('falls back to the mode of every sample when nothing reaches a cluster (R03)', () => {
    const r03 = carro([
      ida(300, 380), volta(385, 470), reco(471),
      ida(660, 740), volta(745, 830), reco(831),
      ida(1080, 1160), volta(1165, 1250), reco(1251),
    ])
    expect(computeCycleTimes([r03])).toEqual([170])
  })

  it('leaves a line with several routes per direction blank on the fallback (F01)', () => {
    const f01 = carro([ida(0, 40), volta(45, 85), ida(90, 130, 'ida2'), volta(135, 175)])
    expect(computeCycleTimes([f01])).toEqual([])
  })

  it('keeps no fallback when a cluster exists', () => {
    const c = carro([...cycle(0), ...cycle(90), ...cycle(180), ...cycle(270), reco(355), ...cycle(600), reco(685)])
    expect(computeCycleTimes([c])).toEqual([90])
  })

  it('measures a one-way leg plus its reserved return up to the next departure (308B)', () => {
    const oneWay = carro([
      ida(0, 43, 'b'), displacement(43, 60), ida(70, 113, 'b'), displacement(113, 130), ida(141, 184, 'b'), displacement(184, 200), ida(211, 254, 'b'), reco(254),
      volta(600, 634, 'bv'), displacement(634, 650), volta(660, 694, 'bv'), displacement(694, 710), volta(721, 755, 'bv'), displacement(755, 770), volta(781, 815, 'bv'), reco(815),
    ])
    expect(computeCycleTimes([oneWay])).toEqual([60, 70])
  })

  it('shows every line of the family, each with its own cap', () => {
    const child = (t: number, lineId: string): OsoTripEvent => ({ ...ida(t, t + 40, `${lineId}-ida`), lineId })
    const parent = carro([...[0, 90, 180, 270, 360, 450, 540].flatMap(cycle)])
    const sibling = carro([child(0, 'l2'), displacement(40, 55), child(60, 'l2'), displacement(100, 115), child(120, 'l2'), displacement(160, 175), child(180, 'l2')])
    expect(computeCycleTimes([parent, sibling])).toEqual([60, 90])
  })

  it('shows a line without any cycle by its loose legs (206C, A22C)', () => {
    const lone = (t: number, lineId: string): OsoTripEvent => ({ ...volta(t, t + 14, `${lineId}-v`), lineId })
    const feeders = [0, 30, 60].map(t => carro([lone(t, 'c'), reco(t + 14)]))
    const oneIda  = carro([{ ...ida(400, 445, 'x'), lineId: 'x' }, displacement(445, 460), ...cycle(464)])
    expect(computeCycleTimes(feeders)).toEqual([14])
    expect(computeCycleTimes([oneIda, carro([...cycle(0), ...cycle(90), ...cycle(180), ...cycle(270)])])).toEqual([64, 90])
  })
})

describe('buildKmDetail', () => {
  const leg = (lineId: string, direction: 'OUTBOUND' | 'INBOUND'): OsoTripEvent => ({ ...(direction === 'OUTBOUND' ? ida(0, 40) : volta(0, 40)), lineId })
  const ext: Record<string, Record<string, number>> = { p: { OUTBOUND: 21.99, INBOUND: 22.61 }, b: { OUTBOUND: 12.03, INBOUND: 12.22 }, c: { OUTBOUND: 10.67 } }
  const tripKm = (t: OsoTripEvent) => ext[t.lineId][t.direction]
  const operators = [{ operatorLabel: 'VPAR', trips: 44, fleet: 10, operatingMinutes: 0, km: 0 }]
  const repeat = <T>(n: number, f: () => T) => Array.from({ length: n }, f)

  it('closes the 308 + 308B sheet: ida + volta per viagem, reserved returns per distance', () => {
    const trips = [
      ...repeat(35, () => leg('p', 'OUTBOUND')), ...repeat(35, () => leg('p', 'INBOUND')),
      ...repeat(9, () => leg('b', 'OUTBOUND')), ...repeat(9, () => leg('b', 'INBOUND')),
    ]
    const returns = [...repeat(6, () => ({ lineId: 'b', km: 8.37 })), ...repeat(6, () => ({ lineId: 'b', km: 8.08 }))]
    const detail = buildKmDetail([{ id: 'p', code: '308' }, { id: 'b', code: '308B' }], trips, returns, tripKm, operators, () => 13.94)
    expect(detail.productive.map(r => [r.label, r.km, r.quantity, r.unit, r.total])).toEqual([
      ['Extensão produtiva 308', 44.6, 35, 'viagens', 1561],
      ['Extensão produtiva 308B', 24.25, 9, 'viagens', 218.25],
      ['Retorno reservado 308B', 8.37, 6, 'retornos', 50.22],
      ['Retorno reservado 308B', 8.08, 6, 'retornos', 48.48],
    ])
    expect(detail.productiveTotal).toBe(1877.95)
    expect(detail.ociosa).toEqual([{ label: 'Extensão ociosa VPAR', km: 13.94, quantity: 10, unit: 'carros', total: 139.4 }])
  })

  it('shows a line not running as many idas as voltas by direction (206C)', () => {
    const detail = buildKmDetail([{ id: 'c', code: '206C' }], [leg('c', 'OUTBOUND')], [], tripKm, operators, () => 0)
    expect(detail.productive).toEqual([{ label: 'Extensão produtiva 206C (ida)', km: 10.67, quantity: 1, unit: 'trechos', total: 10.67 }])
  })

  it('lumps reserved returns of many distances into one total (F01)', () => {
    const returns = [8, 9, 10].map(km => ({ lineId: 'p', km }))
    const detail = buildKmDetail([{ id: 'p', code: 'F01' }], [leg('p', 'OUTBOUND'), leg('p', 'INBOUND')], returns, tripKm, operators, () => 0)
    expect(detail.productive.at(-1)).toEqual({ label: 'Retorno reservado F01', km: null, quantity: 3, unit: 'retornos', total: 27 })
  })
})
