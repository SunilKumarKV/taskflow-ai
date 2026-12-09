import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, TaskStatus } from '@prisma/client';
import { OrganizationScope, verified } from '../organizations/organization-scope';
import { AnalyticsQuery } from './analytics.dto';

const dayMs = 86_400_000;
const open = { not: TaskStatus.DONE };

function utcDay(value: string) {
  const day = new Date(value + 'T00:00:00.000Z');
  if (value.startsWith('0000') || !Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== value) {
    throw new BadRequestException('Use valid UTC calendar dates in YYYY-MM-DD format');
  }
  return day;
}

export function analyticsRange(query: AnalyticsQuery, now: Date) {
  if ((query.from === undefined) !== (query.to === undefined)) {
    throw new BadRequestException('Provide both from and to dates');
  }
  const to = query.to ?? now.toISOString().slice(0, 10);
  const lastDay = utcDay(to);
  const from = query.from ?? new Date(lastDay.getTime() - 29 * dayMs).toISOString().slice(0, 10);
  const start = utcDay(from);
  const end = new Date(lastDay.getTime() + dayMs);
  if (end <= start || end.getTime() - start.getTime() > 366 * dayMs) {
    throw new BadRequestException('Date range must be between 1 and 366 days, with from before or equal to to');
  }
  return { from, to, start, end };
}

@Injectable()
export class AnalyticsService {
  constructor(private readonly scope: OrganizationScope) {}

  report(actor: string, organizationId: string, query: AnalyticsQuery) {
    return this.scope.read(actor, organizationId, async (tx) => {
      const now = new Date();
      const { from, to, start, end } = analyticsRange(query, now);
      const projectOptions = await tx.project.findMany({
        where: { organizationId }, select: { id: true, name: true }, orderBy: [{ name: 'asc' }, { id: 'asc' }],
      });
      const projects = query.projectId ? projectOptions.filter(({ id }) => id === query.projectId) : projectOptions;
      if (query.projectId && !projects.length) throw new NotFoundException('Project not found');

      const scope = { organizationId, projectId: query.projectId };
      const statusCounts = await tx.task.groupBy({ by: ['projectId', 'status'], where: scope, _count: { _all: true } });
      const statusByProject = new Map<string, Record<TaskStatus, number>>();
      for (const row of statusCounts) {
        const counts = statusByProject.get(row.projectId) ?? { TODO: 0, IN_PROGRESS: 0, DONE: 0 };
        counts[row.status] = row._count._all;
        statusByProject.set(row.projectId, counts);
      }

      const completions = await tx.$queryRaw<{ projectId: string; count: bigint }[]>`
        SELECT "projectId", COUNT(DISTINCT "taskId") AS count
        FROM "TaskCompletion"
        WHERE "organizationId" = ${organizationId} AND "completedAt" >= ${start} AND "completedAt" < ${end}
        ${query.projectId ? Prisma.sql`AND "projectId" = ${query.projectId}` : Prisma.empty}
        GROUP BY "projectId"
      `;
      const completedByProject = new Map(completions.map(({ projectId, count }) => [projectId, Number(count)]));

      const overdue = await tx.task.groupBy({
        by: ['projectId'], where: {
          ...scope, status: open, deadline: { gte: start, lt: end < now ? end : now },
        }, _count: { _all: true },
      });
      const overdueByProject = new Map(overdue.map(({ projectId, _count }) => [projectId, _count._all]));

      const assignments = await tx.taskAssignee.groupBy({
        by: ['userId'], where: { ...scope, task: { status: open }, member: { user: verified } },
        _count: { _all: true },
      });
      const members = await tx.organizationMember.findMany({
        where: { organizationId, userId: { in: assignments.map(({ userId }) => userId) }, user: verified },
        select: { userId: true, user: { select: { email: true } } }, orderBy: [{ user: { email: 'asc' } }, { userId: 'asc' }],
      });
      const openByAssignee = new Map(assignments.map(({ userId, _count }) => [userId, _count._all]));
      const unassignedOpen = await tx.task.count({
        where: { ...scope, status: open, assignees: { none: { member: { user: verified } } } },
      });

      const rows = projects.map((project) => {
        const status = statusByProject.get(project.id) ?? { TODO: 0, IN_PROGRESS: 0, DONE: 0 };
        const total = status.TODO + status.IN_PROGRESS + status.DONE;
        return {
          ...project, total, status, progressPercent: total ? Math.round(100 * status.DONE / total) : null,
          completedInRange: completedByProject.get(project.id) ?? 0,
          overdueInRange: overdueByProject.get(project.id) ?? 0,
        };
      });
      const summary = rows.reduce((sum, row) => ({
        completedInRange: sum.completedInRange + row.completedInRange,
        overdueInRange: sum.overdueInRange + row.overdueInRange,
        open: sum.open + row.status.TODO + row.status.IN_PROGRESS,
      }), { completedInRange: 0, overdueInRange: 0, open: 0 });

      return {
        range: { from, to, start: start.toISOString(), endExclusive: end.toISOString(), timezone: 'UTC' },
        asOf: now.toISOString(),
        projectOptions, projects: rows, summary: { ...summary, unassignedOpen },
        assignees: members.map(({ userId, user }) => ({ userId, email: user.email, open: openByAssignee.get(userId) ?? 0 })),
      };
    });
  }
}
