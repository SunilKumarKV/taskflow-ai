import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, UseGuards, UsePipes, ValidationPipe } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { ThrottlerGuard } from '@nestjs/throttler';
import { AiRequestKind } from '@prisma/client';
import { Matches, ValidateIf } from 'class-validator';
import type { Request } from 'express';
import { requestId } from '../observability/telemetry';
import { ActorId, OrganizationAccessGuard } from '../organizations/organization-access.guard';
import { OrganizationScope } from '../organizations/organization-scope';
import { AiRequestsService } from './ai/ai-requests.service';
import { ProjectPath } from './project.dto';
import { weeklyReport } from './weekly-report';

class WeeklyReportDates {
  @ValidateIf((_object, value) => value !== undefined)
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  from?: string;

  @ValidateIf((_object, value) => value !== undefined)
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  to?: string;
}

@ApiTags('weekly client reports')
@ApiBearerAuth()
@Controller('organizations/:orgId/projects/:projectId/weekly-report')
@UseGuards(ThrottlerGuard, OrganizationAccessGuard)
@UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
export class WeeklyReportController {
  constructor(private readonly scope: OrganizationScope, private readonly requests: AiRequestsService) {}

  @Get()
  preview(@ActorId() actor: string, @Param() path: ProjectPath, @Query() dates: WeeklyReportDates) {
    return this.scope.read(actor, path.orgId, (tx, membership) =>
      weeklyReport(tx, path, dates, membership.organization.timezone));
  }

  @Post('draft')
  @HttpCode(202)
  async draft(@ActorId() actor: string, @Param() path: ProjectPath, @Body() dates: WeeklyReportDates, @Req() request: Request) {
    const { summary: { from, to } } = await this.preview(actor, path, dates);
    return this.requests.enqueue(actor, path, AiRequestKind.WEEKLY_CLIENT_REPORT, requestId(request), JSON.stringify({ from, to }));
  }
}
