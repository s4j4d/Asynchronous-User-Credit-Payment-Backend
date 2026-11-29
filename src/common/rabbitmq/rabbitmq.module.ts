import { Global, Module } from '@nestjs/common';
import { RabbitmqService } from './rabbitmq.service.ts';

@Global()
@Module({
  providers: [RabbitmqService],
  exports: [RabbitmqService],
})
export class RabbitmqModule {}
