import type { Logger } from '@nestjs/common';
import {
  OutboxStatus,
  PaymentRequestStatus,
} from '@prisma/client';
import type { ConfigService } from '@nestjs/config';
import type { PrismaService } from '../../../common/db/prisma.service.ts';
import { OUTBOX_EVENT } from '../../outbox/constants/outbox.constants.ts';
import type { DueRetryRow } from '../types/due-retry-row.types.ts';

export async function scheduleDueRetries(
  prisma: PrismaService,
  logger: Logger,
): Promise<number> {
  const now = new Date();
  const due = await prisma.paymentRequest.findMany({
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
    try {
      const did = await requeueOne(prisma, row);
      if (did) requeued += 1;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.error(
        `Retry scheduler failed to requeue payment ${row.id}: ${message}`,
      );
    }
  }
  return requeued;
}

async function requeueOne(
  prisma: PrismaService,
  row: DueRetryRow,
): Promise<boolean> {
  const now = new Date();
  return prisma.$transaction(async (tx) => {
    const claimed = await tx.paymentRequest.updateMany({
      where: {
        id: row.id,
        status: PaymentRequestStatus.PENDING,
        nextRetryAt: { lte: now },
      },
      data: {
        status: PaymentRequestStatus.QUEUED,
        nextRetryAt: null,
        queuedAt: now,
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

    return true;
  });
}

export async function reapStrandedQueued(
  prisma: PrismaService,
  config: ConfigService,
  logger: Logger,
): Promise<number> {
  const staleMs = config.get<number>(
    'PAYMENT_QUEUE_STALE_MS',
    5 * 60 * 1000,
  );
  const cutoff = new Date(Date.now() - staleMs);
  const stranded = await prisma.paymentRequest.findMany({
    where: {
      status: PaymentRequestStatus.QUEUED,
      queuedAt: { lt: cutoff },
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
    orderBy: { queuedAt: 'asc' },
  });

  let requeued = 0;
  for (const row of stranded) {
    try {
      const claimed = await prisma.$transaction(async (tx) => {
        const result = await tx.paymentRequest.updateMany({
          where: {
            id: row.id,
            status: PaymentRequestStatus.QUEUED,
            queuedAt: { lt: cutoff },
          },
          data: {
            queuedAt: new Date(),
          },
        });
        if (result.count !== 1) return 0;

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

        return 1;
      });
      requeued += claimed;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.error(
        `Stranded QUEUED sweep failed to requeue payment ${row.id}: ${message}`,
      );
    }
  }
  return requeued;
}
