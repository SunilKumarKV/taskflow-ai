import {
  Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query, UseGuards, UsePipes, ValidationPipe,
} from '@nestjs/common';
import {
  ApiBadRequestResponse, ApiBearerAuth, ApiConflictResponse, ApiCreatedResponse, ApiForbiddenResponse,
  ApiNoContentResponse, ApiNotFoundResponse, ApiOkResponse, ApiOperation, ApiTags, ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { IsNotEmpty, IsObject, IsString, IsUUID, ValidateIf } from 'class-validator';
import { ThrottlerGuard } from '@nestjs/throttler';
import { ActorId, OrganizationAccessGuard } from '../organizations/organization-access.guard';
import {
  BoardResponse, CreateProject, CreateTask, LabelPage, LabelPath, LabelResponse, MoveTask, MoveTaskResponse, OrganizationPath, PageQuery, ProjectPage,
  ProjectPath, ProjectQuery, ProjectResponse, TaskPage, TaskPath, TaskQuery, TaskResponse, UpdateProject,
  UpdateTask, WriteLabel,
} from './project.dto';
import type { TaskCsvMapping } from './task-csv';
import { ProjectsService } from './projects.service';

class TaskCsvBody {
  @IsString()
  @IsNotEmpty()
  csv!: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsObject()
  mapping?: TaskCsvMapping;
}

class ConfirmTaskCsvBody extends TaskCsvBody {
  @IsUUID('4')
  key!: string;
}

@ApiTags('projects')
@ApiBearerAuth()
@ApiBadRequestResponse({ description: 'Invalid request or task relationship' })
@ApiUnauthorizedResponse({ description: 'A valid bearer access token is required' })
@ApiForbiddenResponse({ description: 'The organization role cannot perform this action' })
@ApiNotFoundResponse({ description: 'The organization membership or scoped resource was not found' })
@Controller('organizations/:orgId/projects')
@UseGuards(ThrottlerGuard, OrganizationAccessGuard)
@UsePipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }))
export class ProjectsController {
  constructor(private readonly projects: ProjectsService) {}

  @Post()
  @ApiOperation({ summary: 'Create a project (owner or admin)' })
  @ApiCreatedResponse({ type: ProjectResponse })
  createProject(@ActorId() actor: string, @Param() path: OrganizationPath, @Body() input: CreateProject) {
    return this.projects.createProject(actor, path.orgId, input);
  }

  @Get()
  @ApiOkResponse({ type: ProjectPage })
  listProjects(@ActorId() actor: string, @Param() path: OrganizationPath, @Query() filters: ProjectQuery) {
    return this.projects.listProjects(actor, path.orgId, filters);
  }

  @Get(':projectId')
  @ApiOkResponse({ type: ProjectResponse })
  getProject(@ActorId() actor: string, @Param() path: ProjectPath) {
    return this.projects.getProject(actor, path);
  }

  @Patch(':projectId')
  @ApiOperation({ summary: 'Update a project (owner or admin)' })
  @ApiOkResponse({ type: ProjectResponse })
  updateProject(@ActorId() actor: string, @Param() path: ProjectPath, @Body() input: UpdateProject) {
    return this.projects.updateProject(actor, path, input);
  }

  @Delete(':projectId')
  @HttpCode(204)
  @ApiOperation({ summary: 'Delete a project and its tasks and labels (owner or admin)' })
  @ApiNoContentResponse()
  deleteProject(@ActorId() actor: string, @Param() path: ProjectPath) {
    return this.projects.deleteProject(actor, path);
  }

  @Get(':projectId/board')
  @ApiOperation({ summary: 'Read all task columns in board order' })
  @ApiOkResponse({ type: BoardResponse })
  getBoard(@ActorId() actor: string, @Param() path: ProjectPath) {
    return this.projects.getBoard(actor, path);
  }

  @Post(':projectId/tasks/:taskId/move')
  @HttpCode(200)
  @ApiOperation({ summary: 'Move a task to a column and position' })
  @ApiConflictResponse({ description: 'The board changed. Reload it before retrying the move.' })
  @ApiOkResponse({ type: MoveTaskResponse })
  moveTask(@ActorId() actor: string, @Param() path: TaskPath, @Body() input: MoveTask) {
    return this.projects.moveTask(actor, path, input);
  }

  @Post(':projectId/tasks')
  @ApiCreatedResponse({ type: TaskResponse })
  createTask(@ActorId() actor: string, @Param() path: ProjectPath, @Body() input: CreateTask) {
    return this.projects.createTask(actor, path, input);
  }

  @Post(':projectId/tasks/import/preview')
  @HttpCode(200)
  @ApiOperation({ summary: 'Validate CSV task rows without saving them' })
  previewImport(@ActorId() actor: string, @Param() path: ProjectPath, @Body() { csv, mapping }: TaskCsvBody) {
    return this.projects.previewTaskImport(actor, path, csv, mapping);
  }

  @Post(':projectId/tasks/import')
  @HttpCode(200)
  @ApiOperation({ summary: 'Validate and atomically import CSV tasks with an idempotency key' })
  confirmImport(@ActorId() actor: string, @Param() path: ProjectPath, @Body() { csv, key, mapping }: ConfirmTaskCsvBody) {
    return this.projects.importTasks(actor, path, csv, key, mapping);
  }

  @Get(':projectId/tasks')
  @ApiOkResponse({ type: TaskPage })
  listTasks(@ActorId() actor: string, @Param() path: ProjectPath, @Query() filters: TaskQuery) {
    return this.projects.listTasks(actor, path, filters);
  }

  @Get(':projectId/tasks/:taskId')
  @ApiOkResponse({ type: TaskResponse })
  getTask(@ActorId() actor: string, @Param() path: TaskPath) {
    return this.projects.getTask(actor, path);
  }

  @Patch(':projectId/tasks/:taskId')
  @ApiOperation({ summary: 'Update a task', description: 'Supplied assignee and label arrays replace the existing assignments.' })
  @ApiOkResponse({ type: TaskResponse })
  updateTask(@ActorId() actor: string, @Param() path: TaskPath, @Body() input: UpdateTask) {
    return this.projects.updateTask(actor, path, input);
  }

  @Delete(':projectId/tasks/:taskId')
  @HttpCode(204)
  @ApiOperation({ summary: 'Delete a task (owner or admin)' })
  @ApiConflictResponse({ description: 'The task still has subtasks' })
  @ApiNoContentResponse()
  deleteTask(@ActorId() actor: string, @Param() path: TaskPath) {
    return this.projects.deleteTask(actor, path);
  }

  @Get(':projectId/labels')
  @ApiOkResponse({ type: LabelPage })
  listLabels(@ActorId() actor: string, @Param() path: ProjectPath, @Query() pagination: PageQuery) {
    return this.projects.listLabels(actor, path, pagination);
  }

  @Post(':projectId/labels')
  @ApiOperation({ summary: 'Create a project label (owner or admin)' })
  @ApiCreatedResponse({ type: LabelResponse })
  @ApiConflictResponse({ description: 'The name is already used by a label in this project' })
  createLabel(@ActorId() actor: string, @Param() path: ProjectPath, @Body() input: WriteLabel) {
    return this.projects.createLabel(actor, path, input.name);
  }

  @Get(':projectId/labels/:labelId')
  @ApiOkResponse({ type: LabelResponse })
  getLabel(@ActorId() actor: string, @Param() path: LabelPath) {
    return this.projects.getLabel(actor, path);
  }

  @Patch(':projectId/labels/:labelId')
  @ApiOperation({ summary: 'Rename a project label (owner or admin)' })
  @ApiOkResponse({ type: LabelResponse })
  @ApiConflictResponse({ description: 'The name is already used by a label in this project' })
  updateLabel(@ActorId() actor: string, @Param() path: LabelPath, @Body() input: WriteLabel) {
    return this.projects.updateLabel(actor, path, input.name);
  }

  @Delete(':projectId/labels/:labelId')
  @HttpCode(204)
  @ApiOperation({ summary: 'Delete a project label and remove it from tasks (owner or admin)' })
  @ApiNoContentResponse()
  deleteLabel(@ActorId() actor: string, @Param() path: LabelPath) {
    return this.projects.deleteLabel(actor, path);
  }
}
