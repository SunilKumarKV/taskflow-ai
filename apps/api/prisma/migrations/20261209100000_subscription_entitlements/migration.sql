-- CreateEnum
CREATE TYPE "OrganizationPlan" AS ENUM ('FREE', 'PRO');

-- AlterTable
ALTER TABLE "Organization" ADD COLUMN     "plan" "OrganizationPlan" NOT NULL DEFAULT 'FREE',
ADD COLUMN     "planChangedAt" TIMESTAMPTZ(3);

-- CreateTable
CREATE TABLE "BillingPlanEvent" (
    "provider" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "plan" "OrganizationPlan" NOT NULL,
    "occurredAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "BillingPlanEvent_pkey" PRIMARY KEY ("provider","eventId")
);

-- CreateIndex
CREATE INDEX "BillingPlanEvent_organizationId_idx" ON "BillingPlanEvent"("organizationId");

-- AddForeignKey
ALTER TABLE "BillingPlanEvent" ADD CONSTRAINT "BillingPlanEvent_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
