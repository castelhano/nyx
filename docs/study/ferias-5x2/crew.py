"""Crew scheduling by column generation over the runs' relief points.

Duty = 1 piece (STRAIGHT / TRIPPER) or 2 pieces (SPLIT with unpaid gap 60..GAP_MAX, or STRAIGHT
with a vehicle change at the same place, gap < 60 paid). Pieces join only at the same place:
nobody walks. Every segment between consecutive relief points is covered exactly once.
"""
import collections, math, time
import numpy as np
from ortools.linear_solver import pywraplp
from base import *
from blocks import materialize, relief

SIGN_ON = 5
W_IDEAL_MIN = 504    # 08h24
W_IDEAL_MAX = 624    # 10h24
W_MAX = 660          # 11h00
GAP_MAX = 280        # 04h40
TRIPPER_W = 240

DEF = dict(fix=1000, ot=2.0, over=6.0, tripper=500, straight2=300, split=60, split_diff=60,
           split_quota={RC: 22, VP: 32}, quota_soft=2000, min_piece=40, swap=5, swap_back=30)


def cost(W, kind, P):
    if W > W_MAX: return None
    c = P["fix"] + P["ot"] * max(0, W - W_IDEAL_MIN) + P["over"] * max(0, W - W_IDEAL_MAX)
    if W < TRIPPER_W: c += P["tripper"]
    if kind == "STRAIGHT2": c += P["straight2"]
    if kind == "SPLIT": c += P["split"]
    return c


class Branch:
    def __init__(self, units, runs, branch, legal=None):
        self.branch = branch
        self.legal = legal or set()
        self.runs = [r for r in runs if r["branch"] == branch]
        self.pts, self.spans, self.ev = [], [], []
        for r in self.runs:
            ev = materialize(units, r)
            p, s = relief(units, r, ev)
            self.ev.append(ev); self.pts.append(p); self.spans.append(s)
        # segments
        self.seg = []      # (run, k) → segment between point k and k+1
        self.segid = []
        for ri, (p, s) in enumerate(zip(self.pts, self.spans)):
            ids = []
            for k in range(len(p) - 1):
                if s[k] == s[k + 1]:
                    ids.append(len(self.seg)); self.seg.append((ri, k))
                else: ids.append(None)
            self.segid.append(ids)
        # places → start points
        self.starts_at = collections.defaultdict(list)
        for ri, p in enumerate(self.pts):
            for k, q in enumerate(p):
                if q[2]: self.starts_at[q[1]].append((q[0], ri, k))
        for v in self.starts_at.values(): v.sort()

    def swappable(self, r1, b, r2, c):
        """X leaves run r1 at point b and takes run r2 at point c (same place): the runs can
        swap tails there instead — r1[..b) + r2[c..] and r2[..c) + r1[b..]."""
        pb, pc = self.pts[r1][b], self.pts[r2][c]
        if pb[4] != "TRIP_ORIGIN" or pc[4] != "TRIP_ORIGIN" or pb[5] is None or pc[5] is None: return False
        A, Bu = self.runs[r1]["units"], self.runs[r2]["units"]
        if self.runs[r1]["inn"] != self.runs[r2]["inn"]: return False
        return (A[pb[5] - 1], Bu[pc[5]]) in self.legal and (Bu[pc[5] - 1], A[pb[5]]) in self.legal

    def piece_ok(self, ri, a, b):
        p, s = self.pts[ri], self.spans[ri]
        return a < b and p[a][2] and p[b][3] and s[a] == s[b]

    def segs(self, ri, a, b):
        return [self.segid[ri][k] for k in range(a, b)]

    def singles(self, P):
        cols = []
        for ri, p in enumerate(self.pts):
            for a in range(len(p)):
                if not p[a][2]: continue
                for b in range(a + 1, len(p)):
                    if self.spans[ri][b] != self.spans[ri][a]: break
                    if not p[b][3]: continue
                    W = p[b][0] - p[a][0] + SIGN_ON
                    if W > W_MAX: break
                    kind = "TRIPPER" if W < TRIPPER_W else "STRAIGHT"
                    cols.append(dict(kind=kind, pieces=[(ri, a, b)], W=W, cost=cost(W, kind, P)))
        return cols

    def price(self, dual, mu, P, limit=4000):
        """2-piece duties with negative reduced cost."""
        pref = []
        for ri, p in enumerate(self.pts):
            acc = [0.0]
            for k in range(len(p) - 1):
                sid = self.segid[ri][k]
                acc.append(acc[-1] + (dual[sid] if sid is not None else 0.0))
            pref.append(np.array(acc))
        found = []
        for r1, p1 in enumerate(self.pts):
            t1 = np.array([q[0] for q in p1]); sp1 = self.spans[r1]
            for b, qb in enumerate(p1):
                if not qb[3]: continue
                A = [a for a in range(b) if p1[a][2] and sp1[a] == sp1[b] and qb[0] - p1[a][0] >= P["min_piece"]]
                if not A: continue
                A = np.array(A)
                vA = pref[r1][b] - pref[r1][A]; lA = qb[0] - t1[A]; tA = t1[A]
                for (tc, r2, c) in self.starts_at.get(qb[1], []):
                    g = tc - qb[0]
                    if g < -P["swap_back"]: continue
                    swap = g < 60 and r2 != r1 and self.swappable(r1, b, r2, c)
                    if g < 0 and not swap: continue
                    if g > GAP_MAX: break
                    if r2 == r1 and c <= b: continue
                    split = g >= 60
                    if not split and r2 == r1: continue
                    p2 = self.pts[r2]; sp2 = self.spans[r2]
                    Dd = [d for d in range(c + 1, len(p2)) if sp2[d] == sp2[c] and p2[d][3] and p2[d][0] - tc >= P["min_piece"]]
                    if not Dd: continue
                    Dd = np.array(Dd)
                    t2 = np.array([p2[d][0] for d in Dd])
                    vD = pref[r2][Dd] - pref[r2][c]; lD = t2 - tc
                    if split or g < 0: W = lA[:, None] + lD[None, :] + SIGN_ON
                    else: W = (t2[None, :] - tA[:, None]) + SIGN_ON
                    base = P["fix"] + P["ot"] * np.maximum(0, W - W_IDEAL_MIN) + P["over"] * np.maximum(0, W - W_IDEAL_MAX)
                    base = base + np.where(W < TRIPPER_W, P["tripper"], 0)
                    variants = [("SPLIT", P["split"], -mu)] if split else [("SWAP", P["swap"], 0.0) if swap else ("STRAIGHT2", P["straight2"], 0.0)]
                    if split and g <= 120 and P.get("meal") is not None: variants.append(("MEAL", P["meal"], 0.0))
                    for kind, pen, dual_extra in variants:
                        rc = base + pen + dual_extra - vA[:, None] - vD[None, :]
                        rc = np.where(W > W_MAX, np.inf, rc)
                        i, j = np.unravel_index(np.argmin(rc), rc.shape)
                        if rc[i, j] < -1e-6:
                            found.append((rc[i, j], dict(kind=kind, pieces=[(r1, int(A[i]), b), (r2, c, int(Dd[j]))], W=int(W[i, j]),
                                                         cost=float(base[i, j] + pen))))
        found.sort(key=lambda x: x[0])
        return [f[1] for f in found[:limit]]


def colsegs(B, col):
    s = []
    for (ri, a, b) in col["pieces"]: s.extend(B.segs(ri, a, b))
    return s


def solve_branch(B, P=None, log=print, lp_rounds=40, mip_time=180):
    P = dict(DEF, **(P or {}))
    Q = P["split_quota"][B.branch]
    cols = B.singles(P)
    keys = set()
    def key(c): return (c["kind"], tuple(c["pieces"]))
    for c in cols: keys.add(key(c))
    nseg = len(B.seg)
    for rnd in range(lp_rounds):
        lp = pywraplp.Solver.CreateSolver("GLOP")
        x = [lp.NumVar(0, 1, "") for _ in cols]
        art = [lp.NumVar(0, 1, "") for _ in range(nseg)]
        qs = lp.NumVar(0, lp.infinity(), "")
        cons = [lp.Constraint(1, 1) for _ in range(nseg)]
        for j, c in enumerate(cols):
            for s in colsegs(B, c): cons[s].SetCoefficient(x[j], 1)
        for s in range(nseg): cons[s].SetCoefficient(art[s], 1)
        qc = lp.Constraint(-lp.infinity(), Q)
        for j, c in enumerate(cols):
            if c["kind"] == "SPLIT": qc.SetCoefficient(x[j], 1)
        qc.SetCoefficient(qs, -1)
        obj = lp.Objective()
        for j, c in enumerate(cols): obj.SetCoefficient(x[j], c["cost"])
        for a in art: obj.SetCoefficient(a, 1e5)
        obj.SetCoefficient(qs, P["quota_soft"])
        obj.SetMinimization()
        lp.Solve()
        dual = [c.dual_value() for c in cons]
        mu = qc.dual_value()  # <= 0
        new = [c for c in B.price(dual, mu, P) if key(c) not in keys]
        log(f"  lp {rnd}: obj={obj.Value():.0f} cols={len(cols)} new={len(new)}")
        if not new: break
        for c in new: keys.add(key(c)); cols.append(c)

    # integer
    mip = pywraplp.Solver.CreateSolver("SCIP")
    x = [mip.BoolVar("") for _ in cols]
    qs = mip.NumVar(0, mip.infinity(), "")
    cover = collections.defaultdict(list)
    for j, c in enumerate(cols):
        for s in colsegs(B, c): cover[s].append(j)
    for s in range(nseg):
        mip.Add(sum(x[j] for j in cover[s]) == 1)
    mip.Add(sum(x[j] for j, c in enumerate(cols) if c["kind"] == "SPLIT") - qs <= Q)
    mip.Minimize(sum(c["cost"] * x[j] for j, c in enumerate(cols)) + P["quota_soft"] * qs)
    mip.SetTimeLimit(mip_time * 1000)
    st = mip.Solve()
    assert st in (pywraplp.Solver.OPTIMAL, pywraplp.Solver.FEASIBLE), st
    chosen = [cols[j] for j in range(len(cols)) if x[j].solution_value() > 0.5]
    B.last_bound = mip.Objective().BestBound(); B.last_obj = mip.Objective().Value()
    log(f"  mip: obj={mip.Objective().Value():.0f} bound={mip.Objective().BestBound():.0f} duties={len(chosen)}")
    return chosen


def report(B, duties, name=""):
    k = collections.Counter(d["kind"] for d in duties)
    W = [d["W"] for d in duties]
    ot = sum(max(0, w - W_IDEAL_MIN) for w in W)
    over = sum(1 for w in W if w > W_IDEAL_MAX)
    short = sum(1 for w in W if w < W_IDEAL_MIN)
    splits_same = sum(1 for d in duties if d["kind"] == "SPLIT" and d["pieces"][0][0] == d["pieces"][1][0])
    return (f"{name} {BNAME[B.branch]}: duties={len(duties)} {dict(k)} work={sum(W)/60:.0f}h "
            f"gap={getattr(B,'last_obj',0)-getattr(B,'last_bound',0):.0f} overtime={ot/60:.0f}h >10h24={over} <8h24={short} split-same-vehicle={splits_same} runs={len(B.runs)}")
