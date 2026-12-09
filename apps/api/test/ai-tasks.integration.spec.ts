import { INestApplication } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { AiTaskStatus, OrganizationRole, TaskPriority } from '@prisma/client';
import { hash } from 'argon2';
import { randomBytes, randomUUID } from 'node:crypto';
import { AddressInfo } from 'node:net';
import { setTimeout as pause } from 'node:timers/promises';
import { AiWorkerService } from '../src/jobs/ai-worker.service';
import { Telemetry } from '../src/observability/telemetry';
import { AiJobProcessor } from '../src/projects/ai/ai-job.processor';
import { AuthMail } from '../src/auth/auth-mail';
import { AuthService } from '../src/auth/auth.service';
import { PrismaService } from '../src/prisma.service';
import { AiProvider } from '../src/projects/ai/ai-provider';
import { parseDrafts } from '../src/projects/ai/task-draft.schema';
import { ProjectsModule } from '../src/projects/projects.module';
import { TestAuthMail } from './test-auth-mail';

const validDraft = { title: 'Prepare a checklist', description: 'Draft and review the checklist.', priority: TaskPriority.HIGH };
const preview = { drafts: [validDraft, { ...validDraft, title: 'Schedule a review' }] };

describe('task draft schema', () => {
  it('accepts and trims complete drafts and rejects extra fields, invalid enums, and invalid sizes', () => {
    expect(parseDrafts({ drafts: [{ ...validDraft, title: '  Prepare a checklist  ' }] })).toEqual([validDraft]);
    for (const invalid of [
      { drafts: [] },
      { drafts: Array.from({ length: 11 }, () => validDraft) },
      { drafts: [{ ...validDraft, priority: 'CRITICAL' }] },
      { drafts: [{ ...validDraft, assigneeIds: [] }] },
      { drafts: [{ ...validDraft, title: '    ' }] },
      { drafts: [{ ...validDraft, title: 'Title\u0000' }] },
      { drafts: [{ ...validDraft, description: 'x'.repeat(5001) }] },
      { drafts: [{ title: 'Incomplete' }] },
      { ...preview, comment: 'Unexpected envelope field' },
      'plain text',
    ]) expect(parseDrafts(invalid)).toBeUndefined();
  });
});

const databaseUrl = process.env.AUTH_TEST_DATABASE_URL;
const integration = databaseUrl ? describe : describe.skip;
const password = 'a strong AI test password';

class FakeProvider implements AiProvider {
  calls = 0;
  available = true;
  generate: (signal: AbortSignal) => Promise<unknown> = async () => preview;

  async generateClientReport() { return undefined; }

  isConfigured() { return this.available; }

  async generateProjectInsights() { return undefined; }

  async generateTaskDrafts(_description: string, signal: AbortSignal) {
    this.calls++;
    return this.generate(signal);
  }
}

integration('AI task preview and approval (PostgreSQL)', () => {
  let app: INestApplication;
  let db: PrismaService;
  let base: string;
  let fake: FakeProvider;
  let owner: { id: string; accessToken: string };
  let member: typeof owner;
  let outsider: typeof owner;

  beforeAll(async () => {
    db = new PrismaService({ datasourceUrl: databaseUrl });
    fake = new FakeProvider();
    const module = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({
        isGlobal: true, ignoreEnvFile: true,
        load: [() => ({ AUTH_JWT_SECRET: randomBytes(32).toString('hex'), AI_DAILY_LIMIT: 2, AI_TIMEOUT_MS: 400 })],
      }), ProjectsModule],
    })
      .overrideProvider(PrismaService).useValue(db)
      .overrideProvider(AuthMail).useValue(new TestAuthMail())
      .overrideProvider(AiProvider).useValue(fake)
      .compile();
    app = module.createNestApplication();
    await app.listen(0, '127.0.0.1');
    base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
    const passwordHash = await hash(password);
    async function account() {
      const email = `${randomUUID()}@example.test`;
      const { id } = await db.user.create({ data: { email, passwordHash, emailVerifiedAt: new Date() } });
      return { id, ...await app.get(AuthService).login(email, password) };
    }
    [owner, member, outsider] = await Promise.all([account(), account(), account()]);
  }, 20_000);

  beforeEach(() => {
    fake.calls = 0;
    fake.available = true;
    fake.generate = async () => preview;
  });

  afterAll(async () => { await app?.close(); });

  async function project(includeMember = true) {
    const organization = await db.organization.create({
      data: {
        name: 'AI test organization',
        members: { create: includeMember ?
          [{ userId: owner.id, role: OrganizationRole.OWNER }, { userId: member.id }] :
          [{ userId: outsider.id, role: OrganizationRole.OWNER }] },
      },
    });
    const created = await db.project.create({ data: { organizationId: organization.id, name: 'AI project' } });
    const projectPath = `/organizations/${organization.id}/projects/${created.id}`;
    return { created, projectPath, drafts: projectPath + '/ai/task-drafts' };
  }

  function request(actor: typeof owner, path: string, method = 'GET', body?: object) {
    return fetch(base + path, {
      method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${actor.accessToken}` },
      body: body && JSON.stringify(body),
    });
  }

  function generate(actor: typeof owner, path: string) {
    return request(actor, path, 'POST', { description: 'Private project context' });
  }

  async function manualJob(actor: typeof owner, path: string) {
    const response = await generate(actor, path);
    expect(response.status).toBe(202);
    const { jobId } = await response.json() as { jobId: string };
    const processor = app.get(AiJobProcessor);
    for (let attempt = 0; attempt < 3; attempt++) {
      if (await processor.process(jobId) === 'done') break;
    }
    return request(actor, path.replace('/task-drafts', '/jobs/') + jobId);
  }

  it('allows members to preview and atomically approve edited selections once', async () => {
    const { projectPath, created, drafts } = await project();
    expect((await generate(outsider, drafts)).status).toBe(404);
    expect((await request(outsider, drafts)).status).toBe(404);
    expect((await request(member, drafts, 'POST', { description: '  ' })).status).toBe(400);
    expect(fake.calls).toBe(0);

    const generated = await manualJob(member, drafts);
    expect(generated.status).toBe(200);
    const { result } = await generated.json() as { result: { requestId: string; drafts: typeof preview.drafts } };
    expect(result.drafts).toEqual(preview.drafts);
    expect(await db.task.count({ where: { projectId: created.id } })).toBe(0);

    const progress = `/organizations/${created.organizationId}/onboarding`;
    expect(await (await request(member, progress)).json()).toEqual({
      projectId: created.id, hasTask: false, hasTeammateInvitation: true,
    });
    const telemetry = jest.spyOn(app.get(Telemetry), 'record');
    const approvalPath = drafts + '/' + result.requestId + '/approve';
    const selection = { drafts: [{ ...result.drafts[1], title: 'Edited title', priority: TaskPriority.LOW }] };
    expect((await request(owner, approvalPath, 'POST', selection)).status).toBe(404);
    expect((await request(outsider, approvalPath, 'POST', selection)).status).toBe(404);
    expect((await request(member, approvalPath, 'POST', { drafts: [validDraft, { ...validDraft, title: '' }] })).status).toBe(400);
    expect(await db.task.count({ where: { projectId: created.id } })).toBe(0);

    const attempts = await Promise.all([
      request(member, approvalPath, 'POST', selection),
      request(member, approvalPath, 'POST', selection),
    ]);
    expect(attempts.map(({ status }) => status).sort()).toEqual([201, 409]);
    expect(telemetry.mock.calls.filter(([event]) => event === 'ai_drafts_approved')).toEqual([
      ['ai_drafts_approved', { organizationId: created.organizationId }],
    ]);
    telemetry.mockRestore();
    expect(await (await request(member, progress)).json()).toMatchObject({ hasTask: true });
    expect(await (await request(member, projectPath + '/board')).json()).toMatchObject({
      version: 1,
      columns: [
        { status: 'TODO', tasks: [{ title: 'Edited title', priority: TaskPriority.LOW, position: 0 }] },
        { status: 'IN_PROGRESS', tasks: [] }, { status: 'DONE', tasks: [] },
      ],
    });
    expect(await db.projectActivity.findMany({ where: { projectId: created.id } })).toMatchObject([
      { action: 'TASK_CREATED', actorId: member.id, resourceName: 'Edited title' },
    ]);
    const history = await (await request(owner, drafts + '?limit=1')).json();
    expect(history).toMatchObject({
      total: 1, items: [{ id: result.requestId, actorId: member.id, status: 'SUCCEEDED', draftCount: 2, approvedCount: 1 }],
    });
    const stored = JSON.stringify(await db.aiTaskRequest.findUnique({ where: { id: result.requestId } }));
    expect(stored).not.toContain('Private project context');
    expect(JSON.stringify(history)).not.toContain(validDraft.title);
  });

  it('reserves quota across concurrent generators and across projects in the same organization', async () => {
    const { created, drafts } = await project();
    const sibling = await db.project.create({ data: { organizationId: created.organizationId, name: 'Sibling' } });
    const siblingPath = `/organizations/${created.organizationId}/projects/${sibling.id}/ai/task-drafts`;
    const responses = await Promise.all([generate(owner, drafts), generate(member, siblingPath), generate(member, drafts)]);
    expect(responses.map(({ status }) => status).sort()).toEqual([202, 202, 429]);
    expect(fake.calls).toBe(0);
    const rejected = responses.find(({ status }) => status === 429)!;
    expect(await rejected.json()).toMatchObject({ message: 'Daily AI generation limit reached', resetsAt: expect.any(String) });
    const independent = await project(false);
    const independentResponse = await generate(outsider, independent.drafts);
    expect(independentResponse.status).toBe(202);
    const processor = app.get(AiJobProcessor);
    for (const response of [...responses.filter(({ status }) => status === 202), independentResponse]) {
      const { jobId } = await response.json() as { jobId: string };
      expect(await processor.process(jobId)).toBe('done');
    }
  });

  it('records invalid output, provider errors, and deadlines without exposing provider details', async () => {
    const { drafts, created } = await project();
    fake.generate = async () => ({ drafts: [{ ...validDraft, priority: 'invented' }] });
    expect(await (await manualJob(member, drafts)).json()).toMatchObject({ state: 'failed', error: expect.stringContaining('invalid') });
    fake.generate = async () => { throw new Error('Secret provider diagnostic'); };
    const failure = await manualJob(owner, drafts);
    expect(failure.status).toBe(200);
    expect(await failure.text()).not.toContain('Secret provider diagnostic');
    expect((await generate(owner, drafts)).status).toBe(429);
    expect(await db.aiTaskRequest.findMany({ where: { projectId: created.id }, select: { status: true } }))
      .toEqual(expect.arrayContaining([{ status: AiTaskStatus.INVALID_OUTPUT }, { status: AiTaskStatus.PROVIDER_FAILED }]));

    const other = await project();
    fake.available = false;
    expect((await generate(member, other.drafts)).status).toBe(503);
    expect(await db.aiTaskRequest.count({ where: { projectId: other.created.id } })).toBe(0);
    fake.available = true;
    let providedSignal: AbortSignal | undefined;
    fake.generate = (signal) => {
      providedSignal = signal;
      return new Promise(() => undefined);
    };
    expect(await (await manualJob(member, other.drafts)).json()).toMatchObject({ state: 'failed', error: expect.stringContaining('timed out') });
    expect(providedSignal?.aborted).toBe(true);
    expect(await db.aiTaskRequest.findFirst({ where: { projectId: other.created.id } }))
      .toMatchObject({ status: AiTaskStatus.TIMED_OUT });
  });

  const redisTest = process.env.AI_TEST_REDIS_URL ? it : it.skip;
  redisTest('processes real BullMQ jobs with bounded retries, fencing, and scope checks', async () => {
    const { created, drafts, projectPath } = await project();
    const other = await project(false);
    const processor = app.get(AiJobProcessor);
    const worker = new AiWorkerService(new ConfigService({
      REDIS_URL: process.env.AI_TEST_REDIS_URL, AI_QUEUE_PREFIX: 'test-' + randomUUID(),
    }), db, processor, app.get(Telemetry));

    async function reserve(path: string, actor = member) {
      const res = await generate(actor, path);
      expect(res.status).toBe(202);
      return (await res.json() as { jobId: string }).jobId;
    }
    const statusPath = (id: string, project = projectPath) => project + '/ai/jobs/' + id;
    async function waitFor(id: string, state: string) {
      const limit = Date.now() + 9000;
      do {
        const response = await request(member, statusPath(id));
        expect(response.status).toBe(200);
        const body = await response.json() as { state: string };
        if (body.state === state) return body;
        await pause(120);
      } while (Date.now() < limit);
      throw new Error('Timed out waiting for AI job state ' + state);
    }

    const jobId = await reserve(drafts);
    expect(await (await request(member, statusPath(jobId))).json()).toMatchObject({ state: 'queued' });
    expect((await request(outsider, statusPath(jobId))).status).toBe(404);
    expect((await request(outsider, statusPath(jobId, other.projectPath))).status).toBe(404);
    expect((await request(owner, statusPath(jobId))).status).toBe(404);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    fake.generate = async () => {
      if (fake.calls === 1) throw new Error('sensitive transient diagnostic');
      await gate;
      return preview;
    };
    worker.onApplicationBootstrap();
    try {
      // The second attempt is held open while a duplicate delivery tries to claim it.
      for (let i = 0; i < 200 && fake.calls < 2; i++) await pause(10);
      expect(fake.calls).toBe(2);
      expect(await (await request(member, statusPath(jobId))).json()).toMatchObject({ state: 'running' });
      expect(await processor.process(jobId)).toBe('done');
      release();
      expect(await waitFor(jobId, 'completed')).toMatchObject({
        result: { requestId: jobId, drafts: preview.drafts },
      });
      expect(await processor.process(jobId)).toBe('done');
      expect(fake.calls).toBe(2);
      expect(await db.aiTaskRequest.findUnique({ where: { id: jobId } })).toMatchObject({
        attempts: 2, jobInput: null, draftCount: 2, status: AiTaskStatus.SUCCEEDED,
      });
      expect(await db.aiTaskRequest.count({ where: { organizationId: created.organizationId } })).toBe(1);

      fake.generate = async () => { throw new Error('private provider details'); };
      const failedId = await reserve(drafts);
      expect(await waitFor(failedId, 'failed')).toMatchObject({ error: 'AI generation failed. Please try again.' });
      expect(await db.aiTaskRequest.findUnique({ where: { id: failedId } })).toMatchObject({
        attempts: 3, jobInput: null, status: AiTaskStatus.PROVIDER_FAILED,
      });
      expect((await generate(member, drafts)).status).toBe(429);
    } finally {
      release();
      await worker.onModuleDestroy();
    }

    const revoked = await project();
    const revokedId = await reserve(revoked.drafts);
    await db.organizationMember.delete({ where: {
      organizationId_userId: { organizationId: revoked.created.organizationId, userId: member.id },
    } });
    const before = fake.calls;
    expect(await processor.process(revokedId)).toBe('done');
    expect(fake.calls).toBe(before);
    expect(await db.aiTaskRequest.findUnique({ where: { id: revokedId } })).toMatchObject({
      status: AiTaskStatus.INTERRUPTED, jobError: 'ACCESS_REVOKED', jobInput: null,
    });
    expect((await request(member, statusPath(revokedId, revoked.projectPath))).status).toBe(404);
  }, 20_000);

});
