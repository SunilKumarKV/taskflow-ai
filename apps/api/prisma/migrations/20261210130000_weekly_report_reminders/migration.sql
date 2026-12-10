BEGIN;

CREATE TABLE "WeeklyReportReminder" (
    "organizationId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "weekday" INTEGER NOT NULL CHECK ("weekday" BETWEEN 0 AND 6),
    "minuteOfDay" INTEGER NOT NULL CHECK ("minuteOfDay" BETWEEN 0 AND 1439),
    "nextAt" TIMESTAMPTZ(3),
    "lastPeriodFrom" TEXT,
    CONSTRAINT "WeeklyReportReminder_pkey" PRIMARY KEY ("organizationId", "projectId"),
    CONSTRAINT "WeeklyReportReminder_project_fkey" FOREIGN KEY ("organizationId", "projectId")
      REFERENCES "Project"("organizationId", "id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "WeeklyReportReminder_nextAt_idx" ON "WeeklyReportReminder" ("nextAt");

ALTER TABLE "InAppNotification"
    ALTER COLUMN "commentId" DROP NOT NULL,
    ADD COLUMN "reminderProjectId" TEXT,
    ADD COLUMN "reportFrom" TEXT,
    ADD COLUMN "reportTo" TEXT,
    ADD CONSTRAINT "InAppNotification_reportProject_fkey" FOREIGN KEY ("organizationId", "reminderProjectId")
      REFERENCES "Project"("organizationId", "id") ON DELETE CASCADE ON UPDATE CASCADE,
    ADD CONSTRAINT "InAppNotification_source_check" CHECK (
      ("commentId" IS NOT NULL AND "reminderProjectId" IS NULL AND "reportFrom" IS NULL AND "reportTo" IS NULL)
      OR ("commentId" IS NULL AND "reminderProjectId" IS NOT NULL AND "reportFrom" IS NOT NULL AND "reportTo" IS NOT NULL)
    );

CREATE INDEX "InAppNotification_organizationId_reminderProjectId_idx"
    ON "InAppNotification" ("organizationId", "reminderProjectId");

COMMIT;
