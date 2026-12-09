-- CreateEnum
CREATE TYPE "TaskStatus" AS ENUM ('TODO', 'IN_PROGRESS', 'DONE');

-- CreateEnum
CREATE TYPE "TaskPriority" AS ENUM ('LOW', 'MEDIUM', 'HIGH', 'URGENT');

-- CreateTable
CREATE TABLE "Project" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Project_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Task" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "parentId" TEXT,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "deadline" TIMESTAMPTZ(3),
    "status" "TaskStatus" NOT NULL DEFAULT 'TODO',
    "priority" "TaskPriority" NOT NULL DEFAULT 'MEDIUM',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Task_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProjectLabel" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "name" TEXT NOT NULL,

    CONSTRAINT "ProjectLabel_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TaskAssignee" (
    "organizationId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,

    CONSTRAINT "TaskAssignee_pkey" PRIMARY KEY ("organizationId","projectId","taskId","userId")
);

-- CreateTable
CREATE TABLE "TaskLabel" (
    "organizationId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "labelId" TEXT NOT NULL,

    CONSTRAINT "TaskLabel_pkey" PRIMARY KEY ("organizationId","projectId","taskId","labelId")
);

-- CreateIndex
CREATE INDEX "Project_organizationId_createdAt_id_idx" ON "Project"("organizationId", "createdAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Project_organizationId_id_key" ON "Project"("organizationId", "id");

-- CreateIndex
CREATE INDEX "Task_organizationId_projectId_createdAt_id_idx" ON "Task"("organizationId", "projectId", "createdAt", "id");

-- CreateIndex
CREATE INDEX "Task_organizationId_projectId_parentId_idx" ON "Task"("organizationId", "projectId", "parentId");

-- CreateIndex
CREATE INDEX "Task_organizationId_projectId_status_createdAt_id_idx" ON "Task"("organizationId", "projectId", "status", "createdAt", "id");

-- CreateIndex
CREATE INDEX "Task_organizationId_projectId_priority_createdAt_id_idx" ON "Task"("organizationId", "projectId", "priority", "createdAt", "id");

-- CreateIndex
CREATE INDEX "Task_organizationId_projectId_deadline_idx" ON "Task"("organizationId", "projectId", "deadline");

-- CreateIndex
CREATE UNIQUE INDEX "Task_organizationId_projectId_id_key" ON "Task"("organizationId", "projectId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ProjectLabel_organizationId_projectId_id_key" ON "ProjectLabel"("organizationId", "projectId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ProjectLabel_organizationId_projectId_name_key" ON "ProjectLabel"("organizationId", "projectId", "name");

-- CreateIndex
CREATE INDEX "TaskAssignee_organizationId_projectId_userId_taskId_idx" ON "TaskAssignee"("organizationId", "projectId", "userId", "taskId");

-- CreateIndex
CREATE INDEX "TaskAssignee_organizationId_userId_idx" ON "TaskAssignee"("organizationId", "userId");

-- CreateIndex
CREATE INDEX "TaskLabel_organizationId_projectId_labelId_taskId_idx" ON "TaskLabel"("organizationId", "projectId", "labelId", "taskId");

-- AddForeignKey
ALTER TABLE "Project" ADD CONSTRAINT "Project_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Task" ADD CONSTRAINT "Task_organizationId_projectId_fkey" FOREIGN KEY ("organizationId", "projectId") REFERENCES "Project"("organizationId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Task" ADD CONSTRAINT "Task_organizationId_projectId_parentId_fkey" FOREIGN KEY ("organizationId", "projectId", "parentId") REFERENCES "Task"("organizationId", "projectId", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "ProjectLabel" ADD CONSTRAINT "ProjectLabel_organizationId_projectId_fkey" FOREIGN KEY ("organizationId", "projectId") REFERENCES "Project"("organizationId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskAssignee" ADD CONSTRAINT "TaskAssignee_organizationId_projectId_taskId_fkey" FOREIGN KEY ("organizationId", "projectId", "taskId") REFERENCES "Task"("organizationId", "projectId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskAssignee" ADD CONSTRAINT "TaskAssignee_organizationId_userId_fkey" FOREIGN KEY ("organizationId", "userId") REFERENCES "OrganizationMember"("organizationId", "userId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskLabel" ADD CONSTRAINT "TaskLabel_organizationId_projectId_taskId_fkey" FOREIGN KEY ("organizationId", "projectId", "taskId") REFERENCES "Task"("organizationId", "projectId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskLabel" ADD CONSTRAINT "TaskLabel_organizationId_projectId_labelId_fkey" FOREIGN KEY ("organizationId", "projectId", "labelId") REFERENCES "ProjectLabel"("organizationId", "projectId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

