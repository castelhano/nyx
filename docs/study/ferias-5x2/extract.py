import json, psycopg, os
from psycopg.rows import dict_row

P = "56582ce1-51e5-4876-9776-bed5b473319b"
here = os.path.dirname(os.path.abspath(__file__))
url = os.environ["DATABASE_URL"].split("?")[0]
con = psycopg.connect(url, row_factory=dict_row)
q = lambda sql, *a: con.execute(sql, a).fetchall()

trips = q('''
select t.id, t."routeId" route, t."departureMinutes" dep, t."arrivalMinutes" arr, t."bundleId" bundle,
       r.direction dir, r."originLocalityId" o, r."destinationLocalityId" d, l.id "lineId", l.code line,
       l."vehicleTypes" vt,
       (select array_agg(op."branchId") from transit_line_operators op where op."lineId"=l.id) ops
from transit_trips t join transit_routes r on r.id=t."routeId" join transit_lines l on l.id=r."lineId"
where t."vehiclePlanId"=%s order by t."departureMinutes"''', P)

blocks = q('''select id, "blockNumber" n, "branchId" branch, "depotId" depot, "vehicleType" vt from transit_vehicle_blocks
where "vehiclePlanId"=%s order by "blockNumber"''', P)
for b in blocks:
    b["trips"] = [r["tripId"] for r in q('select "tripId" from transit_block_trips where "vehicleBlockId"=%s order by sequence', b["id"])]
    b["deadruns"] = q('''select type, "originLocalityId" o, "destinationLocalityId" d, "departureMinutes" dep, "arrivalMinutes" arr, "bundleId" bundle
        from transit_block_deadruns where "vehicleBlockId"=%s order by "departureMinutes"''', b["id"])
    b["intervals"] = q('''select "intervalTypeId" it, "departureMinutes" dep, "arrivalMinutes" arr, "bundleId" bundle
        from transit_block_intervals where "vehicleBlockId"=%s order by "departureMinutes"''', b["id"])

matrix = {f'{r["originId"]}:{r["destinationId"]}': [round(r["baseMinutes"] * r["speedRatio"]), r["distanceKm"]]
          for r in q('select "originId","destinationId","baseMinutes","speedRatio","distanceKm" from transit_travel_times')}
locs = {r["id"]: {"code": r["code"], "name": r["name"], "depot": r["isDepot"], "cfg": r["depot"]}
        for r in q('select id, code, name, "isDepot", depot from transit_localities')}
stand = [f'{r["routeId"]}:{r["localityId"]}' for r in q('select "routeId","localityId" from transit_route_localities where "allowsVehicleStand" and "localityId" is not null')]
gen = q("select value from settings where key='transit.general'")[0]["value"]
it = q('select id, name, "minMinutes", "maxMinutes" from transit_interval_types')
branches = {r["id"]: r["name"] for r in q("select id, name from branches")}

json.dump(dict(trips=trips, blocks=blocks, matrix=matrix, locs=locs, stand=stand, general=gen, intervalTypes=it, branches=branches),
          open(os.path.join(here, "data.json"), "w"), default=str)
print(len(trips), len(blocks), len(matrix), len(stand))
