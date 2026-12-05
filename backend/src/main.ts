
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { bodyParsers } from './http-parsers';
import { AppModule } from './module';
import { ApiErrors } from './api-errors';
import { AuthService } from './auth/auth.service';
import { existsSync } from 'node:fs';
import { SafeStartupLogger, startupError } from './startup-logging';
import { configureProxyTrust } from './http-proxy';

async function bootstrap() {
  if (existsSync('.env')) process.loadEnvFile('.env');
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
    throw Object.assign(new Error('Invalid startup configuration'),{code:'CONFIG_JWT_SECRET'});
  }

  if (!process.env.DATABASE_URL) {
    throw Object.assign(new Error('Invalid startup configuration'),{code:'CONFIG_DATABASE_URL'});
  }

  const app = await NestFactory.create(AppModule, {
    bodyParser: false,
    abortOnError: false,
    logger: new SafeStartupLogger(),
  });
  await app.get(AuthService).assertExtensionsReady();
  configureProxyTrust(app.getHttpAdapter().getInstance());
  app.getHttpAdapter().getInstance().disable('x-powered-by');

  app.use(bodyParsers());

  app.setGlobalPrefix('api');
  app.useGlobalFilters(new ApiErrors());
  app.enableShutdownHooks();

  const port = Number(process.env.PORT || 4000);
  await app.listen(port, '0.0.0.0');

  console.log(`API listening on port ${port}`);
}

bootstrap().catch((err) => {
  console.error(JSON.stringify(startupError(err)));
  process.exit(1);
});
