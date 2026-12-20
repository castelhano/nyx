import 'dotenv/config'
import { writeFileSync, mkdirSync, readFileSync, existsSync } from 'fs'
import { join } from 'path'
import { PrismaClient } from '@prisma/client'
import { PrismaPg } from '@prisma/adapter-pg'

// Snapshots the transit cadastro domain — TransitLocality, DayType, IntervalType, Scope,
// ScopeOperator, TransitLine, TransitRoute, RouteLocality, LineGroup — plus the transit
// Settings rows (transit.general/planning/schedule, the generic core Settings table —
// see apps/api/prisma/schema/core.prisma) — keyed by natural keys (code, not id) so it
// survives a `prisma migrate reset` and imports cleanly on any machine. Run after making
// cadastro edits in the app; commit the resulting fixture so the other machine can
// `pnpm db:import-transit` it back.
//
// Settings is shared across domains (e.g. core's password-policy lives in the same
// table), so only the transit.* keys are exported — never the whole table.
const TRANSIT_SETTINGS_KEYS = ['transit.general', 'transit.planning', 'transit.crew', 'transit.crewCost', 'transit.roster']
// keys whose Settings.scope is a transit Scope.id (not a branchId) — see BaseSettingsService
const SCOPE_KEYED_SETTINGS = new Set(['transit.planning', 'transit.crew', 'transit.crewCost'])
// settings fields pointing at an IntervalType — exported as its code, not portable as an id
const INTERVAL_TYPE_POINTERS: Record<string, string> = {
  'transit.general': 'defaultIntervalTypeId',
  'transit.crew':    'mealBreakIntervalTypeId',
}

const adapter  = new PrismaPg({ connectionString: process.env.DATABASE_URL! })
const prisma   = new PrismaClient({ adapter })

const FIXTURE_PATH = join(__dirname, 'fixtures', 'transit.json')

// Scope.logoUrl points at a file under apps/api/uploads/, which is gitignored —
// embed the file's bytes in the fixture so the logo survives a commit + import
// on another machine.
function readLogo(logoUrl: string | null): { path: string; data: string } | null {
  if (!logoUrl || !logoUrl.startsWith('/api/uploads/')) return null
  const relPath  = logoUrl.replace('/api/uploads/', '')
  const filePath = join(__dirname, '..', 'uploads', relPath)
  if (!existsSync(filePath)) return null
  return { path: relPath, data: readFileSync(filePath).toString('base64') }
}

async function main() {
  const [localities, dayTypes, intervalTypes, scopes, lines, routes, routeLocalities, lineGroups, settings] = await Promise.all([
    prisma.transitLocality.findMany({ orderBy: { code: 'asc' } }),
    prisma.dayType.findMany({ orderBy: { code: 'asc' } }),
    prisma.intervalType.findMany({ orderBy: { code: 'asc' } }),
    prisma.scope.findMany({
      include: { operators: { include: { branch: { select: { taxId: true } } } } },
      orderBy: { name: 'asc' },
    }),
    prisma.transitLine.findMany({
      include: { scope: { select: { name: true } }, parentLine: { select: { code: true } }, operators: { select: { branchId: true } } },
      orderBy: { code: 'asc' },
    }),
    prisma.transitRoute.findMany({
      include: {
        line:                { select: { code: true } },
        originLocality:      { select: { code: true } },
        destinationLocality: { select: { code: true } },
        homeDepot:           { select: { code: true } },
      },
      orderBy: [{ lineId: 'asc' }, { direction: 'asc' }],
    }),
    prisma.routeLocality.findMany({
      include: {
        route:    { select: { line: { select: { code: true } }, direction: true, name: true, ordinal: true } },
        locality: { select: { code: true } },
      },
      orderBy: [{ routeId: 'asc' }, { sequence: 'asc' }],
    }),
    prisma.lineGroup.findMany({
      include: { branch: { select: { taxId: true } }, lines: { include: { line: { select: { code: true } } } } },
      orderBy: { name: 'asc' },
    }),
    prisma.settings.findMany({ where: { key: { in: TRANSIT_SETTINGS_KEYS } } }),
  ])

  // branch-scoped settings store `scope` as a branchId — resolve to taxId for portability,
  // same as ScopeOperator/LineGroup above. SCOPE_KEYED_SETTINGS store a transit Scope.id
  // instead — resolved to the (unique) Scope name.
  // TransitLocality.depot.operators holds branchIds too
  const depotBranchIds = localities.flatMap(l => (l.depot as { operators?: string[] } | null)?.operators ?? [])
  const branchIds  = [
    ...settings.filter(s => !SCOPE_KEYED_SETTINGS.has(s.key)).map(s => s.scope).filter(s => s !== 'global'),
    ...depotBranchIds,
    ...lines.flatMap(l => l.operators.map(o => o.branchId)),
  ]
  const branches   = branchIds.length
    ? await prisma.branch.findMany({ where: { id: { in: branchIds } }, select: { id: true, taxId: true } })
    : []
  const branchTaxIdById = new Map(branches.map(b => [b.id, b.taxId]))
  const scopeNameById   = new Map(scopes.map(s => [s.id, s.name]))
  const intervalTypeCodeById = new Map(intervalTypes.map(i => [i.id, i.code]))

  const fixture = {
    exportedAt: new Date().toISOString(),
    localities: localities.map(l => ({
      code: l.code, abbr: l.abbr, name: l.name, lat: l.lat, lng: l.lng,
      isDepot: l.isDepot, notes: l.notes, snapInfo: l.snapInfo, externalCodes: l.externalCodes,
      depot: l.depot
        ? { ...(l.depot as Record<string, unknown>), operators: ((l.depot as { operators?: string[] }).operators ?? []).map(id => branchTaxIdById.get(id) ?? null).filter(Boolean) }
        : null,
    })),
    dayTypes: dayTypes.map(d => ({
      code: d.code, name: d.name, description: d.description, pattern: d.pattern, priority: d.priority, sortOrder: d.sortOrder,
    })),
    intervalTypes: intervalTypes.map(i => ({
      code: i.code, name: i.name, isPaid: i.isPaid, minMinutes: i.minMinutes, maxMinutes: i.maxMinutes, notes: i.notes,
    })),
    scopes: scopes.map(s => ({
      name: s.name, description: s.description, serviceMetadata: s.serviceMetadata,
      logo: readLogo(s.logoUrl),
      operators: s.operators.map(o => ({ branchTaxId: o.branch.taxId, abbr: o.abbr, share: o.share, isControlled: o.isControlled })),
    })),
    lines: lines.map(l => ({
      code: l.code, name: l.name, type: l.type, isActive: l.isActive,
      scopeName: l.scope?.name ?? null, parentLineCode: l.parentLine?.code ?? null,
      notes: l.notes, metrics: l.metrics, vehicleTypes: l.vehicleTypes, externalCodes: l.externalCodes,
      operatorTaxIds: l.operators.map(o => branchTaxIdById.get(o.branchId) ?? null).filter(Boolean),
    })),
    routes: routes.map(r => ({
      lineCode: r.line.code, direction: r.direction, ordinal: r.ordinal, name: r.name,
      originCode: r.originLocality.code, destinationCode: r.destinationLocality.code,
      isActive: r.isActive, isPrimary: r.isPrimary, color: r.color, homeDepotCode: r.homeDepot?.code ?? null,
    })),
    // routeName is informational only (helps eyeballing the fixture) — routeOrdinal is
    // the actual matching key, since name isn't guaranteed unique per (lineCode, direction)
    routeLocalities: routeLocalities.map(rl => ({
      lineCode: rl.route.line.code, direction: rl.route.direction, routeOrdinal: rl.route.ordinal, routeName: rl.route.name, sequence: rl.sequence,
      localityCode: rl.locality?.code ?? null, lat: rl.lat, lng: rl.lng,
      deltaMinutes: rl.deltaMinutes, deltaKm: rl.deltaKm, deltaSource: rl.deltaSource,
      geometry: rl.geometry, allowsCrewChange: rl.allowsCrewChange, allowsMealBreak: rl.allowsMealBreak, allowsVehicleStand: rl.allowsVehicleStand, allowsLineChange: rl.allowsLineChange,
      includeInOso: rl.includeInOso,
    })),
    lineGroups: lineGroups.map(g => ({
      name: g.name, branchTaxId: g.branch?.taxId ?? null, notes: g.notes,
      lineCodes: g.lines.map(l => l.line.code),
    })),
    settings: settings.map(s => {
      const value = { ...(s.value as Record<string, unknown>) }
      const pointer = INTERVAL_TYPE_POINTERS[s.key]
      if (pointer && typeof value[pointer] === 'string') {
        value[pointer] = intervalTypeCodeById.get(value[pointer]) ?? null
      }
      const scoped = s.scope !== 'global'
      return {
        key:         s.key,
        branchTaxId: scoped && !SCOPE_KEYED_SETTINGS.has(s.key) ? (branchTaxIdById.get(s.scope) ?? null) : null,
        scopeName:   scoped && SCOPE_KEYED_SETTINGS.has(s.key)  ? (scopeNameById.get(s.scope)   ?? null) : null,
        value,
      }
    }),
  }

  mkdirSync(join(__dirname, 'fixtures'), { recursive: true })
  writeFileSync(FIXTURE_PATH, JSON.stringify(fixture, null, 2))

  console.log(`Exported to ${FIXTURE_PATH}`)
  console.log(`  localities=${localities.length} dayTypes=${dayTypes.length} intervalTypes=${intervalTypes.length} scopes=${scopes.length}`)
  console.log(`  lines=${lines.length} routes=${routes.length} routeLocalities=${routeLocalities.length}`)
  console.log(`  lineGroups=${lineGroups.length} settings=${settings.length}`)
}

main()
  .catch(err => { console.error(err); process.exit(1) })
  .finally(() => prisma.$disconnect())
