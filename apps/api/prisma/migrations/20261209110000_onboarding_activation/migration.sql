CREATE TABLE "OrganizationFirstTaskDone" (
    "organizationId" TEXT NOT NULL,
    "recordedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "OrganizationFirstTaskDone_pkey" PRIMARY KEY ("organizationId"),
    CONSTRAINT "OrganizationFirstTaskDone_organizationId_fkey"
        FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
