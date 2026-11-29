import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  OutboxStatus,
  PaymentEventType,
  PaymentFailureType,
  PaymentRequestStatus,
  TransactionType,
} from '@prisma/client';
import type { ConsumeMessage } from 'amqplib';
import { PrismaService } from '../../common/db/prisma.service.ts';
import { RabbitmqService } from '../../common/rabbitmq/rabbitmq.service.ts';
import { OUTBOX_EVENT, PAYMENTS_QUEUE } from '../outbox/outbox.constants.ts';

type ProcessEnvelope = {
  aggregateType?: string;
  aggregateId?: string;
  eventType?: string;
  payload?: { id?: string; userId?: string };
};

type SettlementResult =
  | { kind: 'succeeded' }
  | {
      kind: 'failed';
      failureType: PaymentFailureType;
      reason: string;
      retryable: boolean;
    }
  | { kind: 'skipped'; reason: string };

@Injectable()
export class PaymentsWorkerService {
  private readonly logger = new Logger(PaymentsWorkerService.name);
  private consumer: { cancel: () => Promise<void> } | undefined;
  private reaperTimer: NodeJS.Timeout | undefined;
  private reaping = false;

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
    // Schedule automatic next-retry delivery for PENDING payments whose nextRetryAt is due.
    await this.scheduleDueRetries();
    this.logger.log(`Payments worker started (outbox publisher + payments consumer active)`);
  }

  async stop(): Promise<void> {
    if (this.reaperTimer) {
      clearInterval(this.reaperTimer);
      this.reaperTimer = undefined;
    }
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
          status: {
            in: [PaymentRequestStatus.PENDING, PaymentRequestStatus.QUEUED],
          },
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
          type: PaymentEventType.PROCESSING_STARTED,
          fromStatus: current.status,
          toStatus: PaymentRequestStatus.PROCESSING,
          attempt: current.attempts + 1,
          metadata: {
            claimedAt: now.toISOString(),
            sourceEventType: envelope?.eventType ?? null,
          },
        },
      });

      return {
        kind: 'claimed' as const,
        id: current.id,
        userId: current.userId,
        attempt: current.attempts + 1,
      };
    });

    if (claimed.kind === 'claimed') {
      this.logger.log(`Claimed payment ${claimed.id} for processing`);
      await this.settlePayment(claimed.id, claimed.userId, claimed.attempt);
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

  private getFailureSimulation(
    reference: string,
    description: string | null,
    amount: bigint,
  ) {
    const failToken = this.config.get<string>('FAILURE_FAIL_TOKEN', 'FAIL');
    const flakyToken = this.config.get<string>('FAILURE_FLAKY_TOKEN', 'FLAKY');
    const haystack = `${reference} ${description ?? ''}`.toUpperCase();

    if (failToken && haystack.includes(failToken.toUpperCase())) {
      return {
        kind: 'fail' as const,
        failureType: PaymentFailureType.BUSINESS,
        reason: `Deterministic failure token ${failToken}`,
        retryable: false,
      };
    }
    if (flakyToken && haystack.includes(flakyToken.toUpperCase())) {
      return {
        kind: 'fail' as const,
        failureType: PaymentFailureType.TECHNICAL,
        reason: `Deterministic flaky token ${flakyToken}`,
        retryable: true,
      };
    }

    const base = this.config.get<number>('FAILURE_RANDOM_BASE', 0.05);
    const cap = this.config.get<number>('FAILURE_RANDOM_CAP', 0.6);
    const divisor = this.config.get<number>(
      'FAILURE_RANDOM_AMOUNT_DIVISOR',
      100000,
    );
    const amountNumber = Number(amount);
    const ratio = Number.isFinite(amountNumber) ? amountNumber / divisor : 0;
    const probability = Math.min(
      cap,
      base + Math.max(0, ratio) * (cap - base),
    );
    const roll = Math.random();
    if (roll < probability) {
      return {
        kind: 'fail' as const,
        failureType: PaymentFailureType.TECHNICAL,
        reason: `Simulated technical failure (p=${probability.toFixed(4)}, roll=${roll.toFixed(4)})`,
        retryable: true,
      };
    }

    return { kind: 'ok' as const };
  }

  private computeNextRetryAt(attempt: number): Date | null {
    const maxAttempts = this.config.get<number>('PAYMENT_MAX_ATTEMPTS', 4);
    if (attempt >= maxAttempts) return null;
    const raw = this.config.get<string>(
      'PAYMENT_RETRY_BACKOFF_MS',
      '5000,30000,120000',
    );
    const jitterRatio = this.config.get<number>(
      'PAYMENT_RETRY_JITTER_RATIO',
      0.2,
    );
    const backoffs = raw
      .split(',')
      .map((v) => Number.parseInt(v.trim(), 10))
      .filter((v) => Number.isFinite(v) && v > 0);
    const idx = Math.max(0, Math.min(attempt - 1, backoffs.length - 1));
    const base = backoffs[idx] ?? 5000;
    const jitter = base * jitterRatio * (Math.random() * 2 - 1);
    return new Date(Date.now() + Math.max(0, Math.round(base + jitter)));
  }

  async settlePayment(
    paymentRequestId: string,
    userId: string,
    attempt: number,
  ): Promise<SettlementResult> {
    try {
      const result = await this.prisma.$transaction(async (tx) => {
        const payment = await tx.paymentRequest.findUnique({
          where: { id: paymentRequestId },
          select: {
            id: true,
            userId: true,
            amount: true,
            reference: true,
            description: true,
            status: true,
            attempts: true,
          },
        });
        if (!payment) return { kind: 'skipped' as const, reason: 'missing' };

        if (
          payment.status === PaymentRequestStatus.SUCCEEDED ||
          payment.status === PaymentRequestStatus.FAILED ||
          payment.status === PaymentRequestStatus.CANCELLED
        ) {
          return {
            kind: 'skipped' as const,
            reason: `terminal:${payment.status}`,
          };
        }
        if (payment.status !== PaymentRequestStatus.PROCESSING) {
          return {
            kind: 'skipped' as const,
            reason: `status:${payment.status}`,
          };
        }

        // Idempotency: if DEBIT already exists, treat as success.
        const existingDebit = await tx.transaction.findUnique({
          where: {
            paymentRequestId_type: {
              paymentRequestId: payment.id,
              type: TransactionType.DEBIT,
            },
          },
          select: { id: true },
        });
        if (existingDebit) {
          await tx.paymentRequest.update({
            where: { id: payment.id },
            data: {
              status: PaymentRequestStatus.SUCCEEDED,
              failureType: null,
              failureReason: null,
              nextRetryAt: null,
              completedAt: new Date(),
            },
          });
          return { kind: 'succeeded' as const };
        }

        const simulation = this.getFailureSimulation(
          payment.reference,
          payment.description,
          payment.amount,
        );

        if (simulation.kind === 'fail') {
          const maxAttempts = this.config.get<number>(
            'PAYMENT_MAX_ATTEMPTS',
            4,
          );
          const retryable = simulation.retryable && attempt < maxAttempts;
          const nextRetryAt = retryable
            ? this.computeNextRetryAt(attempt)
            : null;
          const terminal = !retryable;
          const toStatus = terminal
            ? PaymentRequestStatus.FAILED
            : PaymentRequestStatus.PENDING;

          await tx.paymentRequest.update({
            where: { id: payment.id },
            data: {
              status: toStatus,
              failureType: simulation.failureType,
              failureReason: simulation.reason.slice(0, 255),
              nextRetryAt,
              processingStartedAt: null,
              completedAt: terminal ? new Date() : null,
            },
          });

          await tx.paymentEvent.create({
            data: {
              paymentRequestId: payment.id,
              userId: payment.userId,
              type: terminal
                ? PaymentEventType.FAILED
                : PaymentEventType.RETRY_TRIGGERED,
              fromStatus: PaymentRequestStatus.PROCESSING,
              toStatus,
              attempt,
              metadata: {
                failureType: simulation.failureType,
                reason: simulation.reason,
                retryable,
                nextRetryAt: nextRetryAt?.toISOString() ?? null,
              },
            },
          });

          return {
            kind: 'failed' as const,
            failureType: simulation.failureType,
            reason: simulation.reason,
            retryable,
          };
        }

        // Atomic debit: conditional update prevents negative balance.
        const debited = await tx.user.updateMany({
          where: { id: payment.userId, balance: { gte: payment.amount } },
          data: { balance: { decrement: payment.amount } },
        });

        if (debited.count !== 1) {
          const user = await tx.user.findUnique({
            where: { id: payment.userId },
            select: { balance: true },
          });
          // Insufficient funds is a deterministic business failure.
          await tx.paymentRequest.update({
            where: { id: payment.id },
            data: {
              status: PaymentRequestStatus.FAILED,
              failureType: PaymentFailureType.BUSINESS,
              failureReason: `Insufficient balance (available=${user?.balance?.toString() ?? 'unknown'})`,
              nextRetryAt: null,
              processingStartedAt: null,
              completedAt: new Date(),
            },
          });
          await tx.paymentEvent.create({
            data: {
              paymentRequestId: payment.id,
              userId: payment.userId,
              type: PaymentEventType.FAILED,
              fromStatus: PaymentRequestStatus.PROCESSING,
              toStatus: PaymentRequestStatus.FAILED,
              attempt,
              metadata: {
                failureType: PaymentFailureType.BUSINESS,
                reason: 'INSUFFICIENT_BALANCE',
              },
            },
          });
          return {
            kind: 'failed' as const,
            failureType: PaymentFailureType.BUSINESS,
            reason: 'Insufficient balance',
            retryable: false,
          };
        }

        const balanceRow = await tx.user.findUnique({
          where: { id: payment.userId },
          select: { balance: true },
        });
        const balanceAfter = balanceRow?.balance ?? 0n;

        await tx.transaction.create({
          data: {
            userId: payment.userId,
            paymentRequestId: payment.id,
            type: TransactionType.DEBIT,
            amount: payment.amount,
            balanceAfter,
            reference: payment.reference,
            description: payment.description,
          },
        });

        await tx.paymentRequest.update({
          where: { id: payment.id },
          data: {
            status: PaymentRequestStatus.SUCCEEDED,
            failureType: null,
            failureReason: null,
            nextRetryAt: null,
            processingStartedAt: null,
            completedAt: new Date(),
          },
        });

        await tx.paymentEvent.create({
          data: {
            paymentRequestId: payment.id,
            userId: payment.userId,
            type: PaymentEventType.SUCCEEDED,
            fromStatus: PaymentRequestStatus.PROCESSING,
            toStatus: PaymentRequestStatus.SUCCEEDED,
            attempt,
            metadata: {
              amount: payment.amount.toString(),
              balanceAfter: balanceAfter.toString(),
            },
          },
        });

        return { kind: 'succeeded' as const };
      });

      if (result.kind === 'succeeded') {
        this.logger.log(`Payment ${paymentRequestId} succeeded`);
      } else if (result.kind === 'failed') {
        this.logger.warn(
          `Payment ${paymentRequestId} failed (${result.failureType}, retryable=${result.retryable}): ${result.reason}`,
        );
      } else {
        this.logger.debug(
          `Payment ${paymentRequestId} settlement skipped: ${result.reason}`,
        );
      }
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(
        `Settlement error for payment ${paymentRequestId}: ${message}`,
      );
      await this.markSettlementError(
        paymentRequestId,
        userId,
        attempt,
        message,
      );
      return {
        kind: 'failed',
        failureType: PaymentFailureType.TECHNICAL,
        reason: message,
        retryable: true,
      };
    }
  }

  private async markSettlementError(
    paymentRequestId: string,
    userId: string,
    attempt: number,
    reason: string,
  ): Promise<void> {
    const maxAttempts = this.config.get<number>('PAYMENT_MAX_ATTEMPTS', 4);
    const retryable = attempt < maxAttempts;
    const nextRetryAt = retryable ? this.computeNextRetryAt(attempt) : null;
    const terminal = !retryable;
    const toStatus = terminal
      ? PaymentRequestStatus.FAILED
      : PaymentRequestStatus.PENDING;

    await this.prisma
      .$transaction(async (tx) => {
        const current = await tx.paymentRequest.findUnique({
          where: { id: paymentRequestId },
          select: { status: true },
        });
        if (!current || current.status !== PaymentRequestStatus.PROCESSING) {
          return;
        }

        await tx.paymentRequest.update({
          where: { id: paymentRequestId },
          data: {
            status: toStatus,
            failureType: PaymentFailureType.TECHNICAL,
            failureReason: `Settlement error: ${reason}`.slice(0, 255),
            nextRetryAt,
            processingStartedAt: null,
            completedAt: terminal ? new Date() : null,
          },
        });
        await tx.paymentEvent.create({
          data: {
            paymentRequestId,
            userId,
            type: terminal
              ? PaymentEventType.FAILED
              : PaymentEventType.RETRY_TRIGGERED,
            fromStatus: PaymentRequestStatus.PROCESSING,
            toStatus,
            attempt,
            metadata: { error: reason, retryable },
          },
        });
      })
      .catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.error(
          `Failed to mark settlement error for ${paymentRequestId}: ${msg}`,
        );
      });
  }

  async reapStaleProcessing(): Promise<number> {
    if (this.reaping) return 0;
    this.reaping = true;
    try {
      const timeoutMs = this.config.get<number>(
        'PROCESSING_TIMEOUT_MS',
        120_000,
      );
      const cutoff = new Date(Date.now() - timeoutMs);
      const stale = await this.prisma.paymentRequest.findMany({
        where: {
          status: PaymentRequestStatus.PROCESSING,
          processingStartedAt: { lt: cutoff },
        },
        select: {
          id: true,
          userId: true,
          attempts: true,
          processingStartedAt: true,
        },
        take: 100,
        orderBy: { processingStartedAt: 'asc' },
      });

      let recovered = 0;
      for (const row of stale) {
        const did = await this.reapOne(row.id, row.userId, row.attempts);
        if (did) recovered += 1;
      }
      if (recovered > 0) {
        this.logger.warn(`Reaper recovered ${recovered} stale PROCESSING payment(s)`);
      }
      return recovered;
    } finally {
      this.reaping = false;
    }
  }

  /**
   * Retry scheduler: find PENDING payments whose nextRetryAt is due and re-publish them
   * to the PROCESS queue via a fresh outbox row (transactional, at-least-once). This is
   * the automatic counterpart to manual admin retry (POST /api/payments/:id/retry).
   */
  async scheduleDueRetries(): Promise<number> {
    const now = new Date();
    const due = await this.prisma.paymentRequest.findMany({
      where: {
        status: PaymentRequestStatus.PENDING,
        nextRetryAt: { lte: now },
      },
      select: {
        id: true,
        userId: true,
        amount: true,
        reference: true,
        description: true,
        idempotencyKey: true,
        status: true,
        attempts: true,
        createdAt: true,
      },
      take: 100,
      orderBy: { nextRetryAt: 'asc' },
    });

    let requeued = 0;
    for (const row of due) {
      const did = await this.requeueOne(row);
      if (did) requeued += 1;
    }
    if (requeued > 0) {
      this.logger.log(`Retry scheduler requeued ${requeued} due payment(s)`);
    }
    return requeued;
  }

  private async requeueOne(row: {
    id: string;
    userId: string;
    amount: bigint;
    reference: string;
    description: string | null;
    idempotencyKey: string;
    status: PaymentRequestStatus;
    attempts: number;
    createdAt: Date;
  }): Promise<boolean> {
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      const claimed = await tx.paymentRequest.updateMany({
        where: {
          id: row.id,
          status: PaymentRequestStatus.PENDING,
          nextRetryAt: { lte: now },
        },
        data: {
          status: PaymentRequestStatus.QUEUED,
          nextRetryAt: null,
        },
      });
      if (claimed.count !== 1) return false;

      await tx.outboxMessage.create({
        data: {
          aggregateType: 'payment_request',
          aggregateId: row.id,
          eventType: OUTBOX_EVENT.PAYMENT_REQUEST_CREATED,
          payload: {
            id: row.id,
            userId: row.userId,
            amount: row.amount.toString(),
            reference: row.reference,
            description: row.description ?? null,
            idempotencyKey: row.idempotencyKey,
            status: row.status,
            attempts: row.attempts,
            createdAt: row.createdAt.toISOString(),
          },
          status: OutboxStatus.PENDING,
        },
      });

      await tx.paymentEvent.create({
        data: {
          paymentRequestId: row.id,
          userId: row.userId,
          type: PaymentEventType.RETRY_TRIGGERED,
          fromStatus: PaymentRequestStatus.PENDING,
          toStatus: PaymentRequestStatus.QUEUED,
          attempt: row.attempts,
          metadata: {
            automatic: true,
            reason: 'NEXT_RETRY_DUE',
            scheduledFor: now.toISOString(),
          },
        },
      });

      return true;
    });
  }

  private async reapOne(
    paymentRequestId: string,
    userId: string,
    attempts: number,
  ): Promise<boolean> {
    const maxAttempts = this.config.get<number>('PAYMENT_MAX_ATTEMPTS', 4);
    const retryable = attempts < maxAttempts;
    const nextRetryAt = retryable ? this.computeNextRetryAt(attempts) : null;
    const terminal = !retryable;
    const toStatus = terminal
      ? PaymentRequestStatus.FAILED
      : PaymentRequestStatus.PENDING;
    const now = new Date();

    return this.prisma.$transaction(async (tx) => {
      const current = await tx.paymentRequest.findUnique({
        where: { id: paymentRequestId },
        select: { status: true, processingStartedAt: true, attempts: true },
      });
      if (!current || current.status !== PaymentRequestStatus.PROCESSING) {
        return false;
      }

      const timeoutMs = this.config.get<number>(
        'PROCESSING_TIMEOUT_MS',
        120_000,
      );
      const cutoff = Date.now() - timeoutMs;
      if (
        !current.processingStartedAt ||
        current.processingStartedAt.getTime() > cutoff
      ) {
        return false;
      }

      await tx.paymentRequest.update({
        where: { id: paymentRequestId },
        data: {
          status: toStatus,
          failureType: PaymentFailureType.TECHNICAL,
          failureReason: terminal
            ? 'Processing timeout exceeded; max attempts exhausted'
            : 'Processing timeout exceeded; requeued by reaper',
          nextRetryAt,
          processingStartedAt: null,
          completedAt: terminal ? now : null,
        },
      });

      await tx.paymentEvent.create({
        data: {
          paymentRequestId,
          userId,
          type: terminal
            ? PaymentEventType.FAILED
            : PaymentEventType.RETRY_TRIGGERED,
          fromStatus: PaymentRequestStatus.PROCESSING,
          toStatus,
          attempt: current.attempts,
          metadata: {
            reason: 'PROCESSING_TIMEOUT',
            retryable,
            reaper: true,
            nextRetryAt: nextRetryAt?.toISOString() ?? null,
          },
        },
      });

      this.logger.warn(
        `Reaped stale payment ${paymentRequestId}: PROCESSING -> ${toStatus} (attempts=${current.attempts}, retryable=${retryable})`,
      );
      return true;
    });
  }
}
