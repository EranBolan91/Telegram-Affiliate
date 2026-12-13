import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';

async function bootstrap() {
  // A background worker: no HTTP server needed.
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['log', 'warn', 'error', ...(process.env.DEBUG ? (['debug'] as const) : [])],
  });
  app.enableShutdownHooks();
}

void bootstrap();
