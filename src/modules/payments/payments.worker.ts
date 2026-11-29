import { Injectable, Logger } from '@nestjs/common';
import { PaymentRequestStatus } from '@prisma/client';
import type { ConsumeMessage } from 'amqplib';
import { PrismaService } from '../../common/db/prisma.service.js';
import { RabbitmqService } from '../../common/rabbitmq/rabbitmq.service.js';
import { PAYMENTS_QUEUE } from '../outbox/outbox.constants.js';

type ProcessEnvelope = {
  aggregateType?: string;
  aggregateId?: string;
  eventType?: string;
  payload?: { id?: string; userId?: string };
};

@Injectable()
export class PaymentsWorkerService {
  private readonly logger = new Logger(PaymentsWorkerService.name);
  private consumer: { cancel: () => Promise<void> } | undefined;

  constructor(
    private readonly prisma: PrismaService,
    private readonly rabbitmq: RabbitmqService,
  ) {}

  async start(): Promise<void> {
    if (this.consumer) return;
    this.consumer = await this.rabbitmq.consume(
      PAYMENTS_QUEUE.PROCESS,
      async (msg) => this.handleMessage(msg),
    );
    this.logger.log(`Payments worker consuming ${PAYMENTS_QUEUE.PROCESS}`);
  }

  async stop(): Promise<void> {
    if (this.consumer) {
      await this.consumer.cancel();
      this.consumer = undefined;
    }
  }

  private parseMessage(msg: ConsumeMessage): ProcessEnvelope | null {
    try {
      const raw = msg.content.toString('utf8');
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== 'object') return null;
      return parsed as ProcessEnvelope;
    } catch {
      return null;
    }
  }

  async handleMessage(msg: ConsumeMessage): Promise<void> {
    const envelope = this.parseMessage(msg);
    const paymentRequestId =
      envelope?.payload?.id ?? envelope?.aggregateId ?? null;
    if (!paymentRequestId) {
      this.logger.warn('Skipping message without payment request id');
      return;
    }

    const now = new Date();
    const claimed = await this.prisma.$transaction(async (tx) => {
      const current = await tx.paymentRequest.findUnique({
        where: { id: paymentRequestId },
        select: {
          id: true,
          userId: true,
          status: true,
          attempts: true,
        },
      });
      if (!current) return { kind: 'missing' as const };

      if (
        current.status === PaymentRequestStatus.SUCCEEDED ||
        current.status === PaymentRequestStatus.FAILED ||
        current.status === PaymentRequestStatus.CANCELLED
      ) {
        return { kind: 'terminal' as const, status: current.status };
      }

      if (current.status === PaymentRequestStatus.PROCESSING) {
        // At-least-once delivery: another worker/attempt already claimed it.
        return { kind: 'already_processing' as const };
      }

      if (
        current.status !== PaymentRequestStatus.PENDING &&
        current.status !== PaymentRequestStatus.QUEUED
      ) {
        return { kind: 'skipped' as const, status: current.status };
      }

      const updated = await tx.paymentRequest.updateMany({
        where: {
          id: current.id,
          status: { in: [PaymentRequestStatus.PENDING, PaymentRequestStatus.QUEUED] },
        },
        data: {
          status: PaymentRequestStatus.PROCESSING,
          processingStartedAt: now,
          attempts: { increment: 1 },
        },
      });
      if (updated.count !== 1) {
        return { kind: 'race_lost' as const };
      }

      await tx.paymentEvent.create({
        data: {
          paymentRequestId: current.id,
          userId: current.userId,
          type: 'PROCESSING_STARTED',
          fromStatus: current.status,
          toStatus: PaymentRequestStatus.PROCESSING,
          attempt: current.attempts + 1,
          metadata: {
            claimedAt: now.toISOString(),
            sourceEventType: envelope?.eventType ?? null,
          },
        },
      });

      return { kind: 'claimed' as const, id: current.id };
    });

    if (claimed.kind === 'claimed') {
      this.logger.log(`Claimed payment ${claimed.id} for processing`);
      // Task 8 will perform settlement/simulation/atomic debit here.
      return;
    }

    if (claimed.kind === 'missing') {
      this.logger.warn(`Payment request not found: ${paymentRequestId}`);
      return;
    }

    this.logger.debug(
      `Skipping payment ${paymentRequestId}: ${claimed.kind}${'status' in claimed ? ` (${claimed.status})` : ''}`,
    );
  }
}
