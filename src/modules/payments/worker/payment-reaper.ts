import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  PaymentEventType,
  PaymentFailureType,
  PaymentRequestStatus,
} from '@prisma/client';
import type { PrismaService } from '../../../common/db/prisma.service.ts';
import type { Prisma as PrismaType } from '@prisma/client';
import { computeNextRetryAt } from '../utils/payment-retry-utils.utils.ts';

const STALE_SCAN_LIMIT = 100;
let reaping = false;

export async function reapStaleProcessing(
  prisma: PrismaService,
  config: ConfigService,
  logger: Logger,
): Promise<number> {
  if (reaping) return 0;
  reaping = true;

  try {
    const timeoutMs = config.get<number>(
      'PROCESSING_TIMEOUT_MS',
      120_000,
    );
    const cutoff = new Date(Date.now() - timeoutMs);
    const stale = await prisma.paymentRequest.findMany({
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
      take: STALE_SCAN_LIMIT,
      orderBy: { processingStartedAt: 'asc' },
    });

    let recovered = 0;
    for (const row of stale) {
      const did = await reapOne(
        prisma,
        config,
        logger,
        row.id,
        row.userId,
        row.attempts,
        row.processingStartedAt,
      );
      if (did) recovered += 1;
    }
    if (recovered > 0) {
      logger.warn(
        `Reaper recovered ${recovered} stale PROCESSING payment(s)`,
      );
    }
    return recovered;
  } finally {
    reaping = false;
  }
}

async function reapOne(
  prisma: PrismaService,
  config: ConfigService,
  logger: Logger,
  paymentRequestId: string,
  userId: string,
  attempts: number,
  _processingStartedAt: Date | null,
): Promise<boolean> {
  const maxAttempts = config.get<number>('PAYMENT_MAX_ATTEMPTS', 4);
  const retryable = attempts < maxAttempts;
  const nextRetryAt = retryable
    ? computeNextRetryAt(config, attempts)
    : null;
  const terminal = !retryable;
  const toStatus = terminal
    ? PaymentRequestStatus.FAILED
    : PaymentRequestStatus.PENDING;
  const now = new Date();

  return prisma.$transaction(async (tx: PrismaType.TransactionClient) => {
    const current = await tx.paymentRequest.findUnique({
      where: { id: paymentRequestId },
      select: { status: true, processingStartedAt: true, attempts: true },
    });
    if (!current || current.status !== PaymentRequestStatus.PROCESSING) {
      return false;
    }

    const timeoutMs = config.get<number>(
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

    logger.warn(
      `Reaped stale payment ${paymentRequestId}: PROCESSING -> ${toStatus} (attempts=${current.attempts}, retryable=${retryable})`,
    );
    return true;
  });
}
