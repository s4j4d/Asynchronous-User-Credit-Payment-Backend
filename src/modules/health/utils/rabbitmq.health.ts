import { Injectable, Inject } from '@nestjs/common';
import { HealthIndicatorResult, HealthIndicatorService } from '@nestjs/terminus';
import { RabbitmqService } from '../../../common/rabbitmq/rabbitmq.service.ts';

@Injectable()
export class RabbitmqHealthIndicator {
  constructor(
    @Inject(RabbitmqService) private readonly rabbitmq: RabbitmqService,
    @Inject(HealthIndicatorService) private readonly healthIndicatorService: HealthIndicatorService,
  ) {}

  async isHealthy(key: string): Promise<HealthIndicatorResult> {
    const indicator = this.healthIndicatorService.check(key);
    try {
      await this.rabbitmq.ping();
      return indicator.up();
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      return indicator.down({ message });
    }
  }
}
