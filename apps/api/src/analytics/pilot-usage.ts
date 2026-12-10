import { ActivityAction, Prisma, type PrismaClient } from '@prisma/client';
import { parseArgs } from 'node:util';

const day = 86_400_000;
export const coreActivity = [
  ActivityAction.PROJECT_CREATED, ActivityAction.TASK_CREATED, ActivityAction.TASK_UPDATED,
  ActivityAction.TASK_MOVED, ActivityAction.TASK_COMMENTED,
] as const;
const logActions = ['project_created', 'invitation_accepted', 'first_task_moved_to_done', 'ai_drafts_approved'] as const;
type LogAction = typeof logActions[number];
type PilotEvent = { time: Date; organizationId: string; event: LogAction };
type Pilot = { organizationId: string; onboardedAt: Date };

function utcDate(value: string) {
  const date = new Date(value + 'T00:00:00.000Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(date.getTime()) ||
    value.startsWith('0000') || date.toISOString().slice(0, 10) !== value) {
    throw new Error('Use valid UTC dates in YYYY-MM-DD format.');
  }
  return date;
}

export function pilotOptions(args: string[], now = new Date()) {
  const { values } = parseArgs({ args, options: {
    from: { type: 'string' }, through: { type: 'string' }, asOf: { type: 'string' },
    pilot: { type: 'string', multiple: true }, events: { type: 'string' },
  } });
  if (!values.from || !values.through || !values.pilot?.length || !values.events) {
    throw new Error('Supply --from YYYY-MM-DD --through YYYY-MM-DD --events FILE --pilot UUID=YYYY-MM-DD (repeat for each pilot).');
  }
  const from = utcDate(values.from);
  const through = utcDate(values.through);
  const asOf = values.asOf === undefined ? now : utcDate(values.asOf);
  if (from > through || asOf > now) throw new Error('Cohort dates must be ordered and --asOf cannot be in the future.');
  const pilots = new Map<string, Pilot>();
  for (const definition of values.pilot) {
    const match = /^([\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12})=(\d{4}-\d{2}-\d{2})$/i.exec(definition);
    if (!match) throw new Error('Each pilot must be specified as UUID=YYYY-MM-DD.');
    const organizationId = match[1].toLowerCase();
    const onboardedAt = utcDate(match[2]);
    const previous = pilots.get(organizationId);
    if (previous && previous.onboardedAt.getTime() !== onboardedAt.getTime()) {
      throw new Error('Each pilot must have one onboarding date.');
    }
    pilots.set(organizationId, { organizationId, onboardedAt });
  }
  return {
    from: values.from, through: values.through, asOf, eventsFile: values.events,
    pilots: [...pilots.values()].filter(({ onboardedAt }) => onboardedAt >= from && onboardedAt <= through),
  };
}

export async function readPilotEvents(lines: AsyncIterable<string>, pilots: Pilot[]) {
  const selected = new Set(pilots.map(({ organizationId }) => organizationId));
  const events: PilotEvent[] = [];
  for await (const line of lines) {
    if (!line.trim()) continue;
    let row: Record<string, unknown>;
    try {
      row = JSON.parse(line);
    } catch {
      throw new Error('The event export must contain one JSON object per line.');
    }
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error('Invalid event export row.');
    const { organizationId, event, time } = row;
    if (typeof organizationId !== 'string' || !selected.has(organizationId.toLowerCase()) ||
      !logActions.some((name) => name === event)) continue;
    if (typeof time !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(time)) {
      throw new Error('A tracked event has an invalid UTC timestamp.');
    }
    const instant = new Date(time);
    if (!Number.isFinite(instant.getTime()) || instant.toISOString() !== time) {
      throw new Error('A tracked event has an invalid UTC timestamp.');
    }
    events.push({ organizationId: organizationId.toLowerCase(), event: event as LogAction, time: instant });
  }
  return events;
}

export async function pilotUsageReport(
  db: PrismaClient, options: Pick<ReturnType<typeof pilotOptions>, 'from' | 'through' | 'asOf' | 'pilots'>, events: PilotEvent[],
) {
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`;
    const results = [];
    for (const { organizationId, onboardedAt } of options.pilots) {
      if (!await tx.organization.findUnique({ where: { id: organizationId }, select: { id: true } })) {
        throw new Error('A selected pilot organization was not found.');
      }
      const activationEnd = new Date(onboardedAt.getTime() + 7 * day);
      const retentionEnd = new Date(onboardedAt.getTime() + 14 * day);
      const activation = { gte: onboardedAt, lt: activationEnd, lte: options.asOf };
      const retention = { gte: activationEnd, lt: retentionEnd, lte: options.asOf };
      const orgEvents = events.filter((item) => item.organizationId === organizationId && item.time <= options.asOf);
      const activationLogs = orgEvents.filter(({ time }) => time >= onboardedAt && time < activationEnd);
      const retentionLogs = orgEvents.filter(({ time }) => time >= activationEnd && time < retentionEnd);
      const [project, projectEvent, firstCompletion, firstMove, activity, completion, approval] = await Promise.all([
        tx.project.findFirst({ where: { organizationId, createdAt: activation }, select: { id: true } }),
        tx.projectActivity.findFirst({
          where: { organizationId, createdAt: activation, action: ActivityAction.PROJECT_CREATED }, select: { id: true },
        }),
        tx.taskCompletion.findFirst({
          where: { organizationId, completedAt: { lte: options.asOf } },
          orderBy: { completedAt: 'asc' }, select: { completedAt: true },
        }),
        tx.organizationFirstTaskDone.findUnique({ where: { organizationId }, select: { recordedAt: true } }),
        tx.projectActivity.groupBy({
          where: { organizationId, createdAt: retention, action: { in: [...coreActivity] } },
          by: ['action'],
        }),
        tx.taskCompletion.findFirst({ where: { organizationId, completedAt: retention }, select: { id: true } }),
        tx.aiTaskRequest.findFirst({ where: { organizationId, approvedAt: retention }, select: { id: true } }),
      ]);
      const moveTime = firstMove && firstMove.recordedAt <= options.asOf ? firstMove.recordedAt.getTime() : Infinity;
      const firstDoneAt = orgEvents.reduce((earliest, { event, time }) =>
        event === 'first_task_moved_to_done' ? Math.min(earliest, time.getTime()) : earliest,
      Math.min(firstCompletion?.completedAt.getTime() ?? Infinity, moveTime));
      const milestones = {
        projectCreated: Boolean(project || projectEvent) || activationLogs.some(({ event }) => event === 'project_created'),
        teammateAccepted: activationLogs.some(({ event }) => event === 'invitation_accepted'),
        firstTaskCompleted: firstDoneAt >= onboardedAt.getTime() && firstDoneAt < activationEnd.getTime(),
      };
      const actions = new Set<string>(activity.map(({ action }) => action));
      for (const { event } of retentionLogs) {
        if (event === 'project_created') actions.add('PROJECT_CREATED');
        if (event === 'first_task_moved_to_done') actions.add('TASK_COMPLETED');
        if (event === 'invitation_accepted') actions.add('INVITATION_ACCEPTED');
        if (event === 'ai_drafts_approved') actions.add('AI_DRAFTS_APPROVED');
      }
      if (completion || (moveTime >= activationEnd.getTime() && moveTime < retentionEnd.getTime())) actions.add('TASK_COMPLETED');
      if (approval) actions.add('AI_DRAFTS_APPROVED');
      const activated = Object.values(milestones).every(Boolean);
      results.push({
        organizationId, onboarded: onboardedAt.toISOString().slice(0, 10),
        activation: { ...milestones, status: options.asOf < activationEnd ? 'pending' : activated ? 'yes' : 'no' },
        retention: { actions: [...actions].sort(), status: options.asOf < retentionEnd ? 'pending' : actions.size ? 'yes' : 'no' },
      });
    }
    return { from: options.from, through: options.through, asOf: options.asOf.toISOString(), organizations: results };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
}
