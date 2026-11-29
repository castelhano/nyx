"""Applies the SWAP duties as tail swaps between runs, rebuilds every piece on the new runs,
checks coverage, then pairs runs into vehicles per depot."""
import collections
from base import *
from crew import Branch, SIGN_ON, W_MAX
from blocks import materialize, relief


def to_units(B, piece):
    ri, a, b = piece
    run = B.runs[ri]["units"]; p = B.pts[ri]
    pa, pb = p[a], p[b]
    if pa[4] == "PULL_OUT": f = 0
    else: f = next(k for k, u in enumerate(run) if B.U[u]["dep"] >= pa[0])
    if pb[4] == "PULL_IN": l = len(run) - 1
    else: l = max(k for k, u in enumerate(run) if B.U[u]["arr"] <= pb[0])
    return [run[f], run[l]]


def apply(units, B, duties, legal, log=print):
    B.U = units
    D = []
    for d in duties:
        D.append(dict(kind=d["kind"], pieces=[to_units(B, p) for p in d["pieces"]]))
    runs = [dict(r) for r in B.runs]
    where = {}
    def reindex():
        where.clear()
        for k, r in enumerate(runs):
            for p, u in enumerate(r["units"]): where[u] = (k, p)
    reindex()
    ok = fail = 0
    for d in D:
        if d["kind"] != "SWAP": continue
        (f1, l1), (f2, l2) = d["pieces"]
        ra, pa = where[l1]; rb, pb = where[f2]
        A, Bu = runs[ra]["units"], runs[rb]["units"]
        if ra == rb or pa + 1 >= len(A) or pb == 0:
            fail += 1; d["kind"] = "STRAIGHT2"; continue
        nb, pc = A[pa + 1], Bu[pb - 1]
        if (l1, f2) in legal and (pc, nb) in legal and runs[ra]["inn"] == runs[rb]["inn"]:
            runs[ra] = dict(runs[ra], units=A[:pa + 1] + Bu[pb:])
            runs[rb] = dict(runs[rb], units=Bu[:pb] + A[pa + 1:])
            d["pieces"] = [[f1, l2]]; d["kind"] = "STRAIGHT"
            reindex(); ok += 1
        else:
            fail += 1; d["kind"] = "STRAIGHT2"
    log(f"  swaps applied {ok}, kept as vehicle change {fail}")
    # rebuild
    NB = Branch(units, runs, B.branch, legal)
    NB.U = units
    out = []
    covered = collections.Counter()
    for d in D:
        pcs = []
        for f, l in d["pieces"]:
            ri, pf = where[f]; _, pl = where[l]
            assert where[l][0] == ri and pl >= pf
            run = runs[ri]["units"]; p = NB.pts[ri]
            if pf == 0: a = 0
            else:
                t = units[f]["dep"]
                a = min(k for k, q in enumerate(p) if q[2] and q[0] <= t and q[0] >= units[run[pf - 1]]["arr"])
            if pl == len(run) - 1: b = len(p) - 1
            else:
                t0, t1 = units[l]["arr"], units[run[pl + 1]]["dep"]
                b = min(k for k, q in enumerate(p) if q[3] and t0 <= q[0] <= t1)
            assert NB.piece_ok(ri, a, b), (d, ri, a, b)
            for s in NB.segs(ri, a, b): covered[s] += 1
            pcs.append((ri, a, b))
        pcs.sort(key=lambda x: NB.pts[x[0]][x[1]][0])
        t = [(NB.pts[ri][a][0], NB.pts[ri][b][0]) for ri, a, b in pcs]
        if len(pcs) == 1: W = t[0][1] - t[0][0] + SIGN_ON
        elif d["kind"] == "SPLIT": W = sum(e - s for s, e in t) + SIGN_ON
        else: W = t[-1][1] - t[0][0] + SIGN_ON
        kind = d["kind"]
        if len(pcs) == 1: kind = "TRIPPER" if W < 240 else "STRAIGHT"
        out.append(dict(kind=kind, pieces=pcs, W=W))
    bad = [s for s in range(len(NB.seg)) if covered[s] != 1]
    over = [d for d in out if d["W"] > W_MAX]
    log(f"  coverage errors {len(bad)}, duties over 11h {len(over)}")
    for sg in bad:
        ri, k = NB.seg[sg]; p = NB.pts[ri]
        log(f"    seg run{ri} {clock(p[k][0])}-{clock(p[k+1][0])} {p[k][4]}->{p[k+1][4]} covered {covered[sg]}")
        for d in out:
            for (r, a, b) in d["pieces"]:
                if r == ri and a <= k + 1 and b >= k: log(f"      piece {clock(p[a][0])}-{clock(p[b][0])} {d['kind']}")
        log("      " + " ".join(f"{clock(q[0])}{q[4][:2]}{'s' if q[2] else ''}{'e' if q[3] else ''}" for q in p[max(0,k-3):k+4]))
    return NB, out


def pair_vehicles(NB, duties, units):
    """Runs → vehicles, per depot: a vehicle runs one or more runs back to back. Pairs that a
    SPLIT duty links (piece 1 ends at the depot, piece 2 leaves it) go first, so the driver keeps
    the car; then earliest-start best-fit. Returns vehicles as lists of run indices."""
    span = {}
    for ri, p in enumerate(NB.pts): span[ri] = (p[0][0], p[-1][0])
    want = {}
    for d in duties:
        if d["kind"] == "SPLIT":
            (r1, a1, b1), (r2, a2, b2) = d["pieces"]
            if r1 != r2 and NB.pts[r1][b1][4] == "PULL_IN" and NB.pts[r2][a2][4] == "PULL_OUT" \
                    and NB.runs[r1]["inn"] == NB.runs[r2]["out"]:
                want[r1] = r2
    vehicles = []
    by_depot = collections.defaultdict(list)
    for ri, r in enumerate(NB.runs): by_depot[r["out"]].append(ri)
    used = set()
    tail = {}  # vehicle → last run
    for dep, rs in by_depot.items():
        rs.sort(key=lambda r: span[r][0])
        free = []  # (end time, vehicle idx) of vehicles back at this depot
        for r in rs:
            if r in used: continue
            # a vehicle whose last run wants this one
            v = next((v for (e, v) in free if want.get(tail[v]) == r and e <= span[r][0]), None)
            if v is None:
                # best fit: the vehicle back the latest that still makes it
                cand = [(e, v) for (e, v) in free if e <= span[r][0] and NB.runs[tail[v]]["inn"] == dep
                        and want.get(tail[v]) is None]
                cand = cand or [(e, v) for (e, v) in free if e <= span[r][0] and NB.runs[tail[v]]["inn"] == dep]
                v = max(cand)[1] if cand else None
            if v is None:
                v = len(vehicles); vehicles.append([])
            else:
                free = [(e, w) for (e, w) in free if w != v]
            vehicles[v].append(r); used.add(r); tail[v] = r
            free.append((span[r][1], v))
    return vehicles
