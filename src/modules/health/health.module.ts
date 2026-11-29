import { Module } from '@nestjs/common';
import { TerminusModule } from '@nestjs/terminus';
import { HealthController } from './health.controller.ts';
import { PrismaHealthIndicator } from './utils/prisma.health.ts';
import { RedisHealthIndicator } from './utils/redis.health.ts';
import { RabbitmqHealthIndicator } from './utils/rabbitmq.health.ts';

@Module({
  imports: [TerminusModule],
  controllers: [HealthController],
  providers: [PrismaHealthIndicator, RedisHealthIndicator, RabbitmqHealthIndicator],
})
export class HealthModule {}
