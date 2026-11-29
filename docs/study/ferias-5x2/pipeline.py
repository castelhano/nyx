import sys, json, pickle, time, collections
from vsched import *
from crew import *
from finalize import apply, pair_vehicles
units = build_units()
vp = json.loads(sys.argv[1]); cp = json.loads(sys.argv[2]); tag = sys.argv[3]
sol = solve(units, vp); runs = chains(units, sol)
print("fleet", sum(sol["fleet"].values()), list(sol["fleet"].values()))
legal = {(i, j) for i, j, c in direct_links(units, current_links(), {})}
res = {}
for br in [RC, VP]:
    brun = [r for r in runs if r["branch"] == br]
    for it in range(4):
        B = Branch(units, brun, br, legal)
        duties = solve_branch(B, cp, log=lambda s: None)
        print(report(B, duties, f"{tag} it{it}"), flush=True)
        NB, out = apply(units, B, duties, legal)
        brun = NB.runs
        if not any(d["kind"] == "SWAP" for d in duties): break
    veh = pair_vehicles(NB, out, units)
    print(report(NB, out, tag + " final"), "vehicles", len(veh), flush=True)
    res[br] = dict(runs=NB.runs, duties=out, vehicles=veh)
pickle.dump(dict(vp=vp, cp=cp, res=res), open(f"final_{tag}.pkl", "wb"))
