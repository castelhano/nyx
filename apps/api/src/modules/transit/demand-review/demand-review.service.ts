import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common'
import type { Prisma } from '@prisma/client'
import { PrismaService } from '../../../prisma/prisma.service'
import { CittatiTripsSource, type CittatiDemandTrip } from '../../integrations/cittati/cittati-trips.source'
import { ProdataValidationsSource } from '../../integrations/prodata/prodata-validations.source'
import { LineService } from '../network/line/line.service'
import { demandOperator, DEMAND_OPERATORS, type DemandOperator } from './demand-operators'
import {
  applyDecisions, reconcile,
  type CalcDecision, type CalcTrip, type CalcValidation, type DemandReviewResult, type Direction,
} from './demand-review.calc'

// The line demand review (docs/architecture/transit/line-demand.md): reconciles an
// operator's days, keeps the result and the manual decisions, confirms each day into
// LineDemandDaily and averages confirmed days into a day type's demand.

const MAX_DAYS   = 31
const DAY_MS     = 86_400_000
// Prodata is read from D 00:00 up to this hour of D+1: after-midnight boardings of D's trips
const READ_UNTIL = '04:00:00'

export interface DecisionInput {
  validationIds: string[]
  action:        'TRIP' | 'LINE' | 'DISCARD'
  cittatiTripId?: string | null
  tripVehicle?:   string | null
  tripPlannedAt?: number | null
  lineCode?:      string | null
  direction?:     Direction | null
}

export interface ReviewListItem {
  id:          string
  day:         string
  status:      'DRAFT' | 'CONFIRMED'
  runAt:       string
  confirmedAt: string | null
  summary:     DemandReviewResult['summary']
  // boardings of the blocks: placed by a decision, discarded, still without one
  decided:     number
  discarded:   number
  pending:     number
}

@Injectable()
export class DemandReviewService {
  constructor(
    private readonly prisma:   PrismaService,
    private readonly cittati:  CittatiTripsSource,
    private readonly prodata:  ProdataValidationsSource,
    private readonly lines:    LineService,
  ) {}

  operators() {
    return DEMAND_OPERATORS.map(({ key, label, lines }) => ({ key, label, lines: lines ?? null }))
  }

  async list(operatorKey: string, from: string, to: string): Promise<ReviewListItem[]> {
    const op = this.operator(operatorKey)
    const [start, end] = range(from, to)
    const reviews = await this.prisma.demandReview.findMany({
      where:   { operator: op.key, day: { gte: start, lte: end } },
      include: { decisions: true },
      orderBy: { day: 'asc' },
    })
    return reviews.map(r => listItem(r))
  }

  // reads both sources once for the whole period and reconciles day by day; decisions are kept
  async run(operatorKey: string, days: string[]): Promise<ReviewListItem[]> {
    const op = this.operator(operatorKey)
    const sorted = [...new Set(days)].sort()
    if (sorted.length === 0) throw new BadRequestException('Escolha os dias')
    range(sorted[0], sorted[sorted.length - 1])

    const trips = await this.cittati.demandTrips(op.cittatiCompany, addDays(sorted[0], -1), addDays(sorted[sorted.length - 1], 1))
    const out: ReviewListItem[] = []
    for (const day of sorted) {
      const raw = await this.prodata.validations([op.prodataId], `${day} 00:00:00`, `${addDays(day, 1)} ${READ_UNTIL}`)
      const validations: CalcValidation[] = raw.map(v => ({
        id: v.id, t: minutesFrom(day, v.at), vehicle: v.vehicle, line: v.line, direction: v.direction,
      }))
      const result = reconcile(day, validations, tripsAround(day, trips), op.lines)
      const review = await this.prisma.demandReview.upsert({
        where:   { operator_day: { operator: op.key, day: asDate(day) } },
        create:  { operator: op.key, day: asDate(day), result: result as unknown as Prisma.InputJsonValue, runAt: new Date() },
        update:  { result: result as unknown as Prisma.InputJsonValue, runAt: new Date(), status: 'DRAFT', confirmedAt: null },
        include: { decisions: true },
      })
      out.push(listItem(review))
    }
    return out
  }

  async get(id: string) {
    const review = await this.find(id)
    const result = review.result as unknown as DemandReviewResult
    const decided = applyDecisions(result, review.decisions.map(toCalc))
    return {
      id:          review.id,
      operator:    review.operator,
      day:         isoOf(review.day),
      status:      review.status,
      runAt:       review.runAt.toISOString(),
      confirmedAt: review.confirmedAt?.toISOString() ?? null,
      result,
      decisions:   review.decisions.map((d, i) => ({ ...toCalc(d), id: d.id, stale: decided.stale.includes(i) })),
      decided:     { decided: decided.decided, discarded: decided.discarded, pending: decided.pending },
    }
  }

  // the client sends the day's full list: it replaces what was saved
  async saveDecisions(id: string, input: DecisionInput[]) {
    const review = await this.find(id)
    for (const d of input) {
      if (!Array.isArray(d.validationIds) || d.validationIds.length === 0) throw new BadRequestException('Decisão sem embarques')
      if (!['TRIP', 'LINE', 'DISCARD'].includes(d.action)) throw new BadRequestException('Decisão inválida')
      if (d.action !== 'DISCARD' && (!d.lineCode || !d.direction)) throw new BadRequestException('Decisão sem linha ou sentido')
    }
    await this.prisma.$transaction([
      this.prisma.demandReviewDecision.deleteMany({ where: { reviewId: review.id } }),
      this.prisma.demandReviewDecision.createMany({
        data: input.map(d => ({
          reviewId:      review.id,
          validationIds: d.validationIds.map(String),
          action:        d.action,
          cittatiTripId: d.action === 'TRIP' ? d.cittatiTripId ?? null : null,
          tripVehicle:   d.action === 'TRIP' ? d.tripVehicle ?? null : null,
          tripPlannedAt: d.action === 'TRIP' ? d.tripPlannedAt ?? null : null,
          lineCode:      d.action === 'DISCARD' ? null : d.lineCode ?? null,
          direction:     d.action === 'DISCARD' ? null : d.direction ?? null,
        })),
      }),
      // a change after confirming takes the day back to draft
      this.prisma.demandReview.update({ where: { id: review.id }, data: { status: 'DRAFT', confirmedAt: null } }),
    ])
    return this.get(review.id)
  }

  // writes the day's LineDemandDaily: automatic counts + decisions; boardings without a decision stay out
  async confirm(id: string) {
    const review  = await this.find(id)
    const result  = review.result as unknown as DemandReviewResult
    const decided = applyDecisions(result, review.decisions.map(toCalc))
    const lines   = await this.prisma.transitLine.findMany({ select: { id: true, code: true } })
    const byCode  = new Map(lines.map(l => [l.code, l.id]))

    const unknown = new Map<string, number>()
    const rows = new Map<string, { lineId: string; direction: Direction; hour: number; boardings: number; noGps: boolean }>()
    const only = demandOperator(review.operator)?.lines
    for (const c of decided.counts) {
      // a decision may send a boarding to another line of a company reviewed on some lines only
      if (only && !only.includes(c.line)) continue
      const lineId = byCode.get(c.line)
      if (!lineId) { unknown.set(c.line, (unknown.get(c.line) ?? 0) + c.n); continue }
      const key = `${lineId}|${c.direction}|${c.hour}|${c.noGps}`
      const row = rows.get(key)
      if (row) row.boardings += c.n
      else rows.set(key, { lineId, direction: c.direction, hour: c.hour, boardings: c.n, noGps: c.noGps })
    }

    await this.prisma.$transaction([
      this.prisma.lineDemandDaily.deleteMany({ where: { reviewId: review.id } }),
      this.prisma.lineDemandDaily.createMany({ data: [...rows.values()].map(r => ({ ...r, reviewId: review.id, day: review.day })) }),
      this.prisma.demandReview.update({ where: { id: review.id }, data: { status: 'CONFIRMED', confirmedAt: new Date() } }),
    ])
    return {
      boardings: [...rows.values()].reduce((s, r) => s + r.boardings, 0),
      pending:   decided.pending,
      unknownLines: [...unknown].map(([code, n]) => ({ code, n })).sort((a, b) => b.n - a.n),
    }
  }

  // average of the confirmed days, per line / direction / hour, divided by the days the line ran.
  // The lines are the operator's (those with boardings in its confirmed days); a line shared with
  // another operator (A07) also counts that operator's confirmed boardings of the same days, so
  // applying one operator never drops the other's part. A day with fewer companies confirmed than
  // the line has (LineOperator) comes out low: it's averaged all the same and reported (incomplete).
  async apply(operatorKey: string, dayTypeCode: string, days: string[]) {
    const op = this.operator(operatorKey)
    if (!dayTypeCode) throw new BadRequestException('Escolha o tipo de dia')
    const dayType = await this.prisma.dayType.findUnique({ where: { code: dayTypeCode }, select: { id: true } })
    if (!dayType) throw new BadRequestException('Tipo de dia não encontrado')
    if (days.length === 0) throw new BadRequestException('Escolha os dias')

    const own = await this.prisma.lineDemandDaily.findMany({
      where:    { day: { in: days.map(asDate) }, review: { operator: op.key, status: 'CONFIRMED' } },
      select:   { lineId: true },
      distinct: ['lineId'],
    })
    if (own.length === 0) throw new BadRequestException('Nenhum dia confirmado entre os escolhidos')
    const rows = await this.prisma.lineDemandDaily.findMany({
      where:  { day: { in: days.map(asDate) }, lineId: { in: own.map(r => r.lineId) }, review: { status: 'CONFIRMED' } },
      select: { lineId: true, day: true, direction: true, hour: true, boardings: true, review: { select: { operator: true } } },
    })

    const ran  = new Map<string, Set<string>>()
    // line → day → the companies confirmed on it
    const confirmed = new Map<string, Map<string, Set<string>>>()
    const sums = new Map<string, Map<string, Map<number, number>>>()
    for (const r of rows) {
      const day = isoOf(r.day)
      if (!ran.has(r.lineId)) ran.set(r.lineId, new Set())
      ran.get(r.lineId)!.add(day)
      const byDay = confirmed.get(r.lineId) ?? new Map<string, Set<string>>()
      byDay.set(day, (byDay.get(day) ?? new Set<string>()).add(r.review.operator))
      confirmed.set(r.lineId, byDay)
      const dirs = sums.get(r.lineId) ?? new Map<string, Map<number, number>>()
      const hours = dirs.get(r.direction) ?? new Map<number, number>()
      hours.set(r.hour, (hours.get(r.hour) ?? 0) + r.boardings)
      dirs.set(r.direction, hours)
      sums.set(r.lineId, dirs)
    }

    const updates = [...sums].map(([lineId, dirs]) => {
      const n = ran.get(lineId)!.size
      const demand: Record<string, Record<string, number>> = {}
      for (const [dir, hours] of dirs) {
        demand[dir] = {}
        for (const [hour, sum] of [...hours].sort((a, b) => a[0] - b[0])) demand[dir][String(hour)] = Math.round(sum / n)
      }
      return { lineId, demand }
    })
    const res = await this.lines.applyDemand(dayTypeCode, updates)
    const shared = await this.prisma.transitLine.findMany({
      where:   { id: { in: [...confirmed.keys()] } },
      select:  { id: true, code: true, _count: { select: { operators: true } } },
      orderBy: { code: 'asc' },
    })
    const incomplete = shared.flatMap(l => {
      const missing = [...confirmed.get(l.id)!].filter(([, ops]) => ops.size < l._count.operators).map(([day]) => day).sort()
      return missing.length ? [{ line: l.code, days: missing }] : []
    })
    return { ...res, days: new Set(rows.map(r => isoOf(r.day))).size, incomplete }
  }

  private operator(key: string): DemandOperator {
    const op = demandOperator(key)
    if (!op) throw new BadRequestException('Empresa inválida')
    return op
  }

  private async find(id: string) {
    const review = await this.prisma.demandReview.findUnique({ where: { id }, include: { decisions: { orderBy: { createdAt: 'asc' } } } })
    if (!review) throw new NotFoundException('Revisão não encontrada')
    return review
  }
}

// ── helpers ────────────────────────────────────────────────────────────────

type ReviewRow = Prisma.DemandReviewGetPayload<{ include: { decisions: true } }>

function listItem(r: ReviewRow): ReviewListItem {
  const result  = r.result as unknown as DemandReviewResult
  const applied = applyDecisions(result, r.decisions.map(toCalc))
  return {
    id:          r.id,
    day:         isoOf(r.day),
    status:      r.status,
    runAt:       r.runAt.toISOString(),
    confirmedAt: r.confirmedAt?.toISOString() ?? null,
    summary:     result.summary,
    decided:     applied.decided,
    discarded:   applied.discarded,
    pending:     applied.pending,
  }
}

function toCalc(d: ReviewRow['decisions'][number]): CalcDecision {
  return {
    validationIds: d.validationIds,
    action:        d.action,
    cittatiTripId: d.cittatiTripId,
    tripVehicle:   d.tripVehicle,
    tripPlannedAt: d.tripPlannedAt,
    lineCode:      d.lineCode,
    direction:     d.direction === 'CIRCULAR' ? null : d.direction,
  }
}

// Cittati trips of D-1, D and D+1, their times moved onto D's clock
function tripsAround(day: string, trips: CittatiDemandTrip[]): CalcTrip[] {
  const out: CalcTrip[] = []
  for (const t of trips) {
    const offset = dayIndex(t.day) - dayIndex(day)
    if (offset < -1 || offset > 1) continue
    const shift = (m: number | null) => (m == null ? null : m + offset * 1440)
    out.push({
      ...t,
      dayOffset:    offset,
      plannedStart: shift(t.plannedStart),
      plannedEnd:   shift(t.plannedEnd),
      start:        shift(t.start),
      end:          shift(t.end),
    })
  }
  return out
}

// 'YYYY-MM-DD HH:MM:SS' → minutes from midnight of day
function minutesFrom(day: string, at: string): number {
  const d = dayIndex(at.slice(0, 10)) - dayIndex(day)
  return d * 1440 + Number(at.slice(11, 13)) * 60 + Number(at.slice(14, 16))
}

const dayIndex = (iso: string) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / DAY_MS
const asDate   = (iso: string) => new Date(`${iso}T00:00:00Z`)
const isoOf    = (d: Date) => d.toISOString().slice(0, 10)

function addDays(iso: string, n: number): string {
  return isoOf(new Date(asDate(iso).getTime() + n * DAY_MS))
}

function range(from: string, to: string): [Date, Date] {
  const re = /^\d{4}-\d{2}-\d{2}$/
  if (!re.test(from ?? '') || !re.test(to ?? '') || to < from) throw new BadRequestException('Período inválido')
  if (dayIndex(to) - dayIndex(from) + 1 > MAX_DAYS) throw new BadRequestException(`Período máximo de ${MAX_DAYS} dias`)
  return [asDate(from), asDate(to)]
}
