import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { pilotOptions, pilotUsageReport, readPilotEvents } from '../src/analytics/pilot-usage';

const now = new Date('2026-12-10T00:00:00Z');
const from = '2026-11-01';
const through = '2026-11-30';

function options(pilots: string[], asOf = '2026-11-15') {
  return pilotOptions(['--from', from, '--through', through, '--asOf', asOf, '--events', 'demo.jsonl',
    ...pilots.flatMap((pilot) => ['--pilot', pilot])], now);
}

async function* lines(events: object[]) {
  for (const event of events) yield JSON.stringify(event);
}

describe('pilot report inputs', () => {
  it('requires explicit pilots and deduplicates only identical selections within the cohort', () => {
    const id = randomUUID();
    const pilot = id + '=2026-11-01';
    expect(options([pilot, pilot, randomUUID() + '=2026-12-01']).pilots).toEqual([
      { organizationId: id, onboardedAt: new Date('2026-11-01') },
    ]);
    expect(() => options([])).toThrow(/Supply/);
    expect(() => options([pilot, id + '=2026-11-02'])).toThrow(/one onboarding date/);
    expect(() => options([id + '=2026-11-31'])).toThrow(/valid UTC dates/);
  });
});

const url = process.env.AUTH_TEST_DATABASE_URL;
const integration = url ? describe : describe.skip;

integration('read-only pilot usage report (PostgreSQL)', () => {
  let db: PrismaClient;
  beforeAll(() => { db = new PrismaClient({ datasourceUrl: url }); });
  afterAll(async () => { await db?.$disconnect(); });

  it('deduplicates actions, honors day boundaries, reports pending windows, and scopes to chosen organizations', async () => {
    const [active, late, pending, foreign] = await Promise.all(
      ['Demo A', 'Demo B', 'Demo C', 'Excluded'].map((name) => db.organization.create({ data: { name } })),
    );
    const activeProject = await db.project.create({ data: {
      organizationId: active.id, name: 'PRIVATE_CLIENT_BRIEF', createdAt: new Date('2026-11-01'),
    } });
    const lateProject = await db.project.create({ data: {
      organizationId: late.id, name: 'PRIVATE_PROJECT', createdAt: new Date('2026-11-08'),
    } });
    const taskId = randomUUID();
    await db.taskCompletion.createMany({ data: [
      { organizationId: active.id, projectId: activeProject.id, taskId, completedAt: new Date('2026-11-07T23:59:59.999Z') },
      { organizationId: active.id, projectId: activeProject.id, taskId, completedAt: new Date('2026-11-08') },
      { organizationId: late.id, projectId: lateProject.id, taskId, completedAt: new Date('2026-11-15') },
    ] });
    await db.projectActivity.createMany({ data: ['2026-11-08', '2026-11-14'].map((value) => ({
      organizationId: active.id, projectId: activeProject.id, actorId: randomUUID(), actorEmail: 'PRIVATE_EMAIL@example.test',
      action: 'TASK_CREATED', resourceId: taskId, resourceName: 'PRIVATE_TASK_CONTENT', createdAt: new Date(value),
    })) });
    const selection = [active.id + '=2026-11-01', late.id + '=2026-11-01', pending.id + '=2026-11-10'];
    const args = options(selection);
    const invitation = { organizationId: active.id, event: 'invitation_accepted', time: '2026-11-07T23:59:59.999Z' };
    const events = await readPilotEvents(lines([
      { ...invitation, time: '2026-10-31T23:59:59.999Z' }, invitation, invitation,
      { ...invitation, organizationId: foreign.id },
      { ...invitation, organizationId: late.id, time: '2026-11-15T00:00:00.000Z' },
      { ...invitation, event: 'ai_drafts_approved', time: '2026-11-14T23:59:59.999Z' },
    ]), args.pilots);
    expect(events.every(({ organizationId }) => organizationId !== foreign.id)).toBe(true);
    const report = await pilotUsageReport(db, args, events);
    expect(report.organizations).toEqual([
      { organizationId: active.id, onboarded: '2026-11-01',
        activation: { projectCreated: true, teammateAccepted: true, firstTaskCompleted: true, status: 'yes' },
        retention: { actions: ['AI_DRAFTS_APPROVED', 'TASK_COMPLETED', 'TASK_CREATED'], status: 'yes' } },
      { organizationId: late.id, onboarded: '2026-11-01',
        activation: { projectCreated: false, teammateAccepted: false, firstTaskCompleted: false, status: 'no' },
        retention: { actions: [], status: 'no' } },
      { organizationId: pending.id, onboarded: '2026-11-10',
        activation: { projectCreated: false, teammateAccepted: false, firstTaskCompleted: false, status: 'pending' },
        retention: { actions: [], status: 'pending' } },
    ]);
    expect(JSON.stringify(report)).not.toMatch(/PRIVATE_|Excluded/);

    const midweek = await pilotUsageReport(db, options(selection, '2026-11-08'), events);
    expect(midweek.organizations[0]).toMatchObject({
      activation: { status: 'yes' }, retention: { actions: ['TASK_COMPLETED', 'TASK_CREATED'], status: 'pending' },
    });
    await expect(pilotUsageReport(db, options([randomUUID() + '=2026-11-01']), events)).rejects.toThrow(/not found/);
  });
});
