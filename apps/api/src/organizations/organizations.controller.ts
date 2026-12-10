import {
  BadRequestException, Body, Controller, Delete,
  Get, HttpCode, Param, Patch, Post, Put, UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import { OrganizationRole } from '@prisma/client';
import { ActorId, OrganizationAccessGuard } from './organization-access.guard';
import { emailFrom, field, tokenFormat } from '../request-fields';
import { OrganizationsService } from './organizations.service';

function nameFrom(body: unknown) {
  const name = field(body, 'name').trim();
  if (!name || name.length > 100 || /\p{Cc}/u.test(name)) {
    throw new BadRequestException('Name must be 1 to 100 characters and contain no control characters');
  }
  return name;
}

function roleFrom(body: unknown) {
  const role = field(body, 'role');
  if (role !== OrganizationRole.OWNER && role !== OrganizationRole.ADMIN && role !== OrganizationRole.MEMBER) {
    throw new BadRequestException('Invalid organization role');
  }
  return role;
}

@ApiTags('organizations')
@ApiBearerAuth()
@Controller('organizations')
@UseGuards(ThrottlerGuard, OrganizationAccessGuard)
export class OrganizationsController {
  constructor(private readonly organizations: OrganizationsService) {}

  @Post()
  create(@ActorId() actor: string, @Body() body: unknown) {
    return this.organizations.create(actor, nameFrom(body));
  }

  @Get()
  list(@ActorId() actor: string) {
    return this.organizations.list(actor);
  }

  @Post('invitations/accept')
  @HttpCode(200)
  @Throttle({ default: { ttl: 60_000, limit: 15 } })
  acceptInvitation(@ActorId() actor: string, @Body() body: unknown) {
    const token = field(body, 'token');
    if (!tokenFormat.test(token)) throw new BadRequestException('Invalid invitation code');
    return this.organizations.acceptInvitation(actor, token);
  }

  @Get(':orgId')
  get(@ActorId() actor: string, @Param('orgId') org: string) {
    return this.organizations.get(actor, org);
  }

  @Get(':orgId/onboarding')
  onboarding(@ActorId() actor: string, @Param('orgId') org: string) {
    return this.organizations.onboarding(actor, org);
  }

  @Patch(':orgId')
  rename(@ActorId() actor: string, @Param('orgId') org: string, @Body() body: unknown) {
    return this.organizations.rename(actor, org, nameFrom(body));
  }

  @Patch(':orgId/timezone')
  timezone(@ActorId() actor: string, @Param('orgId') org: string, @Body() body: unknown) {
    const timezone = field(body, 'timezone').trim();
    if (!/^[A-Za-z_][A-Za-z0-9_+/-]{0,79}$/.test(timezone)) throw new BadRequestException('Enter an IANA timezone');
    try {
      new Intl.DateTimeFormat('en', { timeZone: timezone });
    } catch {
      throw new BadRequestException('Enter an IANA timezone');
    }
    return this.organizations.setTimezone(actor, org, timezone);
  }

  @Get(':orgId/members')
  listMembers(@ActorId() actor: string, @Param('orgId') org: string) {
    return this.organizations.listMembers(actor, org);
  }

  @Patch(':orgId/members/:userId')
  changeRole(@ActorId() actor: string, @Param('orgId') org: string, @Param('userId') user: string, @Body() body: unknown) {
    return this.organizations.changeRole(actor, org, user, roleFrom(body));
  }

  @Delete(':orgId/members/:userId')
  @HttpCode(204)
  removeMember(@ActorId() actor: string, @Param('orgId') org: string, @Param('userId') user: string) {
    return this.organizations.removeMember(actor, org, user);
  }

  @Post(':orgId/workspaces')
  createWorkspace(@ActorId() actor: string, @Param('orgId') org: string, @Body() body: unknown) {
    return this.organizations.createWorkspace(actor, org, nameFrom(body));
  }

  @Get(':orgId/workspaces/:workspaceId')
  getWorkspace(@ActorId() actor: string, @Param('orgId') org: string, @Param('workspaceId') workspace: string) {
    return this.organizations.getWorkspace(actor, org, workspace);
  }

  @Patch(':orgId/workspaces/:workspaceId')
  renameWorkspace(
    @ActorId() actor: string, @Param('orgId') org: string, @Param('workspaceId') workspace: string, @Body() body: unknown,
  ) {
    return this.organizations.renameWorkspace(actor, org, workspace, nameFrom(body));
  }

  @Delete(':orgId/workspaces/:workspaceId')
  @HttpCode(204)
  deleteWorkspace(@ActorId() actor: string, @Param('orgId') org: string, @Param('workspaceId') workspace: string) {
    return this.organizations.deleteWorkspace(actor, org, workspace);
  }

  @Post(':orgId/workspaces/:workspaceId/teams')
  createTeam(
    @ActorId() actor: string, @Param('orgId') org: string, @Param('workspaceId') workspace: string, @Body() body: unknown,
  ) {
    return this.organizations.createTeam(actor, org, workspace, nameFrom(body));
  }

  @Get(':orgId/workspaces/:workspaceId/teams/:teamId')
  getTeam(
    @ActorId() actor: string, @Param('orgId') org: string, @Param('workspaceId') workspace: string, @Param('teamId') team: string,
  ) {
    return this.organizations.getTeam(actor, org, workspace, team);
  }

  @Patch(':orgId/workspaces/:workspaceId/teams/:teamId')
  renameTeam(
    @ActorId() actor: string, @Param('orgId') org: string, @Param('workspaceId') workspace: string,
    @Param('teamId') team: string, @Body() body: unknown,
  ) {
    return this.organizations.renameTeam(actor, org, workspace, team, nameFrom(body));
  }

  @Delete(':orgId/workspaces/:workspaceId/teams/:teamId')
  @HttpCode(204)
  deleteTeam(
    @ActorId() actor: string, @Param('orgId') org: string, @Param('workspaceId') workspace: string, @Param('teamId') team: string,
  ) {
    return this.organizations.deleteTeam(actor, org, workspace, team);
  }

  @Put(':orgId/workspaces/:workspaceId/teams/:teamId/members/:userId')
  @HttpCode(204)
  assignTeamMember(
    @ActorId() actor: string, @Param('orgId') org: string, @Param('workspaceId') workspace: string,
    @Param('teamId') team: string, @Param('userId') user: string,
  ) {
    return this.organizations.assignTeamMember(actor, org, workspace, team, user);
  }

  @Delete(':orgId/workspaces/:workspaceId/teams/:teamId/members/:userId')
  @HttpCode(204)
  removeTeamMember(
    @ActorId() actor: string, @Param('orgId') org: string, @Param('workspaceId') workspace: string,
    @Param('teamId') team: string, @Param('userId') user: string,
  ) {
    return this.organizations.removeTeamMember(actor, org, workspace, team, user);
  }

  @Post(':orgId/invitations')
  @Throttle({ default: { ttl: 60_000, limit: 10 } })
  invite(@ActorId() actor: string, @Param('orgId') org: string, @Body() body: unknown) {
    const role = roleFrom(body);
    if (role === OrganizationRole.OWNER) throw new BadRequestException('Owner invitations are unsupported');
    return this.organizations.invite(actor, org, emailFrom(body), role);
  }

  @Get(':orgId/invitations')
  listInvitations(@ActorId() actor: string, @Param('orgId') org: string) {
    return this.organizations.listInvitations(actor, org);
  }

  @Post(':orgId/invitations/:invitationId/resend')
  @HttpCode(200)
  resendInvitation(@ActorId() actor: string, @Param('orgId') org: string, @Param('invitationId') invitation: string) {
    return this.organizations.resendInvitation(actor, org, invitation);
  }

  @Delete(':orgId/invitations/:invitationId')
  @HttpCode(204)
  cancelInvitation(@ActorId() actor: string, @Param('orgId') org: string, @Param('invitationId') invitation: string) {
    return this.organizations.cancelInvitation(actor, org, invitation);
  }
}
