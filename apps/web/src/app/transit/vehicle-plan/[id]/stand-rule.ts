import { apiFetch } from '@/lib/auth'
import type { PlanningSettings, StandRule } from '@nyx/schemas'

// The plan's StandRule (block-validation.ts), as the API builds it (vehicleStandRule) — throws
// when any part can't be loaded: without it an interval could go where the vehicle can't be left
export async function loadStandRule(planId: string, longMinutes: number | null): Promise<StandRule> {
  const load = async (url: string) => {
    const res = await apiFetch(url)
    if (!res.ok) throw new Error('Erro ao carregar as regras de parada do plano')
    return res.json()
  }
  const [{ settings }, points, depots] = await Promise.all([
    load(`/transit/vehicle-plan/${planId}/settings`) as Promise<{ settings: PlanningSettings }>,
    load('/transit/route-locality?f_allowsVehicleStand=true&pageSize=9999') as Promise<{ data: { routeId: string; localityId: string | null; allowsMealBreak: boolean }[] }>,
    load('/transit/transit-locality?f_isDepot=true&pageSize=999') as Promise<{ data: { id: string }[] }>,
  ])
  const allowed  = new Set(points.data.map(p => `${p.routeId}:${p.localityId}`))
  const leave    = new Set(points.data.filter(p => p.allowsMealBreak).map(p => `${p.routeId}:${p.localityId}`))
  const depotIds = new Set(depots.data.map(d => d.id))
  return {
    maxMinutes:   Math.max(settings.maxNoStandWaitMinutes, settings.minLayoverMinutes),
    longMinutes,
    allowed:      (routeId, localityId) => allowed.has(`${routeId}:${localityId}`),
    leaveAllowed: (routeId, localityId) => depotIds.has(localityId) || leave.has(`${routeId}:${localityId}`),
  }
}
