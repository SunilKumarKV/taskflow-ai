CREATE TABLE "WeeklyReportSnapshot" (
    "organizationId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "from" TEXT NOT NULL,
    "to" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "editorId" TEXT,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "WeeklyReportSnapshot_pkey" PRIMARY KEY ("organizationId", "projectId", "from", "to"),
    CONSTRAINT "WeeklyReportSnapshot_project_fkey" FOREIGN KEY ("organizationId", "projectId")
        REFERENCES "Project"("organizationId", "id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "WeeklyReportSnapshot_editorId_fkey" FOREIGN KEY ("editorId")
        REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX "WeeklyReportSnapshot_history_idx"
    ON "WeeklyReportSnapshot" ("organizationId", "projectId", "updatedAt", "from", "to");
