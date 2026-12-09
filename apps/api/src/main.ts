import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { HttpErrorsFilter } from './observability/http-errors.filter';
import { Telemetry } from './observability/telemetry';
import { AppModule } from './app.module';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
  const config = app.get(ConfigService);
  const telemetry = app.get(Telemetry);
  app.enableShutdownHooks();
  app.use((_request: Request, response: Response, next: NextFunction) => {
    response.setHeader('X-Request-Id', randomUUID());
    next();
  });
  app.useGlobalFilters(new HttpErrorsFilter(telemetry));
  app.enableCors({
    origin: config.getOrThrow<string>('FRONTEND_ORIGIN'),
    credentials: true,
  });

  const openApiConfig = new DocumentBuilder()
    .setTitle('TaskFlow AI API')
    .setDescription('TaskFlow AI service API')
    .setVersion('1.0')
    .addTag('health')
    .addTag('auth')
    .addTag('organizations')
    .addTag('projects')
    .addBearerAuth()
    .build();
  const openApiDocument = SwaggerModule.createDocument(app, openApiConfig);
  SwaggerModule.setup('docs', app, openApiDocument);

  await app.listen(config.getOrThrow<number>('PORT'));
  telemetry.record('api_started');
}

void bootstrap().catch(async () => {
  const telemetry = new Telemetry(new ConfigService());
  telemetry.record('startup_failed', { code: 'BOOTSTRAP' }, 'error');
  await telemetry.onApplicationShutdown();
  process.exit(1);
});

