
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { bodyParsers } from './http-parsers';
import { AppModule } from './module';
import { ApiErrors } from './api-errors';
import { AuthService } from './auth/auth.service';
import { existsSync } from 'node:fs';

if (existsSync('.env')) process.loadEnvFile('.env');

async function bootstrap() {
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
    throw new Error('JWT_SECRET must be at least 32 characters');
  }

  if (!process.env.DATABASE_URL) {
    throw new Error('DATABASE_URL missing');
  }

  const app = await NestFactory.create(AppModule, {
    bodyParser: false,
  });
  await app.get(AuthService).assertExtensionsReady();
  const proxyHops = Number(process.env.AUTH_TRUST_PROXY_HOPS || 0);
  if (!Number.isInteger(proxyHops) || proxyHops < 0 || proxyHops > 2) throw new Error('AUTH_TRUST_PROXY_HOPS must be 0, 1 or 2');
  app.getHttpAdapter().getInstance().set('trust proxy', proxyHops || false);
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
  console.error(err);
  process.exit(1);
});
