import 'dotenv/config'
import { readFileSync, writeFileSync, mkdirSync } from 'fs'
import { join, dirname } from 'path'
import { PrismaClient, Prisma } from '@prisma/client'
import { PrismaPg } from '@prisma/adapter-pg'

// Restores prisma/fixtures/transit.json written by transit-export.ts. Upserts by
// natural key, so it's safe to re-run. Requires prisma/seed-core.ts to have already
// run (ScopeOperator resolves branches by taxId).

const adapter  = new PrismaPg({ connectionString: process.env.DATABASE_URL! })
const prisma   = new PrismaClient({ adapter })

const FIXTURE_PATH = join(__dirname, 'fixtures', 'transit.json')

// Writes a fixture-embedded logo back to apps/api/uploads/ and returns the
// public /api/uploads/... URL to store on the Scope.
function writeLogo(logo: { path: string; data: string } | null): string | null {
  if (!logo) return null
  const filePath = join(__dirname, '..', 'uploads', logo.path)
  mkdirSync(dirname(filePath), { recursive: true })
  writeFileSync(filePath, Buffer.from(logo.data, 'base64'))
  return `/api/uploads/${logo.path}`
}

interface Fixture {
  // depot.operators as branch taxIds; depot/externalCodes absent in fixtures exported before them
  localities: Array<{ code: string; abbr: string | null; name: string; lat: number | null; lng: number | null; isDepot: boolean; notes: string | null; snapInfo: unknown; externalCodes?: unknown; depot?: { operators?: string[] } | null }>
  dayTypes: Array<{ code: string; name: string; description?: string | null; pattern: unknown; priority: number; sortOrder: number }>
  intervalTypes: Array<{ code: string; name: string; isPaid: boolean; minMinutes: number | null; maxMinutes: number | null; notes: string | null }>
  // osoConfig: fixtures exported before the rename to serviceMetadata
  scopes: Array<{ name: string; description: string | null; serviceMetadata?: unknown; osoConfig?: unknown; logo: { path: string; data: string } | null; operators: Array<{ branchTaxId: string; abbr: string; share: number; isControlled?: boolean }> }>
  lines: Array<{ code: string; name: string; type: string; isActive: boolean; scopeName: string | null; parentLineCode: string | null; notes: string | null; metrics: unknown; vehicleTypes?: unknown; externalCodes?: unknown; operatorTaxIds?: string[] }>
  routes: Array<{ lineCode: string; direction: string; ordinal: number; name: string; originCode: string; destinationCode: string; isActive: boolean; isPrimary: boolean; color?: string | null; homeDepotCode?: string | null }>
  routeLocalities: Array<{ lineCode: string; direction: string; routeOrdinal: number; routeName: string; sequence: number; localityCode: string | null; lat: number | null; lng: number | null; deltaMinutes: number | null; deltaKm: number | null; deltaSource: string; geometry: unknown; allowsCrewChange: boolean; allowsMealBreak?: boolean; allowsVehicleStand?: boolean; allowsLineChange?: boolean; includeInOso?: boolean }>
  lineGroups: Array<{ name: string; branchTaxId: string | null; notes: string | null; lineCodes: string[] }>
  // scopeName: SCOPE_KEYED_SETTINGS rows (keyed by transit Scope); absent in fixtures exported before it
  settings: Array<{ key: string; branchTaxId: string | null; scopeName?: string | null; value: Record<string, unknown> }>
}

const IMPORTABLE_SETTINGS_KEYS = new Set(['transit.general', 'transit.planning', 'transit.crew', 'transit.crewCost', 'transit.roster'])
// keys whose Settings.scope is a transit Scope.id (not a branchId) — see BaseSettingsService
const SCOPE_KEYED_SETTINGS = new Set(['transit.planning', 'transit.crew', 'transit.crewCost'])
// settings fields pointing at an IntervalType — the fixture carries its code
const INTERVAL_TYPE_POINTERS: Record<string, string> = {
  'transit.general': 'defaultIntervalTypeId',
  'transit.crew':    'mealBreakIntervalTypeId',
}

async function main() {
  const fixture = JSON.parse(readFileSync(FIXTURE_PATH, 'utf-8')) as Fixture
  console.log(`Importing fixture exported at ${(fixture as any).exportedAt ?? 'unknown'}`)

  // ── localities ──────────────────────────────────────────────────────────────
  const branchIdByTaxId = new Map((await prisma.branch.findMany({ select: { id: true, taxId: true } })).map(b => [b.taxId, b.id]))
  for (const l of fixture.localities) {
    const depot = l.depot
      ? { ...l.depot, operators: (l.depot.operators ?? []).map(taxId => branchIdByTaxId.get(taxId)).filter((id): id is string => !!id) }
      : undefined
    const data = {
      abbr: l.abbr, name: l.name, lat: l.lat, lng: l.lng, isDepot: l.isDepot, notes: l.notes,
      snapInfo:      l.snapInfo as Prisma.InputJsonValue,
      externalCodes: (l.externalCodes ?? undefined) as Prisma.InputJsonValue,
      depot:         depot as Prisma.InputJsonValue,
    }
    await prisma.transitLocality.upsert({ where: { code: l.code }, update: data, create: { code: l.code, ...data } })
  }
  const localityMap = new Map((await prisma.transitLocality.findMany({ select: { id: true, code: true } })).map(l => [l.code, l.id]))
  console.log(`  ✓ localities (${fixture.localities.length})`)

  // ── day types ───────────────────────────────────────────────────────────────
  for (const d of fixture.dayTypes) {
    await prisma.dayType.upsert({
      where:  { code: d.code },
      update: { name: d.name, description: d.description, pattern: d.pattern as Prisma.InputJsonValue, priority: d.priority, sortOrder: d.sortOrder },
      create: { code: d.code, name: d.name, description: d.description, pattern: d.pattern as Prisma.InputJsonValue, priority: d.priority, sortOrder: d.sortOrder },
    })
  }
  console.log(`  ✓ day types (${fixture.dayTypes.length})`)

  // ── interval types ──────────────────────────────────────────────────────────
  for (const i of fixture.intervalTypes) {
    await prisma.intervalType.upsert({
      where:  { code: i.code },
      update: { name: i.name, isPaid: i.isPaid, minMinutes: i.minMinutes, maxMinutes: i.maxMinutes, notes: i.notes },
      create: { code: i.code, name: i.name, isPaid: i.isPaid, minMinutes: i.minMinutes, maxMinutes: i.maxMinutes, notes: i.notes },
    })
  }
  const intervalTypeMap = new Map((await prisma.intervalType.findMany({ select: { id: true, code: true } })).map(i => [i.code, i.id]))
  console.log(`  ✓ interval types (${fixture.intervalTypes.length})`)

  // ── scopes + operators ──────────────────────────────────────────────────────
  const scopeMap = new Map<string, string>()
  for (const s of fixture.scopes) {
    const logoUrl = writeLogo(s.logo)
    const scope = await prisma.scope.upsert({
      where:  { name: s.name },
      update: { description: s.description, serviceMetadata: (s.serviceMetadata ?? s.osoConfig) as Prisma.InputJsonValue, logoUrl },
      create: { name: s.name, description: s.description, serviceMetadata: (s.serviceMetadata ?? s.osoConfig) as Prisma.InputJsonValue, logoUrl },
    })
    scopeMap.set(s.name, scope.id)

    for (const op of s.operators) {
      const branch = await prisma.branch.findUnique({ where: { taxId: op.branchTaxId } })
      if (!branch) {
        console.warn(`  ! filial ${op.branchTaxId} não encontrada — rode prisma/seed-core.ts antes`)
        continue
      }
      await prisma.scopeOperator.upsert({
        where:  { scopeId_branchId: { scopeId: scope.id, branchId: branch.id } },
        update: { abbr: op.abbr, share: op.share, isControlled: op.isControlled ?? true },
        create: { scopeId: scope.id, branchId: branch.id, abbr: op.abbr, share: op.share, isControlled: op.isControlled ?? true },
      })
    }
  }
  console.log(`  ✓ scopes (${fixture.scopes.length})`)

  // ── lines (two passes: create/update, then wire parentLineId) ─────────────────
  const lineMap = new Map<string, string>()
  for (const l of fixture.lines) {
    const scopeId = l.scopeName ? scopeMap.get(l.scopeName) : undefined
    const record = await prisma.transitLine.upsert({
      where:  { code: l.code },
      update: { name: l.name, type: l.type as any, isActive: l.isActive, scopeId, notes: l.notes, metrics: l.metrics as Prisma.InputJsonValue, vehicleTypes: (l.vehicleTypes ?? undefined) as Prisma.InputJsonValue, externalCodes: (l.externalCodes ?? undefined) as Prisma.InputJsonValue },
      create: { code: l.code, name: l.name, type: l.type as any, isActive: l.isActive, scopeId, notes: l.notes, metrics: l.metrics as Prisma.InputJsonValue, vehicleTypes: (l.vehicleTypes ?? undefined) as Prisma.InputJsonValue, externalCodes: (l.externalCodes ?? undefined) as Prisma.InputJsonValue },
    })
    lineMap.set(l.code, record.id)
    // operatorTaxIds absent in fixtures exported before LineOperator — leave the line's as they are
    if (l.operatorTaxIds) {
      const branchIds = l.operatorTaxIds.map(taxId => branchIdByTaxId.get(taxId)).filter((id): id is string => !!id)
      await prisma.lineOperator.deleteMany({ where: { lineId: record.id } })
      if (branchIds.length) await prisma.lineOperator.createMany({ data: branchIds.map(branchId => ({ lineId: record.id, branchId })) })
    }
  }
  for (const l of fixture.lines) {
    if (!l.parentLineCode) continue
    const childId  = lineMap.get(l.code)
    const parentId = lineMap.get(l.parentLineCode)
    if (!childId || !parentId) continue
    await prisma.transitLine.update({ where: { id: childId }, data: { parentLineId: parentId } })
  }
  console.log(`  ✓ lines (${fixture.lines.length})`)

  // ── routes ──────────────────────────────────────────────────────────────────
  const routeMap = new Map<string, string>() // `${lineCode}:${direction}:${ordinal}` — a line/direction can have multiple route variants
  for (const r of fixture.routes) {
    const lineId   = lineMap.get(r.lineCode)!
    const originId = localityMap.get(r.originCode)!
    const destId   = localityMap.get(r.destinationCode)!
    const homeDepotId = r.homeDepotCode ? localityMap.get(r.homeDepotCode) ?? null : null
    const existing = await prisma.transitRoute.findFirst({ where: { lineId, direction: r.direction as any, ordinal: r.ordinal } })
    const record = existing
      ? await prisma.transitRoute.update({
          where: { id: existing.id },
          data:  { name: r.name, originLocalityId: originId, destinationLocalityId: destId, isActive: r.isActive, isPrimary: r.isPrimary, color: r.color ?? null, homeDepotId },
        })
      : await prisma.transitRoute.create({
          data: { lineId, direction: r.direction as any, ordinal: r.ordinal, name: r.name, originLocalityId: originId, destinationLocalityId: destId, isActive: r.isActive, isPrimary: r.isPrimary, color: r.color ?? null, homeDepotId },
        })
    routeMap.set(`${r.lineCode}:${r.direction}:${r.ordinal}`, record.id)
  }
  console.log(`  ✓ routes (${fixture.routes.length})`)

  // ── route localities (trajectory) ──────────────────────────────────────────
  // owned entirely by the fixture per route — wipe and recreate each route's stops.
  const routesTouched = new Set(fixture.routeLocalities.map(rl => `${rl.lineCode}:${rl.direction}:${rl.routeOrdinal}`))
  for (const key of routesTouched) {
    const routeId = routeMap.get(key)
    if (!routeId) continue
    await prisma.routeLocality.deleteMany({ where: { routeId } })
  }
  for (const rl of fixture.routeLocalities) {
    const routeId    = routeMap.get(`${rl.lineCode}:${rl.direction}:${rl.routeOrdinal}`)
    if (!routeId) continue
    const localityId = rl.localityCode ? localityMap.get(rl.localityCode) : null
    await prisma.routeLocality.create({
      data: {
        routeId, localityId, sequence: rl.sequence, lat: rl.lat, lng: rl.lng,
        deltaMinutes: rl.deltaMinutes, deltaKm: rl.deltaKm, deltaSource: rl.deltaSource as any,
        geometry: rl.geometry as Prisma.InputJsonValue, allowsCrewChange: rl.allowsCrewChange, allowsMealBreak: rl.allowsMealBreak ?? false, allowsVehicleStand: rl.allowsVehicleStand ?? false, allowsLineChange: rl.allowsLineChange ?? true,
        includeInOso: rl.includeInOso ?? false,
      },
    })
  }
  console.log(`  ✓ route localities (${fixture.routeLocalities.length})`)

  // ── line groups ─────────────────────────────────────────────────────────────
  for (const g of fixture.lineGroups) {
    const branch = g.branchTaxId ? await prisma.branch.findUnique({ where: { taxId: g.branchTaxId } }) : null
    const group = await prisma.lineGroup.upsert({
      where:  { name: g.name },
      update: { branchId: branch?.id, notes: g.notes },
      create: { name: g.name, branchId: branch?.id, notes: g.notes },
    })
    const lineIds = g.lineCodes.map(code => lineMap.get(code)).filter((id): id is string => !!id)
    await prisma.lineGroupLine.deleteMany({ where: { lineGroupId: group.id } })
    await prisma.lineGroupLine.createMany({ data: lineIds.map(lineId => ({ lineGroupId: group.id, lineId })) })
  }
  console.log(`  ✓ line groups (${fixture.lineGroups.length})`)

  // ── settings (transit.general/planning/crew/roster) ────────────────────────
  for (const s of fixture.settings) {
    // older fixtures may still carry retired keys (e.g. transit.schedule, split into
    // transit.crew/roster) — skip anything no BaseSettingsService reads anymore
    if (!IMPORTABLE_SETTINGS_KEYS.has(s.key)) continue
    const value = { ...s.value }
    const pointer = INTERVAL_TYPE_POINTERS[s.key]
    if (pointer && typeof value[pointer] === 'string') {
      const id = intervalTypeMap.get(value[pointer] as string)
      // fixtures exported before the pointer was mapped carry the source machine's id
      if (!id) console.warn(`  ! ${s.key}.${pointer} = ${value[pointer]} não é um código de tipo de intervalo — limpo`)
      value[pointer] = id ?? null
    }
    let scope = 'global'
    if (s.scopeName) {
      const scopeId = scopeMap.get(s.scopeName)
      if (!scopeId) {
        console.warn(`  ! scope ${s.scopeName} não encontrado no fixture`)
        continue
      }
      scope = scopeId
    } else if (s.branchTaxId) {
      // older fixtures carry transit.planning keyed by branch — a row nothing reads anymore
      if (SCOPE_KEYED_SETTINGS.has(s.key)) {
        console.warn(`  ! ${s.key} por filial (${s.branchTaxId}) ignorado — agora é por Scope`)
        continue
      }
      const branch = await prisma.branch.findUnique({ where: { taxId: s.branchTaxId } })
      if (!branch) {
        console.warn(`  ! filial ${s.branchTaxId} não encontrada — rode prisma/seed-core.ts antes`)
        continue
      }
      scope = branch.id
    }
    await prisma.settings.upsert({
      where:  { key_scope: { key: s.key, scope } },
      update: { value: value as Prisma.InputJsonValue },
      create: { key: s.key, scope, value: value as Prisma.InputJsonValue },
    })
  }
  console.log(`  ✓ settings (${fixture.settings.length})`)

  console.log('Transit import complete.')
}

main()
  .catch(err => { console.error(err); process.exit(1) })
  .finally(() => prisma.$disconnect())
