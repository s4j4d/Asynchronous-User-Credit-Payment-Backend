import { describe, expect, it, vi } from 'vitest';
import { PaymentRequestStatus, OutboxStatus } from '@prisma/client';
import type { PrismaService } from '../../../common/db/prisma.service.ts';
import {
  scheduleDueRetries,
  reapStrandedQueued,
} from './payment-retry-scheduler.ts';

const baseConfig = {
  get: vi.fn((key: string, def?: any) => {
    if (key === 'PAYMENT_QUEUE_STALE_MS') return 5 * 60 * 1000;
    return def;
  }),
};

function makePrisma(rows: any[]): PrismaService {
  const paymentRequest = {
    findMany: vi.fn().mockResolvedValue(rows),
    updateMany: vi.fn().mockResolvedValue({ count: 1 }),
  };
  return {
    paymentRequest,
    outboxMessage: { create: vi.fn().mockResolvedValue({}) },
    $transaction: vi.fn(async (cb: any) => cb({
      paymentRequest,
      outboxMessage: { create: vi.fn().mockResolvedValue({}) },
    })),
    user: { findUnique: vi.fn() },
    transaction: { findFirst: vi.fn(), count: vi.fn() },
    balanceEntry: { findMany: vi.fn() },
  } as unknown as PrismaService;
}

const logger = { log: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() };

describe('scheduleDueRetries per-row isolation', () => {
  it('processes all due rows even when one fails', async () => {
    const rows = [
      { id: 'p1', userId: 'u1', amount: BigInt(1000), reference: null, description: null, idempotencyKey: null, status: PaymentRequestStatus.PENDING, attempts: 1, createdAt: new Date(), nextRetryAt: new Date(Date.now() - 1000) },
      { id: 'p2', userId: 'u2', amount: BigInt(2000), reference: null, description: null, idempotencyKey: null, status: PaymentRequestStatus.PENDING, attempts: 2, createdAt: new Date(), nextRetryAt: new Date(Date.now() - 2000) },
    ];
    let callIndex = 0;
    const paymentRequest = {
      findMany: vi.fn().mockResolvedValue(rows),
      updateMany: vi.fn().mockImplementation(() => {
        callIndex += 1;
        return Promise.resolve({ count: callIndex === 1 ? 0 : 1 });
      }),
    };
    const tx = {
      paymentRequest,
      outboxMessage: { create: vi.fn().mockResolvedValue({}) },
    };
    const prisma = {
      paymentRequest,
      outboxMessage: { create: vi.fn().mockResolvedValue({}) },
      $transaction: vi.fn(async (cb: any) => cb(tx)),
    } as any;

    const requeued = await scheduleDueRetries(prisma, logger as any);
    expect(requeued).toBe(1); // p1 lost the fence; p2 succeeded — per-row isolation
    expect(logger.error).not.toHaveBeenCalled(); // one row's fence loss doesn't abort the sweep
  });

  it('counts only successful requeues', async () => {
    const rows = [
      { id: 'p1', userId: 'u1', amount: BigInt(1000), reference: null, description: null, idempotencyKey: null, status: PaymentRequestStatus.PENDING, attempts: 1, createdAt: new Date(), nextRetryAt: new Date(Date.now() - 1000) },
      { id: 'p2', userId: 'u2', amount: BigInt(2000), reference: null, description: null, idempotencyKey: null, status: PaymentRequestStatus.PENDING, attempts: 2, createdAt: new Date(), nextRetryAt: new Date(Date.now() - 2000) },
    ];
    const prisma = makePrisma(rows);
    const updateMany = prisma.paymentRequest.updateMany as any;
    updateMany.mockResolvedValue({ count: 0 }); // fence lost both rows

    const requeued = await scheduleDueRetries(prisma as any, logger as any);
    expect(requeued).toBe(0);
  });
});

describe('reapStrandedQueued', () => {
  it('requeues stranded QUEUED payments older than threshold', async () => {
    const staleQueuedAt = new Date(Date.now() - 10 * 60 * 1000);
    const rows = [
      { id: 'p1', userId: 'u1', amount: BigInt(1000), reference: null, description: null, idempotencyKey: null, status: PaymentRequestStatus.QUEUED, attempts: 1, createdAt: new Date(), queuedAt: staleQueuedAt },
      { id: 'p2', userId: 'u2', amount: BigInt(2000), reference: null, description: null, idempotencyKey: null, status: PaymentRequestStatus.QUEUED, attempts: 1, createdAt: new Date(), queuedAt: new Date() }, // fresh — skip
    ];
    const prisma = makePrisma(rows);
    // findMany only returns stale rows (DB filters by queuedAt < cutoff).
    prisma.paymentRequest.findMany = vi.fn().mockResolvedValue([rows[0]]);
    const txOutboxCreate = vi.fn().mockResolvedValue({});
    prisma.$transaction = vi.fn(async (cb: any) => cb({
      paymentRequest: prisma.paymentRequest,
      outboxMessage: { create: txOutboxCreate },
    }));

    const requeued = await reapStrandedQueued(
      prisma as any,
      baseConfig as any,
      logger as any,
    );
    expect(requeued).toBe(1);
    expect(txOutboxCreate).toHaveBeenCalledTimes(1);
  });

  it('does not requeue fresh QUEUED payments', async () => {
    const rows = [
      { id: 'p1', userId: 'u1', amount: BigInt(1000), reference: null, description: null, idempotencyKey: null, status: PaymentRequestStatus.QUEUED, attempts: 1, createdAt: new Date(), queuedAt: new Date() },
    ];
    const prisma = makePrisma(rows);
    // findMany returns nothing since no row is stale (queuedAt < cutoff).
    prisma.paymentRequest.findMany = vi.fn().mockResolvedValue([]);

    const requeued = await reapStrandedQueued(
      prisma as any,
      baseConfig as any,
      logger as any,
    );
    expect(requeued).toBe(0);
  });
});
