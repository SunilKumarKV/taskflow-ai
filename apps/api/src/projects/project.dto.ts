import { Transform } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { TaskPriority, TaskStatus } from '@prisma/client';
import {
  ArrayMaxSize, ArrayUnique, IsArray, IsEnum, IsInt, IsISO8601, IsOptional, IsString, IsUUID,
  Length, Matches, Max, MaxLength, Min, NotContains, ValidateIf,
} from 'class-validator';

function Trim() {
  return Transform(({ value }) => typeof value === 'string' ? value.trim() : value);
}

function DecimalInteger() {
  return Transform(({ value }) =>
    typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value);
}

function Timestamp() {
  return (target: object, property: string) => {
    IsISO8601({ strict: true, strictSeparator: true })(target, property);
    Matches(/T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/)(target, property);
  };
}

export class OrganizationPath {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  orgId!: string;
}

export class ProjectPath extends OrganizationPath {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  projectId!: string;
}

export class TaskPath extends ProjectPath {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  taskId!: string;
}

export class LabelPath extends ProjectPath {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  labelId!: string;
}

export class PageQuery {
  @ApiPropertyOptional({ type: 'integer', minimum: 1, maximum: 100, default: 25 })
  @DecimalInteger()
  @IsInt()
  @Min(1)
  @Max(100)
  @IsOptional()
  limit = 25;

  @ApiPropertyOptional({ type: 'integer', minimum: 0, maximum: 100000, default: 0 })
  @DecimalInteger()
  @IsInt()
  @Min(0)
  @Max(100000)
  @IsOptional()
  offset = 0;
}

export class ProjectQuery extends PageQuery {
  @ApiPropertyOptional({ maxLength: 100, description: 'Case-insensitive name search' })
  @Trim()
  @IsString()
  @Length(1, 100)
  @Matches(/^[^\p{Cc}]+$/u)
  @IsOptional()
  q?: string;
}

export class TaskQuery extends PageQuery {
  @ApiPropertyOptional({ enum: TaskStatus, enumName: 'TaskStatus' })
  @IsEnum(TaskStatus)
  @IsOptional()
  status?: TaskStatus;

  @ApiPropertyOptional({ enum: TaskPriority, enumName: 'TaskPriority' })
  @IsEnum(TaskPriority)
  @IsOptional()
  priority?: TaskPriority;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsUUID('4')
  @IsOptional()
  assigneeId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsUUID('4')
  @IsOptional()
  labelId?: string;

  @ApiPropertyOptional({ description: 'Parent task UUID or root for top-level tasks' })
  @ValidateIf((_, value) => value !== undefined && value !== 'root')
  @IsUUID('4')
  parentId?: string;

  @ApiPropertyOptional({ format: 'date-time', description: 'Inclusive deadline lower bound' })
  @Timestamp()
  @IsOptional()
  dueFrom?: string;

  @ApiPropertyOptional({ format: 'date-time', description: 'Inclusive deadline upper bound' })
  @Timestamp()
  @IsOptional()
  dueTo?: string;
}

export class CreateProject {
  @ApiProperty({ minLength: 1, maxLength: 100 })
  @Trim()
  @IsString()
  @Length(1, 100)
  @Matches(/^[^\p{Cc}]+$/u)
  name!: string;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 5000 })
  @IsString()
  @MaxLength(5000)
  @NotContains(String.fromCharCode(0))
  @IsOptional()
  description?: string | null;
}

export class UpdateProject extends PartialType(CreateProject, { skipNullProperties: false }) {}

export class CreateTask {
  @ApiProperty({ minLength: 1, maxLength: 200 })
  @Trim()
  @IsString()
  @Length(1, 200)
  @Matches(/^[^\p{Cc}]+$/u)
  title!: string;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 5000 })
  @IsString()
  @MaxLength(5000)
  @NotContains(String.fromCharCode(0))
  @IsOptional()
  description?: string | null;

  @ApiPropertyOptional({ enum: TaskStatus, enumName: 'TaskStatus', default: TaskStatus.TODO })
  @ValidateIf((_, value) => value !== undefined)
  @IsEnum(TaskStatus)
  status?: TaskStatus;

  @ApiPropertyOptional({ enum: TaskPriority, enumName: 'TaskPriority', default: TaskPriority.MEDIUM })
  @ValidateIf((_, value) => value !== undefined)
  @IsEnum(TaskPriority)
  priority?: TaskPriority;

  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true })
  @Timestamp()
  @IsOptional()
  deadline?: string | null;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  @IsUUID('4')
  @IsOptional()
  parentId?: string | null;

  @ApiPropertyOptional({ type: 'array', items: { type: 'string', format: 'uuid' }, maxItems: 100, uniqueItems: true })
  @ValidateIf((_, value) => value !== undefined)
  @IsArray()
  @ArrayMaxSize(100)
  @ArrayUnique()
  @IsUUID('4', { each: true })
  assigneeIds?: string[];

  @ApiPropertyOptional({ type: 'array', items: { type: 'string', format: 'uuid' }, maxItems: 100, uniqueItems: true })
  @ValidateIf((_, value) => value !== undefined)
  @IsArray()
  @ArrayMaxSize(100)
  @ArrayUnique()
  @IsUUID('4', { each: true })
  labelIds?: string[];
}

export class UpdateTask extends PartialType(CreateTask, { skipNullProperties: false }) {}

export class WriteLabel {
  @ApiProperty({ minLength: 1, maxLength: 50 })
  @Trim()
  @IsString()
  @Length(1, 50)
  @Matches(/^[^\p{Cc}]+$/u)
  name!: string;
}

class OrganizationResource {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  organizationId!: string;
}

class TimedResource extends OrganizationResource {
  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: Date;

  @ApiProperty({ type: String, format: 'date-time' })
  updatedAt!: Date;
}

export class ProjectResponse extends TimedResource {
  @ApiProperty({ type: 'integer', minimum: 0 })
  boardVersion!: number;

  @ApiProperty()
  name!: string;

  @ApiProperty({ type: String, nullable: true })
  description!: string | null;
}

export class LabelResponse extends OrganizationResource {
  @ApiProperty({ format: 'uuid' })
  projectId!: string;

  @ApiProperty()
  name!: string;
}

export class TaskResponse extends TimedResource {
  @ApiProperty({ type: 'integer', minimum: 0, description: 'Zero-based position within the status column' })
  position!: number;

  @ApiProperty({ format: 'uuid' })
  projectId!: string;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  parentId!: string | null;

  @ApiProperty()
  title!: string;

  @ApiProperty({ type: String, nullable: true })
  description!: string | null;

  @ApiProperty({ enum: TaskStatus, enumName: 'TaskStatus' })
  status!: TaskStatus;

  @ApiProperty({ enum: TaskPriority, enumName: 'TaskPriority' })
  priority!: TaskPriority;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  deadline!: Date | null;

  @ApiProperty({ type: 'array', items: { type: 'string', format: 'uuid' } })
  assigneeIds!: string[];

  @ApiProperty({ type: 'array', items: { type: 'string', format: 'uuid' } })
  labelIds!: string[];
}

class PageResponse {
  @ApiProperty({ type: 'integer' })
  total!: number;

  @ApiProperty({ type: 'integer' })
  limit!: number;

  @ApiProperty({ type: 'integer' })
  offset!: number;
}

export class ProjectPage extends PageResponse {
  @ApiProperty({ type: [ProjectResponse] })
  items!: ProjectResponse[];
}

export class TaskPage extends PageResponse {
  @ApiProperty({ type: [TaskResponse] })
  items!: TaskResponse[];
}

export class LabelPage extends PageResponse {
  @ApiProperty({ type: [LabelResponse] })
  items!: LabelResponse[];
}

export class MoveTask {
  @ApiProperty({ enum: TaskStatus, enumName: 'TaskStatus' })
  @IsEnum(TaskStatus)
  status!: TaskStatus;

  @ApiProperty({ type: 'integer', minimum: 0, description: 'Destination index after removing the task from its source column' })
  @IsInt()
  @Min(0)
  @Max(2147483647)
  position!: number;

  @ApiProperty({ type: 'integer', minimum: 0, description: 'Version from the most recent board response' })
  @IsInt()
  @Min(0)
  @Max(2147483647)
  expectedVersion!: number;
}

export class BoardColumn {
  @ApiProperty({ enum: TaskStatus, enumName: 'TaskStatus' })
  status!: TaskStatus;

  @ApiProperty({ type: [TaskResponse] })
  tasks!: TaskResponse[];
}

export class BoardResponse {
  @ApiProperty({ format: 'uuid' })
  projectId!: string;

  @ApiProperty({ type: 'integer', minimum: 0 })
  version!: number;

  @ApiProperty({ type: [BoardColumn] })
  columns!: BoardColumn[];
}

export class MoveTaskResponse {
  @ApiProperty({ type: 'integer', minimum: 0 })
  version!: number;

  @ApiProperty({ type: TaskResponse })
  task!: TaskResponse;
}
