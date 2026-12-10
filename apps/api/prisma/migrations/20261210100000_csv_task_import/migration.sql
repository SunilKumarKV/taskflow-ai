CREATE TABLE "TaskCsvImport" (
    "organizationId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "digest" TEXT NOT NULL,
    "importedCount" INTEGER NOT NULL,
    CONSTRAINT "TaskCsvImport_pkey" PRIMARY KEY ("organizationId", "projectId", "actorId", "key"),
    CONSTRAINT "TaskCsvImport_project_fkey" FOREIGN KEY ("organizationId", "projectId")
        REFERENCES "Project"("organizationId", "id") ON DELETE CASCADE ON UPDATE CASCADE
);
