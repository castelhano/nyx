-- Data: the vehicle block's longest span moves from the score criterion it lived in
-- (range.minBlockDuration.ceiling, a criterion that leaves the score with distributionVariance)
-- to its own planning setting, maxBlockDurationMinutes — same value, scope settings and the
-- plans' own copies. The old keys stay in the JSON until the next save drops them.
UPDATE "settings"
SET "value" = jsonb_set("value"::jsonb, '{maxBlockDurationMinutes}', ("value"::jsonb #> '{range,minBlockDuration,ceiling}'))
WHERE "key" = 'transit.planning'
  AND "value"::jsonb #> '{range,minBlockDuration,ceiling}' IS NOT NULL
  AND NOT ("value"::jsonb ? 'maxBlockDurationMinutes');

UPDATE "transit_vehicle_plans"
SET "settings" = jsonb_set("settings"::jsonb, '{maxBlockDurationMinutes}', ("settings"::jsonb #> '{range,minBlockDuration,ceiling}'))
WHERE "settings" IS NOT NULL
  AND "settings"::jsonb #> '{range,minBlockDuration,ceiling}' IS NOT NULL
  AND NOT ("settings"::jsonb ? 'maxBlockDurationMinutes');
