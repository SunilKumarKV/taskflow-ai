BEGIN;

CREATE TABLE "TaskCompletion" (
  "id" BIGSERIAL PRIMARY KEY,
  "organizationId" TEXT NOT NULL,
  "projectId" TEXT NOT NULL,
  "taskId" TEXT NOT NULL,
  "completedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "TaskCompletion_organizationId_projectId_fkey"
    FOREIGN KEY ("organizationId", "projectId")
    REFERENCES "Project" ("organizationId", "id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "TaskCompletion_organizationId_completedAt_projectId_taskId_idx"
  ON "TaskCompletion" ("organizationId", "completedAt", "projectId", "taskId");

CREATE INDEX "TaskCompletion_organizationId_projectId_completedAt_taskId_idx"
  ON "TaskCompletion" ("organizationId", "projectId", "completedAt", "taskId");

-- Keep recorded transitions when a task is reopened or deleted.
CREATE FUNCTION taskflow_record_completion() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."status" = 'DONE' THEN
    IF TG_OP = 'INSERT' OR OLD."status" IS DISTINCT FROM NEW."status" THEN
      INSERT INTO "TaskCompletion" ("organizationId", "projectId", "taskId", "completedAt")
      VALUES (NEW."organizationId", NEW."projectId", NEW."id", statement_timestamp());
    END IF;
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER taskflow_record_completion
  AFTER INSERT OR UPDATE OF "status" ON "Task"
  FOR EACH ROW EXECUTE FUNCTION taskflow_record_completion();

COMMIT;
