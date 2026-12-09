import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { OrganizationRole, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma.service';

export const verified = { emailVerifiedAt: { not: null } } as const;

type Membership = Prisma.OrganizationMemberGetPayload<{ include: { organization: true } }>;
type ScopedQuery<T> = (tx: Prisma.TransactionClient, member: Membership) => Promise<T>;

@Injectable()
export class OrganizationScope {
  constructor(private readonly db: PrismaService) {}

  read<T>(userId: string, organizationId: string, query: ScopedQuery<T>) {
    return this.db.$transaction(async (tx) =>
      query(tx, await this.membership(tx, userId, organizationId)),
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  manage<T>(userId: string, organizationId: string, query: ScopedQuery<T>) {
    return this.write(userId, organizationId, query, true);
  }

  write<T>(userId: string, organizationId: string, query: ScopedQuery<T>, managerOnly = false) {
    return this.db.$transaction(async (tx) => {
      const before = await this.membership(tx, userId, organizationId);
      if (managerOnly) this.requireManager(before.role);
      await this.lock(tx, organizationId);
      const actor = await this.membership(tx, userId, organizationId);
      if (managerOnly) this.requireManager(actor.role);
      return query(tx, actor);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }

  requireManager(role: OrganizationRole) {
    if (role === OrganizationRole.MEMBER) {
      throw new ForbiddenException('Organization role does not permit this operation');
    }
  }

  // Mutations share this lock with membership changes and recheck authorization after acquiring it.
  async lock(tx: Prisma.TransactionClient, organizationId: string) {
    await tx.$queryRaw`SELECT "id" FROM "Organization" WHERE "id" = ${organizationId} FOR UPDATE`;
  }

  async membership(tx: Prisma.TransactionClient, userId: string, organizationId: string) {
    const result = await tx.organizationMember.findUnique({
      where: { organizationId_userId: { organizationId, userId }, user: verified },
      include: { organization: true },
    });
    if (!result) throw new NotFoundException('Organization membership not found');
    return result;
  }
}
