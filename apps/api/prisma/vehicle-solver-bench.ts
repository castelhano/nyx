import 'dotenv/config'
import { PrismaService } from '../src/prisma/prisma.service'
import { TransitGeneralConfigService } from '../src/modules/transit/settings/transit-general-config.service'
import { TransitPlanningConfigService } from '../src/modules/transit/settings/transit-planning-config.service'
import { loadVehicleSolverInput } from '../src/modules/transit/timetabling/vehicle-solver/vehicle-solver.input'
import { VehicleModel, constructBlocks, summarizeProposal, tiebreakOf, blockHasIssues, toProposalBlocks, type WorkBlock } from '../src/modules/transit/timetabling/vehicle-solver/vehicle-solver.calc'
import { VehicleImprover } from '../src/modules/transit/timetabling/vehicle-solver/vehicle-solver.improve'
import { coverChains, type CoverStage } from '../src/modules/transit/timetabling/vehicle-solver/vehicle-solver.cover'
import { peakVehicleRequirement } from '../src/modules/transit/timetabling/vehicle-plan/scoring/plan-scoring.calc'
import type { VehicleSolverSummary } from '../src/modules/transit/timetabling/vehicle-solver/vehicle-solver.types'

// Runs the vehicle solver outside the API — construction, then continuous improvement — and
// prints the plan as it is, the construction and the improved proposal side by side, plus a
// check of the proposal (every trip once, hard rules, capacity). A fixed seed repeats a run.
// Nothing is written.
// Usage: pnpm vehicle:solver-bench <vehiclePlanId> [seconds=60] [seed=1] [--scratch] (start from a
//        new construction instead of the plan's blocks)
//        [--cycle=<seconds>] [--trace] (current/best score every 2 s) [--numbering]
//        [--settings='{"range":{"lineTransfer":{"modifier":30}}}'] (deep-merged over the settings)
//        [--json] (one machine-readable line at the end: the line metrics of each column)
//        [--same-km=<km>] (overrides the general sameLocalityMaxKm)
//        [--stop-after=line|family|terminal|complete] (scratch: the construction stops there; no search)

function rows(s: VehicleSolverSummary): Record<string, string> {
  const total = s.criteria.reduce((a, c) => a + c.weight, 0)
  return {
    'Nota':          String(s.score),
    'Frota':         String(s.fleetCount),
    'Km ocioso':     s.deadrunKm.toFixed(1),
    'Km total':      s.totalKm.toFixed(1),
    'Com pendência': String(s.issueBlocks),
    ...Object.fromEntries(s.byBranch.map(b => [`Frota ${b.branchId?.slice(0, 8) ?? '—'}`, `${b.fleet} (${b.km.toFixed(0)} km)`])),
    ...Object.fromEntries(s.byDepot.map(d => [`Garagem ${d.depotId.slice(0, 8)} ${d.vehicleType}`, String(d.fleet)])),
    ...Object.fromEntries(s.criteria.map(c => [`perda ${c.key}`, String(Math.round((9999 * c.weight * (1 - c.value)) / total))])),
  }
}

// what a block looks like for the line metrics: its lines in trip order and its displacements
interface LineShape { lineIds: string[]; displacementsKm: number[] }

// line transfers and short displacements — what the plan's premises are measured by
function lineMetrics(blocks: LineShape[], shortKm: number) {
  const transfers = blocks.map(b => b.lineIds.reduce((n, id, i) => n + (i > 0 && id !== b.lineIds[i - 1] ? 1 : 0), 0))
  const sorted = [...transfers].sort((a, b) => a - b)
  return {
    fleet:          blocks.length,
    transfers:      transfers.reduce((a, b) => a + b, 0),
    singleLine:     blocks.filter(b => new Set(b.lineIds).size <= 1).length,
    maxTransfers:   sorted[sorted.length - 1] ?? 0,
    p90Transfers:   sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.9))] ?? 0,
    shortDisplacements: blocks.reduce((n, b) => n + b.displacementsKm.filter(km => km <= shortKm).length, 0),
  }
}
type LineMetrics = ReturnType<typeof lineMetrics>

function lineRows(m: LineMetrics, pvr: number): Record<string, string> {
  return {
    'Frota / PVR':          `${(m.fleet / pvr).toFixed(3)}`,
    'Trocas de linha':      String(m.transfers),
    'Carros 1 linha':       `${m.singleLine} (${Math.round((100 * m.singleLine) / Math.max(1, m.fleet))}%)`,
    'Trocas/carro máx p90': `${m.maxTransfers} / ${m.p90Transfers}`,
    'Desloc. curtos':       String(m.shortDisplacements),
  }
}

function check(model: VehicleModel, blocks: WorkBlock[]): string[] {
  const problems: string[] = []
  const seen = new Map<string, number>()
  for (const b of blocks) for (const t of b.trips) seen.set(t.id, (seen.get(t.id) ?? 0) + 1)
  const missing = model.input.trips.filter(t => !seen.has(t.id)).length
  const twice = [...seen.values()].filter(n => n > 1).length
  if (missing) problems.push(`${missing} viagem(ns) sem carro`)
  if (twice) problems.push(`${twice} viagem(ns) em mais de um carro`)
  const cap = model.newCapacity()
  for (const b of blocks) {
    if (!model.chainOk(b.trips)) problems.push(`carro com encadeamento inválido (${b.trips[0].dep})`)
    if (!model.typeCandidates(b.trips).includes(b.vehicleType)) problems.push(`carro com tipo não aceito (${b.vehicleType})`)
    if (!model.depotAllows(b.depotId, b.branchId)) problems.push('garagem não atende a empresa do carro')
    if (!cap.fits(b.depotId, b.vehicleType)) problems.push(`capacidade excedida em ${b.depotId.slice(0, 8)} ${b.vehicleType}`)
    cap.add(b.depotId, b.vehicleType)
  }
  const flagged = blocks.filter(b => blockHasIssues(model, b)).length
  if (flagged) problems.push(`${flagged} carro(s) com pendência de modelagem`)
  return problems
}

async function main() {
  const args = process.argv.slice(2)
  const [planId, secondsArg, seedArg] = args.filter(a => !a.startsWith('--'))
  if (!planId) { console.error('usage: pnpm vehicle:solver-bench <vehiclePlanId> [seconds=60] [seed=1] [--scratch]'); process.exit(1) }
  const seconds = Number(secondsArg ?? 60), seed = Number(seedArg ?? 1)

  const prisma  = new PrismaService()
  const general = new TransitGeneralConfigService(prisma)
  const plan = await prisma.vehiclePlan.findUniqueOrThrow({ where: { id: planId }, select: { settings: true, scopeId: true } })
  const settings = plan.settings
    ? (await import('@nyx/schemas')).planningSettingsSchema.parse(plan.settings)
    : await new TransitPlanningConfigService(prisma).get(plan.scopeId)
  const merge = (a: any, b: any): any => (b && typeof b === 'object' && !Array.isArray(b)
    ? Object.fromEntries([...new Set([...Object.keys(a ?? {}), ...Object.keys(b)])].map(k => [k, k in b ? merge(a?.[k], b[k]) : a[k]]))
    : b)
  const settingsArg = args.find(a => a.startsWith('--settings='))?.slice(11)
  if (settingsArg) Object.assign(settings, merge(settings, JSON.parse(settingsArg)))

  const start = args.includes('--scratch') ? 'scratch' : 'current'
  const stopAfter = (args.find(a => a.startsWith('--stop-after='))?.slice(13) ?? 'optimize') as 'line' | 'family' | 'terminal' | 'complete' | 'optimize'
  const { input, baseline } = await loadVehicleSolverInput(prisma, general, planId, settings, settings, { start, direction: 'balanced', stopAfter })
  // the plan as it is, for the line metrics — every block, locked ones included
  const current = await prisma.vehicleBlock.findMany({
    where:  { vehiclePlanId: planId },
    select: {
      constraints: true,
      blockTrips:    { orderBy: { sequence: 'asc' }, select: { trip: { select: { route: { select: { lineId: true } } } } } },
      blockDeadruns: { where: { type: 'DISPLACEMENT' }, select: { originLocalityId: true, destinationLocalityId: true } },
    },
  })
  await prisma.$disconnect()
  const sameKm = args.find(a => a.startsWith('--same-km='))?.slice(10)
  if (sameKm != null) input.sameLocalityMaxKm = Number(sameKm)
  const pvr = peakVehicleRequirement(input.planTrips)
  console.log(`${input.trips.length} viagens a distribuir, ${input.locked.length} carros travados, ${input.depots.length} garagens, ${input.operators.length} empresas, PVR ${pvr}`)

  const model = new VehicleModel(input)
  // short: a displacement the general sameLocalityMaxKm takes as the same place (0.3 km when off)
  const SHORT_KM = input.sameLocalityMaxKm || 0.3
  const km = (from: string, to: string) => model.edge(from, to)?.km ?? Infinity
  const currentShapes: LineShape[] = current.map(b => ({
    lineIds:         b.blockTrips.map(bt => bt.trip.route.lineId),
    displacementsKm: b.blockDeadruns.map(d => km(d.originLocalityId, d.destinationLocalityId)),
  }))
  const lockedShapes = currentShapes.filter((_, i) => (current[i].constraints as { locked?: boolean } | null)?.locked)
  const shapesOf = (blocks: WorkBlock[]): LineShape[] => [
    ...lockedShapes,
    ...blocks.map(b => ({
      lineIds:         b.trips.flatMap(t => (t.bundle?.trips ?? [t]).map(x => x.lineId)),
      displacementsKm: b.rows.deadruns.filter(d => d.type === 'DISPLACEMENT').map(d => km(d.originLocalityId, d.destinationLocalityId)),
    })),
  ]
  let t0 = Date.now()
  const { blocks: construction, from, brokenLinks, fallback } = constructBlocks(model)
  console.log(`ponto de partida: ${from === 'current' ? `plano atual (${brokenLinks.length} encadeamentos desfeitos${brokenLinks.length ? `: ${brokenLinks.join(', ')}` : ''})` : 'construção'}${fallback ? ` — ${fallback}` : ''}, ${Date.now() - t0} ms`)
  const built = summarizeProposal(model, construction)

  // the construction's stages: chains (before the depots and operators) and line transfers
  for (const stage of ['line', 'family', 'terminal', 'complete'] as CoverStage[]) {
    t0 = Date.now()
    const chains = coverChains(model, stage)
    const transfers = chains.reduce((n, c) => n + c.flatMap(t => (t.bundle?.trips ?? [t]).map(x => x.lineId)).reduce((k, id, i, a) => k + (i > 0 && id !== a[i - 1] ? 1 : 0), 0), 0)
    console.log(`etapa ${stage.padEnd(8)} ${chains.length} carros, ${transfers} trocas de linha, ${Date.now() - t0} ms`)
  }

  t0 = Date.now()
  const cycleArg = args.find(a => a.startsWith('--cycle='))?.slice(8)
  const cycleMs  = cycleArg ? Number(cycleArg) * 1000 : Math.min(seconds * 1000, input.settings.stopNoImprovementMinutes * 30_000)
  const improver = new VehicleImprover(model, construction, cycleMs, seed)
  let lastLog = Date.now()
  while (input.stopAfter === 'optimize' && Date.now() - t0 < seconds * 1000) {
    improver.run(200)
    if (args.includes('--trace') && Date.now() - lastLog > 2000) {
      lastLog = Date.now()
      console.log(`  ${((Date.now() - t0) / 1000).toFixed(0)}s atual ${improver.current.toFixed(5)} melhor ${improver.bestScore.toFixed(5)} T ${improver.temperature?.toExponential(2)}`)
    }
  }
  const best = improver.bestBlocks()
  const improved = summarizeProposal(model, best)
  console.log(`melhoria: ${improver.attempts.toLocaleString('pt-BR')} tentativas, ${improver.improvements} melhorias`)
  for (const [k, v] of Object.entries(improver.stats)) console.log(`  ${k.padEnd(9)} tentados ${v.tried}  viáveis ${v.built}  aceitos ${v.accepted}`)

  const metrics = [lineMetrics(currentShapes, SHORT_KM), lineMetrics(shapesOf(construction), SHORT_KM), lineMetrics(shapesOf(best), SHORT_KM)]
  const table = [rows(baseline), rows(built), rows(improved)].map((r, i) => ({ ...r, ...lineRows(metrics[i], pvr) }))
  const keys = [...new Set(table.flatMap(r => Object.keys(r)))]
  const w = Math.max(...keys.map(k => k.length))
  console.log(`\n${''.padEnd(w)}  ${'Atual'.padStart(16)}  ${(from === 'current' ? 'Partida' : 'Construção').padStart(16)}  ${'Melhorada'.padStart(16)}`)
  for (const k of keys) console.log(`${k.padEnd(w)}  ${table.map(r => (r[k] ?? '—').padStart(16)).join('  ')}`)

  if (args.includes('--numbering')) {
    const ordered = toProposalBlocks(best).map((b, i) => `${i + 1}:${model.tripById.get(b.tripIds[0])!.lineCode}@${b.tripIds.map(id => model.tripById.get(id)!.lineCode).join(',').slice(0, 30)}`)
    console.log('\nnumeração:', ordered.slice(0, 15).join('  '))
  }

  const count = (blocks: WorkBlock[]) => ({
    intervals: blocks.reduce((n, b) => n + b.rows.intervals.length, 0),
    midDayReturns: blocks.reduce((n, b) => n + b.rows.deadruns.filter(d => d.type === 'RETURN').length - 1, 0),
    displacements: blocks.reduce((n, b) => n + b.rows.deadruns.filter(d => d.type === 'DISPLACEMENT').length, 0),
    // the tiebreak: minutes standing still out of the depot past the minimum layover, Σ of them squared
    ...tiebreakOf(blocks),
  })
  console.log(`\nconstrução ${JSON.stringify(count(construction))}  melhorada ${JSON.stringify(count(best))}`)

  const problems = check(model, best)
  console.log(problems.length ? `\nPROBLEMAS:\n - ${problems.join('\n - ')}` : '\nproposta ok (todas as viagens, regras rígidas, capacidade, sem pendências)')

  if (args.includes('--json')) {
    const kms = (s: VehicleSolverSummary) => ({ score: s.score, deadrunKm: s.deadrunKm, totalKm: s.totalKm, issueBlocks: s.issueBlocks })
    console.log(`JSON ${JSON.stringify({ planId, seed, seconds, start, pvr, current: { ...metrics[0], ...kms(baseline) }, construction: { ...metrics[1], ...kms(built) }, improved: { ...metrics[2], ...kms(improved) } })}`)
  }
}

main().catch(err => { console.error(err); process.exit(1) })
