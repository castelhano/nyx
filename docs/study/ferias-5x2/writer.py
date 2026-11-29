"""Writes a final solution into the copy plan: replaces its blocks and creates a DRAFT crew plan
(rows as VehicleSolverService.accept / CrewSolverService.accept build them)."""
import sys, re, uuid, json, pickle, collections, copy
import psycopg
from base import *
from crew import Branch
from blocks import materialize

P = "56582ce1-51e5-4876-9776-bed5b473319b"
assert len(sys.argv) > 1
S = pickle.load(open(sys.argv[1], "rb"))
desc = sys.argv[2] if len(sys.argv) > 2 else "Escala 5x2 (estudo)"
units = build_units()


def natkey(s):
    return [(0, int(x), "") if x.isdigit() else (1, 0, x) for x in re.findall(r"\d+|\D+", s)]


blocks = []   # dict(branch, depot, vt, runs=[run dicts], ev)
run_block = {}
for br in [RC, VP]:
    R = S["res"][br]
    for vi, v in enumerate(R["vehicles"]):
        rs = [R["runs"][ri] for ri in v]
        assert all(r["out"] == r["inn"] == rs[0]["out"] for r in rs), "depot mismatch"
        ev = dict(trips=[], deadruns=[], intervals=[])
        for r in rs:
            e = materialize(units, r)
            for k in ev: ev[k].extend(e[k])
        b = dict(id=str(uuid.uuid4()), branch=br, depot=rs[0]["out"], vt="STANDARD", ev=ev)
        cnt = collections.Counter(t["line"] for t in ev["trips"])
        best = ev["trips"][0]["line"]
        for c, n in cnt.items():
            if n > cnt[best]: best = c
        b["main"] = best
        b["first"] = min(t["dep"] for t in ev["trips"])
        blocks.append(b)
        for ri in v: run_block[(br, ri)] = b

# micro buses: up to the current count per depot, on blocks whose lines all take one
cur_micro = collections.Counter(b["depot"] for b in D["blocks"] if b["vt"] == "MICRO_BUS")
for dep, n in cur_micro.items():
    cands = [b for b in blocks if b["depot"] == dep and all(t["micro_ok"] for t in b["ev"]["trips"])]
    cands.sort(key=lambda b: -sum(t["micro_pref"] for t in b["ev"]["trips"]) / len(b["ev"]["trips"]))
    for b in cands[:n]:
        if any(t["micro_pref"] for t in b["ev"]["trips"]): b["vt"] = "MICRO_BUS"

blocks.sort(key=lambda b: (natkey(b["main"]), b["first"]))
for n, b in enumerate(blocks, 1): b["n"] = n

# duties
duties = []
for br in [RC, VP]:
    R = S["res"][br]
    NB = Branch(units, R["runs"], br)
    for d in R["duties"]:
        pcs = []
        for (ri, a, b) in d["pieces"]:
            p = NB.pts[ri]
            pcs.append(dict(block=run_block[(br, ri)]["id"], s=p[a][0], e=p[b][0], sl=p[a][1], el=p[b][1]))
        pcs.sort(key=lambda x: x["s"])
        kind = d["kind"]
        if kind == "STRAIGHT2": kind = "STRAIGHT"
        duties.append(dict(id=str(uuid.uuid4()), branch=br, kind=kind, pieces=pcs, W=d["W"]))
duties.sort(key=lambda d: (0 if d["branch"] == RC else 1, d["pieces"][0]["s"]))
for n, d in enumerate(duties, 1): d["n"] = n

url = os.environ["DATABASE_URL"].split("?")[0]
con = psycopg.connect(url, autocommit=True)
crew = con.execute("select value from settings where key='transit.crew' and scope='global'").fetchone()[0]
st = copy.deepcopy(crew)
r = st["range"]
r["workTime"].update(floor=240, idealMin=504, idealMax=624, ceiling=660)
r["spread"].update(floor=0, idealMin=0, idealMax=660, ceiling=940)
r["splitInterval"].update(floor=60, idealMin=60, idealMax=240, ceiling=280)
st["maxContinuousDrivingMinutes"] = 660

now = "now()"
with con.transaction():
    cur = con.cursor()
    cur.execute('delete from transit_crew_plans where "vehiclePlanId"=%s', (P,))
    cur.execute('delete from transit_vehicle_blocks where "vehiclePlanId"=%s', (P,))
    for b in blocks:
        cur.execute('''insert into transit_vehicle_blocks (id, "vehiclePlanId", "branchId", "blockNumber", "depotId", "vehicleType", "isStale", "hasIssues", "createdAt", "updatedAt")
            values (%s,%s,%s,%s,%s,%s,true,false,now(),now())''', (b["id"], P, b["branch"], b["n"], b["depot"], b["vt"]))
        for k, t in enumerate(sorted(b["ev"]["trips"], key=lambda t: t["dep"]), 1):
            cur.execute('''insert into transit_block_trips (id, "vehicleBlockId", "tripId", sequence, "createdAt", "updatedAt")
                values (%s,%s,%s,%s,now(),now())''', (str(uuid.uuid4()), b["id"], t["id"], k))
        for x in b["ev"]["deadruns"]:
            cur.execute('''insert into transit_block_deadruns (id, "vehicleBlockId", type, "originLocalityId", "destinationLocalityId", "departureMinutes", "arrivalMinutes", "bundleId", "createdAt", "updatedAt")
                values (%s,%s,%s,%s,%s,%s,%s,%s,now(),now())''', (str(uuid.uuid4()), b["id"], x["type"], x["o"], x["d"], x["dep"], x["arr"], x.get("bundle")))
        for x in b["ev"]["intervals"]:
            cur.execute('''insert into transit_block_intervals (id, "vehicleBlockId", "intervalTypeId", "departureMinutes", "arrivalMinutes", "bundleId", "createdAt", "updatedAt")
                values (%s,%s,%s,%s,%s,%s,now(),now())''', (str(uuid.uuid4()), b["id"], x.get("it") or DEFAULT_IT, x["dep"], x["arr"], x.get("bundle")))
    cp = str(uuid.uuid4())
    cur.execute('''insert into transit_crew_plans (id, "vehiclePlanId", description, status, settings, "generatedAt", "createdAt", "updatedAt")
        values (%s,%s,%s,'DRAFT',%s,now(),now(),now())''', (cp, P, desc, json.dumps(st)))
    for d in duties:
        cur.execute('''insert into transit_duties (id, "crewPlanId", role, "dutyNumber", kind, "branchId", "isStale", "hasIssues", "shiftPinned", "createdAt", "updatedAt")
            values (%s,%s,'DRIVER',%s,%s,%s,false,false,false,now(),now())''', (d["id"], cp, d["n"], d["kind"], d["branch"]))
        for k, p in enumerate(d["pieces"], 1):
            cur.execute('''insert into transit_duty_pieces (id, "dutyId", "vehicleBlockId", sequence, "startMinutes", "endMinutes", "startLocalityId", "endLocalityId", "isStale", "createdAt", "updatedAt")
                values (%s,%s,%s,%s,%s,%s,%s,%s,false,now(),now())''', (str(uuid.uuid4()), d["id"], p["block"], k, p["s"], p["e"], p["sl"], p["el"]))
print("blocks", len(blocks), "duties", len(duties), "crewPlan", cp)
open(os.path.join(here, "last_crewplan.txt"), "w").write(cp)
