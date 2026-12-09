import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { RedisHealth } from '../jobs/redis';
import { HealthService } from './health.service';

@ApiTags('health')
@Controller('health')
export class HealthController {
  constructor(private readonly healthService: HealthService, private readonly redis: RedisHealth) {}

  @Get('ready')
  @ApiOperation({ summary: 'Check PostgreSQL and Redis readiness' })
  async ready() {
    const [postgres, redis] = await Promise.all([
      dependencyState(() => this.healthService.check()),
      dependencyState(() => this.redis.ping()),
    ]);
    if (postgres === 'down' || redis === 'down') {
      throw new ServiceUnavailableException({ status: 'unavailable', postgres, redis });
    }
    return { status: 'ok', postgres, redis };
  }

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


async function dependencyState(check: () => Promise<unknown>) {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      check(),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Readiness timeout')), 2000); }),
    ]);
    return 'up';
  } catch {
    return 'down';
  } finally {
    clearTimeout(timer);
  }
}
