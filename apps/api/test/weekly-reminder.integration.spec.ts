import type { INestApplication } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { hash } from 'argon2';
import { randomBytes, randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { setTimeout as pause } from 'node:timers/promises';
import { AuthMail } from '../src/auth/auth-mail';
import { AuthService } from '../src/auth/auth.service';
import { WeeklyReminderWorker } from '../src/jobs/weekly-reminder-worker.service';
import { Telemetry } from '../src/observability/telemetry';
import { PrismaService } from '../src/prisma.service';
import { ProjectsModule } from '../src/projects/projects.module';
import { nextUndeliveredReminder, nextWeeklyReminder } from '../src/projects/weekly-reminder-clock';
import { WeeklyReminderService } from '../src/projects/weekly-reminder.service';
import { TestAuthMail } from './test-auth-mail';

describe('weekly report reminder clock', () => {
  it('uses the organization weekday across UTC boundaries and normalizes DST gap and fold', () => {
    expect(nextWeeklyReminder(1, 15, 'Asia/Kolkata', new Date('2026-11-08T18:30:00Z')).toISOString())
      .toBe('2026-11-08T18:45:00.000Z');
    expect(nextWeeklyReminder(0, 150, 'America/New_York', new Date('2026-03-07T15:00:00Z')).toISOString())
      .toBe('2026-03-08T07:00:00.000Z');
    expect(nextWeeklyReminder(0, 90, 'America/New_York', new Date('2026-10-31T12:00:00Z')).toISOString())
      .toBe('2026-11-01T05:30:00.000Z');
    expect(nextWeeklyReminder(0, 90, 'America/New_York', new Date('2026-11-01T06:00:00Z')).toISOString())
      .toBe('2026-11-08T06:30:00.000Z');
    expect(nextUndeliveredReminder(2, 540, 'UTC', new Date('2026-11-09'), '2026-11-02').toISOString())
      .toBe('2026-11-17T09:00:00.000Z');
  });
});

const databaseUrl = process.env.AUTH_TEST_DATABASE_URL;
const redisUrl = process.env.AI_TEST_REDIS_URL;
const integration = databaseUrl ? describe : describe.skip;

integration('weekly report reminder delivery (PostgreSQL)', () => {
  let app: INestApplication;
  let db: PrismaService;
  let base: string;
  let owner: Account;
  let admin: Account;
  let member: Account;
  let outsider: Account;
  type Account = { id: string; accessToken: string };

  beforeAll(async () => {
    db = new PrismaService({ datasourceUrl: databaseUrl });
    const module = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({
        isGlobal: true, ignoreEnvFile: true,
        load: [() => ({ AUTH_JWT_SECRET: randomBytes(32).toString('hex') })],
      }), ProjectsModule],
    }).overrideProvider(PrismaService).useValue(db)
      .overrideProvider(AuthMail).useValue(new TestAuthMail()).compile();
    app = module.createNestApplication();
    await app.listen(0, '127.0.0.1');
    base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
    const password = 'a strong reminder test password';
    const passwordHash = await hash(password);
    async function account() {
      const email = `${randomUUID()}@example.test`;
      const { id } = await db.user.create({ data: { email, passwordHash, emailVerifiedAt: new Date() } });
      return { id, ...await app.get(AuthService).login(email, password) };
    }
    [owner, admin, member, outsider] = await Promise.all([account(), account(), account(), account()]);
  }, 20_000);

  afterAll(async () => { await app?.close(); });

  async function project() {
    const org = await db.organization.create({ data: {
      name: 'Reminder pilot', timezone: 'Asia/Kolkata',
      members: { create: [{ userId: owner.id, role: 'OWNER' }, { userId: admin.id, role: 'ADMIN' }, { userId: member.id }] },
    } });
    const project = await db.project.create({ data: { organizationId: org.id, name: 'Report project' } });
    const orgPath = '/organizations/' + org.id;
    const path = `${orgPath}/projects/${project.id}/weekly-report`;
    const identity = { organizationId: org.id, projectId: project.id };
    return { identity, orgPath, path, where: { organizationId_projectId: identity } };
  }

  function request(actor: Account, path: string, method = 'GET', data?: object) {
    return fetch(base + path, { method, headers: {
      Authorization: `Bearer ${actor.accessToken}`, 'Content-Type': 'application/json',
    }, body: data && JSON.stringify(data) });
  }

  it('scopes schedule edits and invalidates stale work on changes, timezone updates, and pause', async () => {
    const { identity, orgPath, path, where } = await project();
    const settings = { enabled: true, weekday: 1, minuteOfDay: 540 };
    const endpoint = path + '/reminder';
    expect(await (await request(owner, endpoint)).json()).toMatchObject({ enabled: false, nextAt: null, timezone: 'Asia/Kolkata' });
    expect((await request(member, endpoint, 'PUT', settings)).status).toBe(403);
    expect((await request(outsider, endpoint)).status).toBe(404);
    expect((await request(admin, endpoint, 'PUT', { ...settings, weekday: 7 })).status).toBe(400);
    const enabled = await (await request(admin, endpoint, 'PUT', settings)).json();
    expect(enabled).toMatchObject(settings);
    const original = new Date(enabled.nextAt);
    expect(await (await request(admin, endpoint, 'PUT', settings)).json()).toEqual(enabled);
    const changed = await (await request(admin, endpoint, 'PUT', { ...settings, weekday: 3 })).json();
    expect(changed.nextAt).not.toBe(enabled.nextAt);
    expect((await request(owner, orgPath + '/timezone', 'PATCH', { timezone: 'UTC' })).status).toBe(200);
    const shifted = await db.weeklyReportReminder.findUniqueOrThrow({ where });
    expect(shifted.nextAt?.toISOString()).not.toBe(changed.nextAt);
    const service = app.get(WeeklyReminderService);
    await service.deliver({ ...identity, due: original.getTime() }, original);
    expect((await request(admin, endpoint, 'PUT', { ...settings, enabled: false })).status).toBe(200);
    await service.deliver({ ...identity, due: shifted.nextAt!.getTime() }, shifted.nextAt!);
    expect(await db.inAppNotification.count({ where: { organizationId: identity.organizationId } })).toBe(0);
    expect(await (await request(admin, endpoint)).json()).toMatchObject({ enabled: false, nextAt: null });
  });

  it('records one period-specific inbox notification for each eligible recipient across competing deliveries', async () => {
    const { identity, orgPath, path, where } = await project();
    const due = new Date('2026-11-08T18:45:00Z');
    await db.weeklyReportReminder.create({
      data: { ...identity, enabled: true, weekday: 1, minuteOfDay: 15, nextAt: due },
    });
    expect((await request(owner, orgPath + '/members/' + admin.id, 'DELETE')).status).toBe(204);
    const service = app.get(WeeklyReminderService);
    const job = { ...identity, due: due.getTime() };
    await Promise.all([service.deliver(job, due), service.deliver(job, due)]);
    await service.deliver(job, due);
    const notifications = await (await request(owner, orgPath + '/notifications')).json();
    expect(notifications).toMatchObject({ total: 1, unreadCount: 1, items: [{
      comment: null, reminderProject: { id: identity.projectId, name: 'Report project' },
      reportFrom: '2026-11-02', reportTo: '2026-11-08',
    }] });
    expect((await request(admin, orgPath + '/notifications')).status).toBe(404);
    expect((await request(admin, path + '/snapshot?from=2026-11-02&to=2026-11-08')).status).toBe(404);
    expect(await (await request(member, orgPath + '/notifications')).json()).toMatchObject({ total: 0 });
    expect(await db.weeklyReportReminder.findUniqueOrThrow({ where })).toMatchObject({ lastPeriodFrom: '2026-11-02' });
  });

  (redisUrl ? it : it.skip)('dispatches a due schedule through BullMQ', async () => {
    const { identity } = await project();
    await db.weeklyReportReminder.create({
      data: { ...identity, enabled: true, weekday: 1, minuteOfDay: 540, nextAt: new Date(Date.now() - 60_000) },
    });
    const worker = new WeeklyReminderWorker(
      new ConfigService({ REDIS_URL: redisUrl, AI_QUEUE_PREFIX: `reminder-${randomUUID()}` }),
      app.get(WeeklyReminderService), app.get(Telemetry),
    );
    worker.onApplicationBootstrap();
    try {
      const where = { organizationId: identity.organizationId, reminderProjectId: identity.projectId };
      const until = Date.now() + 5_000;
      while (Date.now() < until && await db.inAppNotification.count({ where }) < 2) await pause(40);
      expect(await db.inAppNotification.count({ where })).toBe(2);
    } finally {
      await worker.onModuleDestroy();
    }
  }, 10_000);
});
