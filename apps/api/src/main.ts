import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { Telemetry } from './observability/telemetry';
import { AppModule } from './app.module';
import { startApi } from './start-api';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
  await startApi(app);
}

void bootstrap().catch(async () => {
  const telemetry = new Telemetry(new ConfigService());
  telemetry.record('startup_failed', { code: 'BOOTSTRAP' }, 'error');
  await telemetry.onApplicationShutdown();
  process.exit(1);
});

