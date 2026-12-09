import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule);
  const config = app.get(ConfigService);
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
}

void bootstrap();

