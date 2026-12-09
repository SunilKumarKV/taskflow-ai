import { Controller, Get, HttpCode, Param, Post, Req, UseGuards, UsePipes, ValidationPipe } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ThrottlerGuard } from '@nestjs/throttler';
import type { Request } from 'express';
import { requestId } from '../../observability/telemetry';
import { ActorId, OrganizationAccessGuard } from '../../organizations/organization-access.guard';
import { ProjectPath } from '../project.dto';
import { ProjectInsightsService } from './project-insights.service';

@ApiTags('AI project insights')
@ApiBearerAuth()
@Controller('organizations/:orgId/projects/:projectId/ai/insights')
@UseGuards(ThrottlerGuard, OrganizationAccessGuard)
@UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
export class ProjectInsightsController {
  constructor(private readonly insights: ProjectInsightsService) {}

  @Get()
  @ApiOperation({ summary: 'Read authoritative progress metrics and the current project revision' })
  facts(@ActorId() actor: string, @Param() path: ProjectPath) {
    return this.insights.facts(actor, path);
  }

  @Post()
  @HttpCode(202)
  @ApiOperation({ summary: 'Queue a project report for human review' })
  generate(@ActorId() actor: string, @Param() path: ProjectPath, @Req() request: Request) {
    return this.insights.generate(actor, path, requestId(request));
  }
}
