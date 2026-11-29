import { Module } from '@nestjs/common';
import { OutboxPublisherService } from './outbox.service.ts';

@Module({
  providers: [OutboxPublisherService],
  exports: [OutboxPublisherService],
})
export class OutboxModule {}
