import { Module } from '@nestjs/common';
import { OutboxPublisherService } from './outbox.service.js';

@Module({
  providers: [OutboxPublisherService],
  exports: [OutboxPublisherService],
})
export class OutboxModule {}
