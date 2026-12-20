import { BadRequestException, Injectable } from '@nestjs/common'
import { CittatiBiService, type BiRow } from './cittati-bi.service'

// Trips done, as GPS-tracked by Cittati, for the cycle-time review (transit-line/cycle-map).
// Fields and their quirks: docs/integrations/cittati/README.md → FT_ViagensBI.

export interface CittatiTrip {
  day:        string          // operational day, YYYY-MM-DD
  line:       string
  direction:  'OUTBOUND' | 'INBOUND'
  departure:  string          // HH:MM, Cuiabá wall clock
  minutes:    number
  vehicle:    string
  driver:     string
  startPoint: string
  endPoint:   string
  reason:     string | null   // `motivo` set by the operator
}

// Every trip of the timetable, run or not, for the line demand review (transit/demand-review).
// Times are minutes from midnight of the trip's own operational day (`day`): after-midnight ends
// come as 1440+.
export interface CittatiDemandTrip {
  id:           string          // idResumoViagem
  day:          string          // operational day, YYYY-MM-DD
  line:         string
  direction:    'OUTBOUND' | 'INBOUND'
  vehicle:      string          // '' when the BI has none
  slot:         string          // posicao (timetable slot)
  route:        string          // nomeAtendimento: the direction's name within its route
  endPoint:     string
  plannedStart: number | null
  plannedEnd:   number | null
  start:        number | null
  end:          number | null
  done:         boolean         // viagemRealizada
  extra:        boolean         // viagemExtra
  reason:       string | null   // motivo
}

const MAX_DAYS = 31
const DAY_MS   = 86_400_000

@Injectable()
export class CittatiTripsSource {
  constructor(private readonly bi: CittatiBiService) {}

  async companies(): Promise<string[]> {
    const rows = await this.bi.query('FT_ViagensBI', {
      company: { column: 'nomeEmpresa' },
      n:       { measure: '_Previstos' },
    })
    return rows.map(r => String(r.company ?? '').trim()).filter(Boolean).sort()
  }

  // trips on the timetable per company and operational day (YYYY-MM-DD, both included)
  async plannedCounts(from: string, to: string): Promise<{ company: string; day: string; trips: number }[]> {
    const start = parseDay(from)
    const end   = parseDay(to)
    if (!start || !end || end < start) throw new BadRequestException('Período inválido')
    const rows = await this.bi.query('FT_ViagensBI', {
      company: { column: 'nomeEmpresa' },
      day:     { column: 'Data_Sem_Hora' },
      n:       { measure: '_Previstos' },
    }, [
      { column: 'Data', op: '>=', value: start },
      { column: 'Data', op: '<',  value: new Date(end.getTime() + DAY_MS) },
    ])
    return rows.flatMap(r => {
      const day = isoDay(String(r.day ?? ''))
      return day ? [{ company: String(r.company ?? '').trim(), day, trips: Number(r.n ?? 0) }] : []
    })
  }

  // from/to: YYYY-MM-DD, both included
  async trips(company: string, from: string, to: string): Promise<CittatiTrip[]> {
    const start = parseDay(from)
    const end   = parseDay(to)
    if (!company) throw new BadRequestException('Informe a empresa')
    if (!start || !end || end < start) throw new BadRequestException('Período inválido')
    if ((end.getTime() - start.getTime()) / DAY_MS + 1 > MAX_DAYS) throw new BadRequestException(`Período máximo de ${MAX_DAYS} dias`)

    const rows = await this.bi.query('FT_ViagensBI', {
      id:        { column: 'idResumoViagem' },
      day:       { column: 'Data_Sem_Hora' },
      line:      { column: 'numeroLinha' },
      direction: { column: 'Sentido' },
      vehicle:   { column: 'prefixo' },
      driver:    { column: 'matriculaMotorista' },
      startPoint: { column: 'nomePontoTP' },
      endPoint:  { column: 'nomePontoTS' },
      started:   { column: 'realizadoTP' },
      ended:     { column: 'realizadoTS' },
      reason:    { column: 'motivo' },
      hardware:  { column: 'problemaHardware' },
    }, [
      { column: 'nomeEmpresa',     in: [company] },
      { column: 'viagemRealizada', in: ['Sim'] },
      // Data is the operational day at UTC midnight
      { column: 'Data', op: '>=', value: start },
      { column: 'Data', op: '<',  value: new Date(end.getTime() + DAY_MS) },
    ])

    return byTrip(rows).flatMap(r => {
      const trip = toTrip(r)
      return trip ? [trip] : []
    })
  }

  // every trip of the operational days from/to (YYYY-MM-DD, both included): done, missed
  // (omissões) and extra, with planned and actual times — the demand review reconciles each
  // boarding against them
  async demandTrips(company: string, from: string, to: string): Promise<CittatiDemandTrip[]> {
    const start = parseDay(from)
    const end   = parseDay(to)
    if (!company) throw new BadRequestException('Informe a empresa')
    if (!start || !end || end < start) throw new BadRequestException('Período inválido')
    if ((end.getTime() - start.getTime()) / DAY_MS + 1 > MAX_DAYS) throw new BadRequestException(`Período máximo de ${MAX_DAYS} dias`)

    const rows = await this.bi.query('FT_ViagensBI', {
      id:           { column: 'idResumoViagem' },
      day:          { column: 'Data_Sem_Hora' },
      line:         { column: 'numeroLinha' },
      direction:    { column: 'Sentido' },
      vehicle:      { column: 'prefixo' },
      slot:         { column: 'posicao' },
      route:        { column: 'nomeAtendimento' },
      endPoint:     { column: 'nomePontoTS' },
      plannedStart: { column: 'previstoTP' },
      plannedEnd:   { column: 'previstoTS' },
      started:      { column: 'realizadoTP' },
      ended:        { column: 'realizadoTS' },
      done:         { column: 'viagemRealizada' },
      extra:        { column: 'viagemExtra' },
      reason:       { column: 'motivo' },
    }, [
      { column: 'nomeEmpresa', in: [company] },
      { column: 'Data', op: '>=', value: start },
      { column: 'Data', op: '<',  value: new Date(end.getTime() + DAY_MS) },
    ])

    return byTrip(rows).flatMap(r => {
      const trip = toDemandTrip(r)
      return trip ? [trip] : []
    })
  }
}

// The BI answers one row per distinct combination of the selected columns: a trip with two
// values in a column (two `motivo`, seen 2026-12-16 on Vpar's 800) comes twice. One row per
// idResumoViagem, the reasons joined.
function byTrip(rows: BiRow[]): BiRow[] {
  const out = new Map<string, BiRow>()
  rows.forEach((r, i) => {
    // a row without an id is kept on its own
    const id   = r.id == null || r.id === '' ? `#${i}` : String(r.id)
    const seen = out.get(id)
    if (!seen) { out.set(id, { ...r }); return }
    const reasons = [seen.reason, r.reason].map(v => String(v ?? '').trim()).filter(Boolean)
    seen.reason = [...new Set(reasons)].join(' / ') || null
  })
  return [...out.values()]
}

function toDemandTrip(r: BiRow): CittatiDemandTrip | null {
  const direction = String(r.direction ?? '').toUpperCase()
  const day       = isoDay(String(r.day ?? ''))
  if (!day || r.id == null || (direction !== 'IDA' && direction !== 'VOLTA')) return null
  // epoch ms holding the local wall clock written as UTC: minutes from the day's UTC midnight
  const midnight = new Date(`${day}T00:00:00Z`).getTime()
  const minutes  = (v: unknown): number | null => (v == null || v === '' ? null : Math.round((Number(v) - midnight) / 60_000))
  const reason   = String(r.reason ?? '').trim()
  return {
    id:           String(r.id),
    day,
    line:         String(r.line ?? '').trim(),
    direction:    direction === 'IDA' ? 'OUTBOUND' : 'INBOUND',
    vehicle:      String(r.vehicle ?? '').trim(),
    slot:         String(r.slot ?? '').trim(),
    route:        String(r.route ?? '').trim(),
    endPoint:     String(r.endPoint ?? '').trim(),
    plannedStart: minutes(r.plannedStart),
    plannedEnd:   minutes(r.plannedEnd),
    start:        minutes(r.started),
    end:          minutes(r.ended),
    done:         String(r.done ?? '').toLowerCase() === 'sim',
    extra:        String(r.extra ?? '').toLowerCase() === 'sim',
    reason:       reason || null,
  }
}

function toTrip(r: BiRow): CittatiTrip | null {
  const direction = String(r.direction ?? '').toUpperCase()
  const started   = Number(r.started)
  const ended     = Number(r.ended)
  const day       = isoDay(String(r.day ?? ''))
  if (Number(r.hardware) === 1 || !day || r.started == null || r.ended == null) return null
  if (direction !== 'IDA' && direction !== 'VOLTA') return null
  const minutes = Math.round((ended - started) / 60_000)
  if (!(minutes > 0)) return null
  const reason = String(r.reason ?? '').trim()
  return {
    day,
    line:       String(r.line ?? '').trim(),
    direction:  direction === 'IDA' ? 'OUTBOUND' : 'INBOUND',
    // epoch ms holding the local wall clock written as UTC: read it with no offset
    departure:  new Date(started).toISOString().slice(11, 16),
    minutes,
    vehicle:    String(r.vehicle ?? '').trim(),
    driver:     String(r.driver ?? '').trim(),
    startPoint: String(r.startPoint ?? '').trim(),
    endPoint:   String(r.endPoint ?? '').trim(),
    reason:     reason || null,
  }
}

function parseDay(s: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s ?? '')) return null
  const d = new Date(`${s}T00:00:00Z`)
  return isNaN(d.getTime()) ? null : d
}

// Data_Sem_Hora: dd/mm/yyyy
function isoDay(s: string): string | null {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})/.exec(s.trim())
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null
}
