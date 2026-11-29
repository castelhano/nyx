"""Duties of the study's crew plan → CSV (one row per duty, pieces spelled out)."""
import csv, os, sys, psycopg, collections
from psycopg.rows import dict_row

here = os.path.dirname(os.path.abspath(__file__))
url = os.environ["DATABASE_URL"].split("?")[0]
cp = open(os.path.join(here, "last_crewplan.txt")).read().strip()
out = sys.argv[1]
con = psycopg.connect(url, row_factory=dict_row)
q = lambda s, *a: con.execute(s, a).fetchall()


def hhmm(m):
    return f"{m // 60:02d}:{m % 60:02d}"


branches = {r["id"]: ("RAPIDO" if r["name"].startswith("RC") else "VPAR") for r in q("select id, name from branches")}
duties = q('''select d.id, d."dutyNumber" n, d.kind, d."branchId" br, d.summary s, d.issues, s2.code shift
              from transit_duties d left join transit_crew_shifts s2 on s2.id=d."shiftId"
              where d."crewPlanId"=%s order by d."dutyNumber"''', cp)
pieces = collections.defaultdict(list)
for p in q('''select p."dutyId", p."startMinutes" s, p."endMinutes" e, ls.code sl, le.code el, b."blockNumber" car, b.id bid
              from transit_duty_pieces p join transit_duties d on d.id=p."dutyId" join transit_vehicle_blocks b on b.id=p."vehicleBlockId"
              join transit_localities ls on ls.id=p."startLocalityId" join transit_localities le on le.id=p."endLocalityId"
              where d."crewPlanId"=%s order by p.sequence''', cp):
    pieces[p["dutyId"]].append(p)
lines = {}
for r in q('''select b.id bid, t."departureMinutes" dep, t."arrivalMinutes" arr, l.code from transit_block_trips bt
              join transit_vehicle_blocks b on b.id=bt."vehicleBlockId" join transit_trips t on t.id=bt."tripId"
              join transit_routes r on r.id=t."routeId" join transit_lines l on l.id=r."lineId"
              join transit_crew_plans c on c."vehiclePlanId"=b."vehiclePlanId" where c.id=%s''', cp):
    lines.setdefault(r["bid"], []).append(r)

KIND = {"STRAIGHT": "CORRIDA", "SPLIT": "DUPLA PEGADA", "TRIPPER": "TRIPPER"}
with open(out, "w", newline="", encoding="utf-8-sig") as f:
    w = csv.writer(f, delimiter=";")
    w.writerow(["tabela", "empresa", "tipo", "turno", "pegada", "largada", "jornada_trabalhada", "intervalo_nao_remunerado",
                "hora_extra_sobre_8h24", "pedacos", "troca_de_carro",
                "carro_1", "inicio_1", "local_inicio_1", "fim_1", "local_fim_1", "linhas_1",
                "carro_2", "inicio_2", "local_inicio_2", "fim_2", "local_fim_2", "linhas_2", "pendencias"])
    for d in duties:
        s = d["s"] or {}
        ps = pieces[d["id"]]
        row = [d["n"], branches.get(d["br"], ""), KIND.get(d["kind"], d["kind"]), d["shift"] or "",
               hhmm(ps[0]["s"] - 5), hhmm(ps[-1]["e"]), hhmm(s.get("workMinutes", 0)),
               hhmm(ps[1]["s"] - ps[0]["e"]) if d["kind"] == "SPLIT" and len(ps) > 1 else "",
               hhmm(max(0, s.get("workMinutes", 0) - 504)), len(ps),
               "SIM" if len({p["car"] for p in ps}) > 1 and d["kind"] != "SPLIT" else ""]
        for p in ps[:2]:
            ls = []
            for t in sorted(lines.get(p["bid"], []), key=lambda t: t["dep"]):
                if t["arr"] > p["s"] and t["dep"] < p["e"] and (not ls or ls[-1] != t["code"]): ls.append(t["code"])
            row += [p["car"], hhmm(p["s"]), p["sl"], hhmm(p["e"]), p["el"], ",".join(ls)]
        if len(ps) < 2: row += [""] * 6
        row.append(", ".join(i["code"] for i in (d["issues"] or [])))
        w.writerow(row)
print("rows", len(duties), "→", out)
