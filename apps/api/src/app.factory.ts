import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module.js';

/**
 * One place where the app is assembled, shared by main.ts and the integration
 * tests, so tests exercise the same prefix, CORS and CSRF settings as a real
 * request.
 */
export async function createApp(): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bufferLogs: false });

  app.setGlobalPrefix('api');

  // A villa's logo is uploaded as the image itself, not wrapped in JSON. Only
  // these three types are read as bytes, and only up to 1 MB; the logo
  // service holds the real limit (512 KB) and says so in words.
  app.useBodyParser('raw', { type: ['image/png', 'image/jpeg', 'image/webp'], limit: '1mb' });

  const appUrl = process.env.APP_URL ?? 'http://localhost:3000';

  app.enableCors({
    origin: appUrl,
    // The session lives in an HttpOnly cookie, so the browser must be allowed
    // to send it cross-origin.
    credentials: true,
  });

  // Blocks state-changing requests from other origins. The staff app runs on
  // another origin than the API, so it is listed as trusted here and in the
  // session options.
  app.enableCsrfProtection({ trustedOrigins: [appUrl] });

  return app;
}
