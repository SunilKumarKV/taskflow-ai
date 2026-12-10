import { Injectable } from '@nestjs/common';
import { OrganizationRole, Prisma } from '@prisma/client';
import { OrganizationScope, verified } from '../organizations/organization-scope';
import { PrismaService } from '../prisma.service';
import { requireAiProject } from './ai/ai-requests.service';
import type { ProjectPath } from './project.dto';
import { defaultReminder, nextUndeliveredReminder } from './weekly-reminder-clock';
import { weeklyReportRange } from './weekly-report';

type Settings = { enabled: boolean; weekday: number; minuteOfDay: number };
export type ReminderJob = { organizationId: string; projectId: string; due: number };

@Injectable()
export class WeeklyReminderService {
  constructor(private readonly db: PrismaService, private readonly scope: OrganizationScope) {}

  get(actor: string, path: ProjectPath) {
    return this.scope.read(actor, path.orgId, async (tx, membership) => {
      this.scope.requireManager(membership.role);
      await requireAiProject(tx, path);
      const timezone = membership.organization.timezone;
      const settings = await tx.weeklyReportReminder.findUnique({
        where: { organizationId_projectId: { organizationId: path.orgId, projectId: path.projectId } },
        select: { enabled: true, weekday: true, minuteOfDay: true, nextAt: true },
      });
      return { ...(settings ?? defaultReminder), timezone };
    });
  }

  set(actor: string, path: ProjectPath, settings: Settings) {
    return this.scope.manage(actor, path.orgId, async (tx, membership) => {
      await requireAiProject(tx, path);
      const timezone = membership.organization.timezone;
      const identity = { organizationId: path.orgId, projectId: path.projectId };
      const where = { organizationId_projectId: identity };
      const existing = await tx.weeklyReportReminder.findUnique({ where });
      const nextAt = !settings.enabled ? null :
        existing?.enabled && existing.weekday === settings.weekday && existing.minuteOfDay === settings.minuteOfDay ? existing.nextAt :
          nextUndeliveredReminder(settings.weekday, settings.minuteOfDay, timezone, new Date(), existing?.lastPeriodFrom ?? null);
      await tx.weeklyReportReminder.upsert({
        where, create: { ...identity, ...settings, nextAt }, update: { ...settings, nextAt },
      });
      return { ...settings, nextAt, timezone };
    });
  }

  async dueJobs(now: Date) {
    const due = await this.db.weeklyReportReminder.findMany({
      where: { enabled: true, nextAt: { lte: now } },
      orderBy: [{ nextAt: 'asc' }, { projectId: 'asc' }], take: 100,
      select: { organizationId: true, projectId: true, nextAt: true },
    });
    return due.map(({ organizationId, projectId, nextAt }) => ({ organizationId, projectId, due: nextAt!.getTime() }));
  }

  async deliver(job: ReminderJob, now = new Date()) {
    const { organizationId, projectId, due } = job;
    await this.db.$transaction(async (tx) => {
      await this.scope.lock(tx, organizationId);
      const where = { organizationId_projectId: { organizationId, projectId } };
      const schedule = await tx.weeklyReportReminder.findUnique({
        where, include: { project: { select: { organization: { select: { timezone: true } } } } },
      });
      if (!schedule?.enabled || schedule.nextAt?.getTime() !== due || due > now.getTime()) return;

      const { timezone } = schedule.project.organization;
      const period = weeklyReportRange({}, timezone, schedule.nextAt);
      const newPeriod = !schedule.lastPeriodFrom || period.from > schedule.lastPeriodFrom;
      const lastPeriodFrom = newPeriod ? period.from : schedule.lastPeriodFrom;
      const nextAt = nextUndeliveredReminder(schedule.weekday, schedule.minuteOfDay, timezone, now, lastPeriodFrom);
      if (newPeriod) {
        const recipients = await tx.organizationMember.findMany({
          where: { organizationId, user: verified, role: { in: [OrganizationRole.OWNER, OrganizationRole.ADMIN] } },
          select: { userId: true },
        });
        await tx.inAppNotification.createMany({ data: recipients.map(({ userId }) => ({
          organizationId, recipientId: userId, reminderProjectId: projectId, reportFrom: period.from, reportTo: period.to,
        })) });
      }
      await tx.weeklyReportReminder.update({
        where, data: { nextAt, lastPeriodFrom },
      });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }
}
