import { INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { hash } from 'argon2';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { AddressInfo } from 'node:net';
import { AuthMail } from '../src/auth/auth-mail';
import { AuthService } from '../src/auth/auth.service';
import { BillingPlanChange, BillingPlanEventsService } from '../src/billing/billing-plan-events.service';
import { OrganizationsModule } from '../src/organizations/organizations.module';
import { PrismaService } from '../src/prisma.service';
import { AiJobProcessor } from '../src/projects/ai/ai-job.processor';
import { AiProvider } from '../src/projects/ai/ai-provider';
import { ProjectsModule } from '../src/projects/projects.module';
import { TestAuthMail } from './test-auth-mail';

const databaseUrl = process.env.AUTH_TEST_DATABASE_URL;
const integration = databaseUrl ? describe : describe.skip;
const password = 'a strong billing test password';

class TestBillingAdapter {
  constructor(private readonly events: BillingPlanEventsService) {}

  send(event: Omit<BillingPlanChange, 'provider'>) {
    return this.events.apply({ ...event, provider: 'test' });
  }
}

integration('organization subscription entitlements (PostgreSQL)', () => {
  let app: INestApplication;
  let db: PrismaService;
  let base: string;
  let passwordHash: string;
  const mail = new TestAuthMail();
  const generate = jest.fn()
    .mockRejectedValueOnce(new Error('Transient provider error'))
    .mockResolvedValue({ drafts: [{ title: 'Review plan usage', description: 'Review the shared allowance.', priority: 'MEDIUM' }] });

  beforeAll(async () => {
    db = new PrismaService({ datasourceUrl: databaseUrl });
    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true, ignoreEnvFile: true,
          load: [() => ({ AUTH_JWT_SECRET: randomBytes(32).toString('hex'), AI_DAILY_LIMIT: '' })],
        }),
        OrganizationsModule, ProjectsModule,
      ],
    })
      .overrideProvider(PrismaService).useValue(db)
      .overrideProvider(AuthMail).useValue(mail)
      .overrideProvider(AiProvider).useValue({
        isConfigured: () => true, generateTaskDrafts: generate, generateProjectInsights: jest.fn(),
      })
      .compile();
    app = module.createNestApplication();
    await app.listen(0, '127.0.0.1');
    base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}/organizations`;
    passwordHash = await hash(password);
  }, 20_000);

  afterAll(async () => { await app?.close(); });

  async function account() {
    const email = `${randomUUID()}@example.test`;
    const { id } = await db.user.create({ data: { email, passwordHash, emailVerifiedAt: new Date() } });
    return { id, email, ...await app.get(AuthService).login(email, password) };
  }

  async function organization(ownerId: string) {
    return db.organization.create({
      data: { name: 'Billing test organization', members: { create: { userId: ownerId, role: 'OWNER' } } },
    });
  }

  function request(actor: { accessToken: string }, path: string, method = 'GET', body?: object) {
    return fetch(base + path, {
      method,
      headers: { Authorization: `Bearer ${actor.accessToken}`, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    });
  }

  it('assigns a default plan to existing rows without losing organization data', async () => {
    const migration = await readFile('prisma/migrations/20261209100000_subscription_entitlements/migration.sql', 'utf8');
    const schema = 'billing_' + randomUUID().replaceAll('-', '');
    await db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
      await tx.$executeRawUnsafe(`SET LOCAL search_path TO "${schema}"`);
      await tx.$executeRaw`CREATE TABLE "Organization" ("id" TEXT PRIMARY KEY, "name" TEXT NOT NULL)`;
      await tx.$executeRaw`INSERT INTO "Organization" VALUES ('existing', 'Existing organization')`;
      for (const statement of migration.split(';').map((part) => part.trim()).filter(Boolean)) {
        await tx.$executeRawUnsafe(statement);
      }
      expect(await tx.$queryRaw`SELECT "id", "name", "plan"::text AS "plan" FROM "Organization"`).toEqual([
        { id: 'existing', name: 'Existing organization', plan: 'FREE' },
      ]);
      await tx.$executeRawUnsafe(`DROP SCHEMA "${schema}" CASCADE`);
    });
  });

  it('serializes the last project slot and handles duplicate, stale, and conflicting plan events', async () => {
    const [owner, admin, member, outsider] = await Promise.all([account(), account(), account(), account()]);
    const [org, other] = await Promise.all([organization(owner.id), organization(outsider.id)]);
    await db.organizationMember.createMany({ data: [
      { organizationId: org.id, userId: admin.id, role: 'ADMIN' },
      { organizationId: org.id, userId: member.id, role: 'MEMBER' },
    ] });
    await db.project.createMany({ data: Array.from({ length: 4 }, (_, index) => ({
      organizationId: org.id, name: `Existing project ${index}`,
    })) });
    const create = (actor: typeof owner) => request(actor, `/${org.id}/projects`, 'POST', { name: 'Another project' });
    const usage = (actor: typeof owner, id = org.id) => request(actor, `/${id}/plan-usage`);
    const results = await Promise.all([create(owner), create(admin)]);
    expect(results.map(({ status }) => status).sort()).toEqual([201, 409]);
    expect(await results.find(({ status }) => status === 409)?.json()).toMatchObject({
      code: 'PLAN_LIMIT_REACHED', resource: 'projects', limit: 5, used: 5,
    });
    expect((await usage(member)).status).toBe(403);
    expect((await usage(outsider)).status).toBe(404);
    expect((await create(outsider)).status).toBe(404);
    expect(await (await usage(admin)).json()).toMatchObject({
      plan: 'FREE', projects: { limit: 5, used: 5 }, activeMembers: { limit: 10, used: 3 }, aiRequests: { limit: 20, used: 0 },
    });

    const billing = new TestBillingAdapter(app.get(BillingPlanEventsService));
    const upgrade = { eventId: 'upgrade', organizationId: org.id, plan: 'PRO', occurredAt: new Date('2026-01-02') } as const;
    expect((await Promise.all([billing.send(upgrade), billing.send(upgrade)])).sort()).toEqual(['applied', 'duplicate']);
    await expect(billing.send({ ...upgrade, organizationId: other.id })).rejects.toThrow('Billing event does not match');
    expect(await (await usage(owner)).json()).toMatchObject({
      plan: 'PRO', projects: { limit: 50, used: 5 }, activeMembers: { limit: 50, used: 3 }, aiRequests: { limit: 200, used: 0 },
    });
    expect((await create(owner)).status).toBe(201);
    expect(await billing.send({ ...upgrade, eventId: 'downgrade', plan: 'FREE', occurredAt: new Date('2026-01-03') })).toBe('applied');
    expect(await billing.send({ ...upgrade, eventId: 'late' })).toBe('stale');
    expect((await create(owner)).status).toBe(409);
    expect(await (await usage(owner)).json()).toMatchObject({ plan: 'FREE', projects: { limit: 5, used: 6 } });
    expect(await (await usage(outsider, other.id)).json()).toMatchObject({ plan: 'FREE', projects: { used: 0 } });
    expect(await db.billingPlanEvent.count({ where: { organizationId: org.id } })).toBe(3);
  });

  it('serializes the last seat and preserves the blocked invitation for later acceptance', async () => {
    const [owner, ...invitees] = await Promise.all([account(), account(), account()]);
    const org = await organization(owner.id);
    const members = await db.user.createManyAndReturn({
      data: Array.from({ length: 8 }, () => ({
        email: `${randomUUID()}@example.test`, passwordHash, emailVerifiedAt: new Date(),
      })),
    });
    await db.organizationMember.createMany({ data: members.map(({ id }) => ({ organizationId: org.id, userId: id })) });
    for (const { email } of invitees) {
      expect((await request(owner, `/${org.id}/invitations`, 'POST', { email, role: 'MEMBER' })).status).toBe(201);
    }
    const accept = (actor: typeof owner) => request(actor, '/invitations/accept', 'POST', {
      token: mail.messages.find(({ to }) => to === actor.email)?.token,
    });
    const responses = await Promise.all(invitees.map(accept));
    expect(responses.map(({ status }) => status).sort()).toEqual([200, 409]);
    const blocked = responses.findIndex(({ status }) => status === 409);
    expect(await responses[blocked].json()).toMatchObject({ code: 'PLAN_LIMIT_REACHED', resource: 'activeMembers', used: 10, limit: 10 });
    expect((await request(owner, `/${org.id}/members/${members[0].id}`, 'DELETE')).status).toBe(204);
    expect((await accept(invitees[blocked])).status).toBe(200);
    expect(await db.organizationMember.count({ where: { organizationId: org.id } })).toBe(10);
  });

  it('serializes the final daily AI reservation and counts retries once', async () => {
    const owner = await account();
    const org = await organization(owner.id);
    const project = await db.project.create({ data: { organizationId: org.id, name: 'AI usage project' } });
    const today = new Date();
    today.setUTCHours(0, 0, 0, 0);
    const tomorrow = new Date(today.getTime() + 86_400_000);
    const reservation = { organizationId: org.id, projectId: project.id, actorId: owner.id, status: 'PROVIDER_FAILED' } as const;
    await db.aiTaskRequest.createMany({ data: [
      ...Array.from({ length: 19 }, () => ({ ...reservation, createdAt: today })),
      { ...reservation, createdAt: new Date(today.getTime() - 1) },
    ] });
    const enqueue = () => request(owner, `/${org.id}/projects/${project.id}/ai/task-drafts`, 'POST', { description: 'Review plan usage' });
    const responses = await Promise.all([enqueue(), enqueue()]);
    expect(responses.map(({ status }) => status).sort()).toEqual([202, 429]);
    expect(await responses.find(({ status }) => status === 429)?.json()).toMatchObject({
      code: 'PLAN_LIMIT_REACHED', resource: 'aiRequests', used: 20, limit: 20, resetsAt: tomorrow.toISOString(),
    });
    const { jobId } = await responses.find(({ status }) => status === 202)!.json() as { jobId: string };
    const processor = app.get(AiJobProcessor);
    expect(await processor.process(jobId)).toBe('retry');
    await db.aiTaskRequest.update({ where: { id: jobId }, data: { availableAt: new Date(0) } });
    expect(await processor.process(jobId)).toBe('done');
    expect(await processor.process(jobId)).toBe('done');
    expect(generate).toHaveBeenCalledTimes(2);
    expect(await db.aiTaskRequest.findUnique({ where: { id: jobId } })).toMatchObject({ attempts: 2, status: 'SUCCEEDED' });
    expect(await (await request(owner, `/${org.id}/plan-usage`)).json()).toMatchObject({ aiRequests: { used: 20, limit: 20 } });
  });
});
