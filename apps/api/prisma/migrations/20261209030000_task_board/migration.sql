BEGIN;

ALTER TABLE "Project" ADD COLUMN "boardVersion" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Task" ADD COLUMN "position" INTEGER;

WITH ranked AS (
  SELECT "id", row_number() OVER (
    PARTITION BY "organizationId", "projectId", "status"
    ORDER BY "createdAt", "id"
  ) - 1 AS position
  FROM "Task"
)
UPDATE "Task"
SET "position" = ranked.position
FROM ranked
WHERE "Task"."id" = ranked."id";

-- A move may temporarily duplicate a position while shifting neighboring tasks.
ALTER TABLE "Task"
  ALTER COLUMN "position" SET NOT NULL,
  ADD CONSTRAINT "Task_position_nonnegative" CHECK ("position" >= 0),
  ADD CONSTRAINT "Task_organizationId_projectId_status_position_key"
    UNIQUE ("organizationId", "projectId", "status", "position") DEFERRABLE INITIALLY DEFERRED;

COMMIT;
