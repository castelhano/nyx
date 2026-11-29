-- AlterTable
ALTER TABLE "transit_route_localities" ADD COLUMN     "allowsLineChange" BOOLEAN NOT NULL DEFAULT true;

-- Data: passengers stay aboard at the end of an outbound route (the way back starts there), so
-- the vehicle may not go on as another line — every line but F01, whose passengers all get off
UPDATE "transit_route_localities" rl
SET "allowsLineChange" = false
FROM "transit_routes" r
JOIN "transit_lines" l ON l."id" = r."lineId"
WHERE rl."routeId" = r."id"
  AND r."direction" = 'OUTBOUND'
  AND l."code" <> 'F01'
  AND rl."sequence" = (SELECT MAX(x."sequence") FROM "transit_route_localities" x WHERE x."routeId" = r."id");
