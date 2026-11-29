import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { ConsumeMessage } from 'amqplib';
import { PrismaService } from '../../common/db/prisma.service.ts';
import { RabbitmqService } from '../../common/rabbitmq/rabbitmq.service.ts';
import { PAYMENTS_QUEUE } from '../outbox/constants/outbox.constants.ts';
import type { SettlementResult } from './types/payment-process.types.ts';
import { claimPayment } from './worker/payment-claimer.ts';
import { parseMessage } from './utils/payment-message.utils.ts';
import { retryTransient } from './utils/payment-retry-utils.utils.ts';
import { settlePayment } from './worker/payment-settler.ts';
import { reapStaleProcessing } from './worker/payment-reaper.ts';
import {
  scheduleDueRetries,
  reapStrandedQueued,
} from './worker/payment-retry-scheduler.ts';

@Injectable()
export class PaymentsWorkerService {
  private readonly logger = new Logger(PaymentsWorkerService.name);
  private consumer: { cancel: () => Promise<void> } | undefined;
  private reaperTimer: NodeJS.Timeout | undefined;
  private retryTimer: NodeJS.Timeout | undefined;
  private strandedTimer: NodeJS.Timeout | undefined;
  private retryPolling = false;
  private strandedPolling = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly rabbitmq: RabbitmqService,
    private readonly config: ConfigService,
  ) {}

  async start(): Promise<void> {
    if (this.consumer) return;
    this.consumer = await this.rabbitmq.consume(
      PAYMENTS_QUEUE.PROCESS,
      async (msg) => this.handleMessage(msg),
    );
    this.logger.log(`Payments worker consuming ${PAYMENTS_QUEUE.PROCESS}`);

    const reaperIntervalMs = this.config.get<number>(
      'PAYMENT_REAPER_INTERVAL_MS',
      30_000,
    );
    this.reaperTimer = setInterval(() => {
      void this.reapStaleProcessing().catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.error(`Reaper sweep failed: ${message}`);
      });
    }, reaperIntervalMs);
    this.reaperTimer.unref?.();

    const retryIntervalMs = this.config.get<number>(
      'PAYMENT_RETRY_POLL_MS',
      5_000,
    );
    this.retryTimer = setInterval(() => {
      void this.scheduleDueRetries().catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.error(`Retry sweep failed: ${message}`);
      });
    }, retryIntervalMs);
    this.retryTimer.unref?.();

    await this.scheduleDueRetries();
    this.logger.log(`Payments worker started (payments consumer active)`);

    const strandedIntervalMs = this.config.get<number>(
      'PAYMENT_STRANDED_REAP_INTERVAL_MS',
      60_000,
    );
    this.strandedTimer = setInterval(() => {
      void this.scheduleStrandedReap().catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.error(`Stranded QUEUED sweep failed: ${message}`);
      });
    }, strandedIntervalMs);
    this.strandedTimer.unref?.();
  }

  async stop(): Promise<void> {
    if (this.reaperTimer) {
      clearInterval(this.reaperTimer);
      this.reaperTimer = undefined;
    }
    if (this.retryTimer) {
      clearInterval(this.retryTimer);
      this.retryTimer = undefined;
    }
    // Wait for a running retry sweep before cancelling the consumer.
    while (this.retryPolling) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    // Wait for a running stranded QUEUED sweep before cancelling the consumer.
    while (this.strandedPolling) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    if (this.consumer) {
      await this.consumer.cancel();
      this.consumer = undefined;
    }
  }

  async handleMessage(msg: ConsumeMessage): Promise<void> {
    const envelope = parseMessage(msg);
    const paymentRequestId =
      envelope?.payload?.id ?? envelope?.aggregateId ?? null;
    if (!paymentRequestId) {
      throw new Error('Message has no payment request id');
    }

    const claimed = await retryTransient(
      () => claimPayment(this.prisma, paymentRequestId, envelope),
      this.logger,
    );

    if (claimed.kind === 'claimed') {
      this.logger.log(`Claimed payment ${claimed.id} for processing`);
      const result = await settlePayment(
        this.prisma,
        this.config,
        this.logger,
        claimed.id,
        claimed.userId,
        claimed.attempt,
      );
      // Ack and drop regardless of outcome. 'skipped' (stale/terminal/missing)
      // means another worker already handled this payment — no retry, no FAILED,
      // no nack. 'failed' means the payment was moved to FAILED/PENDING with a
      // RETRY_TRIGGERED event and will be retried through the normal scheduler.
      if (result.kind === 'skipped') {
        this.logger.debug(
          `Payment ${claimed.id} skipped during settle: ${result.reason}`,
        );
      } else if (result.kind === 'failed') {
        this.logger.warn(
          `Payment ${claimed.id} failed during settle: ${result.reason}`,
        );
      } else {
        this.logger.log(`Payment ${claimed.id} settled successfully`);
      }
      return;
    }

    if (claimed.kind === 'missing') {
      throw new Error(`Payment request not found: ${paymentRequestId}`);
    }

    this.logger.debug(
      `Skipping payment ${paymentRequestId}: ${claimed.kind}${'status' in claimed ? ` (${claimed.status})` : ''}`,
    );
  }

  async settlePayment(
    paymentRequestId: string,
    userId: string,
    attempt: number,
  ): Promise<SettlementResult> {
    return settlePayment(
      this.prisma,
      this.config,
      this.logger,
      paymentRequestId,
      userId,
      attempt,
    );
  }

  async reapStaleProcessing(): Promise<number> {
    return reapStaleProcessing(this.prisma, this.config, this.logger);
  }

  async scheduleDueRetries(): Promise<number> {
    if (this.retryPolling) return 0;
    this.retryPolling = true;
    try {
      return scheduleDueRetries(this.prisma, this.logger);
    } finally {
      this.retryPolling = false;
    }
  }

  async reapStrandedQueued(): Promise<number> {
    return reapStrandedQueued(this.prisma, this.config, this.logger);
  }

  async scheduleStrandedReap(): Promise<number> {
    if (this.strandedPolling) return 0;
    this.strandedPolling = true;
    try {
      return reapStrandedQueued(this.prisma, this.config, this.logger);
    } finally {
      this.strandedPolling = false;
    }
  }
}
