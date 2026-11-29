import { Module } from '@nestjs/common';
import { TerminusModule } from '@nestjs/terminus';
import { HealthController } from './health.controller.ts';
import { PrismaHealthIndicator } from './prisma.health.ts';
import { RedisHealthIndicator } from './redis.health.ts';
import { RabbitmqHealthIndicator } from './rabbitmq.health.ts';

@Module({
  imports: [TerminusModule],
  controllers: [HealthController],
  providers: [PrismaHealthIndicator, RedisHealthIndicator, RabbitmqHealthIndicator],
})
export class HealthModule {}
