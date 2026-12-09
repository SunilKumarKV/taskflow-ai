import { Body, Controller, Get, Param, Patch, Post, Query, UseGuards, UsePipes, ValidationPipe } from '@nestjs/common';
import { ApiBearerAuth, ApiConflictResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ThrottlerGuard } from '@nestjs/throttler';
import { ActorId, OrganizationAccessGuard } from '../organizations/organization-access.guard';
import { CreateComment, NotificationPath, NotificationQuery } from './collaboration.dto';
import { CollaborationService } from './collaboration.service';
import { OrganizationPath, PageQuery, ProjectPath, TaskPath } from './project.dto';

@ApiTags('collaboration')
@ApiBearerAuth()
@Controller('organizations/:orgId')
@UseGuards(ThrottlerGuard, OrganizationAccessGuard)
@UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
export class CollaborationController {
  constructor(private readonly collaboration: CollaborationService) {}

  @Get('projects/:projectId/tasks/:taskId/comments')
  listComments(@ActorId() actor: string, @Param() path: TaskPath, @Query() page: PageQuery) {
    return this.collaboration.listComments(actor, path, page);
  }

  @Post('projects/:projectId/tasks/:taskId/comments')
  @ApiOperation({ summary: 'Post a comment', description: 'Retry the same submission with the original requestId.' })
  @ApiConflictResponse({ description: 'The request ID was already used with different content.' })
  createComment(@ActorId() actor: string, @Param() path: TaskPath, @Body() input: CreateComment) {
    return this.collaboration.createComment(actor, path, input);
  }

  @Get('notifications')
  listNotifications(@ActorId() actor: string, @Param() path: OrganizationPath, @Query() page: NotificationQuery) {
    return this.collaboration.listNotifications(actor, path.orgId, page);
  }

  @Patch('notifications/:notificationId/read')
  markRead(@ActorId() actor: string, @Param() path: NotificationPath) {
    return this.collaboration.markRead(actor, path);
  }

  @Get('projects/:projectId/activity')
  listActivity(@ActorId() actor: string, @Param() path: ProjectPath, @Query() page: PageQuery) {
    return this.collaboration.listActivity(actor, path, page);
  }
}
