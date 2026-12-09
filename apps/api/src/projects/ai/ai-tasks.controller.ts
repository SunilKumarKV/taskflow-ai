import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, UseGuards, UsePipes, ValidationPipe } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ThrottlerGuard } from '@nestjs/throttler';
import type { Request } from 'express';
import { requestId } from '../../observability/telemetry';
import { ActorId, OrganizationAccessGuard } from '../../organizations/organization-access.guard';
import { PageQuery, ProjectPath } from '../project.dto';
import { AiRequestPath, ApproveTaskDrafts, GenerateTaskDrafts } from './ai-tasks.dto';
import { AiTasksService } from './ai-tasks.service';

@ApiTags('AI task drafts')
@ApiBearerAuth()
@Controller('organizations/:orgId/projects/:projectId/ai/task-drafts')
@UseGuards(ThrottlerGuard, OrganizationAccessGuard)
@UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
export class AiTasksController {
  constructor(private readonly ai: AiTasksService) {}

  @Post()
  @HttpCode(202)
  @ApiOperation({ summary: 'Queue a temporary preview of suggested tasks' })
  generate(@ActorId() actor: string, @Param() path: ProjectPath, @Body() input: GenerateTaskDrafts, @Req() request: Request) {
    return this.ai.generate(actor, path, input.description, requestId(request));
  }

  @Get()
  @ApiOperation({ summary: 'List generation metadata for the project' })
  history(@ActorId() actor: string, @Param() path: ProjectPath, @Query() page: PageQuery) {
    return this.ai.history(actor, path, page);
  }

  @Post(':requestId/approve')
  @ApiOperation({ summary: 'Save the selected and edited drafts as project tasks' })
  approve(@ActorId() actor: string, @Param() path: AiRequestPath, @Body() input: ApproveTaskDrafts) {
    return this.ai.approve(actor, path, input.drafts);
  }
}
