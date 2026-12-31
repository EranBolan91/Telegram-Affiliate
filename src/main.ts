import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';

async function bootstrap() {
  // A background worker: no HTTP server needed.
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['log', 'warn', 'error', ...(process.env.DEBUG ? (['debug'] as const) : [])],
  });
  app.enableShutdownHooks();
}

// Exit with an error instead of idling, so Docker/pm2 shows the failure and restarts.
bootstrap().catch((e: Error) => {
  new Logger('Bootstrap').error(e.message);
  process.exit(1);
});
