import { json, urlencoded, static as serveStatic, NextFunction, Request, Response } from 'express';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { ValidationPipe } from '@nestjs/common';
import { HttpExceptionFilter } from './common/filters/http-exception.filter';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { MobileUploadService } from './mobile/content/mobile-upload.service';

export function buildAllowedOrigins(): string[] {
  const isProd = process.env.NODE_ENV === 'production';
  const base = [
    'https://farmerssupportgroup.com',
    'https://www.farmerssupportgroup.com',
    'https://nfsg-frontend.vercel.app',
    ...(process.env.FRONTEND_URL
      ? process.env.FRONTEND_URL.split(',')
          .map((u) => u.trim())
          .filter(Boolean)
      : []),
  ];
  if (!isProd) {
    base.push('http://localhost:5173', 'http://localhost:5174', 'http://localhost:8081', 'http://127.0.0.1:5173');
  }
  return Array.from(new Set(base));
}

export function isAllowedOrigin(origin: string | undefined, allowedOrigins: string[]): boolean {
  if (!origin) return true; // Mobile native clients & server-to-server requests have no browser Origin
  if (allowedOrigins.includes(origin)) return true;
  if (process.env.NODE_ENV !== 'production' && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)) {
    return true;
  }
  return false;
}

async function bootstrap() {
  const app = await NestFactory.create(AppModule);

  // Remove framework fingerprint header
  app.getHttpAdapter().getInstance().disable('x-powered-by');

  // Security headers middleware
  const isProd = process.env.NODE_ENV === 'production';
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-DNS-Prefetch-Control', 'off');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (isProd) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  });

  // Strict per-route body size limits (25mb only for bulk upload; 2mb default to prevent memory DoS)
  app.use('/api/admin/farmers/bulk-upload', json({ limit: '25mb' }));
  app.use(json({ limit: '2mb' }));
  app.use(urlencoded({ limit: '2mb', extended: true }));

  // Global prefix
  app.setGlobalPrefix('api');

  // Strict CORS allowlist (never reflect arbitrary untrusted origins with credentials)
  const allowedOrigins = buildAllowedOrigins();
  app.enableCors({
    origin: (origin, callback) => {
      if (isAllowedOrigin(origin, allowedOrigins)) {
        return callback(null, true);
      }
      return callback(null, false);
    },
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'PUT', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'Accept'],
    credentials: true,
  });

  // Global validation pipe
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: false,
      transform: true,
    }),
  );

  // Global exception filter
  app.useGlobalFilters(new HttpExceptionFilter());

  // Swagger docs only in non-production or when explicitly enabled
  if (!isProd || process.env.ENABLE_SWAGGER === 'true') {
    const config = new DocumentBuilder()
      .setTitle('NFSG API')
      .setDescription('Nigerian Farmers Support Group (NFSG) Backend REST API')
      .setVersion('1.0')
      .addBearerAuth(
        {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
          name: 'JWT',
          description: 'Enter your JWT token',
          in: 'header',
        },
        'JWT-auth',
      )
      .build();

    const document = SwaggerModule.createDocument(app, config);
    SwaggerModule.setup('docs', app, document);
  }

  if (process.env.MOBILE_UPLOAD_DRIVER === 'local' && !isProd) {
    app.use('/mobile-files', serveStatic(MobileUploadService.localDir()));
  }

  const port = process.env.PORT || 3001;
  await app.listen(port, '0.0.0.0');
  console.log(`\nNFSG API running on http://localhost:${port}/api`);
}

if (require.main === module) {
  bootstrap();
}
