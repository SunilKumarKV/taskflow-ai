import { Controller, Get } from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { HealthService } from './health.service';

@ApiTags('health')
@Controller('health')
export class HealthController {
  constructor(private readonly healthService: HealthService) {}

  @Get()
  @ApiOperation({ summary: 'Check API and database connectivity' })
  @ApiOkResponse({
    description: 'The database is reachable.',
    schema: { example: { status: 'ok' } },
  })
  @ApiResponse({
    status: 503,
    description: 'The database is unavailable.',
  })
  check(): Promise<{ status: 'ok' }> {
    return this.healthService.check();
  }
}

