import { Controller, Get, Param, Query, UseGuards, UsePipes, ValidationPipe } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ThrottlerGuard } from '@nestjs/throttler';
import { ActorId, OrganizationAccessGuard } from '../organizations/organization-access.guard';
import { OrganizationPath } from '../projects/project.dto';
import { AnalyticsQuery } from './analytics.dto';
import { AnalyticsService } from './analytics.service';

@ApiTags('analytics')
@ApiBearerAuth()
@Controller('organizations/:orgId/analytics')
@UseGuards(ThrottlerGuard, OrganizationAccessGuard)
@UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
export class AnalyticsController {
  constructor(private readonly analytics: AnalyticsService) {}

  @Get()
  @ApiOperation({ summary: 'Read task completion, overdue work, workload, and progress metrics' })
  report(@ActorId() actor: string, @Param() path: OrganizationPath, @Query() filters: AnalyticsQuery) {
    return this.analytics.report(actor, path.orgId, filters);
  }
}
