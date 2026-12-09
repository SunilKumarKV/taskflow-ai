import { INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { AiTaskStatus, OrganizationRole, TaskPriority } from '@prisma/client';
import { hash } from 'argon2';
import { randomBytes, randomUUID } from 'node:crypto';
import { AddressInfo } from 'node:net';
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
        load: [() => ({ AUTH_JWT_SECRET: randomBytes(32).toString('hex'), AI_DAILY_LIMIT: 2, AI_TIMEOUT_MS: 100 })],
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

  it('allows members to preview and atomically approve edited selections once', async () => {
    const { projectPath, created, drafts } = await project();
    expect((await generate(outsider, drafts)).status).toBe(404);
    expect((await request(outsider, drafts)).status).toBe(404);
    expect((await request(member, drafts, 'POST', { description: '  ' })).status).toBe(400);
    expect(fake.calls).toBe(0);

    const generated = await generate(member, drafts);
    expect(generated.status).toBe(201);
    const result = await generated.json() as { requestId: string; drafts: typeof preview.drafts };
    expect(result.drafts).toEqual(preview.drafts);
    expect(await db.task.count({ where: { projectId: created.id } })).toBe(0);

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
    for (const text of ['Private project context', validDraft.title, 'Schedule a review']) expect(stored).not.toContain(text);
  });

  it('reserves quota across concurrent generators and across projects in the same organization', async () => {
    const { created, drafts } = await project();
    const sibling = await db.project.create({ data: { organizationId: created.organizationId, name: 'Sibling' } });
    const siblingPath = `/organizations/${created.organizationId}/projects/${sibling.id}/ai/task-drafts`;
    const responses = await Promise.all([generate(owner, drafts), generate(member, siblingPath), generate(member, drafts)]);
    expect(responses.map(({ status }) => status).sort()).toEqual([201, 201, 429]);
    expect(fake.calls).toBe(2);
    const rejected = responses.find(({ status }) => status === 429)!;
    expect(await rejected.json()).toMatchObject({ message: 'Daily AI generation limit reached', resetsAt: expect.any(String) });
    const independent = await project(false);
    expect((await generate(outsider, independent.drafts)).status).toBe(201);
  });

  it('records invalid output, provider errors, and deadlines without exposing provider details', async () => {
    const { drafts, created } = await project();
    fake.generate = async () => ({ drafts: [{ ...validDraft, priority: 'invented' }] });
    expect((await generate(member, drafts)).status).toBe(502);
    fake.generate = async () => { throw new Error('Secret provider diagnostic'); };
    const failure = await generate(owner, drafts);
    expect(failure.status).toBe(502);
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
    expect((await generate(member, other.drafts)).status).toBe(504);
    expect(providedSignal?.aborted).toBe(true);
    expect(await db.aiTaskRequest.findFirst({ where: { projectId: other.created.id } }))
      .toMatchObject({ status: AiTaskStatus.TIMED_OUT });
  });
});
