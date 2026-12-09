-- CreateEnum
CREATE TYPE "ActivityAction" AS ENUM ('PROJECT_CREATED', 'PROJECT_UPDATED', 'PROJECT_DELETED', 'TASK_CREATED', 'TASK_UPDATED', 'TASK_MOVED', 'TASK_DELETED', 'TASK_COMMENTED', 'LABEL_CREATED', 'LABEL_UPDATED', 'LABEL_DELETED');

-- CreateTable
CREATE TABLE "ProjectActivity" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "actorEmail" TEXT NOT NULL,
    "action" "ActivityAction" NOT NULL,
    "resourceId" TEXT NOT NULL,
    "resourceName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProjectActivity_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TaskComment" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "authorId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "mentionIds" TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TaskComment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InAppNotification" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "recipientId" TEXT NOT NULL,
    "commentId" TEXT NOT NULL,
    "readAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InAppNotification_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ProjectActivity_organizationId_projectId_createdAt_id_idx" ON "ProjectActivity"("organizationId", "projectId", "createdAt", "id");

-- CreateIndex
CREATE INDEX "TaskComment_organizationId_projectId_taskId_createdAt_id_idx" ON "TaskComment"("organizationId", "projectId", "taskId", "createdAt", "id");

-- CreateIndex
CREATE INDEX "TaskComment_authorId_idx" ON "TaskComment"("authorId");

-- CreateIndex
CREATE UNIQUE INDEX "TaskComment_organizationId_id_key" ON "TaskComment"("organizationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "TaskComment_organizationId_projectId_taskId_authorId_reques_key" ON "TaskComment"("organizationId", "projectId", "taskId", "authorId", "requestId");

-- CreateIndex
CREATE INDEX "InAppNotification_organizationId_recipientId_createdAt_id_idx" ON "InAppNotification"("organizationId", "recipientId", "createdAt", "id");

-- CreateIndex
CREATE INDEX "InAppNotification_organizationId_recipientId_readAt_idx" ON "InAppNotification"("organizationId", "recipientId", "readAt");

-- CreateIndex
CREATE INDEX "InAppNotification_organizationId_commentId_idx" ON "InAppNotification"("organizationId", "commentId");

-- CreateIndex
CREATE UNIQUE INDEX "InAppNotification_organizationId_recipientId_commentId_key" ON "InAppNotification"("organizationId", "recipientId", "commentId");

-- AddForeignKey
ALTER TABLE "ProjectActivity" ADD CONSTRAINT "ProjectActivity_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskComment" ADD CONSTRAINT "TaskComment_organizationId_projectId_taskId_fkey" FOREIGN KEY ("organizationId", "projectId", "taskId") REFERENCES "Task"("organizationId", "projectId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskComment" ADD CONSTRAINT "TaskComment_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InAppNotification" ADD CONSTRAINT "InAppNotification_organizationId_recipientId_fkey" FOREIGN KEY ("organizationId", "recipientId") REFERENCES "OrganizationMember"("organizationId", "userId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InAppNotification" ADD CONSTRAINT "InAppNotification_organizationId_commentId_fkey" FOREIGN KEY ("organizationId", "commentId") REFERENCES "TaskComment"("organizationId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

