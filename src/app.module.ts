import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { createObserveModule } from '@nestjs/observe';
import { AuthenticationModule } from '@nestjs/authentication';
import { AuthorizationModule } from '@nestjs/authorization';
import { AppController } from './app.controller.ts';
import { AppService } from './app.service.ts';
import { PrismaModule } from './common/db/prisma.module.ts';
import { RedisModule } from './common/redis/redis.module.ts';
import { RabbitmqModule } from './common/rabbitmq/rabbitmq.module.ts';
import {
  appConfig,
  databaseConfig,
  envValidationSchema,
  rabbitmqConfig,
  redisConfig,
} from './config/index.ts';
import { HealthModule } from './modules/health/health.module.ts';
import { AuthModule } from './modules/auth/auth.module.ts';
import { UsersModule } from './modules/users/users.module.ts';
import { PaymentsModule } from './modules/payments/payments.module.ts';
import { OutboxModule } from './modules/outbox/outbox.module.ts';
import { ReportsModule } from './modules/reports/reports.module.ts';
// Ensure AuthenticationTypes augmentation is loaded.
import './common/types/auth.types.ts';

export const { ObserveModule, ObserveInstrument } = createObserveModule();

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['../.env'],
      load: [appConfig, databaseConfig, redisConfig, rabbitmqConfig],
      validationSchema: envValidationSchema,
    }),
    ObserveModule.forRoot({
      appKey: process.env.OBSERVE_APP_KEY ?? 'YOUR_APP_KEY',
      appSecret: process.env.OBSERVE_APP_SECRET ?? 'YOUR_APP_SECRET',
      serviceId: 'tops-task',
    }),
    AuthenticationModule.forRoot({}),
    AuthorizationModule.forRoot(),
    PrismaModule,
    RedisModule,
    RabbitmqModule,
    HealthModule,
    AuthModule,
    UsersModule,
    PaymentsModule,
    OutboxModule,
    ReportsModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
