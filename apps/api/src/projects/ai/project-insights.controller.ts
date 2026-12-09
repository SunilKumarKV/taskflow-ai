import { Controller, Get, HttpCode, Param, Post, UseGuards, UsePipes, ValidationPipe } from '@nestjs/common';
import { ApiBearerAuth, ApiConflictResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ThrottlerGuard } from '@nestjs/throttler';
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
  @HttpCode(200)
  @ApiOperation({ summary: 'Generate a project report for human review' })
  @ApiConflictResponse({ description: 'Project data changed during generation.' })
  generate(@ActorId() actor: string, @Param() path: ProjectPath) {
    return this.insights.generate(actor, path);
  }
}
