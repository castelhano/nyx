import { Injectable, NotFoundException } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { routeSchema, Route, CreateRouteDto, UpdateRouteDto } from '@nyx/schemas'
import { PrismaService } from '../../../../prisma/prisma.service'
import { BaseService } from '../../../../core/base.service'
import { stringContains } from '../../../../core/db.utils'
import { OsrmService } from '../travel-time/osrm.service'
import { LineService } from '../line/line.service'
import { TransitGeneralConfigService } from '../../settings/transit-general-config.service'

export interface RouteLocalityWithLocality {
  id: string
  routeId: string
  localityId: string | null
  lat: number | null
  lng: number | null
  sequence: number
  deltaMinutes: number | null
  deltaKm: number | null
  deltaSource: string
  geometry: unknown
  allowsCrewChange: boolean
  allowsMealBreak: boolean
  allowsVehicleStand: boolean
  allowsLineChange: boolean
  createdAt: Date
  updatedAt: Date
  locality: { id: string; name: string; code: string; lat: number | null; lng: number | null } | null
}

interface StopFlags { allowsCrewChange?: boolean; allowsMealBreak?: boolean; allowsVehicleStand?: boolean; allowsLineChange?: boolean }
export interface RouteEndpointFlags { origin?: StopFlags; destination?: StopFlags }

// the primary route's official extension changed — see syncOfficialExtension
export interface ExtensionChange {
  lineId:    string
  direction: string
  fromKm:    number | null
  toKm:      number
}

export interface SuggestedLocality {
  id: string
  name: string
  code: string
  lat: number
  lng: number
  distanceM: number
  insertAfterSequence: number
}

@Injectable()
export class RouteService extends BaseService<Route, CreateRouteDto, UpdateRouteDto> {
  constructor(
    prisma: PrismaService,
    private readonly osrm: OsrmService,
    private readonly lineService: LineService,
    private readonly generalConfig: TransitGeneralConfigService,
  ) {
    super(prisma, 'transitRoute', routeSchema, 'transit')
  }

  protected buildSearchWhere(search: string) {
    return { name: stringContains(search) }
  }

  // at most one primary route per (lineId, direction) — used to pick which
  // trajectory represents the line's official extension for that direction.
  // The first route created for a (lineId, direction) is auto-promoted to
  // primary, since a sentido without one would have no official trajectory.
  override async create(dto: CreateRouteDto): Promise<Route> {
    if (!dto.isPrimary) {
      const hasPrimary = await this.prisma.transitRoute.findFirst({
        where:  { lineId: dto.lineId, direction: dto.direction, isPrimary: true },
        select: { id: true },
      })
      if (!hasPrimary) dto = { ...dto, isPrimary: true }
    }

    // internal disambiguator for multiple route variants sharing (lineId, direction) —
    // never user-facing, assigned here so it survives export/import as a stable identity
    const ordinal = await this.prisma.transitRoute.count({ where: { lineId: dto.lineId, direction: dto.direction } })
    const data = { ...this.sanitizeDto(dto), ordinal } as Prisma.TransitRouteUncheckedCreateInput

    if (!dto.isPrimary) return this.prisma.transitRoute.create({ data })
    return this.prisma.$transaction(async (tx) => {
      await tx.transitRoute.updateMany({
        where: { lineId: dto.lineId, direction: dto.direction, isPrimary: true },
        data:  { isPrimary: false },
      })
      return tx.transitRoute.create({ data })
    })
  }

  override async update(id: string, dto: UpdateRouteDto): Promise<Route> {
    const current = await this.findOne(id)

    const updated = dto.isPrimary
      ? await this.prisma.$transaction(async (tx) => {
          await tx.transitRoute.updateMany({
            where: { lineId: current.lineId, direction: dto.direction ?? current.direction, isPrimary: true, id: { not: id } },
            data:  { isPrimary: false },
          })
          return tx.transitRoute.update({ where: { id }, data: this.sanitizeDto(dto as Record<string, unknown>) })
        })
      : await super.update(id, dto)

    if (dto.isPrimary) {
      // route just became (or remained) primary — sync the line's official extension
      // right away rather than waiting for the next reprocess
      await this.syncOfficialExtension(id)
    }

    await this.syncEndpoints(id, current, dto)

    return updated
  }

  // the edit form can change which locality anchors the route's first/last stop —
  // rewire those RouteLocality rows to match and reprocess only the touched leg(s),
  // preserving MANUAL overrides on the rest of the trajectory
  private async syncEndpoints(routeId: string, current: Route, dto: UpdateRouteDto): Promise<void> {
    const newOrigin = dto.originLocalityId
    const newDest   = dto.destinationLocalityId
    const originChanged = newOrigin != null && newOrigin !== current.originLocalityId
    const destChanged   = newDest != null && newDest !== current.destinationLocalityId
    if (!originChanged && !destChanged) return

    const localities = await this.getTrajectory(routeId)
    if (localities.length < 2) return

    const first = localities[0]
    const last  = localities[localities.length - 1]
    const affectedSequences: number[] = []

    if (originChanged) {
      await this.prisma.routeLocality.update({ where: { id: first.id }, data: { localityId: newOrigin, lat: null, lng: null } })
      affectedSequences.push(localities[1].sequence)
    }
    if (destChanged) {
      await this.prisma.routeLocality.update({ where: { id: last.id }, data: { localityId: newDest, lat: null, lng: null } })
      affectedSequences.push(last.sequence)
    }

    // the endpoint's identity changed outright, so any MANUAL override on the
    // touched leg(s) no longer applies to the new coordinates
    await this.reprocessLegs(routeId, affectedSequences, { forceAll: true })
  }

  // when the route is primary and propagateExtensionToOfficialKm is on, mirrors its
  // computed extension into TransitLine.metrics.extensionKm for the direction. Returns the
  // before/after when the official km actually changed — the route screen offers to record
  // it as a LineRevision
  private async syncOfficialExtension(routeId: string): Promise<ExtensionChange | null> {
    const route = await this.prisma.transitRoute.findUnique({
      where:  { id: routeId },
      select: {
        lineId:     true,
        direction:  true,
        isPrimary:  true,
        line:       { select: { metrics: true } },
        localities: { orderBy: { sequence: 'asc' }, select: { sequence: true, deltaKm: true } },
      },
    })
    if (!route?.isPrimary) return null

    const { propagateExtensionToOfficialKm } = await this.generalConfig.get()
    if (!propagateExtensionToOfficialKm) return null

    // sequence 1 is the origin and carries no incoming leg — every other stop must
    // have a computed deltaKm or the trajectory isn't fully generated yet
    const legs = route.localities.filter((rl) => rl.sequence > 1)
    if (legs.length === 0 || legs.some((rl) => rl.deltaKm == null)) return null

    const computedKm = legs.reduce((sum, rl) => sum + rl.deltaKm!, 0)
    // same rounding applyExtensions stores
    const toKm   = Math.round(computedKm * 100) / 100
    const fromKm = (route.line.metrics as { extensionKm?: Record<string, number> } | null)?.extensionKm?.[route.direction] ?? null
    if (fromKm === toKm) return null

    await this.lineService.applyExtensions([{ lineId: route.lineId, direction: route.direction, computedKm }])
    return { lineId: route.lineId, direction: route.direction, fromKm, toKm }
  }

  async getTrajectory(routeId: string): Promise<RouteLocalityWithLocality[]> {
    const route = await this.prisma.transitRoute.findUnique({ where: { id: routeId } })
    if (!route) throw new NotFoundException('TransitRoute not found')
    return this.prisma.routeLocality.findMany({
      where:   { routeId },
      orderBy: { sequence: 'asc' },
      include: { locality: { select: { id: true, name: true, code: true, abbr: true, lat: true, lng: true } } },
    })
  }

  private coordsFromLocalities(localities: RouteLocalityWithLocality[]): { lat: number; lng: number }[] {
    return localities.map((rl) => {
      const lat = rl.localityId ? rl.locality?.lat : rl.lat
      const lng = rl.localityId ? rl.locality?.lng : rl.lng
      if (lat == null || lng == null) throw new Error(`RouteLocality ${rl.id} has no coordinates`)
      return { lat, lng }
    })
  }

  // forceAll overwrites MANUAL overrides too (and resets them to OSRM) — used when a
  // point is deleted, since the legs around it no longer represent the same trip
  async reprocess(routeId: string, opts: { forceAll?: boolean } = {}): Promise<ExtensionChange | null> {
    const localities = await this.getTrajectory(routeId)
    if (localities.length < 2) return null

    const coords = this.coordsFromLocalities(localities)
    const result = await this.osrm.getRoute(coords)

    await this.prisma.$transaction(
      localities.map((rl, i) => {
        if (i === 0) {
          return this.prisma.routeLocality.update({
            where: { id: rl.id },
            data:  { geometry: Prisma.JsonNull },
          })
        }
        const leg = result.legs[i - 1]
        const updates: Record<string, unknown> = { geometry: leg.geometry }
        if (opts.forceAll || rl.deltaSource !== 'MANUAL') {
          updates.deltaMinutes = Math.ceil(leg.duration / 60)
          updates.deltaKm      = Math.round(leg.distance / 10) / 100
          if (opts.forceAll) updates.deltaSource = 'OSRM'
        }
        return this.prisma.routeLocality.update({ where: { id: rl.id }, data: updates })
      }),
    )
    return this.syncOfficialExtension(routeId)
  }

  async reprocessLegs(routeId: string, affectedSequences: number[], opts: { forceAll?: boolean } = {}): Promise<void> {
    const allLocalities = await this.getTrajectory(routeId)
    if (allLocalities.length < 2) return

    const seqSet = new Set(affectedSequences)
    // include predecessor sequence for each affected to compute the leg
    const targetSeqs = new Set<number>()
    for (const s of seqSet) {
      targetSeqs.add(s)
      if (s > 1) targetSeqs.add(s - 1)
    }

    const idxs = allLocalities
      .map((rl, i) => ({ rl, i }))
      .filter(({ rl }) => targetSeqs.has(rl.sequence))
      .map(({ i }) => i)

    if (idxs.length === 0) return

    // collect distinct consecutive pairs that need recomputation
    const pairs: Array<[number, number]> = []
    for (const idx of idxs) {
      if (idx === 0) continue
      const prev = allLocalities[idx - 1]
      const curr = allLocalities[idx]
      if (seqSet.has(curr.sequence) || seqSet.has(prev.sequence)) {
        pairs.push([idx - 1, idx])
      }
    }

    // deduplicate pairs
    const uniquePairs = [...new Map(pairs.map((p) => [`${p[0]}-${p[1]}`, p])).values()]

    await Promise.all(
      uniquePairs.map(async ([fromIdx, toIdx]) => {
        const fromRl = allLocalities[fromIdx]
        const toRl   = allLocalities[toIdx]
        const fromCoords = this.coordsFromLocalities([fromRl])[0]
        const toCoords   = this.coordsFromLocalities([toRl])[0]
        const result = await this.osrm.getRoute([fromCoords, toCoords])
        const leg    = result.legs[0]
        const updates: Record<string, unknown> = { geometry: leg.geometry }
        if (opts.forceAll || toRl.deltaSource !== 'MANUAL') {
          updates.deltaMinutes = Math.ceil(leg.duration / 60)
          updates.deltaKm      = Math.round(leg.distance / 10) / 100
          if (opts.forceAll) updates.deltaSource = 'OSRM'
        }
        await this.prisma.routeLocality.update({ where: { id: toRl.id }, data: updates })
      }),
    )
    await this.syncOfficialExtension(routeId)
  }

  async suggestLocalities(routeId: string): Promise<SuggestedLocality[]> {
    const localities = await this.getTrajectory(routeId)
    const hasGeometry = localities.some((rl) => rl.geometry != null)
    if (!hasGeometry) throw new Error('Gere a trajetória antes de sugerir pontos')

    // reconstruct full route geometry from stored legs
    const coords: [number, number][] = []
    for (const rl of localities) {
      if (!rl.geometry) continue
      const geom = rl.geometry as { coordinates: [number, number][] }
      if (coords.length === 0) coords.push(...geom.coordinates)
      else coords.push(...geom.coordinates.slice(1))
    }
    if (coords.length < 2) throw new Error('Trajetória insuficiente para sugestões')

    const existingLocalityIds = new Set(localities.map((rl) => rl.localityId).filter(Boolean))

    const { suggestThresholdM: threshold } = await this.generalConfig.get()

    // bounding box prefilter — margin must cover the configured threshold in degrees;
    // a degree of longitude shrinks with latitude, so convert each axis separately
    const lngs = coords.map((c) => c[0])
    const lats  = coords.map((c) => c[1])
    const METERS_PER_DEGREE_LAT = 111_320
    const avgLatRad = (Math.min(...lats) + Math.max(...lats)) / 2 * Math.PI / 180
    const latMargin = threshold / METERS_PER_DEGREE_LAT
    const lngMargin = threshold / (METERS_PER_DEGREE_LAT * Math.cos(avgLatRad))
    const minLat = Math.min(...lats) - latMargin
    const maxLat = Math.max(...lats) + latMargin
    const minLng = Math.min(...lngs) - lngMargin
    const maxLng = Math.max(...lngs) + lngMargin

    const candidates = await this.prisma.transitLocality.findMany({
      where: {
        id:  { notIn: [...existingLocalityIds] as string[] },
        lat: { gte: minLat, lte: maxLat },
        lng: { gte: minLng, lte: maxLng },
      },
      select: { id: true, name: true, code: true, lat: true, lng: true },
    })

    // Turf — dynamically imported to keep the module tree clean
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const turf = require('@turf/turf') as typeof import('@turf/turf')
    const lineGeom = turf.lineString(coords)

    const results: SuggestedLocality[] = []

    for (const candidate of candidates) {
      if (candidate.lat == null || candidate.lng == null) continue
      const point    = turf.point([candidate.lng, candidate.lat])
      const nearest  = turf.nearestPointOnLine(lineGeom, point, { units: 'meters' })
      const distM    = nearest.properties.dist ?? Infinity
      if (distM > threshold) continue

      const location = nearest.properties.location ?? 0

      // find which segment this falls after
      let cumulative = 0
      let insertAfterSequence = localities[0].sequence
      for (let i = 1; i < localities.length; i++) {
        const leg = localities[i].geometry as { coordinates: [number, number][] } | null
        if (!leg) continue
        const segLen = turf.length(turf.lineString(leg.coordinates), { units: 'meters' })
        if (cumulative + segLen >= location) {
          insertAfterSequence = localities[i - 1].sequence
          break
        }
        cumulative += segLen
        insertAfterSequence = localities[i].sequence
      }

      results.push({
        id:                    candidate.id,
        name:                  candidate.name,
        code:                  candidate.code,
        lat:                   candidate.lat,
        lng:                   candidate.lng,
        distanceM:             Math.round(distM),
        insertAfterSequence,
      })
    }

    return results.sort((a, b) => a.insertAfterSequence - b.insertAfterSequence || a.distanceM - b.distanceM)
  }

  async buildInitialTrajectory(routeId: string, originId: string, destinationId: string, endpoints: RouteEndpointFlags = {}): Promise<void> {
    const [origin, destination] = await Promise.all([
      this.prisma.transitLocality.findUnique({ where: { id: originId }, select: { id: true, lat: true, lng: true } }),
      this.prisma.transitLocality.findUnique({ where: { id: destinationId }, select: { id: true, lat: true, lng: true } }),
    ])
    if (!origin || !destination) return
    if (origin.lat == null || origin.lng == null || destination.lat == null || destination.lng == null) return

    const now = new Date()
    await this.prisma.routeLocality.createMany({
      data: [
        { routeId, localityId: originId,      sequence: 1, ...stopFlags(endpoints.origin),      createdAt: now, updatedAt: now },
        { routeId, localityId: destinationId, sequence: 2, ...stopFlags(endpoints.destination), createdAt: now, updatedAt: now },
      ],
    })

    try {
      await this.reprocess(routeId)
    } catch {
      // OSRM offline — trajectory generated lazily later
    }
  }
}

// only real booleans reach the database — anything else falls back to the column's default
// (false; allowsLineChange: true)
function stopFlags(flags: StopFlags | undefined) {
  return {
    allowsCrewChange: flags?.allowsCrewChange === true, allowsMealBreak: flags?.allowsMealBreak === true, allowsVehicleStand: flags?.allowsVehicleStand === true,
    allowsLineChange: flags?.allowsLineChange !== false,
  }
}
