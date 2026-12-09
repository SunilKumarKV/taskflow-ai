-- CreateEnum
CREATE TYPE "AiTaskStatus" AS ENUM ('PENDING', 'SUCCEEDED', 'INVALID_OUTPUT', 'PROVIDER_FAILED', 'TIMED_OUT', 'INTERRUPTED');

-- CreateTable
CREATE TABLE "AiTaskRequest" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "status" "AiTaskStatus" NOT NULL DEFAULT 'PENDING',
    "draftCount" INTEGER,
    "approvedCount" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    "approvedAt" TIMESTAMP(3),

    CONSTRAINT "AiTaskRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AiTaskRequest_organizationId_createdAt_idx" ON "AiTaskRequest"("organizationId", "createdAt");

-- CreateIndex
CREATE INDEX "AiTaskRequest_organizationId_projectId_createdAt_id_idx" ON "AiTaskRequest"("organizationId", "projectId", "createdAt", "id");

-- AddForeignKey
ALTER TABLE "AiTaskRequest" ADD CONSTRAINT "AiTaskRequest_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

