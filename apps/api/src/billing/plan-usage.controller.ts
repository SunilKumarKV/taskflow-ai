import { Controller, Get, Param, ParseUUIDPipe, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ThrottlerGuard } from '@nestjs/throttler';
import { ActorId, OrganizationAccessGuard } from '../organizations/organization-access.guard';
import { OrganizationScope } from '../organizations/organization-scope';
import { EntitlementsService } from './entitlements.service';

@ApiTags('plan usage')
@ApiBearerAuth()
@Controller('organizations/:orgId/plan-usage')
@UseGuards(ThrottlerGuard, OrganizationAccessGuard)
export class PlanUsageController {
  constructor(private readonly scope: OrganizationScope, private readonly entitlements: EntitlementsService) {}

  @Get()
  @ApiOperation({ summary: 'Read organization plan and usage as an owner or admin' })
  get(@ActorId() actor: string, @Param('orgId', new ParseUUIDPipe({ version: '4' })) orgId: string) {
    return this.scope.read(actor, orgId, (tx, membership) => {
      this.scope.requireManager(membership.role);
      return this.entitlements.summary(tx, membership.organization);
    });
  }
}
