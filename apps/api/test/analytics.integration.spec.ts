import { INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { TaskStatus } from '@prisma/client';
import { hash } from 'argon2';
import { randomBytes, randomUUID } from 'node:crypto';
import { AddressInfo } from 'node:net';
import { AnalyticsModule } from '../src/analytics/analytics.module';
import { analyticsRange } from '../src/analytics/analytics.service';
import { AuthMail } from '../src/auth/auth-mail';
import { AuthService } from '../src/auth/auth.service';
import { PrismaService } from '../src/prisma.service';
import { ProjectsModule } from '../src/projects/projects.module';
import { TestAuthMail } from './test-auth-mail';

describe('analytics calendar boundaries', () => {
  it('defaults to 30 UTC dates and validates leap days and range bounds', () => {
    const now = new Date('2024-03-01T01:00:00+05:30');
    expect(analyticsRange({}, now)).toMatchObject({
      from: '2024-01-31', to: '2024-02-29',
      start: new Date('2024-01-31Z'), end: new Date('2024-03-01Z'),
    });
    for (const query of [
      { from: '2024-01-01' }, { from: '2023-02-29', to: '2023-03-01' },
      { from: '2024-07-02', to: '2024-07-01' }, { from: '2023-01-01', to: '2024-01-02' },
    ]) expect(() => analyticsRange(query, now)).toThrow();
  });
});

const databaseUrl = process.env.AUTH_TEST_DATABASE_URL;
const integration = databaseUrl ? describe : describe.skip;
const password = 'a strong analytics test password';
const day = '?from=2024-03-01&to=2024-03-01';

integration('organization analytics (PostgreSQL)', () => {
  let app: INestApplication;
  let db: PrismaService;
  let base: string;
  let owner: { id: string; email: string; accessToken: string };
  let member: typeof owner;
  let outsider: typeof owner;

  beforeAll(async () => {
    db = new PrismaService({ datasourceUrl: databaseUrl });
    const module = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({
        isGlobal: true, ignoreEnvFile: true, load: [() => ({ AUTH_JWT_SECRET: randomBytes(32).toString('hex') })],
      }), AnalyticsModule, ProjectsModule],
    })
      .overrideProvider(PrismaService).useValue(db)
      .overrideProvider(AuthMail).useValue(new TestAuthMail())
      .compile();
    app = module.createNestApplication();
    await app.listen(0, '127.0.0.1');
    base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
    const passwordHash = await hash(password);
    async function account() {
      const email = `${randomUUID()}@example.test`;
      const { id } = await db.user.create({ data: { email, passwordHash, emailVerifiedAt: new Date() } });
      return { id, email, ...await app.get(AuthService).login(email, password) };
    }
    [owner, member, outsider] = await Promise.all([account(), account(), account()]);
  }, 20_000);

  afterAll(async () => { await app?.close(); });

  async function organization(users: (typeof owner)[]) {
    return db.organization.create({ data: {
      name: 'Analytics organization', members: { create: users.map(({ id }) => ({ userId: id })) },
    } });
  }

  async function project(organizationId: string, name: string) {
    return db.project.create({ data: { organizationId, name } });
  }

  function request(actor: typeof owner, path: string, options?: RequestInit) {
    return fetch(base + path, { ...options, headers: {
      Authorization: `Bearer ${actor.accessToken}`, 'Content-Type': 'application/json',
    } });
  }

  it('counts distinct recorded completions and overdue cutoffs, and scopes workload and progress', async () => {
    const local = await organization([owner, member]);
    const remote = await organization([outsider]);
    const target = await project(local.id, 'Primary');
    const sibling = await project(local.id, 'Sibling');
    const foreign = await project(remote.id, 'Foreign');
    const unverified = await db.user.create({
      data: { email: `${randomUUID()}@example.test`, passwordHash: 'fixture' },
    });
    await db.organizationMember.create({ data: { organizationId: local.id, userId: unverified.id } });

    function task(
      scope: typeof target, title: string, status: TaskStatus, position: number, due: string | null, assignees: string[] = [],
    ) {
      return db.task.create({ data: {
        organizationId: scope.organizationId, projectId: scope.id, title, status, position,
        deadline: due ? new Date(due) : null,
        assignees: { create: assignees.map((userId) => ({ userId })) },
      } });
    }

    const shared = await task(target, 'At lower boundary', 'TODO', 0, '2024-03-01T00:00:00Z', [owner.id, member.id]);
    const reopened = await task(target, 'At upper boundary', 'TODO', 1, '2024-03-02T00:00:00Z', [unverified.id]);
    const outside = await task(target, 'Before range', 'IN_PROGRESS', 0, '2024-02-29T23:59:59.999Z', [member.id]);
    await task(target, 'Done with old deadline', 'DONE', 0, '2024-03-01T12:00:00Z', [owner.id]);
    const siblingTask = await task(sibling, 'Sibling overdue', 'TODO', 0, '2024-03-01T23:59:59.999Z', [owner.id]);
    const foreignTask = await task(foreign, 'Foreign overdue', 'TODO', 0, '2024-03-01T10:00:00Z', [outsider.id]);

    const events: [typeof target, string, string][] = [
      [target, shared.id, '2024-03-01T00:00:00Z'],
      [target, shared.id, '2024-03-01T23:59:59.999Z'],
      [target, reopened.id, '2024-03-01T12:00:00Z'],
      [target, outside.id, '2024-02-29T23:59:59.999Z'],
      [target, outside.id, '2024-03-02T00:00:00Z'],
      [sibling, siblingTask.id, '2024-03-01T12:00:00Z'],
      [foreign, foreignTask.id, '2024-03-01T12:00:00Z'],
    ];
    await db.taskCompletion.createMany({ data: events.map(([scope, taskId, timestamp]) => ({
      organizationId: scope.organizationId, projectId: scope.id, taskId, completedAt: new Date(timestamp),
    })) });

    const url = `/organizations/${local.id}/analytics`;
    const response = await request(member, url + day);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      range: { timezone: 'UTC', start: '2024-03-01T00:00:00.000Z', endExclusive: '2024-03-02T00:00:00.000Z' },
      summary: { completedInRange: 3, overdueInRange: 2, open: 4, unassignedOpen: 1 },
      projectOptions: [{ id: target.id }, { id: sibling.id }],
      projects: [
        { id: target.id, total: 4, status: { TODO: 2, IN_PROGRESS: 1, DONE: 1 }, progressPercent: 25, completedInRange: 2, overdueInRange: 1 },
        { id: sibling.id, total: 1, progressPercent: 0, completedInRange: 1, overdueInRange: 1 },
      ],
      assignees: expect.arrayContaining([{ userId: owner.id, email: owner.email, open: 2 }, { userId: member.id, email: member.email, open: 2 }]),
    });

    const filtered = await request(owner, url + day + '&projectId=' + target.id);
    expect(await filtered.json()).toMatchObject({
      summary: { completedInRange: 2, overdueInRange: 1, open: 3, unassignedOpen: 1 },
      projects: [{ id: target.id }],
      assignees: expect.arrayContaining([{ userId: owner.id, email: owner.email, open: 1 }, { userId: member.id, email: member.email, open: 2 }]),
    });
    expect((await request(outsider, url + day + '&projectId=' + target.id)).status).toBe(404);
    expect((await request(member, url + day + '&projectId=' + foreign.id)).status).toBe(404);
    expect((await request(member, `/organizations/${remote.id}/analytics` + day)).status).toBe(404);
  });

  it('returns empty data and never invents a completion or percentage for an empty project', async () => {
    const local = await organization([owner]);
    const url = `/organizations/${local.id}/analytics`;
    expect(await (await request(owner, url + day)).json()).toMatchObject({
      projects: [], assignees: [], summary: { completedInRange: 0, overdueInRange: 0, open: 0, unassignedOpen: 0 },
    });
    const empty = await project(local.id, 'Empty');
    expect(await (await request(owner, url + day)).json()).toMatchObject({
      projects: [{ id: empty.id, total: 0, progressPercent: null }],
    });
    expect((await request(owner, url + '?from=2024-02-30&to=2024-03-01')).status).toBe(400);
  });

  it('records creation in Done, PATCH and board transitions, and keeps history after reopening and deletion', async () => {
    const local = await organization([owner]);
    const target = await project(local.id, 'Transitions');
    const root = `/organizations/${local.id}/projects/${target.id}`;
    const create = await request(owner, root + '/tasks', { method: 'POST', body: JSON.stringify({ title: 'Toggle completion' }) });
    expect(create.status).toBe(201);
    const { id } = await create.json() as { id: string };
    const set = (status: TaskStatus) => request(owner, root + '/tasks/' + id, { method: 'PATCH', body: JSON.stringify({ status }) });
    expect((await set('DONE')).status).toBe(200);
    expect((await set('DONE')).status).toBe(200);
    expect((await set('TODO')).status).toBe(200);
    const { version } = await (await request(owner, root + '/board')).json() as { version: number };
    expect((await request(owner, root + '/tasks/' + id + '/move', {
      method: 'POST', body: JSON.stringify({ status: 'DONE', position: 0, expectedVersion: version }),
    })).status).toBe(200);
    await db.task.delete({ where: { id } });
    expect(await db.taskCompletion.count({ where: { taskId: id } })).toBe(2);

    const initial = await request(owner, root + '/tasks', {
      method: 'POST', body: JSON.stringify({ title: 'Already done', status: 'DONE' }),
    });
    expect(initial.status).toBe(201);
    expect(await (await request(owner, `/organizations/${local.id}/analytics`)).json()).toMatchObject({
      summary: { completedInRange: 2 }, projects: [{ total: 1, progressPercent: 100 }],
    });
  });
});
