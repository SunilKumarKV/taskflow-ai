import { Controller, Get, Param, UseGuards, UsePipes, ValidationPipe } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ThrottlerGuard } from '@nestjs/throttler';
import { ActorId, OrganizationAccessGuard } from '../../organizations/organization-access.guard';
import { AiRequestPath } from './ai-tasks.dto';
import { AiRequestsService } from './ai-requests.service';

@ApiTags('AI jobs')
@ApiBearerAuth()
@Controller('organizations/:orgId/projects/:projectId/ai/jobs')
@UseGuards(ThrottlerGuard, OrganizationAccessGuard)
@UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
export class AiJobsController {
  constructor(private readonly requests: AiRequestsService) {}

  @Get(':requestId')
  @ApiOperation({ summary: 'Read the status and result of your AI job' })
  status(@ActorId() actor: string, @Param() path: AiRequestPath) {
    return this.requests.status(actor, path, path.requestId);
  }
}
