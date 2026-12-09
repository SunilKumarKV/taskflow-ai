import { INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { ActivityAction, OrganizationRole } from '@prisma/client';
import { hash } from 'argon2';
import { randomBytes, randomUUID } from 'node:crypto';
import { AddressInfo } from 'node:net';
import { setTimeout as pause } from 'node:timers/promises';
import { io, Socket } from 'socket.io-client';
import { AuthMail } from '../src/auth/auth-mail';
import { AuthService } from '../src/auth/auth.service';
import { PrismaService } from '../src/prisma.service';
import { ProjectsModule } from '../src/projects/projects.module';
import { RealtimeModule } from '../src/realtime/realtime.module';
import { TestAuthMail } from './test-auth-mail';

const databaseUrl = process.env.AUTH_TEST_DATABASE_URL;
const integration = databaseUrl ? describe : describe.skip;
const password = 'a strong realtime test password';
const origin = 'http://localhost:5173';

function nextEvent<T>(socket: Socket, event: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const received = (value: T) => { clearTimeout(timer); resolve(value); };
    const timer = setTimeout(() => {
      socket.off(event, received);
      reject(new Error(`Socket did not receive ${event}`));
    }, 4000);
    socket.once(event, received);
  });
}

integration('authorized realtime delivery (PostgreSQL)', () => {
  let app: INestApplication;
  let db: PrismaService;
  let base: string;
  const sockets: Socket[] = [];

  beforeAll(async () => {
    db = new PrismaService({ datasourceUrl: databaseUrl });
    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true, ignoreEnvFile: true,
          load: [() => ({
            AUTH_JWT_SECRET: randomBytes(32).toString('hex'), DATABASE_URL: databaseUrl, FRONTEND_ORIGIN: origin,
          })],
        }),
        ProjectsModule, RealtimeModule,
      ],
    }).overrideProvider(PrismaService).useValue(db)
      .overrideProvider(AuthMail).useValue(new TestAuthMail())
      .compile();
    app = module.createNestApplication();
    await app.listen(0, '127.0.0.1');
    base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    for (const socket of sockets) socket.disconnect();
    await app?.close();
  });

  function client(token?: string) {
    const socket = io(base, { autoConnect: false, forceNew: true, reconnection: false, transports: ['websocket'], auth: { token } });
    sockets.push(socket);
    return socket;
  }

  function connect(socket: Socket) {
    const connected = nextEvent(socket, 'connect');
    socket.connect();
    return connected;
  }

  function subscribe(socket: Socket, orgId: string, projectId?: string) {
    return socket.timeout(4000).emitWithAck('subscribe', { orgId, projectId });
  }

  it('rejects unauthenticated sockets', async () => {
    const missing = client();
    const failure = nextEvent<Error & { data?: { code: string } }>(missing, 'connect_error');
    missing.connect();
    expect(await failure).toMatchObject({ data: { code: 'UNAUTHORIZED' } });
  });

  it('delivers committed project and private notification events, then handles reconnect and revocation', async () => {
    const auth = app.get(AuthService);
    const passwordHash = await hash(password);
    async function account() {
      const email = `${randomUUID()}@example.test`;
      const { id } = await db.user.create({ data: { email, passwordHash, emailVerifiedAt: new Date() } });
      return { id, ...await auth.login(email, password) };
    }
    const [owner, member, outsider] = await Promise.all([account(), account(), account()]);
    const [local, foreign] = await Promise.all([
      db.organization.create({ data: { name: 'Local', members: { create: [
        { userId: owner.id, role: OrganizationRole.OWNER }, { userId: member.id, role: OrganizationRole.MEMBER },
      ] } } }),
      db.organization.create({ data: { name: 'Foreign', members: { create: { userId: outsider.id, role: OrganizationRole.OWNER } } } }),
    ]);
    const project = await db.project.create({ data: { organizationId: local.id, name: 'Realtime project' } });
    const root = `/organizations/${local.id}`;
    const taskList = `${root}/projects/${project.id}/tasks`;
    const first = client(owner.accessToken);
    const second = client(member.accessToken);
    const third = client(outsider.accessToken);
    const unexpected: unknown[] = [];
    third.on('project:changed', (event) => unexpected.push(event));
    third.on('notifications:changed', (event) => unexpected.push(event));
    first.on('notifications:changed', (event) => unexpected.push(event));

    function request(account: typeof owner, path: string, method = 'GET', body?: object) {
      return fetch(base + path, {
        method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${account.accessToken}` },
        body: body && JSON.stringify(body),
      });
    }

    await Promise.all([connect(first), connect(second), connect(third)]);
    expect(await subscribe(first, local.id, project.id)).toEqual({ ok: true });
    expect(await subscribe(second, local.id, project.id)).toEqual({ ok: true });
    expect(await subscribe(third, foreign.id)).toEqual({ ok: true });
    expect(await subscribe(third, local.id, project.id)).toEqual({ ok: false, code: 'FORBIDDEN' });
    expect(await subscribe(third, foreign.id, project.id)).toEqual({ ok: false, code: 'FORBIDDEN' });

    const bothCreated = Promise.all([nextEvent(first, 'project:changed'), nextEvent(second, 'project:changed')]);
    const response = await request(owner, taskList, 'POST', { title: 'Shared task' });
    expect(response.status).toBe(201);
    const task = await response.json() as { id: string };
    for (const event of await bothCreated) expect(event).toMatchObject({
      orgId: local.id, projectId: project.id, action: 'TASK_CREATED', resourceId: task.id,
    });
    const taskUrl = taskList + '/' + task.id;

    const observed: unknown[] = [];
    const log = (event: unknown) => observed.push(event);
    first.on('project:changed', log);
    await expect(db.$transaction(async (tx) => {
      await tx.projectActivity.create({ data: {
        organizationId: local.id, projectId: project.id, actorId: owner.id, actorEmail: 'rollback@example.test',
        action: ActivityAction.TASK_UPDATED, resourceId: task.id, resourceName: 'Rolled back',
      } });
      await pause(80);
      expect(observed).toEqual([]);
      throw new Error('rollback');
    })).rejects.toThrow('rollback');

    const mentionSignals: unknown[] = [];
    second.on('notifications:changed', (event) => mentionSignals.push(event));
    const targeted = nextEvent(second, 'notifications:changed');
    const bothCommented = Promise.all([nextEvent(first, 'project:changed'), nextEvent(second, 'project:changed')]);
    const payload = { requestId: randomUUID(), body: 'Please review', mentionIds: [member.id] };
    expect((await request(owner, taskUrl + '/comments', 'POST', payload)).status).toBe(201);
    expect(await targeted).toEqual({ orgId: local.id });
    expect(await bothCommented).toEqual(expect.arrayContaining([expect.objectContaining({ action: 'TASK_COMMENTED' })]));
    expect(await (await request(member, root + '/notifications')).json()).toMatchObject({ total: 1, unreadCount: 1 });
    expect((await request(owner, taskUrl + '/comments', 'POST', payload)).status).toBe(201);
    await pause(100);
    expect(observed).toEqual([expect.objectContaining({ action: 'TASK_COMMENTED' })]);
    expect(mentionSignals).toEqual([{ orgId: local.id }]);
    expect(unexpected).toEqual([]);

    second.disconnect();
    await connect(second);
    expect(await subscribe(second, local.id, project.id)).toEqual({ ok: true });
    const updated = nextEvent(second, 'project:changed');
    expect((await request(owner, taskUrl, 'PATCH', { title: 'After reconnect' })).status).toBe(200);
    expect(await updated).toMatchObject({ action: 'TASK_UPDATED', resourceId: task.id });

    const revoked = nextEvent(second, 'access:revoked');
    expect((await request(owner, root + '/members/' + member.id, 'DELETE')).status).toBe(204);
    expect(await revoked).toEqual({ orgId: local.id });
    expect(await subscribe(second, local.id, project.id)).toEqual({ ok: false, code: 'FORBIDDEN' });
    second.on('project:changed', log);
    const ownerOnly = nextEvent(first, 'project:changed');
    expect((await request(owner, taskUrl, 'PATCH', { title: 'After removal' })).status).toBe(200);
    await ownerOnly;
    await pause(100);
    expect(observed.filter((event) => (event as { action: string }).action === 'TASK_UPDATED')).toHaveLength(2);
    expect(unexpected).toEqual([]);

    const ended = nextEvent(first, 'session:ended');
    const disconnected = nextEvent(first, 'disconnect');
    await auth.logout(owner.refreshToken);
    expect(await ended).toEqual({ reason: 'revoked' });
    await disconnected;
  }, 20_000);
});
