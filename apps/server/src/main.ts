import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';

async function bootstrap() {
  const port = Number(process.env.PORT ?? 3000);
  const corsOrigin = process.env.CORS_ORIGIN ?? '*';

  const app = await NestFactory.create(AppModule, { cors: true });

  app.enableCors({
    origin: corsOrigin,
    credentials: true,
  });

  await app.listen(port, '0.0.0.0');
  console.log(`Signaling server listening on http://0.0.0.0:${port}`);
}
bootstrap();
