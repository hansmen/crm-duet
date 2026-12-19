import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { AppModule } from './app.module.js';
import { setupApp } from './setup-app.js';
import type { Env } from './config/env.schema.js';
import { createAppLogger } from './observability/app-logger.js';
import { logBootWarnings } from './observability/boot-checks.js';
import { installProcessHandlers } from './observability/process-handlers.js';

async function bootstrap() {
  // Logs are buffered until the configured logger exists: its format and level come from the validated environment.
  const app = await NestFactory.create(AppModule, { bufferLogs: true });
  const config = app.get(ConfigService<Env, true>);
  const logger = createAppLogger({
    NODE_ENV: config.get('NODE_ENV', { infer: true }),
    LOG_FORMAT: config.get('LOG_FORMAT', { infer: true }),
    LOG_LEVEL: config.get('LOG_LEVEL', { infer: true }),
  });
  app.useLogger(logger);
  installProcessHandlers(process, { logger, close: () => app.close(), exit: (code) => process.exit(code) });
  setupApp(app);
  logBootWarnings({ NODE_ENV: config.get('NODE_ENV', { infer: true }) }, logger);
  await app.listen(config.get('PORT', { infer: true }));
}
await bootstrap();
