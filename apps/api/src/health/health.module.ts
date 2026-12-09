import { Module } from '@nestjs/common';
import { RedisHealth } from '../jobs/redis';
import { PrismaModule } from '../prisma.module';
import { HealthController } from './health.controller';
import { HealthService } from './health.service';

@Module({
  imports: [PrismaModule],
  controllers: [HealthController],
  providers: [HealthService, RedisHealth],
})
export class HealthModule {}

