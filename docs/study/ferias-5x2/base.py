import json, os, collections

here = os.path.dirname(os.path.abspath(__file__))
D = json.load(open(os.path.join(here, "data.json")))
T = {t["id"]: t for t in D["trips"]}
LOC = D["locs"]; M = D["matrix"]; BR = D["branches"]
RC = [k for k, v in BR.items() if v.startswith("RC")][0]
VP = [k for k, v in BR.items() if v.startswith("VP")][0]
BNAME = {RC: "RAPIDO", VP: "VPAR"}
for t in D["trips"]:
    ops = t["ops"] or []
    t["branch"] = RC if t["line"] == "A07" else (ops[0] if len(ops) == 1 else None)
    assert t["branch"], t["line"]
    vt = t["vt"] or {}
    t["micro_ok"] = "MICRO_BUS" in (vt.get("allowed") or [])
    t["micro_pref"] = vt.get("preferred") == "MICRO_BUS"

DEPOTS = {k: v for k, v in LOC.items() if v["depot"]}
DEPOT_BY_CODE = {v["code"]: k for k, v in DEPOTS.items()}
GAR_RC = DEPOT_BY_CODE["A0318-001"]; GAR_VP = DEPOT_BY_CODE["B0715-001"]
BRANCH_DEPOTS = {RC: [GAR_RC], VP: [GAR_RC, GAR_VP]}
DEPOT_CAP = {(VP, GAR_VP): 30}

# each line's garage — where the current plan keeps most of its trips
_ld = collections.defaultdict(collections.Counter)
for _b in D["blocks"]:
    for _t in _b["trips"]: _ld[T[_t]["line"]][_b["depot"]] += 1
LINE_DEPOT = {l: c.most_common(1)[0][0] for l, c in _ld.items()}

STAND = set(D["stand"])
DEFAULT_IT = D["general"]["defaultIntervalTypeId"]
STAND_THRESHOLD = 60
MAX_STAND = 600
DEADRUN_GAP = 1

# lines whose directions don't pair (special services) — a line change around them is free
_dirs = collections.defaultdict(collections.Counter)
for t in D["trips"]: _dirs[t["line"]][t["dir"]] += 1
SPECIAL = {l for l, c in _dirs.items() if min(c["OUTBOUND"], c["INBOUND"]) == 0 or l == "F01"}


def mins(a, b):
    if a == b: return 0
    v = M.get(f"{a}:{b}")
    return v[0] if v else None


def km(a, b):
    if a == b: return 0
    v = M.get(f"{a}:{b}")
    return v[1] if v else None


def clock(m):
    return f"{(m // 60) % 24:02d}:{m % 60:02d}"


def code(l):
    return LOC[l]["code"]


# ── units: plain trips, and trip groups (bundleId) kept whole ─────────────────────────────
def build_units():
    home = {}
    for b in D["blocks"]:
        for tid in b["trips"]: home[tid] = b
    groups = collections.defaultdict(list)
    for t in D["trips"]:
        if t["bundle"]: groups[t["bundle"]].append(t)
    units = []
    done = set()
    for bid, ts in groups.items():
        ts.sort(key=lambda t: t["dep"])
        b = home[ts[0]["id"]]
        lo, hi = ts[0]["dep"], ts[-1]["arr"]
        own = lambda r: r["bundle"] == bid or (r["dep"] >= lo and r["arr"] <= hi)
        rows_d = [dict(r, bundle=bid) for r in b["deadruns"] if own(r)]
        rows_i = [dict(r, bundle=bid) for r in b["intervals"] if own(r)]
        if len(ts) < 2 and not rows_d and not rows_i: continue
        units.append(dict(id="bundle:" + bid, trips=ts, rows_d=rows_d, rows_i=rows_i))
        done.update(t["id"] for t in ts)
    for t in D["trips"]:
        if t["id"] not in done: units.append(dict(id=t["id"], trips=[t], rows_d=[], rows_i=[]))
    for u in units:
        f, l = u["trips"][0], u["trips"][-1]
        u.update(dep=f["dep"], arr=l["arr"], o=f["o"], d=l["d"], branch=f["branch"],
                 first=f, last=l, micro_ok=all(t["micro_ok"] for t in u["trips"]))
        # a group that starts/ends at the depot through its own ACCESS/RETURN
        acc = [r for r in u["rows_d"] if r["type"] == "ACCESS"]
        ret = [r for r in u["rows_d"] if r["type"] == "RETURN"]
        if acc: u["dep"], u["o"] = acc[0]["dep"], acc[0]["o"]
        if ret: u["arr"], u["d"] = ret[-1]["arr"], ret[-1]["d"]
    for u in units: u["depot"] = LINE_DEPOT[u["first"]["line"]]
    units.sort(key=lambda u: u["dep"])
    return units


# links the current plan already makes (direct, not through the depot) — kept as legal even
# when they break the new rules (short layover, special line changes)
def current_links():
    links = set()
    for b in D["blocks"]:
        tr = sorted([T[i] for i in b["trips"]], key=lambda t: t["dep"])
        for a, n in zip(tr, tr[1:]):
            depot = any(d["type"] == "RETURN" and d["dep"] >= a["arr"] and d["arr"] <= n["dep"] for d in b["deadruns"])
            if not depot: links.add((a["id"], n["id"]))
    return links


def stand_ok(a_trip, b_trip):
    return f'{a_trip["route"]}:{a_trip["d"]}' in STAND or f'{b_trip["route"]}:{b_trip["o"]}' in STAND


def line_change_ok(a_trip, b_trip):
    if a_trip["line"] == b_trip["line"]: return True
    if a_trip["line"] in SPECIAL or b_trip["line"] in SPECIAL: return True
    return a_trip["dir"] == "INBOUND" and b_trip["dir"] == "OUTBOUND"
