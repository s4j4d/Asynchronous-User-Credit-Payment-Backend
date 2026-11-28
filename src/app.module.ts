import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { createObserveModule } from '@nestjs/observe';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { PrismaModule } from './common/db/prisma.module.js';
import { RedisModule } from './common/redis/redis.module.js';
import { RabbitmqModule } from './common/rabbitmq/rabbitmq.module.js';
import {
  appConfig,
  databaseConfig,
  envValidationSchema,
  rabbitmqConfig,
  redisConfig,
} from './config/index.js';
import { HealthModule } from './modules/health/health.module.js';

export const { ObserveModule, ObserveInstrument } = createObserveModule();

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env'],
      load: [appConfig, databaseConfig, redisConfig, rabbitmqConfig],
      validationSchema: envValidationSchema,
    }),
    ObserveModule.forRoot({
      appKey: process.env.OBSERVE_APP_KEY ?? 'YOUR_APP_KEY',
      appSecret: process.env.OBSERVE_APP_SECRET ?? 'YOUR_APP_SECRET',
      serviceId: 'tops-task',
    }),
    PrismaModule,
    RedisModule,
    RabbitmqModule,
    HealthModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
