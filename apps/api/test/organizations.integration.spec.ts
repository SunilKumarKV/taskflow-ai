import { INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { hash } from 'argon2';
import { randomBytes, randomUUID } from 'node:crypto';
import { AddressInfo } from 'node:net';
import { AuthMail } from '../src/auth/auth-mail';
import { AuthService, digest } from '../src/auth/auth.service';
import { Telemetry } from '../src/observability/telemetry';
import { OrganizationsModule } from '../src/organizations/organizations.module';
import { OrganizationsService } from '../src/organizations/organizations.service';
import { PrismaService } from '../src/prisma.service';
import { TestAuthMail } from './test-auth-mail';

const databaseUrl = process.env.AUTH_TEST_DATABASE_URL;
const integration = databaseUrl ? describe : describe.skip;
const password = 'a strong organization test password';

type Account = { id: string; email: string; accessToken: string };
type Resource = { id: string; name: string };

integration('organizations HTTP lifecycle (PostgreSQL)', () => {
  let app: INestApplication;
  let db: PrismaService;
  let mail: TestAuthMail;
  let service: OrganizationsService;
  let base: string;
  let passwordHash: string;

  beforeAll(async () => { passwordHash = await hash(password); });

  beforeEach(async () => {
    db = new PrismaService({ datasourceUrl: databaseUrl });
    mail = new TestAuthMail();
    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true, ignoreEnvFile: true,
          load: [() => ({ AUTH_JWT_SECRET: randomBytes(32).toString('hex') })],
        }),
        OrganizationsModule,
      ],
    })
      .overrideProvider(PrismaService).useValue(db)
      .overrideProvider(AuthMail).useValue(mail)
      .compile();
    app = module.createNestApplication();
    await app.listen(0, '127.0.0.1');
    base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}/organizations`;
    service = app.get(OrganizationsService);
  });

  afterEach(async () => { await app?.close(); });

  async function account(): Promise<Account> {
    const email = `${randomUUID()}@example.test`;
    const { id } = await db.user.create({ data: { email, passwordHash, emailVerifiedAt: new Date() } });
    const { accessToken } = await app.get(AuthService).login(email, password);
    return { id, email, accessToken };
  }

  function request(actor: Account, path = '', method = 'GET', body?: object) {
    return fetch(base + path, {
      method,
      headers: { Authorization: `Bearer ${actor.accessToken}`, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    });
  }

  async function create(actor: Account, path: string, name: string) {
    const response = await request(actor, path, 'POST', { name });
    expect(response.status).toBe(201);
    return await response.json() as Resource;
  }

  async function invite(actor: Account, org: string, recipient: Account, role = 'MEMBER') {
    const response = await request(actor, `/${org}/invitations`, 'POST', { email: recipient.email.toUpperCase(), role });
    expect(response.status).toBe(201);
    const item = await response.json() as { id: string };
    expect(item).not.toHaveProperty('digest');
    expect(item).not.toHaveProperty('token');
    const message = mail.messages.at(-1)!;
    expect(message).toMatchObject({ to: recipient.email, purpose: 'ORGANIZATION_INVITE' });
    return { id: item.id, token: message.token };
  }

  function accept(actor: Account, token: string) {
    return request(actor, '/invitations/accept', 'POST', { token });
  }

  it('scopes all reads and writes by organization and parent even when IDs are known', async () => {
    const [alice, bob] = await Promise.all([account(), account()]);
    expect((await fetch(base)).status).toBe(401);

    const a = await create(alice, '', 'First organization');
    const b = await create(bob, '', 'Second organization');
    const wa = await create(alice, `/${a.id}/workspaces`, 'First workspace');
    const wa2 = await create(alice, `/${a.id}/workspaces`, 'Another workspace');
    const wb = await create(bob, `/${b.id}/workspaces`, 'Second workspace');
    const ta = await create(alice, `/${a.id}/workspaces/${wa.id}/teams`, 'First team');
    const tb = await create(bob, `/${b.id}/workspaces/${wb.id}/teams`, 'Second team');

    expect(await (await request(alice)).json()).toEqual([{ role: 'OWNER', organization: a }]);
    expect(await (await request(alice, `/${a.id}`)).json()).toMatchObject({
      organization: a, workspaces: expect.arrayContaining([wa, wa2]),
    });
    expect(await (await request(alice, `/${a.id}/workspaces/${wa.id}`)).json()).toMatchObject({ teams: [ta] });
    for (const path of [
      `/${b.id}`, `/${b.id}/members`, `/${b.id}/invitations`, `/${b.id}/workspaces/${wb.id}`,
      `/${a.id}/workspaces/${wb.id}`,
      `/${a.id}/workspaces/${wa.id}/teams/${tb.id}`,
      `/${a.id}/workspaces/${wa2.id}/teams/${ta.id}`,
    ]) {
      expect((await request(alice, path)).status).toBe(404);
      expect((await request(alice, path, 'PATCH', { name: 'Cross-organization change' })).status).toBe(404);
    }

    expect((await request(alice, `/${b.id}/workspaces`, 'POST', { name: 'Denied' })).status).toBe(404);
    expect((await request(alice, `/${a.id}/workspaces/${wb.id}/teams`, 'POST', { name: 'Denied' })).status).toBe(404);
    expect((await request(alice, `/${a.id}/workspaces/${wb.id}`, 'DELETE')).status).toBe(404);
    expect((await request(alice, `/${a.id}/workspaces/${wa.id}/teams/${tb.id}`, 'DELETE')).status).toBe(404);
    expect((await request(alice, `/${a.id}/members/${bob.id}`, 'DELETE')).status).toBe(404);
    expect((await request(alice, `/${a.id}/workspaces/${wa.id}/teams/${ta.id}/members/${bob.id}`, 'PUT')).status).toBe(404);
    expect((await request(alice, `/${b.id}/invitations`, 'POST', { email: alice.email, role: 'MEMBER' })).status).toBe(404);

    await expect(service.getWorkspace(alice.id, a.id, wb.id)).rejects.toMatchObject({ status: 404 });
    await expect(service.renameWorkspace(alice.id, b.id, wb.id, 'Denied')).rejects.toMatchObject({ status: 404 });
    await expect(db.team.create({ data: { organizationId: a.id, workspaceId: wb.id, name: 'Invalid' } }))
      .rejects.toMatchObject({ code: 'P2003' });
    await expect(db.teamMember.create({ data: { organizationId: a.id, teamId: ta.id, userId: bob.id } }))
      .rejects.toMatchObject({ code: 'P2003' });

    expect(await (await request(bob, `/${b.id}/workspaces/${wb.id}`)).json()).toMatchObject({ name: wb.name, teams: [tb] });
    expect(await (await request(bob, `/${b.id}/members`)).json()).toHaveLength(1);
  });

  it('derives organization-scoped progress from live invitation and membership records', async () => {
    const [owner, teammate, outsider] = await Promise.all([account(), account(), account()]);
    const org = await create(owner, '', 'Pilot organization');
    const other = await create(outsider, '', 'Separate organization');
    const progress = (organizationId = org.id) => `/${organizationId}/onboarding`;
    const telemetry = jest.spyOn(app.get(Telemetry), 'record');

    expect(await (await request(owner, progress())).json()).toEqual({
      projectId: null, hasTask: false, hasTeammateInvitation: false,
    });
    const pending = await invite(owner, org.id, teammate);
    expect(await (await request(owner, progress())).json()).toMatchObject({ hasTeammateInvitation: true });
    await db.organizationInvitation.update({ where: { id: pending.id }, data: { expiresAt: new Date(0), emailRequestedAt: new Date(0) } });
    expect(await (await request(owner, progress())).json()).toMatchObject({ hasTeammateInvitation: false });
    const fresh = await invite(owner, org.id, teammate);
    expect((await accept(teammate, fresh.token)).status).toBe(200);
    expect((await accept(teammate, fresh.token)).status).toBe(404);
    expect(await (await request(teammate, progress())).json()).toMatchObject({ hasTeammateInvitation: true });
    expect((await request(outsider, progress())).status).toBe(404);
    expect(await (await request(outsider, progress(other.id))).json()).toMatchObject({ hasTeammateInvitation: false });
    expect(telemetry.mock.calls).toEqual([['invitation_accepted', { organizationId: org.id }]]);
    telemetry.mockRestore();
  });

  it('binds invitation digests to verified emails and rejects expiry, replacement and replay', async () => {
    const [alice, bob, carol] = await Promise.all([account(), account(), account()]);
    const a = await create(alice, '', 'First organization');
    const b = await create(bob, '', 'Second organization');
    const first = await invite(alice, a.id, carol);
    const record = await db.organizationInvitation.findUniqueOrThrow({ where: { id: first.id } });
    expect(record.digest).toBe(digest(first.token));
    expect((await request(bob, `/${b.id}/invitations/${first.id}`, 'DELETE')).status).toBe(404);
    expect((await accept(bob, first.token)).status).toBe(404);

    await db.user.update({ where: { id: carol.id }, data: { emailVerifiedAt: null } });
    expect((await accept(carol, first.token)).status).toBe(403);
    expect((await request(carol, '', 'POST', { name: 'Unverified' })).status).toBe(403);
    await db.user.update({ where: { id: carol.id }, data: { emailVerifiedAt: new Date() } });
    await db.organizationInvitation.update({ where: { id: first.id }, data: { expiresAt: new Date(0), emailRequestedAt: new Date(0) } });
    expect((await accept(carol, first.token)).status).toBe(404);

    const next = await invite(alice, a.id, carol);
    await db.organizationInvitation.update({ where: { id: next.id }, data: { emailRequestedAt: new Date(0) } });
    const replacement = await invite(alice, a.id, carol);
    expect((await accept(carol, next.token)).status).toBe(404);
    const responses = await Promise.all([accept(carol, replacement.token), accept(carol, replacement.token)]);
    expect(responses.map(({ status }) => status).sort()).toEqual([200, 404]);
    const joined = responses.find(({ status }) => status === 200)!;
    expect(await joined.json()).toEqual({ organizationId: a.id, role: 'MEMBER' });
    expect(await (await request(carol)).json()).toEqual([{ role: 'MEMBER', organization: a }]);
    expect((await request(carol, `/${b.id}`)).status).toBe(404);

    await db.user.update({ where: { id: carol.id }, data: { emailVerifiedAt: null } });
    expect(await (await request(carol)).json()).toEqual([]);
    expect((await request(carol, `/${a.id}`)).status).toBe(404);
  });

  it('recovers expired invitations once and retains accepted and revoked history', async () => {
    const [owner, teammate, outsider, revokedRecipient] = await Promise.all([account(), account(), account(), account()]);
    const org = await create(owner, '', 'Recovery pilot');
    const foreign = await create(outsider, '', 'Other organization');
    const initial = await invite(owner, org.id, teammate);
    const endpoint = `/${org.id}/invitations/${initial.id}`;
    const list = () => request(owner, `/${org.id}/invitations`);
    expect(await (await list()).json()).toMatchObject([{ status: 'pending', emailStatus: 'SUBMITTED' }]);
    expect((await request(outsider, endpoint + '/resend', 'POST')).status).toBe(404);
    expect((await request(outsider, `/${foreign.id}/invitations/${initial.id}/resend`, 'POST')).status).toBe(404);
    expect((await request(owner, endpoint + '/resend', 'POST')).status).toBe(429);
    await db.organizationInvitation.update({ where: { id: initial.id }, data: {
      expiresAt: new Date(0), emailRequestedAt: new Date(0),
    } });
    expect(await (await accept(teammate, initial.token)).json()).toMatchObject({ code: 'INVITATION_EXPIRED' });
    expect(await (await list()).json()).toMatchObject([{ status: 'expired' }]);
    const requests = await Promise.all([request(owner, endpoint + '/resend', 'POST'), request(owner, endpoint + '/resend', 'POST')]);
    expect(requests.map(({ status }) => status).sort()).toEqual([200, 429]);
    expect(mail.messages).toHaveLength(2);
    const replacement = mail.messages[1].token;
    expect(replacement).not.toBe(initial.token);
    expect((await accept(teammate, initial.token)).status).toBe(404);
    const telemetry = jest.spyOn(app.get(Telemetry), 'record');
    try {
      const accepted = await Promise.all([accept(teammate, replacement), accept(teammate, replacement)]);
      expect(accepted.map(({ status }) => status).sort()).toEqual([200, 404]);
      expect(telemetry.mock.calls).toEqual([['invitation_accepted', { organizationId: org.id }]]);
    } finally {
      telemetry.mockRestore();
    }
    expect((await request(owner, endpoint + '/resend', 'POST')).status).toBe(409);
    expect((await request(owner, endpoint, 'DELETE')).status).toBe(409);

    const revoked = await invite(owner, org.id, revokedRecipient);
    const revokePath = `/${org.id}/invitations/${revoked.id}`;
    expect((await request(owner, revokePath, 'DELETE')).status).toBe(204);
    expect((await request(owner, revokePath, 'DELETE')).status).toBe(204);
    expect(await (await accept(revokedRecipient, revoked.token)).json()).toMatchObject({ code: 'INVITATION_REVOKED' });
    expect((await request(owner, revokePath + '/resend', 'POST')).status).toBe(409);
    expect((await request(teammate, `/${org.id}/invitations`)).status).toBe(403);
    const history = await (await list()).json();
    expect(history).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: initial.id, status: 'accepted' }),
      expect.objectContaining({ id: revoked.id, status: 'revoked' }),
    ]));
    expect(JSON.stringify(history)).not.toMatch(/"digest"|"token"/);
  });

  it('serializes acceptance against a replacement and reports failed email requests', async () => {
    const [owner, teammate, other] = await Promise.all([account(), account(), account()]);
    const org = await create(owner, '', 'Race pilot');
    const initial = await invite(owner, org.id, teammate);
    const path = `/${org.id}/invitations/${initial.id}/resend`;
    await db.organizationInvitation.update({ where: { id: initial.id }, data: { emailRequestedAt: new Date(0) } });
    const [acceptance, resend] = await Promise.all([accept(teammate, initial.token), request(owner, path, 'POST')]);
    if (resend.status === 200) {
      expect(acceptance.status).toBe(404);
      expect((await accept(teammate, mail.messages.at(-1)!.token)).status).toBe(200);
    } else {
      expect([acceptance.status, resend.status]).toEqual([200, 409]);
    }
    expect(await db.organizationMember.count({ where: { organizationId: org.id, userId: teammate.id } })).toBe(1);

    const send = jest.spyOn(mail, 'send').mockRejectedValueOnce(new Error('transport failed'));
    try {
      expect((await request(owner, `/${org.id}/invitations`, 'POST', { email: other.email, role: 'MEMBER' })).status).toBe(500);
    } finally {
      send.mockRestore();
    }
    expect(await (await request(owner, `/${org.id}/invitations`)).json()).toEqual(expect.arrayContaining([
      expect.objectContaining({ email: other.email, status: 'pending', emailStatus: 'FAILED' }),
    ]));
  });

  it('enforces role permissions, scopes team assignment, and invalidates a removed issuer', async () => {
    const [owner, admin, member, recipient] = await Promise.all([account(), account(), account(), account()]);
    const org = await create(owner, '', 'Organization');
    const root = `/${org.id}`;
    expect((await accept(admin, (await invite(owner, org.id, admin, 'ADMIN')).token)).status).toBe(200);
    expect((await accept(member, (await invite(admin, org.id, member)).token)).status).toBe(200);
    expect((await request(admin, root + '/invitations', 'POST', { email: recipient.email, role: 'ADMIN' })).status).toBe(403);
    expect((await request(member, root + '/invitations')).status).toBe(403);
    expect((await request(admin, root + `/members/${member.id}`, 'PATCH', { role: 'OWNER' })).status).toBe(403);
    expect((await request(admin, root + `/members/${owner.id}`, 'DELETE')).status).toBe(403);

    const workspace = await create(admin, root + '/workspaces', 'Workspace');
    const workspacePath = root + `/workspaces/${workspace.id}`;
    expect((await request(member, workspacePath)).status).toBe(200);
    expect((await request(member, workspacePath, 'PATCH', { name: 'Denied' })).status).toBe(403);
    const team = await create(admin, workspacePath + '/teams', 'Team');
    const teamPath = workspacePath + `/teams/${team.id}`;
    expect((await request(admin, teamPath + `/members/${member.id}`, 'PUT')).status).toBe(204);
    expect(await (await request(member, teamPath)).json()).toMatchObject({ members: [{ userId: member.id }] });
    expect((await request(admin, root + `/members/${member.id}`, 'DELETE')).status).toBe(204);
    expect((await request(member, teamPath)).status).toBe(404);
    expect(await (await request(owner, teamPath)).json()).toMatchObject({ members: [] });

    const pending = await invite(admin, org.id, recipient);
    expect((await request(owner, root + `/members/${admin.id}`, 'DELETE')).status).toBe(204);
    expect((await accept(recipient, pending.token)).status).toBe(404);
    await db.organizationInvitation.update({ where: { id: pending.id }, data: { emailRequestedAt: new Date(0) } });
    const cancelled = await invite(owner, org.id, recipient);
    expect((await request(owner, root + `/invitations/${cancelled.id}`, 'DELETE')).status).toBe(204);
    expect((await accept(recipient, cancelled.token)).status).toBe(404);
  });

  it('preserves the final owner across concurrent removals and demotions', async () => {
    const [alice, bob] = await Promise.all([account(), account()]);
    const org = await create(alice, '', 'Organization');
    const root = `/${org.id}/members`;
    expect((await request(alice, root + `/${alice.id}`, 'DELETE')).status).toBe(409);
    expect((await request(alice, root + `/${alice.id}`, 'PATCH', { role: 'ADMIN' })).status).toBe(409);
    expect((await accept(bob, (await invite(alice, org.id, bob)).token)).status).toBe(200);
    expect((await request(alice, root + `/${bob.id}`, 'PATCH', { role: 'OWNER' })).status).toBe(200);

    const outcomes = await Promise.all([
      request(alice, root + `/${alice.id}`, 'DELETE'),
      request(bob, root + `/${bob.id}`, 'PATCH', { role: 'ADMIN' }),
    ]);
    expect(outcomes.map(({ status }) => status)).toContain(409);
    expect(outcomes.filter(({ ok }) => ok)).toHaveLength(1);
    expect(await db.organizationMember.count({ where: { organizationId: org.id, role: 'OWNER' } })).toBe(1);
  });
});
