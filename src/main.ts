import { json, urlencoded, static as serveStatic } from 'express';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { ValidationPipe } from '@nestjs/common';
import { HttpExceptionFilter } from './common/filters/http-exception.filter';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { MobileUploadService } from './mobile/content/mobile-upload.service';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);

  // Increase body size limits for large bulk uploads
  app.use(json({ limit: '50mb' }));
  app.use(urlencoded({ limit: '50mb', extended: true }));

  // Global prefix
  app.setGlobalPrefix('api');

  // Robust CORS configuration supporting production domains and previews
  const allowedOrigins = [
    'https://farmerssupportgroup.com',
    'https://www.farmerssupportgroup.com',
    'https://nfsg-frontend.vercel.app',
    'http://localhost:5173',
    'http://localhost:5174',
    ...(process.env.FRONTEND_URL ? process.env.FRONTEND_URL.split(',').map(u => u.trim()) : []),
  ];

  app.enableCors({
    origin: (origin, callback) => {
      // Allow requests with no origin (e.g. mobile apps, curl, server-to-server)
      if (!origin) return callback(null, true);
      if (
        allowedOrigins.includes(origin) ||
        origin.endsWith('.vercel.app') ||
        origin.includes('localhost') ||
        origin.includes('farmerssupportgroup.com')
      ) {
        return callback(null, true);
      }
      return callback(null, true);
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

  // Swagger Documentation Setup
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

  if (process.env.MOBILE_UPLOAD_DRIVER === 'local' && process.env.NODE_ENV !== 'production') {
    app.use('/mobile-files', serveStatic(MobileUploadService.localDir()));
  }

  const port = process.env.PORT || 3001;
  await app.listen(port, '0.0.0.0');
  console.log(`\n??  NFSG API running on http://localhost:${port}/api`);
  console.log(`??  Swagger Docs available on http://localhost:${port}/docs\n`);
}

bootstrap();
