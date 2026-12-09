-- AlterEnum
ALTER TYPE "AiTaskStatus" ADD VALUE 'RUNNING';

-- AlterTable
ALTER TABLE "AiTaskRequest" ADD COLUMN     "attempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "availableAt" TIMESTAMP(3),
ADD COLUMN     "claimToken" TEXT,
ADD COLUMN     "correlationId" TEXT,
ADD COLUMN     "jobExpiresAt" TIMESTAMP(3),
ADD COLUMN     "jobInput" TEXT,
ADD COLUMN     "jobError" TEXT,
ADD COLUMN     "jobResult" JSONB,
ADD COLUMN     "leaseUntil" TIMESTAMP(3),
ADD COLUMN     "resultExpiresAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "AiTaskRequest_status_availableAt_idx" ON "AiTaskRequest"("status", "availableAt");

-- CreateIndex
CREATE INDEX "AiTaskRequest_status_leaseUntil_idx" ON "AiTaskRequest"("status", "leaseUntil");

-- CreateIndex
CREATE INDEX "AiTaskRequest_jobExpiresAt_idx" ON "AiTaskRequest"("jobExpiresAt");

-- CreateIndex
CREATE INDEX "AiTaskRequest_resultExpiresAt_idx" ON "AiTaskRequest"("resultExpiresAt");

