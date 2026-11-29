import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OutboxStatus } from '@prisma/client';
import { PrismaService } from '../../common/db/prisma.service.ts';
import { RabbitmqService } from '../../common/rabbitmq/rabbitmq.service.ts';
import {
  OUTBOX_EVENT,
  PAYMENTS_EXCHANGE,
  PAYMENTS_ROUTING_KEY,
} from './outbox.constants.ts';

type ClaimedOutbox = {
  id: string;
  aggregateType: string;
  aggregateId: string;
  eventType: string;
  payload: unknown;
  attempts: number;
};

@Injectable()
export class OutboxPublisherService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OutboxPublisherService.name);
  private timer: NodeJS.Timeout | undefined;
  private polling = false;
  private enabled = true;

  constructor(
    private readonly prisma: PrismaService,
    private readonly rabbitmq: RabbitmqService,
    private readonly config: ConfigService,
  ) {}

  onModuleInit(): void {
    if (process.env.NODE_ENV === 'test') {
      this.enabled = false;
      return;
    }
    const intervalMs = this.config.get<number>(
      'OUTBOX_POLL_INTERVAL_MS',
      1000,
    );
    this.timer = setInterval(() => {
      void this.pollOnce().catch((error: unknown) => {
        const message =
          error instanceof Error ? error.message : String(error);
        this.logger.error(`Outbox poll failed: ${message}`);
      });
    }, intervalMs);
    // Don't keep the process alive just for the timer in tests/shutdown paths.
    this.timer.unref?.();
    this.logger.log(`Outbox publisher started (interval=${intervalMs}ms)`);
  }

  async onModuleDestroy(): Promise<void> {
    this.enabled = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  async pollOnce(): Promise<number> {
    if (!this.enabled || this.polling) return 0;
    this.polling = true;
    try {
      const batchSize = this.config.get<number>('OUTBOX_BATCH_SIZE', 20);
      const maxAttempts = this.config.get<number>(
        'OUTBOX_PUBLISH_MAX_ATTEMPTS',
        10,
      );
      const messages = await this.claimBatch(batchSize);
      if (messages.length === 0) return 0;

      let published = 0;
      for (const message of messages) {
        const ok = await this.publishMessage(message, maxAttempts);
        if (ok) published += 1;
      }
      return published;
    } finally {
      this.polling = false;
    }
  }

  private async claimBatch(limit: number): Promise<ClaimedOutbox[]> {
    const now = new Date();
    const staleLockBefore = new Date(now.getTime() - 60_000);

    // Claim in a transaction: select candidate IDs, then mark locked.
    // We avoid publish outside lock ownership by only publishing rows we locked.
    return this.prisma.$transaction(async (tx) => {
      const candidates = await tx.outboxMessage.findMany({
        where: {
          status: OutboxStatus.PENDING,
          availableAt: { lte: now },
          OR: [{ lockedAt: null }, { lockedAt: { lt: staleLockBefore } }],
        },
        orderBy: { createdAt: 'asc' },
        take: limit,
        select: {
          id: true,
          aggregateType: true,
          aggregateId: true,
          eventType: true,
          payload: true,
          attempts: true,
        },
      });

      if (candidates.length === 0) return [];

      const ids = candidates.map((c) => c.id);
      await tx.outboxMessage.updateMany({
        where: {
          id: { in: ids },
          status: OutboxStatus.PENDING,
          OR: [{ lockedAt: null }, { lockedAt: { lt: staleLockBefore } }],
        },
        data: { lockedAt: now },
      });

      // Re-read locked rows to be sure we own them (best-effort single worker claim).
      const locked = await tx.outboxMessage.findMany({
        where: { id: { in: ids }, status: OutboxStatus.PENDING, lockedAt: now },
        select: {
          id: true,
          aggregateType: true,
          aggregateId: true,
          eventType: true,
          payload: true,
          attempts: true,
        },
        orderBy: { createdAt: 'asc' },
      });
      return locked;
    });
  }

  private routingKeyFor(eventType: string): string {
    if (eventType === OUTBOX_EVENT.PAYMENT_REQUEST_CREATED) {
      return PAYMENTS_ROUTING_KEY.CREATED;
    }
    return eventType;
  }

  private async publishMessage(
    message: ClaimedOutbox,
    maxAttempts: number,
  ): Promise<boolean> {
    const routingKey = this.routingKeyFor(message.eventType);
    const envelope = {
      messageId: message.id,
      aggregateType: message.aggregateType,
      aggregateId: message.aggregateId,
      eventType: message.eventType,
      payload: message.payload,
      occurredAt: new Date().toISOString(),
    };

    try {
      await this.rabbitmq.publish(PAYMENTS_EXCHANGE, routingKey, envelope);
      await this.prisma.outboxMessage.update({
        where: { id: message.id },
        data: {
          status: OutboxStatus.PUBLISHED,
          publishedAt: new Date(),
          lockedAt: null,
          lastError: null,
        },
      });
      return true;
    } catch (error) {
      const attempts = message.attempts + 1;
      const lastError =
        error instanceof Error ? error.message : String(error);
      const terminal = attempts >= maxAttempts;
      const backoffMs = Math.min(30_000, 1_000 * 2 ** Math.max(0, attempts - 1));
      await this.prisma.outboxMessage.update({
        where: { id: message.id },
        data: {
          status: terminal ? OutboxStatus.FAILED : OutboxStatus.PENDING,
          attempts,
          lastError: lastError.slice(0, 2000),
          lockedAt: null,
          availableAt: terminal ? undefined : new Date(Date.now() + backoffMs),
        },
      });
      this.logger.warn(
        `Outbox publish failed id=${message.id} attempts=${attempts}/${maxAttempts} terminal=${terminal}: ${lastError}`,
      );
      return false;
    }
  }

  // For tests/manual triggering.
  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }
}
