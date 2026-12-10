import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Prisma, TaskStatus } from '@prisma/client';
import { createHash } from 'node:crypto';
import type { ProjectPath } from './project.dto';

const dayMs = 86_400_000;

export type ReportDates = { from?: string; to?: string };

function calendarDay(value: string) {
  const day = new Date(value + 'T00:00:00.000Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000') ||
    !Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== value) {
    throw new BadRequestException('Enter valid dates in YYYY-MM-DD format');
  }
  return day;
}

function dateLabel(day: Date) {
  return day.toISOString().slice(0, 10);
}

function addDays(day: Date, days: number) {
  return new Date(day.getTime() + days * dayMs);
}

export function civilCalendar(timezone: string) {
  const format = new Intl.DateTimeFormat('en', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
  });
  const localDate = (instant: Date) => {
    const parts = format.formatToParts(instant);
    const part = (type: string) => parts.find((item) => item.type === type)!.value;
    return part('year').padStart(4, '0') + '-' + part('month') + '-' + part('day');
  };

  // Find the first instant of the civil day, including days whose clocks skip midnight.
  function boundary(day: Date) {
    const target = dateLabel(day);
    let lower = addDays(day, -2).getTime();
    let upper = addDays(day, 2).getTime();
    while (lower < upper) {
      const midpoint = Math.floor((lower + upper) / 2);
      if (localDate(new Date(midpoint)) < target) lower = midpoint + 1;
      else upper = midpoint;
    }
    return new Date(lower);
  }

  return { localDate, boundary };
}

export function weeklyReportRange(dates: ReportDates, timezone: string, now: Date) {
  const { localDate, boundary } = civilCalendar(timezone);
  if ((dates.from === undefined) !== (dates.to === undefined)) {
    throw new BadRequestException('Provide both report dates');
  }
  const today = calendarDay(localDate(now));
  const thisMonday = addDays(today, -((today.getUTCDay() + 6) % 7));
  const from = dates.from !== undefined ? calendarDay(dates.from) : addDays(thisMonday, -7);
  const to = dates.to !== undefined ? calendarDay(dates.to) : addDays(thisMonday, -1);
  if (from > to || to.getTime() - from.getTime() >= 366 * dayMs || to.getUTCFullYear() > 9998) {
    throw new BadRequestException('Choose a range of 1 to 366 days in chronological order');
  }
  return {
    from: dateLabel(from), to: dateLabel(to), start: boundary(from), end: boundary(addDays(to, 1)),
    upcomingEnd: boundary(addDays(to, 8)),
  };
}

export type ClientReportSummary = {
  from: string; to: string; timezone: string; completed: number; blockers: number; upcoming: number;
};

export async function weeklyReport(tx: Prisma.TransactionClient, path: ProjectPath, dates: ReportDates, timezone: string, now = new Date()) {
  const scope = { organizationId: path.orgId, projectId: path.projectId };
  const project = await tx.project.findUnique({
    where: { organizationId_id: { organizationId: path.orgId, id: path.projectId } },
    select: { name: true },
  });
  if (!project) throw new NotFoundException('Project not found');

  const range = weeklyReportRange(dates, timezone, now);
  const open = { ...scope, status: { not: TaskStatus.DONE } };
  const select = { title: true, deadline: true };
  const orderBy = [{ deadline: 'asc' }, { id: 'asc' }] satisfies Prisma.TaskOrderByWithRelationInput[];
  const [completionIds, blockers, upcoming] = await Promise.all([
    tx.taskCompletion.groupBy({
      by: ['taskId'], where: { ...scope, completedAt: { gte: range.start, lt: range.end < now ? range.end : now } },
    }),
    tx.task.findMany({ where: { ...open, deadline: { lt: now } }, select, orderBy }),
    tx.task.findMany({
      where: { ...open, deadline: { gte: range.end > now ? range.end : now, lt: range.upcomingEnd } },
      select, orderBy,
    }),
  ]);
  const completed = completionIds.length ? await tx.task.findMany({
    where: { ...scope, id: { in: completionIds.map(({ taskId }) => taskId) } },
    select: { title: true }, orderBy: [{ title: 'asc' }, { id: 'asc' }],
  }) : [];

  const formatDate = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, dateStyle: 'short' });
  const title = (value: string) => value.replace(/\s+/g, ' ').trim();
  const dueLine = (task: typeof blockers[number]) =>
    `${title(task.title)} (due ${formatDate.format(task.deadline!)})`;
  const missing = completionIds.length - completed.length;
  const completionLines = completed.map((task) => title(task.title));
  if (missing) completionLines.push(`${missing} completed ${missing === 1 ? 'task is' : 'tasks are'} no longer on the project board.`);
  const lines = (items: string[], empty: string) => items.length ? items.map((item) => '- ' + item).join('\n') : empty;
  const summary: ClientReportSummary = {
    from: range.from, to: range.to, timezone, completed: completionIds.length,
    blockers: blockers.length, upcoming: upcoming.length,
  };
  const heading = `Weekly report for ${title(project.name)}\n${range.from} to ${range.to} (${timezone})`;
  const sections = [
    'Completed work (recorded completions, using current task titles)\n' +
      lines(completionLines, 'No completions recorded in this period.'),
    'Current blockers (open overdue work that may need attention)\n' +
      lines(blockers.map(dueLine), 'No overdue open work at preview time.'),
    'Upcoming work (open now, due within seven days after the report period)\n' +
      lines(upcoming.map(dueLine), 'No upcoming work matches this window.'),
  ].join('\n\n');
  const revision = createHash('sha256').update(heading + '\n\n' + sections).digest('hex');
  return { summary, asOf: now.toISOString(), heading, sections, revision };
}
