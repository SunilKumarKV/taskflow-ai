import {
  BadRequestException, ConflictException, ForbiddenException, Injectable,
  InternalServerErrorException, Logger, NotFoundException,
} from '@nestjs/common';
import { OrganizationRole, Prisma } from '@prisma/client';
import { AuthMail } from '../auth/auth-mail';
import { digest, newToken } from '../auth/auth.service';
import { PrismaService } from '../prisma.service';

const { OWNER, ADMIN, MEMBER } = OrganizationRole;
export type InvitationRole = typeof ADMIN | typeof MEMBER;
const verified = { emailVerifiedAt: { not: null } } as const;
const invitationMinutes = 48 * 60;
const invitationSelect = {
  id: true, email: true, organizationId: true, role: true, expiresAt: true,
} satisfies Prisma.OrganizationInvitationSelect;
const memberSelect = {
  userId: true, role: true, user: { select: { email: true } },
} satisfies Prisma.OrganizationMemberSelect;

function canManage(actor: OrganizationRole, target: OrganizationRole) {
  return actor === OWNER || (actor === ADMIN && target === MEMBER);
}

@Injectable()
export class OrganizationsService {
  private readonly logger = new Logger(OrganizationsService.name);

  constructor(private readonly db: PrismaService, private readonly mail: AuthMail) {}

  async create(userId: string, name: string) {
    return this.db.$transaction(async (tx) => {
      await this.verifiedUser(tx, userId);
      return tx.organization.create({ data: { name, members: { create: { userId, role: OWNER } } } });
    });
  }

  list(userId: string) {
    return this.db.organizationMember.findMany({
      where: { userId, user: verified },
      select: { role: true, organization: true },
      orderBy: { organizationId: 'asc' },
    });
  }

  get(userId: string, organizationId: string) {
    return this.read(userId, organizationId, async (tx, membership) => ({
      organization: membership.organization, role: membership.role,
      workspaces: await tx.workspace.findMany({ where: { organizationId }, orderBy: { id: 'asc' } }),
    }));
  }

  rename(userId: string, organizationId: string, name: string) {
    return this.write(userId, organizationId, (tx) =>
      tx.organization.update({ where: { id: organizationId }, data: { name } }));
  }

  listMembers(userId: string, organizationId: string) {
    return this.read(userId, organizationId, (tx) => tx.organizationMember.findMany({
      where: { organizationId, user: verified }, select: memberSelect, orderBy: { userId: 'asc' },
    }));
  }

  changeRole(userId: string, organizationId: string, targetId: string, role: OrganizationRole) {
    return this.updateMembership(userId, organizationId, targetId, role);
  }

  removeMember(userId: string, organizationId: string, targetId: string) {
    return this.updateMembership(userId, organizationId, targetId);
  }

  private updateMembership(
    userId: string, organizationId: string, targetId: string, role?: OrganizationRole,
  ) {
    return this.write(userId, organizationId, async (tx, actor) => {
      const target = await this.membership(tx, targetId, organizationId);
      if (!canManage(actor.role, target.role) || (role && actor.role !== OWNER)) {
        throw new ForbiddenException('Organization role does not permit this change');
      }
      if (target.role === OWNER && role !== OWNER) {
        const owners = await tx.organizationMember.count({
          where: { organizationId, role: OWNER, user: verified },
        });
        if (owners <= 1) {
          throw new ConflictException('The organization must retain at least one owner');
        }
      }
      const where = { organizationId_userId: { organizationId, userId: targetId } };
      if (role) {
        return tx.organizationMember.update({ where, data: { role }, select: memberSelect });
      }
      await tx.organizationMember.delete({ where });
    });
  }

  createWorkspace(userId: string, organizationId: string, name: string) {
    return this.write(userId, organizationId, (tx) =>
      tx.workspace.create({ data: { organizationId, name } }));
  }

  getWorkspace(userId: string, organizationId: string, workspaceId: string) {
    return this.read(userId, organizationId, async (tx) => {
      const workspace = await this.workspace(tx, organizationId, workspaceId);
      const teams = await tx.team.findMany({
        where: { organizationId, workspaceId }, orderBy: { id: 'asc' },
      });
      return { ...workspace, teams };
    });
  }

  renameWorkspace(userId: string, organizationId: string, workspaceId: string, name: string) {
    return this.write(userId, organizationId, async (tx) => {
      await this.workspace(tx, organizationId, workspaceId);
      return tx.workspace.update({
        where: { organizationId_id: { organizationId, id: workspaceId } }, data: { name },
      });
    });
  }

  async deleteWorkspace(userId: string, organizationId: string, workspaceId: string) {
    await this.write(userId, organizationId, async (tx) => {
      const result = await tx.workspace.deleteMany({ where: { organizationId, id: workspaceId } });
      if (!result.count) throw new NotFoundException('Workspace not found');
    });
  }

  createTeam(userId: string, organizationId: string, workspaceId: string, name: string) {
    return this.write(userId, organizationId, async (tx) => {
      await this.workspace(tx, organizationId, workspaceId);
      return tx.team.create({ data: { organizationId, workspaceId, name } });
    });
  }

  getTeam(userId: string, organizationId: string, workspaceId: string, teamId: string) {
    return this.read(userId, organizationId, async (tx) => {
      const team = await this.team(tx, organizationId, workspaceId, teamId);
      const members = await tx.teamMember.findMany({
        where: { organizationId, teamId, membership: { user: verified } },
        select: { membership: { select: memberSelect } },
        orderBy: { userId: 'asc' },
      });
      return { ...team, members: members.map(({ membership }) => membership) };
    });
  }

  renameTeam(userId: string, organizationId: string, workspaceId: string, teamId: string, name: string) {
    return this.write(userId, organizationId, async (tx) => {
      await this.team(tx, organizationId, workspaceId, teamId);
      return tx.team.update({
        where: { organizationId_id: { organizationId, id: teamId }, workspaceId }, data: { name },
      });
    });
  }

  async deleteTeam(userId: string, organizationId: string, workspaceId: string, teamId: string) {
    await this.write(userId, organizationId, async (tx) => {
      const result = await tx.team.deleteMany({ where: { organizationId, workspaceId, id: teamId } });
      if (!result.count) throw new NotFoundException('Team not found');
    });
  }

  async assignTeamMember(
    userId: string, organizationId: string, workspaceId: string, teamId: string, targetId: string,
  ) {
    await this.write(userId, organizationId, async (tx) => {
      await this.team(tx, organizationId, workspaceId, teamId);
      await this.membership(tx, targetId, organizationId);
      const data = { organizationId, teamId, userId: targetId };
      await tx.teamMember.upsert({ where: { organizationId_teamId_userId: data }, create: data, update: {} });
    });
  }

  async removeTeamMember(
    userId: string, organizationId: string, workspaceId: string, teamId: string, targetId: string,
  ) {
    await this.write(userId, organizationId, async (tx) => {
      await this.team(tx, organizationId, workspaceId, teamId);
      await tx.teamMember.deleteMany({ where: { organizationId, teamId, userId: targetId } });
    });
  }

  async invite(userId: string, organizationId: string, email: string, role: InvitationRole) {
    if (role !== MEMBER && role !== ADMIN) throw new BadRequestException('Invalid invitation role');
    const token = newToken();
    const { invitation, name, tokenDigest } = await this.write(userId, organizationId, async (tx, actor) => {
      if (!canManage(actor.role, role)) throw new ForbiddenException('Cannot invite this role');
      this.mail.checkConfigured();
      const member = await tx.organizationMember.findFirst({ where: { organizationId, user: { email } } });
      if (member) throw new ConflictException('This email already belongs to an organization member');

      const where = { organizationId_email: { organizationId, email } };
      const previous = await tx.organizationInvitation.findUnique({ where });
      if (previous && !canManage(actor.role, previous.role)) {
        throw new ForbiddenException('Cannot replace this invitation');
      }
      const tokenDigest = digest(token);
      const data = {
        role, digest: tokenDigest, issuedById: userId,
        expiresAt: new Date(Date.now() + invitationMinutes * 60_000),
      };
      const invitation = await tx.organizationInvitation.upsert({
        where, create: { organizationId, email, ...data }, update: data, select: invitationSelect,
      });
      return { invitation, name: actor.organization.name, tokenDigest };
    });

    try {
      await this.mail.send({
        to: email, purpose: 'ORGANIZATION_INVITE', token, organizationName: name,
        expiresInMinutes: invitationMinutes,
      });
    } catch {
      // A concurrent replacement may already have issued another code.
      await this.db.organizationInvitation.deleteMany({
        where: { organizationId, id: invitation.id, digest: tokenDigest },
      });
      this.logger.error('Organization invitation email delivery failed');
      throw new InternalServerErrorException('Invitation delivery failed');
    }
    return invitation;
  }

  listInvitations(userId: string, organizationId: string) {
    return this.read(userId, organizationId, (tx, actor) => {
      this.requireManager(actor.role);
      return tx.organizationInvitation.findMany({
        where: { organizationId, expiresAt: { gt: new Date() }, ...(actor.role === ADMIN ? { role: MEMBER } : {}) },
        select: invitationSelect, orderBy: { id: 'asc' },
      });
    });
  }

  async cancelInvitation(userId: string, organizationId: string, invitationId: string) {
    await this.write(userId, organizationId, async (tx, actor) => {
      const result = await tx.organizationInvitation.deleteMany({
        where: { id: invitationId, organizationId, ...(actor.role === ADMIN ? { role: MEMBER } : {}) },
      });
      if (!result.count) throw new NotFoundException('Invitation not found');
    });
  }

  acceptInvitation(userId: string, token: string) {
    const tokenDigest = digest(token);
    return this.db.$transaction(async (tx) => {
      const user = await this.verifiedUser(tx, userId);
      const candidate = await tx.organizationInvitation.findUnique({
        where: { digest: tokenDigest, email: user.email, expiresAt: { gt: new Date() } },
      });
      if (!candidate) throw new NotFoundException('Invitation not found');
      const { organizationId } = candidate;
      await this.lockOrganization(tx, organizationId);
      const invitation = await tx.organizationInvitation.findUnique({
        where: { digest: tokenDigest, organizationId, email: user.email, expiresAt: { gt: new Date() } },
      });
      if (!invitation) throw new NotFoundException('Invitation not found');
      const issuer = await this.membership(tx, invitation.issuedById, organizationId);
      if (!canManage(issuer.role, invitation.role)) throw new NotFoundException('Invitation not found');

      const used = await tx.organizationInvitation.deleteMany({
        where: { digest: tokenDigest, organizationId, email: user.email, expiresAt: { gt: new Date() } },
      });
      if (!used.count) throw new NotFoundException('Invitation not found');
      const where = { organizationId_userId: { organizationId, userId } };
      return tx.organizationMember.upsert({
        where, create: { organizationId, userId, role: invitation.role }, update: {},
        select: { organizationId: true, role: true },
      });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }

  private read<T>(
    userId: string, organizationId: string,
    query: (tx: Prisma.TransactionClient, membership: Awaited<ReturnType<OrganizationsService['membership']>>) => Promise<T>,
  ) {
    return this.db.$transaction(async (tx) =>
      query(tx, await this.membership(tx, userId, organizationId)),
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  private write<T>(
    userId: string, organizationId: string,
    query: (tx: Prisma.TransactionClient, membership: Awaited<ReturnType<OrganizationsService['membership']>>) => Promise<T>,
  ) {
    return this.db.$transaction(async (tx) => {
      this.requireManager((await this.membership(tx, userId, organizationId)).role);
      await this.lockOrganization(tx, organizationId);
      const actor = await this.membership(tx, userId, organizationId);
      this.requireManager(actor.role);
      return query(tx, actor);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }

  private requireManager(role: OrganizationRole) {
    if (role === MEMBER) throw new ForbiddenException('Organization role does not permit this operation');
  }

  // All organization mutations share this lock, including invitation acceptance and owner changes.
  private async lockOrganization(tx: Prisma.TransactionClient, organizationId: string) {
    await tx.$queryRaw`SELECT "id" FROM "Organization" WHERE "id" = ${organizationId} FOR UPDATE`;
  }

  private async membership(tx: Prisma.TransactionClient, userId: string, organizationId: string) {
    const result = await tx.organizationMember.findUnique({
      where: { organizationId_userId: { organizationId, userId }, user: verified },
      include: { organization: true },
    });
    if (!result) throw new NotFoundException('Organization membership not found');
    return result;
  }

  private async verifiedUser(tx: Prisma.TransactionClient, userId: string) {
    const user = await tx.user.findUnique({ where: { id: userId, ...verified }, select: { email: true } });
    if (!user) throw new ForbiddenException('Verified email required');
    return user;
  }

  private async workspace(tx: Prisma.TransactionClient, organizationId: string, id: string) {
    const workspace = await tx.workspace.findUnique({ where: { organizationId_id: { organizationId, id } } });
    if (!workspace) throw new NotFoundException('Workspace not found');
    return workspace;
  }

  private async team(tx: Prisma.TransactionClient, organizationId: string, workspaceId: string, id: string) {
    const team = await tx.team.findUnique({ where: { organizationId_id: { organizationId, id }, workspaceId } });
    if (!team) throw new NotFoundException('Team not found');
    return team;
  }
}
