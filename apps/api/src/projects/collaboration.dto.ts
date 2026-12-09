import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { ArrayMaxSize, ArrayUnique, IsArray, IsIn, IsOptional, IsString, IsUUID, Length, NotContains } from 'class-validator';
import { OrganizationPath, PageQuery } from './project.dto';

export class CreateComment {
  @ApiProperty({ format: 'uuid', description: 'Reuse this UUID when retrying the same submission' })
  @Transform(({ value }) => typeof value === 'string' ? value.toLowerCase() : value)
  @IsUUID('4')
  requestId!: string;

  @ApiProperty({ minLength: 1, maxLength: 4000 })
  @Transform(({ value }) => typeof value === 'string' ? value.trim() : value)
  @IsString()
  @Length(1, 4000)
  @NotContains(String.fromCharCode(0))
  body!: string;

  @ApiPropertyOptional({ type: 'array', items: { type: 'string', format: 'uuid' }, maxItems: 25, uniqueItems: true })
  @Transform(({ value }) => Array.isArray(value) ?
    value.map((item: unknown) => typeof item === 'string' ? item.toLowerCase() : item) : value)
  @IsArray()
  @ArrayMaxSize(25)
  @ArrayUnique()
  @IsUUID('4', { each: true })
  @IsOptional()
  mentionIds?: string[];
}

export class NotificationPath extends OrganizationPath {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  notificationId!: string;
}

export class NotificationQuery extends PageQuery {
  @ApiPropertyOptional({ enum: ['true', 'false'] })
  @IsIn(['true', 'false'])
  @IsOptional()
  unread?: 'true' | 'false';
}
