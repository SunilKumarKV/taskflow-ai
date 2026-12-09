import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsString, IsUUID, Length, NotContains } from 'class-validator';
import { ProjectPath } from '../project.dto';

export class GenerateTaskDrafts {
  @ApiProperty({ minLength: 1, maxLength: 4000 })
  @Transform(({ value }) => typeof value === 'string' ? value.trim() : value)
  @IsString()
  @Length(1, 4000)
  @NotContains(String.fromCharCode(0))
  description!: string;
}

export class ApproveTaskDrafts {
  @ApiProperty({
    type: 'array', minItems: 1, maxItems: 10,
    items: {
      type: 'object', additionalProperties: false, required: ['title', 'description', 'priority'],
      properties: {
        title: { type: 'string', minLength: 1, maxLength: 200 },
        description: { type: 'string', maxLength: 5000 },
        priority: { type: 'string', enum: ['LOW', 'MEDIUM', 'HIGH', 'URGENT'] },
      },
    },
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(10)
  drafts!: unknown[];
}

export class AiRequestPath extends ProjectPath {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  requestId!: string;
}
