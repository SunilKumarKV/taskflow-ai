import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { previewTaskCsv, type TaskCsvMapping } from './task-csv';
import { ActivityAction, AiRequestKind, AiTaskStatus, Prisma, TaskStatus } from '@prisma/client';
import { EntitlementsService } from '../billing/entitlements.service';
import { Telemetry } from '../observability/telemetry';
import { OrganizationScope, verified } from '../organizations/organization-scope';
import {
  CreateProject, CreateTask, LabelPath, MoveTask, PageQuery, ProjectPath, ProjectQuery, TaskPath, TaskQuery,
  UpdateProject, UpdateTask,
} from './project.dto';

import type { TaskDraft } from './ai/task-draft.schema';
import { recordActivity } from './project-activity';

const pageOrder = [{ createdAt: 'desc' }, { id: 'desc' }] satisfies
  Prisma.ProjectOrderByWithRelationInput[];
const taskLinks = {
  assignees: {
    where: { member: { user: verified } },
    select: { userId: true },
    orderBy: { userId: 'asc' },
  },
  labels: { select: { labelId: true }, orderBy: { labelId: 'asc' } },
} satisfies Prisma.TaskInclude;

type ProjectScope = { organizationId: string; projectId: string };
type TaskPosition = { id: string; status: TaskStatus; position: number };
type TaskRecord = Prisma.TaskGetPayload<{ include: typeof taskLinks }>;

function projectScope(path: ProjectPath): ProjectScope {
  return { organizationId: path.orgId, projectId: path.projectId };
}

function taskKey(path: TaskPath) {
  return { organizationId_projectId_id: { ...projectScope(path), id: path.taskId } };
}

function taskResponse({ assignees, labels, ...task }: TaskRecord) {
  return {
    ...task,
    assigneeIds: assignees.map(({ userId }) => userId),
    labelIds: labels.map(({ labelId }) => labelId),
  };
}

function deadline(value: string): Date {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) {
    throw new BadRequestException('Invalid deadline');
  }
  return date;
}

function taskData(input: UpdateTask) {
  const { title, description, status, priority, parentId, deadline: due } = input;
  return { title, description, status, priority, parentId, deadline: due == null ? due : deadline(due) };
}

@Injectable()
export class ProjectsService {
  constructor(
    private readonly scope: OrganizationScope,
    private readonly entitlements: EntitlementsService,
    private readonly telemetry: Telemetry,
  ) {}

  async createProject(actor: string, organizationId: string, input: CreateProject) {
    const project = await this.scope.manage(actor, organizationId, async (tx, membership) => {
      await this.entitlements.assertAvailable(tx, membership.organization, 'projects');
      const project = await tx.project.create({ data: { organizationId, name: input.name, description: input.description } });
      await recordActivity(tx, { organizationId, projectId: project.id }, actor,
        ActivityAction.PROJECT_CREATED, project.id, project.name);
      return project;
    });
    this.telemetry.record('project_created', { organizationId });
    return project;
  }

  listProjects(actor: string, organizationId: string, { limit, offset, q }: ProjectQuery) {
    return this.scope.read(actor, organizationId, async (tx) => {
      const where: Prisma.ProjectWhereInput = {
        organizationId,
        name: q === undefined ? undefined : { contains: q.replace(/[\\%_]/g, '\\$&'), mode: 'insensitive' },
      };
      const items = await tx.project.findMany({ where, take: limit, skip: offset, orderBy: pageOrder });
      return { items, total: await tx.project.count({ where }), limit, offset };
    });
  }

  getProject(actor: string, path: ProjectPath) {
    return this.scope.read(actor, path.orgId, (tx) => this.project(tx, projectScope(path)));
  }

  updateProject(actor: string, path: ProjectPath, input: UpdateProject) {
    return this.scope.manage(actor, path.orgId, async (tx) => {
      const { organizationId, projectId } = projectScope(path);
      await this.project(tx, { organizationId, projectId });
      const project = await tx.project.update({
        where: { organizationId_id: { organizationId, id: projectId } },
        data: { name: input.name, description: input.description },
      });
      await recordActivity(tx, { organizationId, projectId }, actor, ActivityAction.PROJECT_UPDATED, project.id, project.name);
      return project;
    });
  }

  async deleteProject(actor: string, path: ProjectPath) {
    await this.scope.manage(actor, path.orgId, async (tx) => {
      const scope = projectScope(path);
      const project = await this.project(tx, scope);
      await tx.project.delete({ where: { organizationId_id: { organizationId: path.orgId, id: project.id } } });
      await recordActivity(tx, scope, actor, ActivityAction.PROJECT_DELETED, project.id, project.name);
    });
  }

  getBoard(actor: string, path: ProjectPath) {
    return this.scope.read(actor, path.orgId, async (tx) => {
      const scope = projectScope(path);
      const project = await this.project(tx, scope);
      const records = await tx.task.findMany({
        where: scope, include: taskLinks, orderBy: [{ status: 'asc' }, { position: 'asc' }],
      });
      const tasksByStatus: Record<TaskStatus, ReturnType<typeof taskResponse>[]> = {
        TODO: [], IN_PROGRESS: [], DONE: [],
      };
      for (const record of records) {
        tasksByStatus[record.status].push(taskResponse(record));
      }
      return {
        projectId: path.projectId,
        version: project.boardVersion,
        columns: Object.values(TaskStatus).map((status) => ({ status, tasks: tasksByStatus[status] })),
      };
    });
  }

  async moveTask(actor: string, path: TaskPath, input: MoveTask) {
    const { firstDone, ...result } = await this.scope.write(actor, path.orgId, async (tx) => {
      const scope = projectScope(path);
      const project = await this.project(tx, scope);
      const current = await this.taskPosition(tx, path);
      if (project.boardVersion !== input.expectedVersion) {
        throw new ConflictException('Board changed. Reload it before retrying the move.');
      }
      if (!Object.values(TaskStatus).includes(input.status) ||
        !Number.isInteger(input.position) || input.position < 0) {
        throw new BadRequestException('Invalid destination status or position');
      }
      const destinationSize = await tx.task.count({
        where: { ...scope, status: input.status, id: { not: current.id } },
      });
      if (input.position > destinationSize) {
        throw new BadRequestException('Position is outside the destination column');
      }

      await this.shiftTasks(tx, scope, current, input.status, input.position);
      const task = await tx.task.update({
        where: taskKey(path), include: taskLinks,
        data: { status: input.status, position: input.position },
      });
      const version = await this.advanceBoard(tx, scope);
      await recordActivity(tx, scope, actor, ActivityAction.TASK_MOVED, task.id, task.title);
      const firstDone = await this.markFirstTaskDone(tx, path.orgId, current.status, input.status);
      return { task: taskResponse(task), version, firstDone };
    });
    if (firstDone) this.telemetry.record('first_task_moved_to_done', { organizationId: path.orgId });
    return result;
  }

  previewTaskImport(actor: string, path: ProjectPath, csv: string, mapping?: TaskCsvMapping) {
    return this.scope.read(actor, path.orgId, async (tx) => {
      await this.project(tx, projectScope(path));
      return previewTaskCsv(csv, mapping).preview;
    });
  }

  importTasks(actor: string, path: ProjectPath, csv: string, key: string, mapping?: TaskCsvMapping) {
    return this.scope.write(actor, path.orgId, async (tx) => {
      const scope = projectScope(path);
      await this.project(tx, scope);
      const identity = { ...scope, actorId: actor, key };
      const { legacy, preview } = previewTaskCsv(csv, mapping);
      if (preview.mappingErrors.length) throw new BadRequestException(preview.mappingErrors);
      const digest = createHash('sha256').update(legacy ? csv :
        JSON.stringify([csv, Object.entries(preview.mapping).sort()])).digest('hex');
      const existing = await tx.taskCsvImport.findUnique({
        where: { organizationId_projectId_actorId_key: identity },
      });
      if (existing) {
        if (existing.digest !== digest) throw new ConflictException('This import key is already associated with another CSV or column mapping');
        return { importedCount: existing.importedCount };
      }
      if (preview.validCount !== preview.rows.length) throw new BadRequestException('Fix all CSV row errors before importing');
      for (const { task } of preview.rows) {
        await this.appendTask(tx, scope, actor, task!);
      }
      await this.advanceBoard(tx, scope);
      await tx.taskCsvImport.create({ data: { ...identity, digest, importedCount: preview.validCount } });
      return { importedCount: preview.validCount };
    });
  }

  createTask(actor: string, path: ProjectPath, input: CreateTask) {
    return this.scope.write(actor, path.orgId, async (tx) => {
      const scope = projectScope(path);
      await this.project(tx, scope);
      const task = await this.appendTask(tx, scope, actor, input);
      await this.advanceBoard(tx, scope);
      return task;
    });
  }

  async approveDraftTasks(actor: string, path: ProjectPath, requestId: string, drafts: TaskDraft[]) {
    const result = await this.scope.write(actor, path.orgId, async (tx) => {
      const scope = projectScope(path);
      await this.project(tx, scope);
      const where = { id: requestId, ...scope, actorId: actor, kind: AiRequestKind.TASK_DRAFTS };
      const request = await tx.aiTaskRequest.findUnique({ where });
      if (!request) throw new NotFoundException('AI generation request not found');
      if (request.status !== AiTaskStatus.SUCCEEDED || request.approvedAt ||
        (request.correlationId && (!request.resultExpiresAt || request.resultExpiresAt <= new Date()))) {
        throw new ConflictException('This request is unavailable for approval or was already approved');
      }
      if (drafts.length > (request.draftCount ?? 0)) {
        throw new BadRequestException('Too many drafts selected for this request');
      }

      const tasks = [];
      for (const draft of drafts) tasks.push(await this.appendTask(tx, scope, actor, draft));
      await this.advanceBoard(tx, scope);
      await tx.aiTaskRequest.update({
        where, data: { approvedAt: new Date(), approvedCount: tasks.length },
      });
      return { tasks };
    });
    this.telemetry.record('ai_drafts_approved', { organizationId: path.orgId });
    return result;
  }

  private async appendTask(tx: Prisma.TransactionClient, scope: ProjectScope, actor: string, input: CreateTask) {
    const { assigneeIds, labelIds } = input;
    const data = taskData(input);
    await this.validateTaskLinks(tx, scope, data.parentId, assigneeIds, labelIds);
    const status = data.status ?? TaskStatus.TODO;
    const position = await tx.task.count({ where: { ...scope, status } });
    const task = await tx.task.create({
      data: { ...scope, ...data, status, position, title: input.title },
    });
    await this.replaceTaskLinks(tx, scope, task.id, assigneeIds, labelIds);
    await recordActivity(tx, scope, actor, ActivityAction.TASK_CREATED, task.id, task.title);
    return taskResponse(await tx.task.findUniqueOrThrow({
      where: { organizationId_projectId_id: { ...scope, id: task.id } },
      include: taskLinks,
    }));
  }

  listTasks(actor: string, path: ProjectPath, filters: TaskQuery) {
    return this.scope.read(actor, path.orgId, async (tx) => {
      const scope = projectScope(path);
      await this.project(tx, scope);
      const { status, priority, assigneeId, labelId, parentId, dueFrom, dueTo, limit, offset } = filters;
      const from = dueFrom === undefined ? undefined : deadline(dueFrom);
      const to = dueTo === undefined ? undefined : deadline(dueTo);
      if (from && to && from > to) throw new BadRequestException('dueFrom must be before or equal to dueTo');
      const where: Prisma.TaskWhereInput = {
        ...scope, status, priority,
        parentId: parentId === 'root' ? null : parentId,
        deadline: from || to ? { gte: from, lte: to } : undefined,
        assignees: assigneeId ? { some: { userId: assigneeId, member: { user: verified } } } : undefined,
        labels: labelId ? { some: { labelId } } : undefined,
      };
      const records = await tx.task.findMany({
        where, include: taskLinks, take: limit, skip: offset, orderBy: pageOrder,
      });
      return { items: records.map(taskResponse), total: await tx.task.count({ where }), limit, offset };
    });
  }

  getTask(actor: string, path: TaskPath) {
    return this.scope.read(actor, path.orgId, async (tx) => {
      const task = await tx.task.findUnique({ where: taskKey(path), include: taskLinks });
      if (!task) throw new NotFoundException('Task not found');
      return taskResponse(task);
    });
  }

  async updateTask(actor: string, path: TaskPath, input: UpdateTask) {
    const { task, firstDone } = await this.scope.write(actor, path.orgId, async (tx) => {
      const scope = projectScope(path);
      const where = taskKey(path);
      const existing = await this.taskPosition(tx, path);
      const { assigneeIds, labelIds } = input;
      const data = taskData(input);
      await this.validateTaskLinks(tx, scope, data.parentId, assigneeIds, labelIds, path.taskId);
      await this.replaceTaskLinks(tx, scope, path.taskId, assigneeIds, labelIds);
      let position: number | undefined;
      if (data.status !== undefined && data.status !== existing.status) {
        position = await tx.task.count({ where: { ...scope, status: data.status } });
        await this.closePosition(tx, scope, existing);
        await this.advanceBoard(tx, scope);
      }
      const task = await tx.task.update({
        where, include: taskLinks,
        data: { ...data, position, updatedAt: new Date() },
      });
      await recordActivity(tx, scope, actor, ActivityAction.TASK_UPDATED, task.id, task.title);
      const firstDone = await this.markFirstTaskDone(tx, path.orgId, existing.status, data.status);
      return { task: taskResponse(task), firstDone };
    });
    if (firstDone) this.telemetry.record('first_task_moved_to_done', { organizationId: path.orgId });
    return task;
  }

  private async markFirstTaskDone(
    tx: Prisma.TransactionClient, organizationId: string, from: TaskStatus, to: TaskStatus | undefined,
  ) {
    if (from === TaskStatus.DONE || to !== TaskStatus.DONE) return false;
    const { count } = await tx.organizationFirstTaskDone.createMany({
      data: { organizationId }, skipDuplicates: true,
    });
    return count === 1;
  }

  async deleteTask(actor: string, path: TaskPath) {
    await this.scope.manage(actor, path.orgId, async (tx) => {
      const scope = projectScope(path);
      const child = await tx.task.findFirst({ where: { ...scope, parentId: path.taskId }, select: { id: true } });
      if (child) throw new ConflictException('Move or delete subtasks before deleting this task');
      const current = await this.taskPosition(tx, path);
      const task = await tx.task.delete({ where: taskKey(path) });
      await this.closePosition(tx, scope, current);
      await this.advanceBoard(tx, scope);
      await recordActivity(tx, scope, actor, ActivityAction.TASK_DELETED, task.id, task.title);
    });
  }

  listLabels(actor: string, path: ProjectPath, { limit, offset }: PageQuery) {
    return this.scope.read(actor, path.orgId, async (tx) => {
      const scope = projectScope(path);
      await this.project(tx, scope);
      const items = await tx.projectLabel.findMany({
        where: scope, orderBy: [{ name: 'asc' }, { id: 'asc' }], take: limit, skip: offset,
      });
      return { items, total: await tx.projectLabel.count({ where: scope }), limit, offset };
    });
  }

  createLabel(actor: string, path: ProjectPath, name: string) {
    return this.scope.manage(actor, path.orgId, async (tx) => {
      const scope = projectScope(path);
      await this.project(tx, scope);
      await this.ensureUniqueLabel(tx, scope, name);
      const label = await tx.projectLabel.create({ data: { ...scope, name } });
      await recordActivity(tx, scope, actor, ActivityAction.LABEL_CREATED, label.id, label.name);
      return label;
    });
  }

  getLabel(actor: string, path: LabelPath) {
    return this.scope.read(actor, path.orgId, (tx) => this.label(tx, path));
  }

  updateLabel(actor: string, path: LabelPath, name: string) {
    return this.scope.manage(actor, path.orgId, async (tx) => {
      const scope = projectScope(path);
      const where = { organizationId_projectId_id: { ...scope, id: path.labelId } };
      await this.label(tx, path);
      await this.ensureUniqueLabel(tx, scope, name, path.labelId);
      const label = await tx.projectLabel.update({ where, data: { name } });
      await recordActivity(tx, scope, actor, ActivityAction.LABEL_UPDATED, label.id, label.name);
      return label;
    });
  }

  async deleteLabel(actor: string, path: LabelPath) {
    await this.scope.manage(actor, path.orgId, async (tx) => {
      const label = await this.label(tx, path);
      const scope = projectScope(path);
      await tx.projectLabel.delete({ where: { organizationId_projectId_id: { ...scope, id: label.id } } });
      await recordActivity(tx, scope, actor, ActivityAction.LABEL_DELETED, label.id, label.name);
    });
  }

  private async taskPosition(tx: Prisma.TransactionClient, path: TaskPath) {
    const task = await tx.task.findUnique({
      where: taskKey(path), select: { id: true, status: true, position: true },
    });
    if (!task) throw new NotFoundException('Task not found');
    return task;
  }

  private async advanceBoard(tx: Prisma.TransactionClient, { organizationId, projectId }: ProjectScope) {
    const { boardVersion } = await tx.project.update({
      where: { organizationId_id: { organizationId, id: projectId } },
      data: { boardVersion: { increment: 1 } },
      select: { boardVersion: true },
    });
    return boardVersion;
  }

  private closePosition(tx: Prisma.TransactionClient, scope: ProjectScope, task: TaskPosition) {
    return tx.task.updateMany({
      where: { ...scope, status: task.status, position: { gt: task.position } },
      data: { position: { decrement: 1 } },
    });
  }

  private async shiftTasks(
    tx: Prisma.TransactionClient, scope: ProjectScope, task: TaskPosition, status: TaskStatus, position: number,
  ) {
    if (task.status !== status) {
      await this.closePosition(tx, scope, task);
      await tx.task.updateMany({
        where: { ...scope, status, position: { gte: position } },
        data: { position: { increment: 1 } },
      });
    } else if (position !== task.position) {
      const forward = position > task.position;
      await tx.task.updateMany({
        where: {
          ...scope, status,
          position: forward ? { gt: task.position, lte: position } : { gte: position, lt: task.position },
        },
        data: { position: { increment: forward ? -1 : 1 } },
      });
    }
  }

  private async label(tx: Prisma.TransactionClient, path: LabelPath) {
    const label = await tx.projectLabel.findUnique({
      where: { organizationId_projectId_id: { ...projectScope(path), id: path.labelId } },
    });
    if (!label) throw new NotFoundException('Label not found');
    return label;
  }

  private async ensureUniqueLabel(tx: Prisma.TransactionClient, scope: ProjectScope, name: string, except?: string) {
    const existing = await tx.projectLabel.findUnique({
      where: { organizationId_projectId_name: { ...scope, name } }, select: { id: true },
    });
    if (existing && existing.id !== except) throw new ConflictException('A label with this name already exists');
  }

  private async project(tx: Prisma.TransactionClient, { organizationId, projectId }: ProjectScope) {
    const project = await tx.project.findUnique({ where: { organizationId_id: { organizationId, id: projectId } } });
    if (!project) throw new NotFoundException('Project not found');
    return project;
  }

  private async validateTaskLinks(
    tx: Prisma.TransactionClient, scope: ProjectScope, parentId?: string | null,
    assigneeIds?: string[], labelIds?: string[], taskId?: string,
  ) {
    if (assigneeIds?.length) {
      const found = await tx.organizationMember.count({
        where: { organizationId: scope.organizationId, userId: { in: assigneeIds }, user: verified },
      });
      if (found !== assigneeIds.length) throw new BadRequestException('Assignees must be verified organization members');
    }
    if (labelIds?.length) {
      const found = await tx.projectLabel.count({ where: { ...scope, id: { in: labelIds } } });
      if (found !== labelIds.length) throw new BadRequestException('Labels must belong to the project');
    }
    if (parentId) {
      const parent = await tx.task.findUnique({
        where: { organizationId_projectId_id: { ...scope, id: parentId } }, select: { id: true },
      });
      if (!parent) throw new BadRequestException('Parent task must belong to the project');
      if (taskId) await this.preventCycle(tx, scope, parentId, taskId);
    }
  }

  private async preventCycle(tx: Prisma.TransactionClient, scope: ProjectScope, parentId: string, taskId: string) {
    // Walk the proposed parent's ancestors while holding the organization write lock.
    const [{ cycle }] = await tx.$queryRaw<{ cycle: boolean }[]>`
      WITH RECURSIVE ancestors AS (
        SELECT "id", "parentId" FROM "Task"
        WHERE "organizationId" = ${scope.organizationId} AND "projectId" = ${scope.projectId} AND "id" = ${parentId}
        UNION
        SELECT task."id", task."parentId" FROM "Task" task
        JOIN ancestors ON task."id" = ancestors."parentId"
        WHERE task."organizationId" = ${scope.organizationId} AND task."projectId" = ${scope.projectId}
      )
      SELECT EXISTS(SELECT 1 FROM ancestors WHERE "id" = ${taskId}) AS cycle
    `;
    if (cycle) throw new BadRequestException('Task hierarchy cannot contain a cycle');
  }

  private async replaceTaskLinks(
    tx: Prisma.TransactionClient, scope: ProjectScope, taskId: string,
    assigneeIds?: string[], labelIds?: string[],
  ) {
    const where = { ...scope, taskId };
    if (assigneeIds !== undefined) {
      await tx.taskAssignee.deleteMany({ where });
      if (assigneeIds.length) {
        await tx.taskAssignee.createMany({ data: assigneeIds.map((userId) => ({ ...where, userId })) });
      }
    }
    if (labelIds !== undefined) {
      await tx.taskLabel.deleteMany({ where });
      if (labelIds.length) {
        await tx.taskLabel.createMany({ data: labelIds.map((labelId) => ({ ...where, labelId })) });
      }
    }
  }
}
