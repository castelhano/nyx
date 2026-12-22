import { describe, expect, it } from 'vitest'
import type { PrismaService } from '../../../../prisma/prisma.service'
import type { DayTypeService } from '../day-type/day-type.service'
import { GtfsExportService } from './gtfs-export.service'

const OPERATOR = '00000000-0000-4000-8000-000000000001'
const UTIL     = { id: '00000000-0000-4000-8000-000000000002', code: 'U', name: 'UTIL', pattern: { type: 'weekdays', days: [1, 2, 3, 4, 5] } }
const FERIAS   = { id: '00000000-0000-4000-8000-000000000003', code: 'F', name: 'FERIAS', pattern: null }
const DAY_TYPES = [UTIL, FERIAS]

const plan = (id: string, dayTypeId: string, baseDayType: { pattern: unknown } | null) =>
  ({ id, dayTypeId, baseDayType, validFrom: new Date('2026-12-14T00:00:00.000Z'), validTo: null })

// one trip per plan, on the route named after it: the feed tells which plan was exported
function serviceWith(plans: ReturnType<typeof plan>[]) {
  const stop = (code: string, sequence: number) => ({
    sequence, deltaMinutes: sequence === 1 ? 0 : 10, geometry: { type: 'LineString', coordinates: [[-56, -15], [-56.01, -15.01]] },
    locality: { code, name: code, lat: -15, lng: -56 },
  })
  const prisma = {
    scopeOperator: { findUniqueOrThrow: async () => ({
      abbr: 'OP', branchId: 'branch', scopeId: 'scope',
      scope: { name: 'Scope', serviceMetadata: { agencyId: 'A', agencyUrl: 'https://a', agencyTimezone: 'America/Cuiaba' } },
    }) },
    dayType:      { findMany: async ({ where }: any) => DAY_TYPES.filter(d => where.id.in.includes(d.id)) },
    vehiclePlan:  { findMany: async ({ where }: any) => plans.filter(p => where.dayTypeId.in.includes(p.dayTypeId)) },
    vehicleBlock: { findMany: async ({ where }: any) => [{
      blockNumber: 1, branchId: 'branch',
      blockTrips: [{ trip: { routeId: where.vehiclePlanId, departureMinutes: 360, arrivalMinutes: 400, bundleId: null,
        route: { lineId: where.vehiclePlanId, originLocalityId: 'P1', destinationLocalityId: 'P2', line: { code: where.vehiclePlanId, parentLineId: null }, localities: [] } } }],
    }] },
    transitRoute: { findMany: async ({ where }: any) => where.id.in.map((id: string) => ({
      id, name: id, direction: 'OUTBOUND', line: { code: id, name: id, externalCodes: null }, localities: [stop('P1', 1), stop('P2', 2)],
    })) },
  }
  return new GtfsExportService(prisma as unknown as PrismaService, {} as DayTypeService)
}

const request = (dayTypeId: string) => ({
  scopeOperatorId: OPERATOR, periodStart: '2026-12-14', periodEnd: '2027-01-31', dayTypes: [{ id: dayTypeId, version: 1 }],
})

const resolve = (service: GtfsExportService, dayTypeId: string) => (service as any).resolve(request(dayTypeId))

describe('GtfsExportService plan choice', () => {
  const plans = [plan('util-plan', UTIL.id, null), plan('ferias-plan', FERIAS.id, { pattern: UTIL.pattern })]

  it('exports the vacation plan on its base day type\'s weekdays', async () => {
    const { feed, fileName } = await resolve(serviceWith(plans), FERIAS.id)
    expect(feed.report.blockers).toEqual([])
    expect(fileName).toBe('gtfs-OP-F001.zip')
    expect(feed.files.trips.rows.map((r: any) => r.route_id)).toEqual(['ferias-plan'])
    expect(feed.files.calendar.rows).toEqual([{
      service_id: 'OP_FERIAS_V001',
      monday: '1', tuesday: '1', wednesday: '1', thursday: '1', friday: '1', saturday: '0', sunday: '0',
      start_date: '20261214', end_date: '20270131',
    }])
  })

  it('keeps a patterned day type on its own plan', async () => {
    const { feed } = await resolve(serviceWith(plans), UTIL.id)
    expect(feed.files.trips.rows.map((r: any) => r.route_id)).toEqual(['util-plan'])
    expect(feed.files.calendar.rows[0].service_id).toBe('OP_UTIL_V001')
  })

  it('blocks when no plan of the day type is in force', async () => {
    const { feed } = await resolve(serviceWith([plans[0]]), FERIAS.id)
    expect(feed.report.blockers).toEqual(['FERIAS: nenhum plano em vigor em 2026-12-14.'])
  })
})
