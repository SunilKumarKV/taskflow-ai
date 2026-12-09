import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { OrganizationScope, verified } from '../organizations/organization-scope';
import {
  CreateProject, CreateTask, LabelPath, PageQuery, ProjectPath, ProjectQuery, TaskPath, TaskQuery,
  UpdateProject, UpdateTask,
} from './project.dto';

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
  constructor(private readonly scope: OrganizationScope) {}

  createProject(actor: string, organizationId: string, input: CreateProject) {
    return this.scope.manage(actor, organizationId, (tx) => tx.project.create({
      data: { organizationId, name: input.name, description: input.description },
    }));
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
      return tx.project.update({
        where: { organizationId_id: { organizationId, id: projectId } },
        data: { name: input.name, description: input.description },
      });
    });
  }

  async deleteProject(actor: string, path: ProjectPath) {
    await this.scope.manage(actor, path.orgId, async (tx) => {
      const deleted = await tx.project.deleteMany({ where: { organizationId: path.orgId, id: path.projectId } });
      if (!deleted.count) throw new NotFoundException('Project not found');
    });
  }

  createTask(actor: string, path: ProjectPath, input: CreateTask) {
    return this.scope.write(actor, path.orgId, async (tx) => {
      const scope = projectScope(path);
      await this.project(tx, scope);
      const { assigneeIds, labelIds } = input;
      const data = taskData(input);
      await this.validateTaskLinks(tx, scope, data.parentId, assigneeIds, labelIds);
      const task = await tx.task.create({
        data: { ...scope, ...data, title: input.title },
      });
      await this.replaceTaskLinks(tx, scope, task.id, assigneeIds, labelIds);
      return taskResponse(await tx.task.findUniqueOrThrow({
        where: { organizationId_projectId_id: { ...scope, id: task.id } },
        include: taskLinks,
      }));
    });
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

  updateTask(actor: string, path: TaskPath, input: UpdateTask) {
    return this.scope.write(actor, path.orgId, async (tx) => {
      const scope = projectScope(path);
      const where = taskKey(path);
      const existing = await tx.task.findUnique({ where, select: { id: true } });
      if (!existing) throw new NotFoundException('Task not found');
      const { assigneeIds, labelIds } = input;
      const data = taskData(input);
      await this.validateTaskLinks(tx, scope, data.parentId, assigneeIds, labelIds, path.taskId);
      await this.replaceTaskLinks(tx, scope, path.taskId, assigneeIds, labelIds);
      const task = await tx.task.update({
        where, include: taskLinks,
        data: { ...data, updatedAt: new Date() },
      });
      return taskResponse(task);
    });
  }

  async deleteTask(actor: string, path: TaskPath) {
    await this.scope.manage(actor, path.orgId, async (tx) => {
      const scope = projectScope(path);
      const child = await tx.task.findFirst({ where: { ...scope, parentId: path.taskId }, select: { id: true } });
      if (child) throw new ConflictException('Move or delete subtasks before deleting this task');
      const deleted = await tx.task.deleteMany({ where: { ...scope, id: path.taskId } });
      if (!deleted.count) throw new NotFoundException('Task not found');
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
      return tx.projectLabel.create({ data: { ...scope, name } });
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
      return tx.projectLabel.update({ where, data: { name } });
    });
  }

  async deleteLabel(actor: string, path: LabelPath) {
    await this.scope.manage(actor, path.orgId, async (tx) => {
      const deleted = await tx.projectLabel.deleteMany({ where: { ...projectScope(path), id: path.labelId } });
      if (!deleted.count) throw new NotFoundException('Label not found');
    });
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
