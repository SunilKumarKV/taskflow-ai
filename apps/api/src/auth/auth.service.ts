import { BadRequestException, Injectable, Logger, OnModuleInit, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { EmailTokenPurpose, Prisma, User } from '@prisma/client';
import { hash, verify } from 'argon2';
import { createHash, randomBytes } from 'node:crypto';
import { PrismaService } from '../prisma.service';
import { AuthMail } from './auth-mail';

const accessLifetimeSeconds = 300;
const sessionLifetimeMs = 30 * 24 * 60 * 60 * 1000;

export function digest(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function newToken(): string {
  return randomBytes(32).toString('base64url');
}

@Injectable()
export class AuthService implements OnModuleInit {
  private readonly logger = new Logger(AuthService.name);
  private dummyHash!: string;

  constructor(
    private readonly db: PrismaService,
    private readonly jwt: JwtService,
    private readonly mail: AuthMail,
  ) {}

  async onModuleInit() {
    this.dummyHash = await hash(newToken());
  }

  async register(email: string, password: string) {
    this.mail.checkConfigured();
    const passwordHash = await hash(password);
    const user = await this.db.user.upsert({
      where: { email },
      create: { email, passwordHash },
      update: {},
    });
    if (!user.emailVerifiedAt &&
      (user.passwordHash === passwordHash || await verify(user.passwordHash, password))) {
      await this.issueEmailToken(user, EmailTokenPurpose.VERIFY, 24 * 60);
    }
  }

  async requestReset(email: string) {
    this.mail.checkConfigured();
    const user = await this.db.user.findUnique({ where: { email } });
    if (user?.emailVerifiedAt) {
      await this.issueEmailToken(user, EmailTokenPurpose.RESET, 30);
    }
  }

  async verifyEmail(token: string) {
    await this.consumeEmailToken(token, EmailTokenPurpose.VERIFY, async (tx, userId) => {
      await tx.user.update({ where: { id: userId }, data: { emailVerifiedAt: new Date() } });
    });
  }

  async resetPassword(token: string, password: string) {
    const candidate = await this.db.emailToken.findUnique({ where: { digest: digest(token) } });
    if (candidate?.purpose !== EmailTokenPurpose.RESET || candidate.expiresAt <= new Date()) {
      throw new BadRequestException('Invalid or expired token');
    }
    const passwordHash = await hash(password);
    await this.consumeEmailToken(token, EmailTokenPurpose.RESET, async (tx, userId) => {
      await tx.user.update({ where: { id: userId }, data: { passwordHash } });
      await tx.refreshSession.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
    });
  }

  async login(email: string, password: string) {
    const user = await this.db.user.findUnique({ where: { email } });
    const valid = await verify(user?.passwordHash ?? this.dummyHash, password);
    if (!valid || !user?.emailVerifiedAt) {
      throw new UnauthorizedException('Invalid credentials or unverified email');
    }

    const refreshToken = newToken();
    const session = await this.db.$transaction(async (tx) => {
      const current = await this.lockUser(tx, user.id);
      if (current?.passwordHash !== user.passwordHash) {
        throw new UnauthorizedException('Invalid credentials');
      }
      return tx.refreshSession.create({
        data: {
          userId: user.id,
          digest: digest(refreshToken),
          expiresAt: new Date(Date.now() + sessionLifetimeMs),
        },
      });
    });
    return this.sessionResponse(session, refreshToken);
  }

  async refresh(token: string) {
    const previous = digest(token);
    const refreshToken = newToken();
    const replacement = digest(refreshToken);
    const session = await this.db.$transaction(async (tx) => {
      const updated = await tx.refreshSession.updateMany({
        where: { digest: previous, revokedAt: null, expiresAt: { gt: new Date() } },
        data: { digest: replacement },
      });
      if (!updated.count) {
        const used = await tx.usedRefresh.findUnique({ where: { digest: previous } });
        if (used) {
          await tx.refreshSession.updateMany({
            where: { id: used.sessionId, revokedAt: null },
            data: { revokedAt: new Date() },
          });
        }
        return null;
      }
      const renewed = await tx.refreshSession.findUniqueOrThrow({ where: { digest: replacement } });
      await tx.usedRefresh.create({ data: { digest: previous, sessionId: renewed.id } });
      return renewed;
    });
    if (!session) {
      throw new UnauthorizedException('Invalid refresh session');
    }
    return this.sessionResponse(session, refreshToken);
  }

  async logout(token: string) {
    const tokenDigest = digest(token);
    await this.db.$transaction(async (tx) => {
      const updated = await tx.refreshSession.updateMany({
        where: { digest: tokenDigest, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      if (!updated.count) {
        const used = await tx.usedRefresh.findUnique({ where: { digest: tokenDigest } });
        if (used) {
          await tx.refreshSession.updateMany({
            where: { id: used.sessionId, revokedAt: null },
            data: { revokedAt: new Date() },
          });
        }
      }
    });
  }

  authenticateBearer(authorization: string | undefined) {
    if (!authorization?.startsWith('Bearer ')) {
      throw new UnauthorizedException('Missing access token');
    }
    return this.authenticate(authorization.slice(7));
  }

  async authenticate(accessToken: string) {
    return (await this.authenticateSession(accessToken)).user;
  }

  async authenticateSession(accessToken: string) {
    let claims: { sub: string; sid: string; exp: number };
    try {
      claims = await this.jwt.verifyAsync(accessToken);
    } catch {
      throw new UnauthorizedException('Invalid access token');
    }
    if (typeof claims.sub !== 'string' || typeof claims.sid !== 'string' || typeof claims.exp !== 'number') {
      throw new UnauthorizedException('Invalid access token');
    }
    const session = await this.db.refreshSession.findFirst({
      where: { id: claims.sid, userId: claims.sub, revokedAt: null, expiresAt: { gt: new Date() } },
      select: { id: true, expiresAt: true, user: { select: { id: true, email: true } } },
    });
    if (!session) {
      throw new UnauthorizedException('Invalid session');
    }
    return {
      user: session.user,
      sessionId: session.id,
      expiresAt: Math.min(session.expiresAt.getTime(), claims.exp * 1000),
    };
  }

  private async issueEmailToken(user: User, purpose: EmailTokenPurpose, minutes: number) {
    const token = newToken();
    const issued = await this.db.$transaction(async (tx) => {
      const current = await this.lockUser(tx, user.id);
      if (!current || current.passwordHash !== user.passwordHash ||
        Boolean(current.emailVerifiedAt) !== (purpose === EmailTokenPurpose.RESET)) {
        return false;
      }
      const where = { userId_purpose: { userId: user.id, purpose } };
      const previous = await tx.emailToken.findUnique({ where });
      const lifetime = minutes * 60_000;
      if (previous && previous.expiresAt.getTime() - lifetime > Date.now() - 60_000) {
        return false;
      }
      const data = { digest: digest(token), expiresAt: new Date(Date.now() + lifetime) };
      await tx.emailToken.upsert({
        where,
        create: { userId: user.id, purpose, ...data },
        update: data,
      });
      return true;
    });
    if (issued) {
      try {
        await this.mail.send({ to: user.email, purpose, token, expiresInMinutes: minutes });
      } catch {
        this.logger.error(`Auth email delivery failed (${purpose})`);
      }
    }
  }

  private async consumeEmailToken(
    token: string,
    purpose: EmailTokenPurpose,
    apply: (tx: Prisma.TransactionClient, userId: string) => Promise<void>,
  ) {
    const tokenDigest = digest(token);
    const consumed = await this.db.$transaction(async (tx) => {
      const record = await tx.emailToken.findUnique({ where: { digest: tokenDigest } });
      if (record?.purpose !== purpose) {
        return false;
      }
      await this.lockUser(tx, record.userId);
      const deleted = await tx.emailToken.deleteMany({
        where: { digest: tokenDigest, purpose, expiresAt: { gt: new Date() } },
      });
      if (!deleted.count) {
        return false;
      }
      await apply(tx, record.userId);
      return true;
    });
    if (!consumed) {
      throw new BadRequestException('Invalid or expired token');
    }
  }

  // Serialize account changes with login and token issuance for the same user.
  private async lockUser(tx: Prisma.TransactionClient, id: string) {
    const [user] = await tx.$queryRaw<Pick<User, 'passwordHash' | 'emailVerifiedAt'>[]>`
      SELECT "passwordHash", "emailVerifiedAt" FROM "User" WHERE "id" = ${id} FOR UPDATE
    `;
    return user;
  }

  private async sessionResponse(
    session: { id: string; userId: string; expiresAt: Date },
    refreshToken: string,
  ) {
    const accessToken = await this.jwt.signAsync({
      sub: session.userId,
      sid: session.id,
      jti: newToken(),
    }, { expiresIn: accessLifetimeSeconds });
    return { accessToken, expiresIn: accessLifetimeSeconds, refreshToken, expiresAt: session.expiresAt };
  }
}
