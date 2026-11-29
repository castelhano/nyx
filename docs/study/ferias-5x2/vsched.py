"""Vehicle scheduling: min-cost flow on a time-space network, one per (empresa, depot).

Each unit (trip or trip group) has a start node (demand 1) and an end node (supply 1).
Direct links end_i → start_j; pull-in end_i → depot timeline; pull-out timeline → start_j;
timeline arcs forward in time, and a wrap arc (cost = vehicle) closing each timeline.
Fleet = flow on the wrap arcs.
"""
import bisect, collections, sys
from ortools.graph.python import min_cost_flow
from base import *

VEH_COST = 1_000_000
KM_COST = 10          # per deadrun km
IDLE_COST = 1         # per minute standing at a terminal (the driver is paid)
LINE_CHG_COST = 40
MIN_LAYOVER = 5
MAX_DIRECT_GAP = 600
MAX_DEADRUN_MIN = 45


def direct_links(units, cur, params):
    by_branch = collections.defaultdict(list)
    for i, u in enumerate(units): by_branch[u["branch"]].append(i)
    out = []
    for br, idx in by_branch.items():
        deps = [units[j]["dep"] for j in idx]
        for i in idx:
            a = units[i]
            lo = bisect.bisect_left(deps, a["arr"])
            for k in range(lo, len(idx)):
                j = idx[k]; b = units[j]
                g = b["dep"] - a["arr"]
                if g > MAX_DIRECT_GAP: break
                if i == j: continue
                if a["depot"] != b["depot"]: continue
                at, bt = a["last"], b["first"]
                existing = (at["id"], bt["id"]) in cur
                if not existing and not line_change_ok(at, bt): continue
                if a["d"] == b["o"]:
                    if g < MIN_LAYOVER and not existing: continue
                    if g >= STAND_THRESHOLD and not stand_ok(at, bt): continue
                    cost = g * IDLE_COST
                    dr_km = 0
                else:
                    m = mins(a["d"], b["o"])
                    if m is None or m > MAX_DEADRUN_MIN: continue
                    if g < m + 2 * DEADRUN_GAP + (0 if existing else 2): continue
                    # as blocks.materialize lays it out: glued to the garage, or 1 min after/before
                    stand = g - m if (a["d"] in DEPOTS or b["o"] in DEPOTS) else g - m - DEADRUN_GAP
                    if stand >= STAND_THRESHOLD and not stand_ok(at, bt): continue
                    dr_km = km(a["d"], b["o"])
                    cost = g * IDLE_COST + dr_km * KM_COST
                if at["line"] != bt["line"]: cost += params.get("line_chg", LINE_CHG_COST)
                if existing: cost -= params.get("keep_bonus", 0)
                out.append((i, j, int(round(cost))))
    return out


def solve(units, params=None, cur=None):
    params = params or {}
    cur = cur if cur is not None else current_links()
    links = direct_links(units, cur, params)
    n = len(units)
    S = lambda i: 2 * i
    E = lambda i: 2 * i + 1
    nxt = [2 * n]
    def new():
        nxt[0] += 1
        return nxt[0] - 1

    f = min_cost_flow.SimpleMinCostFlow()
    arcs = []  # (kind, payload)
    def arc(u, v, cap, cost, kind, payload):
        a = f.add_arc_with_capacity_and_unit_cost(u, v, cap, cost)
        arcs.append((kind, payload))
        return a

    for (i, j, c) in links: arc(E(i), S(j), 1, c, "link", (i, j))

    # depot timelines
    tl = {}
    for br, deps in BRANCH_DEPOTS.items():
        for d in deps:
            ev = []  # (time, kind, unit)
            for i, u in enumerate(units):
                if u["branch"] != br or u["depot"] != d: continue
                if u["o"] == d: ev.append((u["dep"], "out", i, 0, 0))
                else:
                    m = mins(d, u["o"])
                    if m is not None: ev.append((u["dep"] - DEADRUN_GAP - m, "out", i, m, km(d, u["o"])))
                if u["d"] == d: ev.append((u["arr"], "in", i, 0, 0))
                else:
                    m = mins(u["d"], d)
                    if m is not None: ev.append((u["arr"] + DEADRUN_GAP + m, "in", i, m, km(u["d"], d)))
            times = sorted({e[0] for e in ev})
            nodes = {t: new() for t in times}
            for t0, t1 in zip(times, times[1:]): arc(nodes[t0], nodes[t1], n, 0, "wait", None)
            cap = DEPOT_CAP.get((br, d), n)
            arc(nodes[times[-1]], nodes[times[0]], cap, VEH_COST, "veh", (br, d))
            dpen = params.get("depot_pen", {}).get(d, 0)
            for (t, k, i, m, dkm) in ev:
                c = int(round(dkm * KM_COST)) + dpen
                if k == "out": arc(nodes[t], S(i), 1, c + params.get("run_cost", 0), "out", (i, br, d))
                else: arc(E(i), nodes[t], 1, c, "in", (i, br, d))
            tl[(br, d)] = (times, nodes)

    for i in range(n):
        f.set_node_supply(S(i), -1)
        f.set_node_supply(E(i), 1)
    st = f.solve()
    assert st == f.OPTIMAL, st
    flows = [f.flow(a) for a in range(f.num_arcs())]
    fleet = {arcs[a][1]: flows[a] for a in range(len(arcs)) if arcs[a][0] == "veh"}
    succ = {}; pred = {}; outd = {}; ind = {}
    for a, (kind, p) in enumerate(arcs):
        if not flows[a]: continue
        if kind == "link": succ[p[0]] = p[1]; pred[p[1]] = p[0]
        elif kind == "out": outd[p[0]] = p[2]
        elif kind == "in": ind[p[0]] = p[2]
    return dict(fleet=fleet, succ=succ, pred=pred, outd=outd, ind=ind, cost=f.optimal_cost())


def chains(units, sol):
    """Depot-to-depot runs (pull-out → pull-in)."""
    runs = []
    for i in range(len(units)):
        if i in sol["pred"]: continue
        r = [i]
        while r[-1] in sol["succ"]: r.append(sol["succ"][r[-1]])
        out, inn = sol["outd"][i], sol["ind"][r[-1]]
        runs.append(dict(units=r, out=out, inn=inn, branch=units[i]["branch"]))
    return runs


def run_times(units, r):
    a, b = units[r["units"][0]], units[r["units"][-1]]
    s = a["dep"] - (DEADRUN_GAP + mins(r["out"], a["o"]) if a["o"] != r["out"] else 0)
    e = b["arr"] + (DEADRUN_GAP + mins(b["d"], r["inn"]) if b["d"] != r["inn"] else 0)
    return s, e


if __name__ == "__main__":
    units = build_units()
    sol = solve(units)
    print("fleet", sol["fleet"], sum(sol["fleet"].values()))


def runs_from_current(units):
    uid = {}
    for i, u in enumerate(units):
        for t in u["trips"]: uid[t["id"]] = i
    runs = []
    for b in D["blocks"]:
        seq = []
        for tid in sorted(b["trips"], key=lambda x: T[x]["dep"]):
            if not seq or seq[-1] != uid[tid]: seq.append(uid[tid])
        cur = [seq[0]]
        for i in seq[1:]:
            a, n = units[cur[-1]], units[i]
            depot = any(d["type"] == "RETURN" and d["dep"] >= a["arr"] and d["arr"] <= n["dep"] for d in b["deadruns"])
            if depot:
                runs.append(dict(units=cur, out=b["depot"], inn=b["depot"], branch=b["branch"], block=b["n"])); cur = [i]
            else: cur.append(i)
        runs.append(dict(units=cur, out=b["depot"], inn=b["depot"], branch=b["branch"], block=b["n"]))
    return runs
