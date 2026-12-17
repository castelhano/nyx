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

    return rows.flatMap(r => {
      const trip = toTrip(r)
      return trip ? [trip] : []
    })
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
