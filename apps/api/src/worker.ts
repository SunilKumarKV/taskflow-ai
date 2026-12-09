import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { AiWorkerModule } from './jobs/ai-worker.module';
import { Telemetry } from './observability/telemetry';

void NestFactory.createApplicationContext(AiWorkerModule, { logger: false, abortOnError: false }).then((app) => {
  app.enableShutdownHooks();
}).catch(async () => {
  const telemetry = new Telemetry(new ConfigService());
  telemetry.record('startup_failed', { code: 'BOOTSTRAP' }, 'error');
  await telemetry.onApplicationShutdown();
  process.exit(1);
});
