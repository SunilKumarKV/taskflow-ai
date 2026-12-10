import type { INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { hash } from 'argon2';
import { randomBytes, randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { AuthMail } from '../src/auth/auth-mail';
import { AuthService } from '../src/auth/auth.service';
import { PrismaService } from '../src/prisma.service';
import { AiJobProcessor } from '../src/projects/ai/ai-job.processor';
import { AiProvider } from '../src/projects/ai/ai-provider';
import { ProjectsModule } from '../src/projects/projects.module';
import { weeklyReportRange } from '../src/projects/weekly-report';
import { TestAuthMail } from './test-auth-mail';

describe('weekly report civil date boundaries', () => {
  it('uses the previous Monday through Sunday in the organization timezone across DST', () => {
    const now = new Date('2026-03-09T12:00:00Z');
    const result = weeklyReportRange({}, 'America/New_York', now);
    expect(result).toEqual({
      from: '2026-03-02', to: '2026-03-08', start: new Date('2026-03-02T05:00:00Z'),
      end: new Date('2026-03-09T04:00:00Z'), upcomingEnd: new Date('2026-03-16T04:00:00Z'),
    });
    expect(weeklyReportRange({}, 'America/Los_Angeles', new Date('2026-03-09T01:00:00Z'))).toMatchObject({
      from: '2026-02-23', to: '2026-03-01',
    });
    expect(weeklyReportRange({}, 'Asia/Kolkata', new Date('2026-03-08T20:00:00Z'))).toMatchObject({
      from: '2026-03-02', to: '2026-03-08', end: new Date('2026-03-08T18:30:00Z'),
    });
  });
});

const databaseUrl = process.env.AUTH_TEST_DATABASE_URL;
const integration = databaseUrl ? describe : describe.skip;

integration('weekly client reports (PostgreSQL)', () => {
  let app: INestApplication;
  let db: PrismaService;
  let origin: string;
  let owner: Account;
  let member: Account;
  let other: Account;
  const generate = jest.fn();
  let configured = true;
  type Account = { id: string; accessToken: string };

  beforeAll(async () => {
    db = new PrismaService({ datasourceUrl: databaseUrl });
    const module = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({
        isGlobal: true, ignoreEnvFile: true,
        load: [() => ({ AUTH_JWT_SECRET: randomBytes(32).toString('hex'), AI_DAILY_LIMIT: 10 })],
      }), ProjectsModule],
    }).overrideProvider(PrismaService).useValue(db)
      .overrideProvider(AuthMail).useValue(new TestAuthMail())
      .overrideProvider(AiProvider).useValue({ isConfigured: () => configured, generateClientReport: generate }).compile();
    app = module.createNestApplication();
    await app.listen(0, '127.0.0.1');
    origin = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
    const password = 'a strong weekly report password';
    const passwordHash = await hash(password);
    async function account() {
      const email = `${randomUUID()}@example.test`;
      const { id } = await db.user.create({ data: { email, passwordHash, emailVerifiedAt: new Date() } });
      return { id, ...await app.get(AuthService).login(email, password) };
    }
    [owner, member, other] = await Promise.all([account(), account(), account()]);
  }, 20_000);

  beforeEach(() => {
    configured = true;
    generate.mockReset().mockResolvedValue({ introduction: 'One item was completed this week.' });
  });

  afterAll(async () => { await app?.close(); });

  function request(actor: Account, path: string, method = 'GET', data?: object) {
    return fetch(origin + path, {
      method, headers: { Authorization: `Bearer ${actor.accessToken}`, 'Content-Type': 'application/json' },
      body: data && JSON.stringify(data),
    });
  }

  async function project(ownerAccount = owner) {
    const organization = await db.organization.create({
      data: { name: 'Agency', members: { create: ownerAccount === owner ?
        [{ userId: owner.id, role: 'OWNER' }, { userId: member.id }] :
        [{ userId: ownerAccount.id, role: 'OWNER' }] } },
    });
    const project = await db.project.create({
      data: { organizationId: organization.id, name: 'Product launch', description: 'PRIVATE_PROJECT_BRIEF' },
    });
    const org = `/organizations/${organization.id}`;
    const root = `${org}/projects/${project.id}`;
    return { organization, org, project, root, report: root + '/weekly-report' };
  }

  it('persists snapshots, retries an identical save once, and isolates projects and concurrent editors', async () => {
    const { organization, org, project: created, report } = await project();
    const period = { from: '2026-11-02', to: '2026-11-08' };
    const path = report + '/snapshot';
    const query = '?' + new URLSearchParams(period);
    const read = (actor: Account, base = path) => request(actor, base + query);
    const initial = { ...period, text: 'Edited client report\n\nOriginal snapshot.', version: 0 };
    const save = (actor: Account, data = initial, base = path) => request(actor, base, 'PUT', data);
    expect(await (await read(member)).json()).toEqual({ snapshot: null });
    const writes = await Promise.all([save(member), save(member)]);
    expect(writes.map(({ status }) => status)).toEqual([200, 200]);
    const snapshots = await Promise.all(writes.map((response) => response.json()));
    expect(snapshots[0]).toEqual(snapshots[1]);
    expect(snapshots[0]).toMatchObject({ version: 1, text: initial.text });

    await db.task.create({ data: {
      organizationId: organization.id, projectId: created.id, position: 0, title: 'Changed after save',
    } });
    await db.project.update({ where: { id: created.id }, data: { name: 'Project changed after save' } });
    expect(await (await read(owner)).json()).toEqual({ snapshot: snapshots[0] });
    expect((await (await request(member, report + '/history?limit=1')).json())).toMatchObject({
      total: 1, items: [{ ...period, version: 1, editor: { email: expect.any(String) }, updatedAt: snapshots[0].updatedAt }],
    });
    const history = await (await request(member, report + '/history')).json();
    expect(history.items[0]).not.toHaveProperty('text');

    const competing = await Promise.all([
      save(member, { ...initial, version: 1, text: 'Member edit' }),
      save(owner, { ...initial, version: 1, text: 'Owner edit' }),
    ]);
    expect(competing.map(({ status }) => status).sort()).toEqual([200, 409]);
    const winner = await competing.find(({ status }) => status === 200)!.json();
    expect(winner.version).toBe(2);
    expect(await (await read(owner)).json()).toEqual({ snapshot: winner });
    expect((await save(member)).status).toBe(409);

    const sibling = await db.project.create({ data: { organizationId: organization.id, name: 'Sibling' } });
    const siblingPath = `${org}/projects/${sibling.id}/weekly-report`;
    expect(await (await read(member, siblingPath + '/snapshot')).json()).toEqual({ snapshot: null });
    expect(await (await request(member, siblingPath + '/history')).json()).toMatchObject({ total: 0 });
    expect((await read(other)).status).toBe(404);
    expect((await request(other, report + '/history')).status).toBe(404);
    expect((await save(other)).status).toBe(404);

    const foreign = await project(other);
    const mismatched = `${org}/projects/${foreign.project.id}/weekly-report/snapshot`;
    expect((await read(member, mismatched)).status).toBe(404);
    expect((await save(member, initial, mismatched)).status).toBe(404);
    expect((await request(member, path + '?from=2026-02-30&to=2026-03-02')).status).toBe(400);
  });

  it('uses recorded completions, keeps current work separate, and omits internal content', async () => {
    const { organization, org, project: created, root, report } = await project();
    expect(organization.timezone).toBe('UTC');
    expect((await request(member, org + '/timezone', 'PATCH', { timezone: 'America/New_York' })).status).toBe(403);
    expect((await request(owner, org + '/timezone', 'PATCH', { timezone: 'wrong/zone' })).status).toBe(400);
    expect((await request(owner, org + '/timezone', 'PATCH', { timezone: 'America/New_York' })).status).toBe(200);
    const scope = { organizationId: organization.id, projectId: created.id };
    const task = (title: string, position: number, deadline?: Date) => db.task.create({
      data: { ...scope, title, position, deadline, description: 'PRIVATE_TASK_DESCRIPTION' },
    });
    const [completed, after, overdue] = await Promise.all([
      task('Publish the first milestone', 0), task('Outside the week', 1), task('Review launch assets', 2, new Date('2026-03-02T15:00:00Z')),
    ]);
    await db.taskCompletion.createMany({
      data: [
        { ...scope, taskId: completed.id, completedAt: new Date('2026-03-02T05:00:00Z') },
        { ...scope, taskId: completed.id, completedAt: new Date('2026-03-09T03:59:59.999Z') },
        { ...scope, taskId: after.id, completedAt: new Date('2026-03-09T04:00:00Z') },
      ],
    });
    await db.projectActivity.create({
      data: { ...scope, actorId: owner.id, actorEmail: 'PRIVATE_ACTOR@example.test', action: 'TASK_COMMENTED',
        resourceId: completed.id, resourceName: 'PRIVATE_ACTIVITY_DETAILS' },
    });
    await db.taskComment.create({
      data: { ...scope, taskId: overdue.id, authorId: member.id, requestId: randomUUID(), mentionIds: [], body: 'PRIVATE_INTERNAL_COMMENT' },
    });
    const dates = { from: '2026-03-02', to: '2026-03-08' };
    const fetchPreview = () => request(member, report + '?' + new URLSearchParams(dates));
    const preview = await (await fetchPreview()).json();
    expect(preview.summary).toEqual({ ...dates, timezone: 'America/New_York', completed: 1, blockers: 1, upcoming: 0 });
    expect(preview.sections).toContain('Publish the first milestone');
    expect(preview.sections).toContain('Review launch assets');
    expect(JSON.stringify(preview)).not.toMatch(/PRIVATE_|Outside the week/);

    const queued = await request(member, report + '/draft', 'POST', dates);
    expect(queued.status).toBe(202);
    const { jobId } = await queued.json() as { jobId: string };
    await expect(app.get(AiJobProcessor).process(jobId)).resolves.toBe('done');
    expect(generate.mock.calls[0][0]).toEqual(preview.summary);
    const statusPath = root + '/ai/jobs/' + jobId;
    expect(await (await request(member, statusPath)).json()).toMatchObject({
      state: 'completed', result: { introduction: 'One item was completed this week.', revision: preview.revision },
    });
    expect((await request(owner, statusPath)).status).toBe(404);
    expect((await request(other, report)).status).toBe(404);
    const foreign = await project(other);
    const mismatched = `${org}/projects/${foreign.project.id}/weekly-report`;
    expect((await request(member, mismatched)).status).toBe(404);
    expect((await request(member, mismatched + '/draft', 'POST', dates)).status).toBe(404);
  });

  it('serves empty and upcoming previews and keeps them usable after provider failure', async () => {
    const { organization, project: created, report, root } = await project();
    const today = new Date().toISOString().slice(0, 10);
    const dates = { from: today, to: today };
    const preview = () => request(member, report + '?' + new URLSearchParams(dates));
    expect((await request(member, report + '?from=2026-02-30&to=2026-03-01')).status).toBe(400);
    expect((await request(member, report + '?from=2026-12-10')).status).toBe(400);
    expect((await (await preview()).json()).summary).toMatchObject({ completed: 0, blockers: 0, upcoming: 0 });
    await db.task.create({
      data: { organizationId: organization.id, projectId: created.id, title: 'Schedule a review', position: 0,
        deadline: new Date(Date.now() + 2 * 86_400_000) },
    });
    expect((await (await preview()).json()).summary.upcoming).toBe(1);

    configured = false;
    expect((await request(member, report + '/draft', 'POST', dates)).status).toBe(503);
    configured = true;
    generate.mockRejectedValue(new Error('PRIVATE_PROVIDER_DIAGNOSTIC'));
    const queued = await request(member, report + '/draft', 'POST', dates);
    const { jobId } = await queued.json() as { jobId: string };
    const processor = app.get(AiJobProcessor);
    expect(await processor.process(jobId)).toBe('retry');
    expect(await processor.process(jobId)).toBe('retry');
    expect(await processor.process(jobId)).toBe('done');
    const status = await (await request(member, root + '/ai/jobs/' + jobId)).json();
    expect(status).toMatchObject({ state: 'failed' });
    expect(JSON.stringify(status)).not.toContain('PRIVATE_PROVIDER_DIAGNOSTIC');
    expect((await (await preview()).json()).sections).toContain('Schedule a review');
  });
});
