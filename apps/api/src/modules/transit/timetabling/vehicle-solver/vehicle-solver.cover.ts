import type { SolverDepot, SolverTrip, VehicleModel } from './vehicle-solver.calc'

// Vehicle solver — the construction's chains, built by line (pure, no Prisma). See
// docs/architecture/transit/solver.md.
//
// Stages; the construction stops after any of them (VehicleSolverInput.stopAfter):
//  - line:     each line on its own — the fewest vehicles that cover its trips, then the least
//              waiting. A line that runs one way only goes back empty when that saves a vehicle;
//  - family:   the line's chains join when the line one ends with and the line the next starts
//              with belong to the same family (a line, its children — parentLineId — and siblings);
//  - terminal: chains of any lines join where one ends and the next starts at the same place (the
//              same locality, or one within sameLocalityMaxKm: two platforms of a terminal);
//  - complete: all the trips at once, any line after any other (a line change within
//              CROSS_LINE_WINDOW): a vehicle may run one line in the morning and another one in
//              the afternoon — what joining whole chains end to start can't reach. The pieces the
//              block span cuts off then join other chains where they fit.
// A line change costs LINE_CHANGE_COST on top of the link, far less than a vehicle: it goes in
// only when it saves one. Each stage is a minimum-cost cover (minCostCover): the fewest chains
// first, then the cheapest links. A link through the depot (a stop where the vehicle may not
// stand) only counts the depots of the operators that run its lines.

export type CoverStage = 'line' | 'family' | 'terminal' | 'complete'

// a chain more: far above any link's cost, so the fewest chains always come first
const VEHICLE_COST = 1_000_000
// a line change on a link: above any wait, so among joins that save the same vehicles the one
// that keeps the line wins
const LINE_CHANGE_COST = 1_500
// a displacement on a link, on top of its minutes — a link in place is preferred
const DISPLACEMENT_COST = 10
// Redistribuir (input.shrink): a minute of a cycle pulled in, and a link through an empty return —
// both far below a vehicle; the shrink of a whole margin (10 min) below an empty return
const SHRINK_MINUTE_COST = 100
const EMPTY_RETURN_COST  = 2_000
// complete: a line change only right after the trip (minutes of stop, displacement included) —
// longer, the vehicle might as well go on with its own line
const CROSS_LINE_WINDOW = 90
// complete: links kept per trip — the closest ones of its own line, the cheapest of other lines
// (the cover's time grows with the links)
const SAME_LINE_LINKS  = 30
const CROSS_LINE_LINKS = 10

const lastTrip  = (t: SolverTrip) => t.bundle?.trips[t.bundle.trips.length - 1] ?? t
const firstTrip = (t: SolverTrip) => t.bundle?.trips[0] ?? t

export function coverChains(model: VehicleModel, stage: CoverStage, from: SolverTrip[] = model.input.trips): SolverTrip[][] {
  if (stage === 'complete') return rejoin(model, fit(model, completeChains(model, from)))
  const byLine = new Map<string, SolverTrip[]>()
  for (const t of from) byLine.set(t.lineId, [...(byLine.get(t.lineId) ?? []), t])
  let chains = [...byLine.values()].flatMap(trips => fit(model, lineChains(model, trips)))
  if (model.input.shrink) chains = chains.map(c => pullIn(model, c))
  if (stage === 'line') return chains
  const family = (lineId: string) => model.input.lineFamily[lineId] ?? lineId
  chains = fit(model, joinChains(model, chains, (a, b) => family(lastTrip(a).lineId) === family(firstTrip(b).lineId)))
  if (stage === 'family') return chains
  return fit(model, joinChains(model, chains, (a, b) => model.samePlace(a.dest, b.origin)))
}

// the cost of `b` right after `a`, through `depots` if the stop needs one — null when it can't follow
function linkCost(model: VehicleModel, a: SolverTrip, b: SolverTrip, depots: SolverDepot[]): number | null {
  if (b.dep < a.arr || !model.canFollow(a, b, depots)) return null
  const displacement = model.samePlace(a.dest, b.origin) ? 0 : (model.edge(a.dest, b.origin)?.minutes ?? 0) + DISPLACEMENT_COST
  return b.dep - a.arr + displacement + (lastTrip(a).lineId !== firstTrip(b).lineId ? LINE_CHANGE_COST : 0)
}

// one line's trips: every link that holds (and keeps the block's span and a common type), covered.
// With input.shrink (Redistribuir) a link may also pull the previous trip's arrival in, up to its
// shrink — SHRINK_MINUTE_COST a minute — and a link through an empty return costs
// EMPTY_RETURN_COST more: among covers with the same vehicles, waiting comes first, then a cycle
// "apertado", then going back empty. A trip has one next trip, so it's pulled in once at most.
function lineChains(model: VehicleModel, trips: SolverTrip[]): SolverTrip[][] {
  const sorted = [...trips].sort((a, b) => a.dep - b.dep || a.arr - b.arr)
  const depots = model.depotsForTrips(sorted.slice(0, 1))
  const shrink = model.input.shrink
  const arcs: Arc[] = []
  for (let i = 0; i < sorted.length; i++) {
    for (let j = i + 1; j < sorted.length; j++) {
      const a = sorted[i], b = sorted[j]
      if (b.dep - a.dep > model.maxSpan) break
      if (b.arr - a.dep > model.maxSpan) continue
      if (!typesMeet(a, b)) continue
      if (!shrink) {
        const cost = linkCost(model, a, b, depots)
        if (cost != null) arcs.push({ from: i, to: j, cost })
        continue
      }
      const s = shrinkFor(model, a, b, depots)
      if (s == null) continue
      const cost = linkCost(model, s ? { ...a, arr: a.arr - s } : a, b, depots)!
      arcs.push({ from: i, to: j, cost: cost + SHRINK_MINUTE_COST * s + (model.samePlace(a.dest, b.origin) ? 0 : EMPTY_RETURN_COST) })
    }
  }
  return walk(minCostCover(sorted.length, arcs), sorted.map(t => [t]))
}

// input.shrink: the links a chain kept (after fit) — each previous trip pulled in as much as its
// link needs
function pullIn(model: VehicleModel, chain: SolverTrip[]): SolverTrip[] {
  const depots = model.depotsForTrips(chain.slice(0, 1))
  return chain.map((t, k) => {
    const s = k + 1 < chain.length ? shrinkFor(model, t, chain[k + 1], depots) ?? 0 : 0
    return s ? { ...t, arr: t.arr - s } : t
  })
}

// the least `a`'s arrival must be pulled in for `b` to follow it (0: it follows as it is) — null:
// not within its shrink
function shrinkFor(model: VehicleModel, a: SolverTrip, b: SolverTrip, depots: SolverDepot[]): number | null {
  const max = Math.min(model.input.shrink?.[a.id] ?? 0, a.arr - a.dep - 1)
  for (let s = 0; s <= max; s++) if (linkCost(model, s ? { ...a, arr: a.arr - s } : a, b, depots) != null) return s
  return null
}

// every trip at once: links within the block span, of the same line (the closest SAME_LINE_LINKS)
// or of another line within CROSS_LINE_WINDOW (the cheapest CROSS_LINE_LINKS)
function completeChains(model: VehicleModel, trips: SolverTrip[]): SolverTrip[][] {
  const sorted = [...trips].sort((a, b) => a.dep - b.dep || a.arr - b.arr)
  const depotsOf = new Map<string, SolverDepot[]>()
  const depots = (a: SolverTrip, b: SolverTrip) => {
    const key = `${lastTrip(a).lineId}>${firstTrip(b).lineId}`
    let d = depotsOf.get(key)
    if (!d) depotsOf.set(key, d = model.depotsForTrips([a, b]))
    return d
  }
  const arcs: Arc[] = []
  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i]
    const own: Arc[] = [], other: Arc[] = []
    for (let j = i + 1; j < sorted.length; j++) {
      const b = sorted[j]
      if (b.dep - a.dep > model.maxSpan) break
      if (b.arr - a.dep > model.maxSpan) continue
      const same = lastTrip(a).lineId === firstTrip(b).lineId
      if (same ? own.length >= SAME_LINE_LINKS : b.dep - a.arr > CROSS_LINE_WINDOW) continue
      if (!typesMeet(a, b)) continue
      if (!same) {
        const branches = model.lineBranches([a, b])
        if (branches && !branches.size) continue
      }
      const cost = linkCost(model, a, b, depots(a, b))
      if (cost != null) (same ? own : other).push({ from: i, to: j, cost })
    }
    arcs.push(...own, ...other.sort((x, y) => x.cost - y.cost).slice(0, CROSS_LINE_LINKS))
  }
  return walk(minCostCover(sorted.length, arcs), sorted.map(t => [t]))
}

// the pieces fit() cut off join other chains end to start, wherever the link and the span hold
function rejoin(model: VehicleModel, chains: SolverTrip[][]): SolverTrip[][] {
  for (;;) {
    const joined = fit(model, joinChains(model, chains, () => true))
    if (joined.length >= chains.length) return chains
    chains = joined
  }
}

// chains joined end to start where `allowed` takes the link and the joined block would still hold
function joinChains(model: VehicleModel, chains: SolverTrip[][], allowed: (a: SolverTrip, b: SolverTrip) => boolean): SolverTrip[][] {
  const arcs: Arc[] = []
  for (let i = 0; i < chains.length; i++) {
    const a = chains[i], last = a[a.length - 1]
    for (let j = 0; j < chains.length; j++) {
      if (i === j) continue
      const b = chains[j], first = b[0]
      if (b[b.length - 1].arr - a[0].dep > model.maxSpan || !allowed(last, first) || first.dep < last.arr) continue
      const joined = [...a, ...b]
      if (!model.typeCandidates(joined).length) continue
      const branches = model.lineBranches(joined)
      if (branches && !branches.size) continue
      const cost = linkCost(model, last, first, model.depotsForTrips(joined))
      if (cost != null) arcs.push({ from: i, to: j, cost })
    }
  }
  return walk(minCostCover(chains.length, arcs), chains)
}

function typesMeet(a: SolverTrip, b: SolverTrip): boolean {
  return !a.allowed || !b.allowed || a.allowed.some(v => b.allowed!.includes(v))
}

// a cover's links → the chains, the pieces concatenated in order
function walk(next: number[], pieces: SolverTrip[][]): SolverTrip[][] {
  const hasPrev = new Set(next.filter(j => j >= 0))
  const out: SolverTrip[][] = []
  for (let i = 0; i < pieces.length; i++) {
    if (hasPrev.has(i)) continue
    const chain: SolverTrip[] = []
    for (let k = i; k >= 0; k = next[k]) chain.push(...pieces[k])
    out.push(chain)
  }
  return out
}

// A cover's links are checked two by two; a chain of three or more can still outgrow the span,
// lose its common vehicle type or its common operator — it is cut where that happens
function fit(model: VehicleModel, chains: SolverTrip[][]): SolverTrip[][] {
  const out: SolverTrip[][] = []
  for (const chain of chains) {
    let run: SolverTrip[] = []
    for (const t of chain) {
      const grown = [...run, t]
      const branches = run.length ? model.lineBranches(grown) : null
      if (run.length && (t.arr - run[0].dep > model.maxSpan || !model.typeCandidates(grown).length || (branches && !branches.size))) {
        out.push(run)
        run = [t]
      } else run = grown
    }
    if (run.length) out.push(run)
  }
  return out
}

// ── minimum-cost cover ──────────────────────────────────────────────────────────

interface Arc { from: number; to: number; cost: number }

// Nodes 0..n-1 and arcs "j may come right after i": picks links (each node at most one next and
// one previous) for the fewest chains — each link saves VEHICLE_COST —, then the least total cost.
// Successive shortest paths with potentials (Dijkstra) on the bipartite flow network, one link
// per round, until a link no longer pays. Returns next[i] (-1: the chain ends at i).
export function minCostCover(n: number, arcs: Arc[]): number[] {
  const S = 2 * n, T = 2 * n + 1, N = 2 * n + 2
  const to: number[] = [], cap: number[] = [], cost: number[] = [], nextEdge: number[] = []
  const head = new Int32Array(N).fill(-1)
  const add = (u: number, v: number, c: number) => {
    for (const [a, b, k, w] of [[u, v, 1, c], [v, u, 0, -c]]) {
      to.push(b); cap.push(k); cost.push(w); nextEdge.push(head[a]); head[a] = to.length - 1
    }
  }
  // left i = i, right j = n + j
  for (let i = 0; i < n; i++) add(S, i, 0)
  for (const a of arcs) add(a.from, n + a.to, a.cost - VEHICLE_COST)
  for (let j = 0; j < n; j++) add(n + j, T, 0)

  // starting potentials: the shortest distances on the arcs as they are (a DAG: S → left → right → T)
  const pot = new Float64Array(N)
  for (const a of arcs) pot[n + a.to] = Math.min(pot[n + a.to], a.cost - VEHICLE_COST)
  for (let j = 0; j < n; j++) pot[T] = Math.min(pot[T], pot[n + j])

  const dist = new Float64Array(N)
  const prevEdge = new Int32Array(N)
  for (;;) {
    dist.fill(Infinity)
    prevEdge.fill(-1)
    dist[S] = 0
    const heap = new MinHeap()
    heap.push(0, S)
    while (heap.size) {
      const [d, u] = heap.pop()
      if (d > dist[u]) continue
      // the sink settled: the rest only could get farther — the potentials below take dist[T]
      // for whatever isn't settled, which keeps every reduced cost non-negative
      if (u === T) break
      for (let e = head[u]; e >= 0; e = nextEdge[e]) {
        if (!cap[e]) continue
        const v = to[e]
        const nd = d + cost[e] + pot[u] - pot[v]
        if (nd < dist[v] - 1e-9) {
          dist[v] = nd
          prevEdge[v] = e
          heap.push(nd, v)
        }
      }
    }
    if (dist[T] === Infinity) break
    // the path's real cost: a link that no longer saves a vehicle stops the cover
    if (dist[T] + pot[T] - pot[S] >= 0) break
    for (let v = 0; v < N; v++) pot[v] += Math.min(dist[v], dist[T])
    for (let v = T; v !== S; v = to[prevEdge[v] ^ 1]) {
      cap[prevEdge[v]]--
      cap[prevEdge[v] ^ 1]++
    }
  }

  const next = new Array<number>(n).fill(-1)
  for (let i = 0; i < n; i++) {
    for (let e = head[i]; e >= 0; e = nextEdge[e]) {
      // a used link: its forward edge (even index) left → right with no capacity left
      if (!(e & 1) && to[e] >= n && to[e] < 2 * n && !cap[e]) next[i] = to[e] - n
    }
  }
  return next
}

class MinHeap {
  private keys: number[] = []
  private vals: number[] = []
  get size(): number { return this.keys.length }

  push(key: number, val: number): void {
    const k = this.keys, v = this.vals
    let i = k.length
    k.push(key); v.push(val)
    while (i > 0) {
      const p = (i - 1) >> 1
      if (k[p] <= key) break
      k[i] = k[p]; v[i] = v[p]
      i = p
    }
    k[i] = key; v[i] = val
  }

  pop(): [number, number] {
    const k = this.keys, v = this.vals
    const top: [number, number] = [k[0], v[0]]
    const lastK = k.pop()!, lastV = v.pop()!
    if (k.length) {
      let i = 0
      for (;;) {
        const l = 2 * i + 1, r = l + 1
        let m = i, mk = lastK
        if (l < k.length && k[l] < mk) { m = l; mk = k[l] }
        if (r < k.length && k[r] < mk) { m = r; mk = k[r] }
        if (m === i) break
        k[i] = k[m]; v[i] = v[m]
        i = m
      }
      k[i] = lastK; v[i] = lastV
    }
    return top
  }
}
