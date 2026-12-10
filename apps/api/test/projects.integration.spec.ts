import { readFile } from 'node:fs/promises';
import { INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';
import { OrganizationRole } from '@prisma/client';
import { hash } from 'argon2';
import { randomBytes, randomUUID } from 'node:crypto';
import { AddressInfo } from 'node:net';
import { AuthMail } from '../src/auth/auth-mail';
import { AuthService } from '../src/auth/auth.service';
import { Telemetry } from '../src/observability/telemetry';
import { PrismaService } from '../src/prisma.service';
import { ProjectsModule } from '../src/projects/projects.module';
import { TestAuthMail } from './test-auth-mail';

const databaseUrl = process.env.AUTH_TEST_DATABASE_URL;
const integration = databaseUrl ? describe : describe.skip;
const password = 'a strong project test password';

type Account = { id: string; accessToken: string };
type Item = { id: string };

integration('projects and tasks HTTP lifecycle (PostgreSQL)', () => {
  let app: INestApplication;
  let db: PrismaService;
  let base: string;
  let passwordHash: string;
  let owner: Account;
  let admin: Account;
  let member: Account;
  let outsider: Account;
  let primary: string;
  let foreign: string;

  beforeAll(async () => {
    db = new PrismaService({ datasourceUrl: databaseUrl });
    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true, ignoreEnvFile: true,
          load: [() => ({ AUTH_JWT_SECRET: randomBytes(32).toString('hex') })],
        }),
        ProjectsModule,
      ],
    })
      .overrideProvider(PrismaService).useValue(db)
      .overrideProvider(AuthMail).useValue(new TestAuthMail())
      .compile();
    app = module.createNestApplication();
    await app.listen(0, '127.0.0.1');
    base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}/organizations`;
    passwordHash = await hash(password);
    [owner, admin, member, outsider] = await Promise.all([account(), account(), account(), account()]);
    const [org, outsideOrg] = await Promise.all([
      db.organization.create({ data: {
        name: 'Project test organization',
        plan: 'PRO',
        members: { create: [
          { userId: owner.id, role: OrganizationRole.OWNER },
          { userId: admin.id, role: OrganizationRole.ADMIN },
          { userId: member.id, role: OrganizationRole.MEMBER },
        ] },
      } }),
      db.organization.create({ data: {
        name: 'Different organization',
        members: { create: { userId: outsider.id, role: OrganizationRole.OWNER } },
      } }),
    ]);
    primary = `/${org.id}/projects`;
    foreign = `/${outsideOrg.id}/projects`;
  }, 20_000);

  afterAll(async () => { await app?.close(); });

  async function account(): Promise<Account> {
    const email = `${randomUUID()}@example.test`;
    const { id } = await db.user.create({ data: { email, passwordHash, emailVerifiedAt: new Date() } });
    const { accessToken } = await app.get(AuthService).login(email, password);
    return { id, accessToken };
  }

  function request(actor: Account, path: string, method = 'GET', body?: object) {
    return fetch(base + path, {
      method,
      headers: { Authorization: `Bearer ${actor.accessToken}`, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    });
  }

  async function create(actor: Account, path: string, data: object) {
    const response = await request(actor, path, 'POST', data);
    expect(response.status).toBe(201);
    return await response.json() as Item;
  }

  it('previews and imports valid CSV atomically and deduplicates concurrent confirmations', async () => {
    const project = await create(owner, primary, { name: 'CSV import' });
    const path = `${primary}/${project.id}`;
    const endpoint = path + '/tasks/import';
    const key = randomUUID();
    const header = 'title,description,status,priority,due_date';
    const invalid = [
      header, 'Wrong width,extra', 'Bad status,,BLOCKED,HIGH,', 'Bad date,,TODO,MEDIUM,2027-02-29',
      'Good row,,,,2027-01-15',
    ].join('\n');
    const valid = [
      header, '"Review launch, copy","First line\nSecond ""quoted"" line",IN_PROGRESS,HIGH,2027-01-15',
      'Schedule a review,,,,2027-01-15T09:30:00+05:30',
    ].join('\r\n');
    const preview = (csv: string) => request(member, endpoint + '/preview', 'POST', { csv });
    const confirm = (csv: string) => request(member, endpoint, 'POST', { csv, key });

    expect(await (await preview(invalid)).json()).toMatchObject({
      validCount: 1, rows: [
        { row: 1, errors: [expect.stringMatching(/Column count/)] },
        { row: 2, errors: [expect.stringMatching(/^status:/)] },
        { row: 3, errors: [expect.stringMatching(/^due_date:/)] },
        { row: 4, errors: [] },
      ],
    });
    expect((await preview(header + '\n"unterminated')).status).toBe(400);
    expect((await preview('title\n' + 'x\n'.repeat(101))).status).toBe(400);
    expect((await preview('title\n' + 'é'.repeat(8192))).status).toBe(413);
    expect((await confirm(invalid)).status).toBe(400);
    expect(await db.task.count({ where: { projectId: project.id } })).toBe(0);
    expect((await request(outsider, endpoint + '/preview', 'POST', { csv: valid })).status).toBe(404);
    expect((await request(outsider, endpoint, 'POST', { csv: valid, key })).status).toBe(404);
    const foreignImport = `${foreign}/${project.id}/tasks/import`;
    expect((await request(outsider, foreignImport, 'POST', { csv: valid, key })).status).toBe(404);

    expect(await (await preview('\uFEFF' + valid)).json()).toMatchObject({ validCount: 2 });
    expect(await db.task.count({ where: { projectId: project.id } })).toBe(0);
    const results = await Promise.all([confirm(valid), confirm(valid)]);
    for (const result of results) {
      expect(result.status).toBe(200);
      expect(await result.json()).toEqual({ importedCount: 2 });
    }
    expect((await confirm(valid + '\nAnother task,,,,' )).status).toBe(409);
    expect(await (await request(member, path + '/board')).json()).toMatchObject({
      version: 1,
      columns: [
        { status: 'TODO', tasks: [{ title: 'Schedule a review', priority: 'MEDIUM', deadline: '2027-01-15T04:00:00.000Z' }] },
        { status: 'IN_PROGRESS', tasks: [{
          title: 'Review launch, copy', description: 'First line\nSecond "quoted" line',
          priority: 'HIGH', deadline: '2027-01-15T00:00:00.000Z',
        }] },
        { status: 'DONE', tasks: [] },
      ],
    });
  });

  it('maps custom headers, resolves ambiguity, ignores optional columns, and deduplicates by mapping', async () => {
    const project = await create(owner, primary, { name: 'Mapped import' });
    const endpoint = `${primary}/${project.id}/tasks/import`;
    const csv = 'Name,Title,Work notes,Deadline,External status\nPreferred title,Wrong title,Private extra,2027-01-15,unknown';
    const key = randomUUID();
    const preview = (mapping?: object) => request(member, endpoint + '/preview', 'POST', { csv, mapping });
    const confirm = (mapping?: object) => request(member, endpoint, 'POST', { csv, key, mapping });
    expect(await (await preview()).json()).toMatchObject({
      headers: ['Name', 'Title', 'Work notes', 'Deadline', 'External status'],
      ambiguous: ['title'],
      candidates: { title: [0, 1] },
      mapping: { title: null, due_date: 3 },
      mappingErrors: [expect.stringMatching(/Title/), expect.stringMatching(/ambiguous/)],
      rows: [],
    });
    expect((await confirm()).status).toBe(400);
    const mapping = { title: 0, description: null, status: null, priority: null, due_date: 3 };
    expect(await (await preview({ ...mapping, description: 0 })).json()).toMatchObject({
      mappingErrors: [expect.stringMatching(/only one/)],
    });
    expect((await preview({ ...mapping, title: 99 })).status).toBe(400);
    expect(await (await preview(mapping)).json()).toMatchObject({
      mappingErrors: [], validCount: 1,
      rows: [{ task: { title: 'Preferred title', status: 'TODO', priority: 'MEDIUM', deadline: '2027-01-15T00:00:00Z' } }],
    });
    const retries = await Promise.all([confirm(mapping), confirm({ ...mapping })]);
    for (const response of retries) {
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ importedCount: 1 });
    }
    expect((await confirm({ ...mapping, title: 1 })).status).toBe(409);
    expect(await db.task.findMany({ where: { projectId: project.id } })).toMatchObject([
      { title: 'Preferred title', description: null, status: 'TODO' },
    ]);

    const template = await readFile('../web/public/task-import-example.csv', 'utf8');
    const auto = await request(member, endpoint + '/preview', 'POST', { csv: template });
    expect(await auto.json()).toMatchObject({ validCount: 2, mappingErrors: [] });
    const templateKey = randomUUID();
    const imported = await request(member, endpoint, 'POST', { csv: template, key: templateKey });
    expect(await imported.json()).toEqual({ importedCount: 2 });
    const retry = await request(member, endpoint, 'POST', {
      csv: template, key: templateKey, mapping: { title: 0, description: 1, status: 2, priority: 3, due_date: 4 },
    });
    expect(await retry.json()).toEqual({ importedCount: 2 });
    expect(await db.task.count({ where: { projectId: project.id } })).toBe(3);
  });

  it('supports project, task, subtask, and label CRUD with role permissions', async () => {
    expect((await fetch(base + primary)).status).toBe(401);
    expect((await request(member, primary, 'POST', { name: 'Denied' })).status).toBe(403);
    const project = await create(admin, primary, { name: ' Roadmap ', description: 'Initial scope' });
    const path = `${primary}/${project.id}`;
    expect(await (await request(member, path)).json()).toMatchObject({ name: 'Roadmap' });
    expect((await request(member, path, 'PATCH', { name: 'Denied' })).status).toBe(403);
    expect(await (await request(owner, path, 'PATCH', { name: 'Delivery', description: null })).json())
      .toMatchObject({ name: 'Delivery', description: null });

    expect((await request(member, path + '/labels', 'POST', { name: 'Denied' })).status).toBe(403);
    const label = await create(admin, path + '/labels', { name: 'QA' });
    const labelPath = path + `/labels/${label.id}`;
    expect((await request(admin, path + '/labels', 'POST', { name: 'QA' })).status).toBe(409);
    expect(await (await request(admin, labelPath, 'PATCH', { name: 'Review' })).json()).toMatchObject({ name: 'Review' });
    expect(await (await request(member, labelPath)).json()).toMatchObject({ id: label.id, name: 'Review' });
    expect(await (await request(member, path + '/labels?limit=1')).json()).toMatchObject({ total: 1, limit: 1 });

    const task = await create(member, path + '/tasks', {
      title: 'Review changes', deadline: '2028-03-03T12:00:00+05:30', priority: 'HIGH',
      assigneeIds: [member.id], labelIds: [label.id],
    });
    const taskPath = path + `/tasks/${task.id}`;
    expect(await (await request(member, taskPath)).json()).toMatchObject({
      title: 'Review changes', deadline: '2028-03-03T06:30:00.000Z',
      status: 'TODO', priority: 'HIGH', assigneeIds: [member.id], labelIds: [label.id],
    });
    expect(await (await request(member, taskPath, 'PATCH', {
      status: 'IN_PROGRESS', deadline: null, assigneeIds: [admin.id],
    })).json()).toMatchObject({ status: 'IN_PROGRESS', deadline: null, assigneeIds: [admin.id], labelIds: [label.id] });

    const subtask = await create(member, path + '/tasks', { title: 'Check fixtures', parentId: task.id });
    expect(await (await request(member, path + `/tasks?parentId=${task.id}`)).json()).toMatchObject({
      total: 1, items: [expect.objectContaining({ id: subtask.id })],
    });
    expect((await request(member, taskPath, 'DELETE')).status).toBe(403);
    expect((await request(owner, taskPath, 'DELETE')).status).toBe(409);
    expect((await request(admin, labelPath, 'DELETE')).status).toBe(204);
    expect(await (await request(owner, taskPath)).json()).toMatchObject({ labelIds: [] });
    expect((await request(admin, path + `/tasks/${subtask.id}`, 'DELETE')).status).toBe(204);
    expect((await request(admin, taskPath, 'DELETE')).status).toBe(204);
    expect((await request(admin, taskPath)).status).toBe(404);

    const parent = await create(member, path + '/tasks', { title: 'Parent in deleted project' });
    await create(member, path + '/tasks', { title: 'Child in deleted project', parentId: parent.id });
    expect((await request(member, path, 'DELETE')).status).toBe(403);
    expect((await request(owner, path, 'DELETE')).status).toBe(204);
    expect((await request(owner, path + `/tasks/${parent.id}`)).status).toBe(404);
    expect((await request(owner, path)).status).toBe(404);
  });

  it('rejects cross-organization and cross-project relationships without partially updating a task', async () => {
    const own = primary + '/' + (await create(owner, primary, { name: 'Own project' })).id;
    const other = primary + '/' + (await create(owner, primary, { name: 'Sibling project' })).id;
    const outside = foreign + '/' + (await create(outsider, foreign, { name: 'Outside project' })).id;
    const siblingTask = await create(owner, other + '/tasks', { title: 'Sibling task' });
    const foreignTask = await create(outsider, outside + '/tasks', { title: 'Foreign task' });
    const siblingLabel = await create(owner, other + '/labels', { name: 'Sibling label' });
    const foreignLabel = await create(outsider, outside + '/labels', { name: 'Foreign label' });
    const localLabel = await create(owner, own + '/labels', { name: 'Local label' });
    const local = await create(owner, own + '/tasks', {
      title: 'Original title', assigneeIds: [admin.id], labelIds: [localLabel.id],
    });
    const localTask = own + '/tasks/' + local.id;

    for (const path of [
      outside, outside + '/tasks', outside + '/tasks/' + foreignTask.id,
      own + '/tasks/' + siblingTask.id, own + '/tasks/' + foreignTask.id, own + '/labels/' + siblingLabel.id,
    ]) {
      expect((await request(owner, path)).status).toBe(404);
    }
    expect((await request(owner, outside + '/tasks', 'POST', { title: 'Denied' })).status).toBe(404);
    expect((await request(owner, own + '/tasks/' + siblingTask.id, 'PATCH', { title: 'Denied' })).status).toBe(404);
    expect((await request(owner, own + '/labels/' + foreignLabel.id, 'DELETE')).status).toBe(404);

    for (const data of [
      { parentId: siblingTask.id }, { parentId: foreignTask.id }, { labelIds: [siblingLabel.id] },
      { labelIds: [foreignLabel.id] }, { assigneeIds: [outsider.id] }, { parentId: local.id },
    ]) {
      expect((await request(owner, localTask, 'PATCH', { title: 'Should roll back', ...data })).status).toBe(400);
    }

    await db.user.update({ where: { id: admin.id }, data: { emailVerifiedAt: null } });
    try {
      expect((await request(owner, own + '/tasks', 'POST', { title: 'Denied', assigneeIds: [admin.id] })).status).toBe(400);
      expect((await request(admin, localTask)).status).toBe(404);
    } finally {
      await db.user.update({ where: { id: admin.id }, data: { emailVerifiedAt: new Date() } });
    }
    expect(await (await request(owner, localTask)).json()).toMatchObject({
      title: 'Original title', parentId: null, assigneeIds: [admin.id], labelIds: [localLabel.id],
    });

    const child = await create(owner, own + '/tasks', { title: 'Child', parentId: local.id });
    const grandchild = await create(owner, own + '/tasks', { title: 'Grandchild', parentId: child.id });
    expect((await request(owner, localTask, 'PATCH', { parentId: grandchild.id })).status).toBe(400);
    const competing = await create(owner, own + '/tasks', { title: 'Another root' });
    const results = await Promise.all([
      request(member, localTask, 'PATCH', { parentId: competing.id }),
      request(member, own + '/tasks/' + competing.id, 'PATCH', { parentId: local.id }),
    ]);
    expect(results.map(({ status }) => status).sort()).toEqual([200, 400]);
  });

  it('paginates deterministically, combines filters, and validates request fields', async () => {
    const prefix = randomUUID().slice(0, 6);
    const first = await create(owner, primary, { name: `${prefix} First` });
    const second = await create(owner, primary, { name: `${prefix} Second` });
    await create(outsider, foreign, { name: `${prefix} Foreign` });
    const projectQuery = primary + `?q=${prefix.toUpperCase()}&limit=1`;
    const page1 = await (await request(member, projectQuery)).json() as { items: Item[]; total: number };
    const page2 = await (await request(member, projectQuery + '&offset=1')).json() as { items: Item[]; total: number };
    expect([page1.total, page2.total]).toEqual([2, 2]);
    expect([page1.items[0].id, page2.items[0].id].sort()).toEqual([first.id, second.id].sort());
    expect(await (await request(member, projectQuery + '&offset=2')).json()).toMatchObject({ items: [], total: 2 });
    expect((await request(member, primary + '?limit=0')).status).toBe(400);
    expect((await request(member, primary + '?offset=1e2')).status).toBe(400);

    const path = primary + `/${first.id}`;
    const tasks = path + '/tasks';
    const label = await create(owner, path + '/labels', { name: 'Paginated label' });
    const common = {
      priority: 'URGENT', status: 'IN_PROGRESS', deadline: '2028-01-01T00:00:00Z',
      labelIds: [label.id], assigneeIds: [member.id],
    };
    const one = await create(member, tasks, { title: 'One', ...common });
    const two = await create(member, tasks, { title: 'Two', ...common });
    await create(member, tasks, { title: 'Outside deadline', ...common, deadline: '2028-01-05T00:00:00Z' });
    await create(member, tasks, { title: 'Subtask', ...common, parentId: one.id });
    await create(member, tasks, { title: 'Default values' });

    const query = tasks + '?status=IN_PROGRESS&priority=URGENT&parentId=root' +
      `&assigneeId=${member.id}&labelId=${label.id}&dueFrom=2028-01-01T00:00:00Z&dueTo=2028-01-02T00:00:00Z&limit=1`;
    const a = await (await request(member, query)).json() as { items: Item[]; total: number };
    const b = await (await request(member, query + '&offset=1')).json() as { items: Item[]; total: number };
    expect([a.total, b.total]).toEqual([2, 2]);
    expect([a.items[0].id, b.items[0].id].sort()).toEqual([one.id, two.id].sort());
    expect((await request(member, tasks + '?status=MAYBE')).status).toBe(400);
    expect((await request(member, tasks + '?dueFrom=2028-02-01T00:00:00Z&dueTo=2028-01-01T00:00:00Z')).status).toBe(400);
    for (const input of [
      { status: null }, { title: null }, { labelIds: null }, { organizationId: randomUUID() },
      { assigneeIds: [member.id, member.id] }, { deadline: '2028-02-30T12:00:00Z' },
    ]) {
      expect((await request(member, tasks + '/' + one.id, 'PATCH', input)).status).toBe(400);
    }
  });

  it('moves tasks within and across columns and persists dense positions on reload', async () => {
    const telemetry = jest.spyOn(app.get(Telemetry), 'record');
    const organizationId = primary.split('/')[1];
    const project = await create(owner, primary, { name: 'Ordered board' });
    const path = primary + '/' + project.id;
    const first = await create(member, path + '/tasks', { title: 'First' });
    const second = await create(member, path + '/tasks', { title: 'Second' });
    const third = await create(member, path + '/tasks', { title: 'Third' });
    const done = await create(member, path + '/tasks', { title: 'Done', status: 'DONE' });

    const board = await (await request(member, path + '/board')).json() as { version: number };
    expect(board.version).toBe(4);
    expect(await db.organizationFirstTaskDone.findUnique({ where: { organizationId } })).toBeNull();
    const move = (task: Item, status: string, position: number, expectedVersion: number) =>
      request(member, path + '/tasks/' + task.id + '/move', 'POST', { status, position, expectedVersion });

    expect(await (await move(third, 'TODO', 0, board.version)).json()).toMatchObject({
      version: 5, task: { id: third.id, status: 'TODO', position: 0 },
    });
    expect(await (await move(third, 'TODO', 2, 5)).json()).toMatchObject({
      version: 6, task: { id: third.id, status: 'TODO', position: 2 },
    });
    expect(await (await move(first, 'DONE', 0, 6)).json()).toMatchObject({
      version: 7, task: { id: first.id, status: 'DONE', position: 0 },
    });

    const reloaded = await (await request(member, path + '/board')).json();
    expect(reloaded).toMatchObject({
      version: 7,
      columns: [
        { status: 'TODO', tasks: [{ id: second.id, position: 0 }, { id: third.id, position: 1 }] },
        { status: 'IN_PROGRESS', tasks: [] },
        { status: 'DONE', tasks: [{ id: first.id, position: 0 }, { id: done.id, position: 1 }] },
      ],
    });

    const separateConnection = new PrismaService({ datasourceUrl: databaseUrl });
    try {
      const persisted = await separateConnection.task.findMany({
        where: { projectId: project.id },
        orderBy: [{ status: 'asc' }, { position: 'asc' }],
        select: { id: true, status: true, position: true },
      });
      expect(persisted).toEqual([
        { id: second.id, status: 'TODO', position: 0 },
        { id: third.id, status: 'TODO', position: 1 },
        { id: first.id, status: 'DONE', position: 0 },
        { id: done.id, status: 'DONE', position: 1 },
      ]);
    } finally {
      await separateConnection.$disconnect();
    }

    expect((await request(member, path + '/tasks/' + second.id, 'PATCH', { status: 'DONE' })).status).toBe(200);
    expect((await request(owner, path + '/tasks/' + first.id, 'DELETE')).status).toBe(204);
    expect(telemetry.mock.calls).toEqual([
      ['project_created', { organizationId }],
      ['first_task_moved_to_done', { organizationId }],
    ]);
    telemetry.mockRestore();
    expect(await db.organizationFirstTaskDone.findUnique({ where: { organizationId } })).toMatchObject({ organizationId });
    expect(await (await request(member, path + '/board')).json()).toMatchObject({
      version: 9,
      columns: [
        { status: 'TODO', tasks: [{ id: third.id, position: 0 }] },
        { status: 'IN_PROGRESS', tasks: [] },
        { status: 'DONE', tasks: [{ id: done.id, position: 0 }, { id: second.id, position: 1 }] },
      ],
    });
  });

  it('rejects stale, invalid, and out-of-scope moves without changing the board', async () => {
    const path = primary + '/' + (await create(owner, primary, { name: 'Concurrent board' })).id;
    const other = primary + '/' + (await create(owner, primary, { name: 'Other board' })).id;
    const first = await create(member, path + '/tasks', { title: 'First' });
    const second = await create(member, path + '/tasks', { title: 'Second' });
    const movePath = (task: Item) => path + '/tasks/' + task.id + '/move';
    const expected = { status: 'IN_PROGRESS', position: 0, expectedVersion: 2 };

    expect((await request(outsider, path + '/board')).status).toBe(404);
    expect((await request(outsider, movePath(first), 'POST', expected)).status).toBe(404);
    expect((await request(owner, other + '/tasks/' + first.id + '/move', 'POST', expected)).status).toBe(404);
    expect((await request(member, movePath(first), 'POST', { ...expected, status: 'UNKNOWN' })).status).toBe(400);
    expect((await request(member, movePath(first), 'POST', { ...expected, position: 1 })).status).toBe(400);
    expect(await (await request(member, path + '/board')).json()).toMatchObject({ version: 2 });

    const responses = await Promise.all([
      request(member, movePath(first), 'POST', expected),
      request(admin, movePath(second), 'POST', expected),
    ]);
    expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
    const winner = responses[0].ok ? first : second;
    const loser = responses[0].ok ? second : first;
    expect(await (await request(member, path + '/board')).json()).toMatchObject({
      version: 3,
      columns: [
        { status: 'TODO', tasks: [{ id: loser.id, position: 0 }] },
        { status: 'IN_PROGRESS', tasks: [{ id: winner.id, position: 0 }] },
        { status: 'DONE', tasks: [] },
      ],
    });
    expect((await request(member, movePath(loser), 'POST', { ...expected, expectedVersion: 3, position: 1 })).status)
      .toBe(200);
  });

  it('scopes comments and notifications, validates mentions, and deduplicates concurrent comment retries', async () => {
    const project = await create(owner, primary, { name: 'Comments test' });
    const projectUrl = primary + '/' + project.id;
    const task = await create(member, projectUrl + '/tasks', { title: 'Discuss this' });
    const comments = projectUrl + '/tasks/' + task.id + '/comments';
    const ownNotifications = primary.replace(/\/projects$/, '/notifications');
    const foreignNotifications = foreign.replace(/\/projects$/, '/notifications');
    const siblingProject = await create(owner, primary, { name: 'Wrong project' });
    const wrongProject = primary + '/' + siblingProject.id + '/tasks/' + task.id + '/comments';

    expect((await request(outsider, comments)).status).toBe(404);
    expect((await request(member, wrongProject)).status).toBe(404);
    expect((await request(outsider, ownNotifications)).status).toBe(404);
    const payload = { requestId: randomUUID(), body: 'Please review', mentionIds: [admin.id, member.id] };
    expect((await request(outsider, comments, 'POST', payload)).status).toBe(404);
    expect((await request(member, comments, 'POST', { ...payload, mentionIds: [outsider.id] })).status).toBe(400);
    expect(await (await request(owner, comments)).json()).toMatchObject({ items: [], total: 0 });

    const retries = await Promise.all([
      request(member, comments, 'POST', payload),
      request(member, comments, 'POST', { ...payload, mentionIds: [...payload.mentionIds].reverse() }),
    ]);
    expect(retries.map(({ status }) => status)).toEqual([201, 201]);
    const [first, second] = await Promise.all(retries.map(async (response) => await response.json() as Item));
    expect(first.id).toBe(second.id);
    expect((await request(member, comments, 'POST', { ...payload, body: 'Changed body' })).status).toBe(409);
    expect(await (await request(owner, comments + '?limit=1')).json()).toMatchObject({
      total: 1, items: [{ id: first.id, body: payload.body, author: { id: member.id } }],
    });

    const notifications = await (await request(admin, ownNotifications)).json() as {
      items: { id: string; readAt: string | null }[]; total: number; unreadCount: number;
    };
    expect(notifications).toMatchObject({ total: 1, unreadCount: 1, items: [{ readAt: null, comment: { id: first.id } }] });
    expect(await (await request(owner, ownNotifications)).json()).toMatchObject({ total: 0, unreadCount: 0 });
    expect(await (await request(member, ownNotifications)).json()).toMatchObject({ total: 0, unreadCount: 0 });

    const notificationId = notifications.items[0].id;
    const read = ownNotifications + '/' + notificationId + '/read';
    expect((await request(owner, read, 'PATCH')).status).toBe(404);
    expect((await request(outsider, foreignNotifications + '/' + notificationId + '/read', 'PATCH')).status).toBe(404);
    const marked = await (await request(admin, read, 'PATCH')).json() as { readAt: string };
    expect(marked.readAt).toEqual(expect.any(String));
    expect(await (await request(admin, read, 'PATCH')).json()).toMatchObject({ readAt: marked.readAt });
    expect(await (await request(admin, ownNotifications + '?unread=true')).json()).toMatchObject({ total: 0, unreadCount: 0 });
    expect((await request(member, comments, 'POST', payload)).status).toBe(201);
    expect(await (await request(admin, ownNotifications)).json()).toMatchObject({
      total: 1, unreadCount: 0, items: [{ id: notificationId, readAt: marked.readAt }],
    });
    const activity = await (await request(owner, projectUrl + '/activity')).json() as { items: { action: string }[] };
    expect(activity.items.filter(({ action }) => action === 'TASK_COMMENTED')).toHaveLength(1);
  });

  it('records committed project and task changes with actor and resource in an authorized paginated feed', async () => {
    const project = await create(owner, primary, { name: 'Activity test' });
    const scoped = primary + '/' + project.id;
    const task = await create(member, scoped + '/tasks', { title: 'Track this task' });
    const taskUrl = scoped + '/tasks/' + task.id;
    const feed = scoped + '/activity';
    expect((await request(member, scoped, 'PATCH', { name: 'Denied' })).status).toBe(403);
    expect((await request(owner, scoped, 'PATCH', { name: 'Renamed project' })).status).toBe(200);
    expect((await request(member, taskUrl, 'PATCH', { title: 'Renamed task' })).status).toBe(200);
    expect((await request(member, taskUrl + '/move', 'POST', {
      status: 'DONE', position: 0, expectedVersion: 0,
    })).status).toBe(409);
    expect((await request(member, taskUrl + '/move', 'POST', {
      status: 'DONE', position: 0, expectedVersion: 1,
    })).status).toBe(200);
    expect((await request(owner, taskUrl, 'DELETE')).status).toBe(204);
    expect((await request(outsider, feed)).status).toBe(404);
    expect((await request(outsider, foreign + '/' + project.id + '/activity')).status).toBe(404);

    const offsets = [0, 2, 4];
    const results = await Promise.all(offsets.map(async (offset) =>
      await (await request(member, feed + '?limit=2&offset=' + offset)).json() as {
        total: number; items: { id: string; actorId: string; action: string; resourceId: string }[];
      }));
    const events = results.flatMap(({ items }) => items);
    expect(results.map(({ total }) => total)).toEqual([6, 6, 6]);
    expect(new Set(events.map(({ id }) => id)).size).toBe(6);
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ action: 'PROJECT_CREATED', actorId: owner.id, resourceId: project.id }),
      expect.objectContaining({ action: 'PROJECT_UPDATED', actorId: owner.id, resourceName: 'Renamed project' }),
      expect.objectContaining({ action: 'TASK_CREATED', actorId: member.id, resourceId: task.id }),
      expect.objectContaining({ action: 'TASK_UPDATED', actorId: member.id, resourceName: 'Renamed task' }),
      expect.objectContaining({ action: 'TASK_MOVED', actorId: member.id, resourceId: task.id }),
      expect.objectContaining({ action: 'TASK_DELETED', actorId: owner.id, resourceId: task.id }),
    ]));
    expect((await request(owner, scoped, 'DELETE')).status).toBe(204);
    expect(await (await request(member, feed + '?limit=1')).json()).toMatchObject({
      total: 7, items: [{ action: 'PROJECT_DELETED', actorId: owner.id, resourceId: project.id }],
    });
    expect((await request(outsider, feed)).status).toBe(404);
  });

  it('publishes OpenAPI request, filter, response, and authorization contracts', () => {
    const document = SwaggerModule.createDocument(app, new DocumentBuilder().addBearerAuth().build());
    const path = document.paths['/organizations/{orgId}/projects/{projectId}/tasks'];
    expect(path.post).toMatchObject({
      security: [{ bearer: [] }],
      requestBody: { content: { 'application/json': { schema: { $ref: '#/components/schemas/CreateTask' } } } },
      responses: { '201': { content: { 'application/json': { schema: { $ref: '#/components/schemas/TaskResponse' } } } } },
    });
    expect(path.get?.parameters).toEqual(expect.arrayContaining([
      expect.objectContaining({ in: 'path', name: 'orgId', required: true }),
      expect.objectContaining({ in: 'path', name: 'projectId', required: true }),
      expect.objectContaining({ in: 'query', name: 'priority' }),
      expect.objectContaining({ in: 'query', name: 'limit', required: false }),
    ]));
    expect(document.components?.schemas?.TaskPage).toMatchObject({
      properties: { items: { items: { $ref: '#/components/schemas/TaskResponse' } }, total: { type: 'integer' } },
    });
  });
});
