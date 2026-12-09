import { INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { EmailTokenPurpose } from '@prisma/client';
import { randomBytes, randomUUID } from 'node:crypto';
import { AddressInfo } from 'node:net';
import { AuthMail } from '../src/auth/auth-mail';
import { AuthModule } from '../src/auth/auth.module';
import { digest } from '../src/auth/auth.service';
import { PrismaService } from '../src/prisma.service';
import { TestAuthMail } from './test-auth-mail';

const databaseUrl = process.env.AUTH_TEST_DATABASE_URL;
const integration = databaseUrl ? describe : describe.skip;
const origin = 'https://app.example.test';
const csrf = { Origin: origin, 'X-CSRF-Protection': '1' };
const password = 'a strong initial password';
const newPassword = 'another strong password';

integration('authentication HTTP lifecycle (PostgreSQL)', () => {
  let app: INestApplication;
  let db: PrismaService;
  let mail: TestAuthMail;
  let base: string;
  let email: string;

  beforeEach(async () => {
    db = new PrismaService({ datasourceUrl: databaseUrl });
    mail = new TestAuthMail();
    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [() => ({ AUTH_JWT_SECRET: randomBytes(32).toString('hex'), FRONTEND_ORIGIN: origin })],
        }),
        AuthModule,
      ],
    })
      .overrideProvider(PrismaService).useValue(db)
      .overrideProvider(AuthMail).useValue(mail)
      .compile();
    app = module.createNestApplication();
    await app.listen(0, '127.0.0.1');
    base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}/auth`;
    email = `${randomUUID()}@example.test`;
  });

  afterEach(async () => {
    await app?.close();
  });

  function post(path: string, body?: object, headers: Record<string, string> = {}) {
    return fetch(`${base}/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: body && JSON.stringify(body),
    });
  }

  function me(accessToken: string) {
    return fetch(`${base}/me`, { headers: { Authorization: `Bearer ${accessToken}` } });
  }

  async function register() {
    expect((await post('register', { email: email.toUpperCase(), password })).status).toBe(202);
    expect(mail.messages[0]).toMatchObject({ to: email, purpose: EmailTokenPurpose.VERIFY });
    return mail.messages[0].token;
  }

  async function verifiedAccount() {
    const token = await register();
    expect((await post('verify-email', { token })).status).toBe(204);
  }

  async function login(secret = password) {
    const response = await post('login', { email, password: secret }, csrf);
    expect(response.status).toBe(200);
    const cookie = response.headers.get('set-cookie')!;
    expect(cookie).toMatch(/; HttpOnly/i);
    expect(cookie).toMatch(/; Secure/i);
    expect(cookie).toMatch(/; SameSite=Strict/i);
    expect(cookie).toMatch(/; Path=\/auth/i);
    const payload = await response.json() as { accessToken: string; expiresIn: number };
    expect(Object.keys(payload).sort()).toEqual(['accessToken', 'expiresIn']);
    expect(payload.expiresIn).toBe(300);
    return { cookie: cookie.split(';')[0], accessToken: payload.accessToken };
  }

  it('stores a verification digest, rejects expiry, and consumes the code exactly once', async () => {
    const token = await register();
    const record = await db.emailToken.findUniqueOrThrow({ where: { digest: digest(token) } });
    expect(record.digest).not.toBe(token);
    expect((await post('login', { email, password }, csrf)).status).toBe(401);
    await db.emailToken.update({
      where: { digest: record.digest }, data: { expiresAt: new Date(0) },
    });
    expect((await post('verify-email', { token })).status).toBe(400);

    expect((await post('register', { email, password })).status).toBe(202);
    const replacement = mail.messages[1].token;
    const responses = await Promise.all([
      post('verify-email', { token: replacement }),
      post('verify-email', { token: replacement }),
    ]);
    expect(responses.map(({ status }) => status).sort()).toEqual([204, 400]);
    const session = await login();
    expect(await (await me(session.accessToken)).json()).toMatchObject({ email });
  });

  it('rotates refresh cookies and revokes the entire session if an old cookie is reused', async () => {
    await verifiedAccount();
    const first = await login();
    const unauthorizedOrigin = { ...csrf, Origin: 'https://other.example.test', Cookie: first.cookie };
    expect((await post('refresh', undefined, unauthorizedOrigin)).status).toBe(403);
    expect((await post('refresh', undefined, { Origin: origin, Cookie: first.cookie })).status).toBe(403);

    const refreshed = await post('refresh', undefined, { ...csrf, Cookie: first.cookie });
    expect(refreshed.status).toBe(200);
    const nextCookie = refreshed.headers.get('set-cookie')!.split(';')[0];
    const next = await refreshed.json() as { accessToken: string };
    expect(nextCookie).not.toBe(first.cookie);
    expect(next.accessToken).not.toBe(first.accessToken);
    expect((await me(next.accessToken)).status).toBe(200);

    expect((await post('refresh', undefined, { ...csrf, Cookie: first.cookie })).status).toBe(401);
    expect((await post('refresh', undefined, { ...csrf, Cookie: nextCookie })).status).toBe(401);
    expect((await me(next.accessToken)).status).toBe(401);
  });

  it('allows one concurrent rotation and revokes the session after the duplicate use', async () => {
    await verifiedAccount();
    const session = await login();
    const headers = { ...csrf, Cookie: session.cookie };
    const responses = await Promise.all([
      post('refresh', undefined, headers),
      post('refresh', undefined, headers),
    ]);
    expect(responses.map(({ status }) => status).sort()).toEqual([200, 401]);
    const renewed = responses.find(({ status }) => status === 200)!;
    const next = await renewed.json() as { accessToken: string };
    expect((await me(next.accessToken)).status).toBe(401);
  });

  it('rejects refresh and access when the session expires', async () => {
    await verifiedAccount();
    const session = await login();
    const user = await db.user.findUniqueOrThrow({ where: { email } });
    await db.refreshSession.updateMany({ where: { userId: user.id }, data: { expiresAt: new Date(0) } });
    expect((await post('refresh', undefined, { ...csrf, Cookie: session.cookie })).status).toBe(401);
    expect((await me(session.accessToken)).status).toBe(401);
  });

  it('requires CSRF protection for login and logout and clears and revokes the session on logout', async () => {
    await verifiedAccount();
    expect((await post('login', { email, password })).status).toBe(403);
    const session = await login();
    expect((await post('logout', undefined, { Cookie: session.cookie })).status).toBe(403);
    expect((await me(session.accessToken)).status).toBe(200);
    const logout = await post('logout', undefined, { ...csrf, Cookie: session.cookie });
    expect(logout.status).toBe(204);
    expect(logout.headers.get('set-cookie')).toMatch(/^taskflow_refresh=;/);
    expect((await me(session.accessToken)).status).toBe(401);
    expect((await post('refresh', undefined, { ...csrf, Cookie: session.cookie })).status).toBe(401);
  });

  it('rejects expired reset codes and revokes every session after a single successful reset', async () => {
    await verifiedAccount();
    const first = await login();
    const second = await login();

    expect((await post('forgot-password', { email: 'absent@example.test' })).status).toBe(202);
    expect(mail.messages).toHaveLength(1);
    expect((await post('forgot-password', { email })).status).toBe(202);
    const { token } = mail.messages[1];
    expect(mail.messages[1].purpose).toBe(EmailTokenPurpose.RESET);
    await db.emailToken.update({ where: { digest: digest(token) }, data: { expiresAt: new Date(0) } });
    expect((await post('reset-password', { token, password: newPassword })).status).toBe(400);

    expect((await post('forgot-password', { email })).status).toBe(202);
    const replacement = mail.messages[2].token;
    const responses = await Promise.all([
      post('reset-password', { token: replacement, password: newPassword }),
      post('reset-password', { token: replacement, password: newPassword }),
    ]);
    expect(responses.map(({ status }) => status).sort()).toEqual([204, 400]);
    for (const session of [first, second]) {
      expect((await me(session.accessToken)).status).toBe(401);
      expect((await post('refresh', undefined, { ...csrf, Cookie: session.cookie })).status).toBe(401);
    }
    expect((await post('login', { email, password }, csrf)).status).toBe(401);
    await login(newPassword);
  });

  it('rate limits repeated login attempts', async () => {
    for (let attempt = 0; attempt < 5; attempt++) {
      expect((await post('login', { email, password }, csrf)).status).toBe(401);
    }
    expect((await post('login', { email, password }, csrf)).status).toBe(429);
  });
});
