import { Injectable, Inject, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { ConsumeMessage } from 'amqplib';
import { PrismaService } from '../../common/db/prisma.service.ts';
import { RabbitmqService } from '../../common/rabbitmq/rabbitmq.service.ts';
import { PAYMENTS_QUEUE } from '../outbox/constants/outbox.constants.ts';
import type { SettlementResult } from './types/payment-process.types.ts';
import { claimPayment } from './worker/payment-claimer.ts';
import { parseMessage } from './utils/payment-message.utils.ts';
import { retryTransient } from './utils/payment-retry-utils.utils.ts';
import {
  createPaymentWorkerTimers,
  stopPaymentWorkerTimers,
  startReaperTimer,
  startRetryTimer,
  startStrandedTimer,
  type PaymentWorkerTimers,
} from './utils/payment-worker-timers.utils.ts';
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
  private readonly timers: PaymentWorkerTimers =
    createPaymentWorkerTimers();

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(RabbitmqService) private readonly rabbitmq: RabbitmqService,
    @Inject(ConfigService) private readonly config: ConfigService,
  ) {}

  async start(): Promise<void> {
    if (this.consumer) return;
    this.consumer = await this.rabbitmq.consume(
      PAYMENTS_QUEUE.PROCESS,
      async (msg) => this.handleMessage(msg),
    );
    this.logger.log(`Payments worker consuming ${PAYMENTS_QUEUE.PROCESS}`);

    startReaperTimer(
      this.timers,
      this.config,
      () => this.reapStaleProcessing(),
      this.logger,
    );

    startRetryTimer(
      this.timers,
      this.config,
      () => this.scheduleDueRetries(),
      this.logger,
    );

    await this.scheduleDueRetries();
    this.logger.log(`Payments worker started (payments consumer active)`);

    startStrandedTimer(
      this.timers,
      this.config,
      () => this.scheduleStrandedReap(),
      this.logger,
    );
  }

  async stop(): Promise<void> {
    await stopPaymentWorkerTimers(this.timers);
    if (this.consumer) {
      await this.consumer.cancel();
      this.consumer = undefined;
    }
  }

  async handleMessage(msg: ConsumeMessage): Promise<void> {
    const parsedPayload = parseMessage(msg);
    const paymentRequestId =
      parsedPayload?.payload?.id ?? parsedPayload?.aggregateId ?? null;
    if (!paymentRequestId) {
      throw new Error('Message has no payment request id');
    }

    const claimed = await retryTransient(
      () => claimPayment(this.prisma, paymentRequestId, parsedPayload),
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
    if (this.timers.retryPolling) return 0;
    this.timers.retryPolling = true;
    try {
      return scheduleDueRetries(this.prisma, this.logger);
    } finally {
      this.timers.retryPolling = false;
    }
  }

  async reapStrandedQueued(): Promise<number> {
    return reapStrandedQueued(this.prisma, this.config, this.logger);
  }

  async scheduleStrandedReap(): Promise<number> {
    if (this.timers.strandedPolling) return 0;
    this.timers.strandedPolling = true;
    try {
      return reapStrandedQueued(this.prisma, this.config, this.logger);
    } finally {
      this.timers.strandedPolling = false;
    }
  }
}
