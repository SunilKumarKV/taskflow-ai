import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { resolve } from 'node:path';
import { validateEnvironment } from '../config/env.validation';
import { ObservabilityModule } from '../observability/observability.module';
import { PrismaModule } from '../prisma.module';
import { ProjectsModule } from '../projects/projects.module';
import { WeeklyReminderWorker } from './weekly-reminder-worker.service';
import { AiWorkerService } from './ai-worker.service';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true, envFilePath: resolve(process.cwd(), '../../.env'), validate: validateEnvironment,
    }),
    PrismaModule, ProjectsModule, ObservabilityModule,
  ],
  providers: [AiWorkerService, WeeklyReminderWorker],
})
export class AiWorkerModule {}
