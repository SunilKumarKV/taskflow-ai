import {
  BadRequestException, ConflictException, ForbiddenException, Injectable,
  HttpException, HttpStatus, InternalServerErrorException, Logger, NotFoundException,
} from '@nestjs/common';
import { InvitationEmailStatus, type OrganizationInvitation, OrganizationRole, Prisma } from '@prisma/client';
import { EntitlementsService } from '../billing/entitlements.service';
import { AuthMail } from '../auth/auth-mail';
import { digest, newToken } from '../auth/auth.service';
import { Telemetry } from '../observability/telemetry';
import { nextUndeliveredReminder } from '../projects/weekly-reminder-clock';
import { PrismaService } from '../prisma.service';
import { OrganizationScope, verified } from './organization-scope';

const { OWNER, ADMIN, MEMBER } = OrganizationRole;
export type InvitationRole = typeof ADMIN | typeof MEMBER;
const invitationMinutes = 48 * 60;
const resendCooldownMs = 60_000;
const openInvitation = { acceptedAt: null, revokedAt: null };
const invitationSelect = {
  id: true, email: true, organizationId: true, role: true, expiresAt: true,
  acceptedAt: true, revokedAt: true, emailRequestedAt: true, emailStatus: true,
} satisfies Prisma.OrganizationInvitationSelect;
const memberSelect = {
  userId: true, role: true, user: { select: { email: true } },
} satisfies Prisma.OrganizationMemberSelect;

function canManage(actor: OrganizationRole, target: OrganizationRole) {
  return actor === OWNER || (actor === ADMIN && target === MEMBER);
}

function invitationStatus(invitation: Prisma.OrganizationInvitationGetPayload<{ select: typeof invitationSelect }>, now: Date) {
  const status = invitation.acceptedAt ? 'accepted' : invitation.revokedAt ? 'revoked' :
    invitation.expiresAt <= now ? 'expired' : 'pending';
  return { ...invitation, status };
}

function requireUsableInvitation(
  invitation: OrganizationInvitation | null, now: Date,
) {
  if (!invitation || invitation.acceptedAt) throw new NotFoundException('Invitation not found');
  if (invitation.revokedAt || invitation.expiresAt <= now) {
    const reason = invitation.revokedAt ? 'revoked' : 'expired';
    throw new NotFoundException({
      code: invitation.revokedAt ? 'INVITATION_REVOKED' : 'INVITATION_EXPIRED',
      message: `This invitation has been ${reason}. Ask your workspace admin for a fresh invite.`,
    });
  }
  return invitation;
}

@Injectable()
export class OrganizationsService {
  private readonly logger = new Logger(OrganizationsService.name);

  constructor(
    private readonly db: PrismaService,
    private readonly mail: AuthMail,
    private readonly scope: OrganizationScope,
    private readonly entitlements: EntitlementsService,
    private readonly telemetry: Telemetry,
  ) {}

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
    return this.scope.read(userId, organizationId, async (tx, membership) => ({
      organization: membership.organization, role: membership.role,
      workspaces: await tx.workspace.findMany({ where: { organizationId }, orderBy: { id: 'asc' } }),
    }));
  }

  onboarding(userId: string, organizationId: string) {
    return this.scope.read(userId, organizationId, async (tx) => {
      const owner = { organizationId, role: OWNER };
      const manager = { organizationId, role: ADMIN };
      const [project, task, members, invite] = await Promise.all([
        tx.project.findFirst({
          where: { organizationId }, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], select: { id: true },
        }),
        tx.task.findFirst({ where: { organizationId }, select: { id: true } }),
        tx.organizationMember.findMany({
          where: { organizationId, user: verified }, take: 2, select: { userId: true },
        }),
        tx.organizationInvitation.findFirst({
          where: {
            organizationId, ...openInvitation, expiresAt: { gt: new Date() },
            OR: [
              { issuedBy: { ...verified, memberships: { some: owner } } },
              { role: MEMBER, issuedBy: { ...verified, memberships: { some: manager } } },
            ],
          },
          select: { id: true },
        }),
      ]);
      return { projectId: project?.id ?? null, hasTask: Boolean(task), hasTeammateInvitation: Boolean(invite) || members.length > 1 };
    });
  }

  rename(userId: string, organizationId: string, name: string) {
    return this.scope.manage(userId, organizationId, (tx) =>
      tx.organization.update({ where: { id: organizationId }, data: { name } }));
  }

  setTimezone(userId: string, organizationId: string, timezone: string) {
    return this.scope.manage(userId, organizationId, async (tx, membership) => {
      if (timezone === membership.organization.timezone) return { timezone };
      const now = new Date();
      const schedules = await tx.weeklyReportReminder.findMany({ where: { organizationId, enabled: true } });
      for (const { projectId, weekday, minuteOfDay, lastPeriodFrom } of schedules) {
        await tx.weeklyReportReminder.update({
          where: { organizationId_projectId: { organizationId, projectId } },
          data: { nextAt: nextUndeliveredReminder(weekday, minuteOfDay, timezone, now, lastPeriodFrom) },
        });
      }
      return tx.organization.update({ where: { id: organizationId }, data: { timezone }, select: { timezone: true } });
    });
  }

  listMembers(userId: string, organizationId: string) {
    return this.scope.read(userId, organizationId, (tx) => tx.organizationMember.findMany({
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
    return this.scope.manage(userId, organizationId, async (tx, actor) => {
      const target = await this.scope.membership(tx, targetId, organizationId);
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
    return this.scope.manage(userId, organizationId, (tx) =>
      tx.workspace.create({ data: { organizationId, name } }));
  }

  getWorkspace(userId: string, organizationId: string, workspaceId: string) {
    return this.scope.read(userId, organizationId, async (tx) => {
      const workspace = await this.workspace(tx, organizationId, workspaceId);
      const teams = await tx.team.findMany({
        where: { organizationId, workspaceId }, orderBy: { id: 'asc' },
      });
      return { ...workspace, teams };
    });
  }

  renameWorkspace(userId: string, organizationId: string, workspaceId: string, name: string) {
    return this.scope.manage(userId, organizationId, async (tx) => {
      await this.workspace(tx, organizationId, workspaceId);
      return tx.workspace.update({
        where: { organizationId_id: { organizationId, id: workspaceId } }, data: { name },
      });
    });
  }

  async deleteWorkspace(userId: string, organizationId: string, workspaceId: string) {
    await this.scope.manage(userId, organizationId, async (tx) => {
      const result = await tx.workspace.deleteMany({ where: { organizationId, id: workspaceId } });
      if (!result.count) throw new NotFoundException('Workspace not found');
    });
  }

  createTeam(userId: string, organizationId: string, workspaceId: string, name: string) {
    return this.scope.manage(userId, organizationId, async (tx) => {
      await this.workspace(tx, organizationId, workspaceId);
      return tx.team.create({ data: { organizationId, workspaceId, name } });
    });
  }

  getTeam(userId: string, organizationId: string, workspaceId: string, teamId: string) {
    return this.scope.read(userId, organizationId, async (tx) => {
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
    return this.scope.manage(userId, organizationId, async (tx) => {
      await this.team(tx, organizationId, workspaceId, teamId);
      return tx.team.update({
        where: { organizationId_id: { organizationId, id: teamId }, workspaceId }, data: { name },
      });
    });
  }

  async deleteTeam(userId: string, organizationId: string, workspaceId: string, teamId: string) {
    await this.scope.manage(userId, organizationId, async (tx) => {
      const result = await tx.team.deleteMany({ where: { organizationId, workspaceId, id: teamId } });
      if (!result.count) throw new NotFoundException('Team not found');
    });
  }

  async assignTeamMember(
    userId: string, organizationId: string, workspaceId: string, teamId: string, targetId: string,
  ) {
    await this.scope.manage(userId, organizationId, async (tx) => {
      await this.team(tx, organizationId, workspaceId, teamId);
      await this.scope.membership(tx, targetId, organizationId);
      const data = { organizationId, teamId, userId: targetId };
      await tx.teamMember.upsert({ where: { organizationId_teamId_userId: data }, create: data, update: {} });
    });
  }

  async removeTeamMember(
    userId: string, organizationId: string, workspaceId: string, teamId: string, targetId: string,
  ) {
    await this.scope.manage(userId, organizationId, async (tx) => {
      await this.team(tx, organizationId, workspaceId, teamId);
      await tx.teamMember.deleteMany({ where: { organizationId, teamId, userId: targetId } });
    });
  }

  invite(userId: string, organizationId: string, email: string, role: InvitationRole) {
    if (role !== MEMBER && role !== ADMIN) throw new BadRequestException('Invalid invitation role');
    return this.issueInvitation(userId, organizationId, { email, role });
  }

  resendInvitation(userId: string, organizationId: string, id: string) {
    return this.issueInvitation(userId, organizationId, { id });
  }

  private async issueInvitation(
    userId: string, organizationId: string, target: { email: string; role: InvitationRole } | { id: string },
  ) {
    const token = newToken();
    const tokenDigest = digest(token);
    const { invitation, name } = await this.scope.manage(userId, organizationId, async (tx, actor) => {
      const resending = 'id' in target;
      const previous = await tx.organizationInvitation.findFirst({
        where: {
          organizationId,
          ...(resending ? { id: target.id, ...(actor.role === ADMIN ? { role: MEMBER } : {}) } :
            { email: target.email, ...openInvitation }),
        },
      });
      if (resending && !previous) throw new NotFoundException('Invitation not found');
      if (previous?.acceptedAt || previous?.revokedAt) throw new ConflictException('This invitation is closed');

      const email = resending ? previous!.email : target.email;
      const role = resending ? previous!.role : target.role;
      if (!canManage(actor.role, role) || (previous && !canManage(actor.role, previous.role))) {
        throw new ForbiddenException('Cannot manage this invitation role');
      }
      const member = await tx.organizationMember.findFirst({ where: { organizationId, user: { email } } });
      if (member) throw new ConflictException('This email already belongs to an organization member');

      const now = new Date();
      const recent = await tx.organizationInvitation.findFirst({
        where: { organizationId, email, emailRequestedAt: { gt: new Date(now.getTime() - resendCooldownMs) } },
        select: { emailRequestedAt: true }, orderBy: { emailRequestedAt: 'desc' },
      });
      if (recent?.emailRequestedAt) {
        throw new HttpException({
          message: 'Wait 60 seconds between invitation email requests.',
          retryAt: new Date(recent.emailRequestedAt.getTime() + resendCooldownMs),
        }, HttpStatus.TOO_MANY_REQUESTS);
      }
      this.mail.checkConfigured();
      const data = {
        role, digest: tokenDigest, issuedById: userId,
        expiresAt: new Date(now.getTime() + invitationMinutes * 60_000),
        emailRequestedAt: now, emailStatus: InvitationEmailStatus.REQUESTED,
      };
      const invitation = previous ? await tx.organizationInvitation.update({
        where: { id: previous.id }, data, select: invitationSelect,
      }) : await tx.organizationInvitation.create({
        data: { organizationId, email, ...data }, select: invitationSelect,
      });
      return { invitation, name: actor.organization.name };
    });

    let emailStatus: InvitationEmailStatus = InvitationEmailStatus.SUBMITTED;
    try {
      await this.mail.send({
        to: invitation.email, purpose: 'ORGANIZATION_INVITE', token, organizationName: name,
        expiresInMinutes: invitationMinutes,
      });
    } catch {
      emailStatus = InvitationEmailStatus.FAILED;
      this.logger.error('Organization invitation email request failed');
    }
    await this.db.organizationInvitation.updateMany({
      where: { organizationId, id: invitation.id, digest: tokenDigest }, data: { emailStatus },
    });
    if (emailStatus === InvitationEmailStatus.FAILED) {
      throw new InternalServerErrorException('Invitation email request failed. You can resend it after the cooldown.');
    }
    return invitationStatus({ ...invitation, emailStatus }, new Date());
  }

  listInvitations(userId: string, organizationId: string) {
    return this.scope.read(userId, organizationId, async (tx, actor) => {
      this.scope.requireManager(actor.role);
      const invitations = await tx.organizationInvitation.findMany({
        where: { organizationId, ...(actor.role === ADMIN ? { role: MEMBER } : {}) },
        select: invitationSelect, orderBy: [{ emailRequestedAt: { sort: 'desc', nulls: 'last' } }, { id: 'asc' }],
      });
      const now = new Date();
      return invitations.map((invitation) => invitationStatus(invitation, now));
    });
  }

  async cancelInvitation(userId: string, organizationId: string, invitationId: string) {
    await this.scope.manage(userId, organizationId, async (tx, actor) => {
      const invitation = await tx.organizationInvitation.findFirst({
        where: { id: invitationId, organizationId, ...(actor.role === ADMIN ? { role: MEMBER } : {}) },
      });
      if (!invitation) throw new NotFoundException('Invitation not found');
      if (invitation.revokedAt) return;
      if (invitation.acceptedAt) throw new ConflictException('This invitation has already been accepted');
      await tx.organizationInvitation.update({
        where: { id: invitation.id }, data: { revokedAt: new Date() },
      });
    });
  }

  async acceptInvitation(userId: string, token: string) {
    const tokenDigest = digest(token);
    const { membership, joined } = await this.db.$transaction(async (tx) => {
      const user = await this.verifiedUser(tx, userId);
      const candidate = await tx.organizationInvitation.findUnique({
        where: { digest: tokenDigest, email: user.email },
      });
      if (!candidate) throw new NotFoundException('Invitation not found');
      const { organizationId } = candidate;
      await this.scope.lock(tx, organizationId);
      const invitation = requireUsableInvitation(await tx.organizationInvitation.findUnique({
        where: { digest: tokenDigest, organizationId, email: user.email },
      }), new Date());
      const issuer = await this.scope.membership(tx, invitation.issuedById, organizationId);
      if (!canManage(issuer.role, invitation.role)) throw new NotFoundException('Invitation not found');

      const where = { organizationId_userId: { organizationId, userId } };
      const existing = await tx.organizationMember.findUnique({ where, select: { organizationId: true, role: true } });
      if (!existing) await this.entitlements.assertAvailable(tx, issuer.organization, 'activeMembers');

      const now = new Date();
      const used = await tx.organizationInvitation.updateMany({
        where: { digest: tokenDigest, organizationId, email: user.email, ...openInvitation, expiresAt: { gt: now } },
        data: { acceptedAt: now },
      });
      if (!used.count) throw new NotFoundException('Invitation not found');
      if (existing) return { membership: existing, joined: false };
      const membership = await tx.organizationMember.create({
        data: { organizationId, userId, role: invitation.role }, select: { organizationId: true, role: true },
      });
      return { membership, joined: true };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
    if (joined) this.telemetry.record('invitation_accepted', { organizationId: membership.organizationId });
    return membership;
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
