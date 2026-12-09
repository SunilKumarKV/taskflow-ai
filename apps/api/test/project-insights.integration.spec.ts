import { INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { AiRequestKind, AiTaskStatus, OrganizationRole, TaskPriority, TaskStatus } from '@prisma/client';
import { hash } from 'argon2';
import { randomBytes, randomUUID } from 'node:crypto';
import { AddressInfo } from 'node:net';
import { AuthMail } from '../src/auth/auth-mail';
import { AuthService } from '../src/auth/auth.service';
import { PrismaService } from '../src/prisma.service';
import { AiJobProcessor } from '../src/projects/ai/ai-job.processor';
import { AiProvider } from '../src/projects/ai/ai-provider';
import { buildInsightSnapshot, type ProjectInsightInput } from '../src/projects/ai/project-insight.snapshot';
import { ProjectsModule } from '../src/projects/projects.module';
import { TestAuthMail } from './test-auth-mail';

const commentary = { summary: 'The project is underway.', progress: 'Review the open work before the next milestone.' };

describe('application-calculated project metrics', () => {
  it('bounds model context and prioritizes open tasks with deadlines over unscheduled work', () => {
    const now = new Date('2027-01-02T12:00:00Z');
    const due = {
      id: randomUUID(), title: 'Due first', status: TaskStatus.IN_PROGRESS, priority: TaskPriority.MEDIUM,
      deadline: new Date(now.getTime() - 1), updatedAt: now,
    };
    const unscheduled = Array.from({ length: 50 }, () =>
      ({ ...due, id: randomUUID(), title: 'Unscheduled', status: TaskStatus.TODO, deadline: null }));
    const snapshot = buildInsightSnapshot({ name: 'Project', description: null }, [...unscheduled, due], now);
    expect(snapshot.input.metrics).toMatchObject({ total: 51, overdueCount: 1 });
    expect(snapshot.input.tasks).toHaveLength(50);
    expect(snapshot.input.tasks[0]).toMatchObject({ id: due.id, overdue: true });
  });

  it('changes the revision when an open deadline passes while excluding completed tasks from overdue counts', () => {
    const deadline = new Date('2027-01-02T12:00:00Z');
    const project = { name: 'Project', description: null };
    const tasks = [
      { id: randomUUID(), title: 'Open', status: TaskStatus.TODO, priority: TaskPriority.LOW, deadline, updatedAt: deadline },
      { id: randomUUID(), title: 'Done', status: TaskStatus.DONE, priority: TaskPriority.MEDIUM, deadline, updatedAt: deadline },
    ];
    const before = buildInsightSnapshot(project, tasks, deadline);
    const later = buildInsightSnapshot(project, tasks, new Date(deadline.getTime() + 1));
    expect(before.input.metrics).toMatchObject({ total: 2, completionPercent: 50, overdueCount: 0 });
    expect(later.input.metrics.overdue).toEqual([{ taskId: tasks[0].id, title: 'Open', deadline: deadline.toISOString() }]);
    expect(later.revision).not.toBe(before.revision);
    expect(buildInsightSnapshot(project, tasks, new Date(deadline.getTime() + 100)).revision).toBe(later.revision);
  });
});

const databaseUrl = process.env.AUTH_TEST_DATABASE_URL;
const integration = databaseUrl ? describe : describe.skip;
const password = 'a strong insights test password';

class FakeInsightsProvider implements AiProvider {
  calls: ProjectInsightInput[] = [];
  generate: (input: ProjectInsightInput) => Promise<unknown> = async () => ({
    ...commentary, suggestedPriorities: [], potentialDelays: [],
  });

  async generateClientReport() { return undefined; }

  isConfigured() { return true; }

  async generateTaskDrafts() {
    return { drafts: [{ title: 'Draft work', description: '', priority: 'LOW' }] };
  }

  async generateProjectInsights(input: ProjectInsightInput) {
    this.calls.push(input);
    return this.generate(input);
  }
}

integration('authorized project insights (PostgreSQL)', () => {
  let app: INestApplication;
  let db: PrismaService;
  let base: string;
  let fake: FakeInsightsProvider;
  let member: { id: string; accessToken: string };
  let outsider: typeof member;

  beforeAll(async () => {
    db = new PrismaService({ datasourceUrl: databaseUrl });
    fake = new FakeInsightsProvider();
    const module = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({
        isGlobal: true, ignoreEnvFile: true,
        load: [() => ({ AUTH_JWT_SECRET: randomBytes(32).toString('hex'), AI_DAILY_LIMIT: 3, AI_TIMEOUT_MS: 2000 })],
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
    [member, outsider] = await Promise.all([account(), account()]);
  }, 20_000);

  beforeEach(() => {
    fake.calls = [];
    fake.generate = async () => ({ ...commentary, suggestedPriorities: [], potentialDelays: [] });
  });

  afterAll(async () => { await app?.close(); });

  async function setup(user = member) {
    const organization = await db.organization.create({
      data: { name: 'Insights organization', members: { create: { userId: user.id, role: OrganizationRole.MEMBER } } },
    });
    const project = await db.project.create({ data: {
      organizationId: organization.id, name: 'Launch plan', description: 'Prepare the launch.',
    } });
    const projectPath = `/organizations/${organization.id}/projects/${project.id}`;
    return {
      project, organization, projectPath, insights: projectPath + '/ai/insights',
      task: (title: string, status: TaskStatus, deadline: Date | null = null) =>
        db.task.create({ data: { organizationId: organization.id, projectId: project.id, title, status, deadline, position: 0 } }),
    };
  }

  function request(path: string, method = 'GET', actor = member, body?: object) {
    return fetch(base + path, {
      method, headers: { Authorization: `Bearer ${actor.accessToken}`, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    });
  }

  async function complete(path: string) {
    const queued = await request(path, 'POST');
    expect(queued.status).toBe(202);
    const { jobId } = await queued.json() as { jobId: string };
    expect(await app.get(AiJobProcessor).process(jobId)).toBe('done');
    const result = await request(path.replace('/insights', '/jobs/') + jobId);
    expect(result.status).toBe(200);
    return result.json();
  }

  it('returns deterministic metrics for an empty project without calling the model or claiming quota', async () => {
    const { insights, project } = await setup();
    expect((await request(insights, 'GET', outsider)).status).toBe(404);
    expect((await request(insights, 'POST', outsider)).status).toBe(404);
    const result = await request(insights, 'POST');
    expect(result.status).toBe(202);
    expect(await result.json()).toMatchObject({
      state: 'completed', result: { report: null, contextTaskCount: 0,
        metrics: { total: 0, completionPercent: 0, overdueCount: 0, statusCounts: { TODO: 0, IN_PROGRESS: 0, DONE: 0 } } },
    });
    expect(fake.calls).toHaveLength(0);
    expect(await db.aiTaskRequest.count({ where: { projectId: project.id } })).toBe(0);
  });

  it('sends only the scoped snapshot and returns task references while leaving task state untouched', async () => {
    const local = await setup();
    const remote = await setup(outsider);
    const due = new Date('2020-01-02T12:00:00Z');
    const todo = await local.task('Open and late', TaskStatus.TODO, due);
    await local.task('Finished', TaskStatus.DONE, due);
    const other = await remote.task('Secret project task', TaskStatus.IN_PROGRESS);
    fake.generate = async () => ({
      ...commentary,
      suggestedPriorities: [{ taskId: todo.id, priority: 'HIGH', reason: 'The task is overdue.' }],
      potentialDelays: [{ taskId: todo.id, reason: 'This open task missed its deadline.' }],
    });

    const { result: generated } = await complete(local.insights);
    expect(generated).toMatchObject({
      metrics: { total: 2, completionPercent: 50, overdueCount: 1, overdue: [{ taskId: todo.id, deadline: due.toISOString() }] },
      report: { suggestedPriorities: [{ taskId: todo.id, priority: 'HIGH' }] },
      taskReferences: [{ id: todo.id, title: todo.title, priority: todo.priority }],
    });
    expect(fake.calls[0].metrics.statusCounts).toEqual({ TODO: 1, IN_PROGRESS: 0, DONE: 1 });
    expect(JSON.stringify(fake.calls[0])).not.toContain(other.id);
    expect(JSON.stringify(fake.calls[0])).not.toContain(other.title);
    expect(await db.task.findUnique({ where: { id: todo.id } })).toMatchObject({ priority: todo.priority, status: todo.status });

    expect(await (await request(local.insights)).json()).toMatchObject({ revision: generated.revision });
    await db.task.update({ where: { id: todo.id }, data: { status: TaskStatus.DONE, position: 1 } });
    const facts = await (await request(local.insights)).json() as { revision: string };
    expect(facts.revision).not.toBe(generated.revision);
  });

  it('rejects invalid schema and foreign-task evidence and shares the daily draft quota', async () => {
    const local = await setup();
    const remote = await setup(outsider);
    await local.task('Local task', TaskStatus.TODO);
    const foreign = await remote.task('Foreign evidence', TaskStatus.TODO);
    fake.generate = async () => ({ ...commentary, suggestedPriorities: 'HIGH', potentialDelays: [] });
    expect(await complete(local.insights)).toMatchObject({ state: 'failed', error: expect.stringContaining('invalid') });
    fake.generate = async () => ({
      ...commentary, suggestedPriorities: [], potentialDelays: [{ taskId: foreign.id, reason: 'Unknown to this project' }],
    });
    expect(await complete(local.insights)).toMatchObject({ state: 'failed', error: expect.stringContaining('invalid') });
    const drafts = local.projectPath + '/ai/task-drafts';
    const queuedDraft = await request(drafts, 'POST', member, { description: 'Another request' });
    expect(queuedDraft.status).toBe(202);
    const { jobId } = await queuedDraft.json() as { jobId: string };
    expect(await app.get(AiJobProcessor).process(jobId)).toBe('done');
    expect((await request(local.insights, 'POST')).status).toBe(429);
    expect(await (await request(drafts)).json()).toMatchObject({ total: 1 });
    expect(await db.aiTaskRequest.count({
      where: { projectId: local.project.id, kind: AiRequestKind.PROJECT_INSIGHTS, status: AiTaskStatus.INVALID_OUTPUT },
    })).toBe(2);
  });

  it('rejects a report when task data changes while the model is generating', async () => {
    const local = await setup();
    const task = await local.task('Before the update', TaskStatus.TODO);
    fake.generate = async () => {
      await db.task.update({ where: { id: task.id }, data: { title: 'Changed while generating' } });
      return {
        ...commentary, suggestedPriorities: [{ taskId: task.id, priority: TaskPriority.HIGH, reason: 'Based on old data.' }],
        potentialDelays: [],
      };
    };
    expect(await complete(local.insights)).toMatchObject({
      state: 'failed', error: 'Project data changed during generation. Generate a fresh report.',
    });
    expect(await db.aiTaskRequest.findFirst({ where: { projectId: local.project.id } })).toMatchObject({
      kind: AiRequestKind.PROJECT_INSIGHTS, status: AiTaskStatus.INTERRUPTED,
    });
    expect(await db.task.findUnique({ where: { id: task.id } })).toMatchObject({ priority: task.priority });
  });
});
