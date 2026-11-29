import {
  PaymentEventType,
  PaymentFailureType,
  PaymentRequestStatus,
  TransactionType,
} from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PaymentsWorkerService } from './payments.worker.ts';

type Tx = {
  paymentRequest: {
    findUnique: ReturnType<typeof vi.fn>;
    findUniqueOrThrow: ReturnType<typeof vi.fn>;
    findMany: ReturnType<typeof vi.fn>;
    updateMany: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
  };
  paymentEvent: { create: ReturnType<typeof vi.fn> };
  transaction: {
    findUnique: ReturnType<typeof vi.fn>;
    create: ReturnType<typeof vi.fn>;
  };
  user: {
    updateMany: ReturnType<typeof vi.fn>;
    findUnique: ReturnType<typeof vi.fn>;
    findUniqueOrThrow: ReturnType<typeof vi.fn>;
  };
};

describe('PaymentsWorkerService', () => {
  let service: PaymentsWorkerService;
  let tx: Tx;
  let prisma: any;
  let rabbitmq: any;
  let config: any;

  beforeEach(() => {
    tx = {
      paymentRequest: {
        findUnique: vi.fn(),
        findUniqueOrThrow: vi.fn(),
        findMany: vi.fn().mockResolvedValue([]),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        update: vi.fn().mockResolvedValue({}),
      },
      paymentEvent: { create: vi.fn().mockResolvedValue({}) },
      transaction: {
        findUnique: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockResolvedValue({ id: 'tx-1' }),
      },
      user: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        findUnique: vi.fn().mockResolvedValue({ balance: 900n }),
        findUniqueOrThrow: vi.fn().mockResolvedValue({ balance: 900n }),
      },
    };
    prisma = { $transaction: vi.fn(async (cb: any) => cb(tx)), paymentRequest: tx.paymentRequest };
    rabbitmq = { consume: vi.fn().mockResolvedValue({ cancel: vi.fn() }) };
    config = {
      get: vi.fn((key: string, def?: any) => {
        const map: Record<string, any> = {
          ENABLE_FAILURE_SIMULATION: true,
          FAILURE_FAIL_TOKEN: 'FAIL',
          FAILURE_FLAKY_TOKEN: 'FLAKY',
          FAILURE_RANDOM_BASE: 0,
          FAILURE_RANDOM_CAP: 0,
          FAILURE_RANDOM_AMOUNT_DIVISOR: 100000,
          PAYMENT_MAX_ATTEMPTS: 4,
          PAYMENT_RETRY_BACKOFF_MS: '5000,30000,120000',
          PAYMENT_RETRY_JITTER_RATIO: 0,
          PROCESSING_TIMEOUT_MS: 120000,
          PAYMENT_REAPER_INTERVAL_MS: 30000,
        };
        return map[key] ?? def;
      }),
    };
    service = new PaymentsWorkerService(prisma, rabbitmq, config);
  });

  const msg = (body: unknown) =>
    ({ content: Buffer.from(JSON.stringify(body)) }) as any;

  it('claims PENDING payment and settles to SUCCEEDED with atomic debit', async () => {
    tx.paymentRequest.findUnique
      .mockResolvedValueOnce({
        id: 'pr-1',
        userId: 'u1',
        status: PaymentRequestStatus.PENDING,
        attempts: 0,
      });
    tx.paymentRequest.findUniqueOrThrow.mockResolvedValue({
      id: 'pr-1',
      userId: 'u1',
      amount: 100n,
      reference: 'ORDER-1',
      description: null,
      status: PaymentRequestStatus.PROCESSING,
      attempts: 1,
    });

    await service.handleMessage(
      msg({
        aggregateId: 'pr-1',
        eventType: 'payment_request.created',
        payload: { id: 'pr-1', userId: 'u1' },
      }),
    );

    expect(tx.paymentRequest.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: PaymentRequestStatus.PROCESSING,
          attempts: { increment: 1 },
        }),
      }),
    );
    expect(tx.user.updateMany).toHaveBeenCalledWith({
      where: { id: 'u1', balance: { gte: 100n } },
      data: { balance: { decrement: 100n } },
    });
    expect(tx.transaction.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          userId: 'u1',
          paymentRequestId: 'pr-1',
          type: TransactionType.DEBIT,
          amount: 100n,
        }),
      }),
    );
    expect(tx.paymentEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          type: PaymentEventType.SUCCEEDED,
          toStatus: PaymentRequestStatus.SUCCEEDED,
        }),
      }),
    );
  });

  it('marks deterministic FAIL token as terminal BUSINESS failure', async () => {
    tx.paymentRequest.findUnique
      .mockResolvedValueOnce({
        id: 'pr-1',
        userId: 'u1',
        status: PaymentRequestStatus.PENDING,
        attempts: 0,
      });
    tx.paymentRequest.findUniqueOrThrow.mockResolvedValue({
      id: 'pr-1',
      userId: 'u1',
      amount: 100n,
      reference: 'ORDER-FAIL',
      description: null,
      status: PaymentRequestStatus.PROCESSING,
      attempts: 1,
    });

    await service.handleMessage(msg({ payload: { id: 'pr-1', userId: 'u1' } }));

    expect(tx.paymentRequest.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: PaymentRequestStatus.FAILED,
          failureType: PaymentFailureType.BUSINESS,
        }),
      }),
    );
    expect(tx.user.updateMany).not.toHaveBeenCalled();
  });

  it('marks deterministic FLAKY token as retryable TECHNICAL failure (PENDING + nextRetryAt)', async () => {
    tx.paymentRequest.findUnique
      .mockResolvedValueOnce({
        id: 'pr-1',
        userId: 'u1',
        status: PaymentRequestStatus.PENDING,
        attempts: 0,
      });
    tx.paymentRequest.findUniqueOrThrow.mockResolvedValue({
      id: 'pr-1',
      userId: 'u1',
      amount: 100n,
      reference: 'ORDER-FLAKY',
      description: null,
      status: PaymentRequestStatus.PROCESSING,
      attempts: 1,
    });

    await service.handleMessage(msg({ payload: { id: 'pr-1', userId: 'u1' } }));

    const updateCall = tx.paymentRequest.updateMany.mock.calls.find(
      (c: any[]) => c[0]?.data?.status === PaymentRequestStatus.PENDING,
    );
    expect(updateCall).toBeTruthy();
    expect(updateCall![0].data.failureType).toBe(PaymentFailureType.TECHNICAL);
    expect(updateCall![0].data.nextRetryAt).toBeInstanceOf(Date);
    expect(tx.paymentEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          type: PaymentEventType.RETRY_TRIGGERED,
          toStatus: PaymentRequestStatus.PENDING,
        }),
      }),
    );
  });

  it('marks insufficient balance as terminal BUSINESS failure', async () => {
    tx.paymentRequest.findUnique
      .mockResolvedValueOnce({
        id: 'pr-1',
        userId: 'u1',
        status: PaymentRequestStatus.PENDING,
        attempts: 0,
      });
    tx.paymentRequest.findUniqueOrThrow.mockResolvedValue({
      id: 'pr-1',
      userId: 'u1',
      amount: 100n,
      reference: 'ORDER-1',
      description: null,
      status: PaymentRequestStatus.PROCESSING,
      attempts: 1,
    });
    tx.user.updateMany.mockResolvedValue({ count: 0 });
    tx.user.findUnique.mockResolvedValue({ balance: 50n });

    await service.handleMessage(msg({ payload: { id: 'pr-1', userId: 'u1' } }));

    expect(tx.paymentRequest.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: PaymentRequestStatus.FAILED,
          failureType: PaymentFailureType.BUSINESS,
        }),
      }),
    );
    expect(tx.transaction.create).not.toHaveBeenCalled();
  });

  it('skips terminal payments (idempotent at-least-once delivery)', async () => {
    tx.paymentRequest.findUnique.mockResolvedValue({
      id: 'pr-1',
      userId: 'u1',
      status: PaymentRequestStatus.SUCCEEDED,
      attempts: 1,
    });

    await service.handleMessage(msg({ payload: { id: 'pr-1' } }));

    expect(tx.paymentRequest.updateMany).not.toHaveBeenCalled();
    expect(tx.paymentEvent.create).not.toHaveBeenCalled();
  });

  it('throws on malformed messages without payment id (nack → DLQ)', async () => {
    await expect(service.handleMessage(msg({ foo: 'bar' }))).rejects.toThrow(
      'Message has no payment request id',
    );
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  describe('reapStaleProcessing', () => {
    it('requeues stale PROCESSING payment as retryable PENDING', async () => {
      const staleDate = new Date(Date.now() - 200_000);
      tx.paymentRequest.findMany.mockResolvedValueOnce([{ id: 'pr-1', userId: 'u1', attempts: 1, processingStartedAt: staleDate }]);
      tx.paymentRequest.findUnique.mockResolvedValueOnce({ status: PaymentRequestStatus.PROCESSING, processingStartedAt: staleDate, attempts: 1 });
      const count = await service.reapStaleProcessing();
      expect(count).toBe(1);
      expect(tx.paymentRequest.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: PaymentRequestStatus.PENDING, failureType: PaymentFailureType.TECHNICAL }) }));
      expect(tx.paymentEvent.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ type: PaymentEventType.RETRY_TRIGGERED, toStatus: PaymentRequestStatus.PENDING }) }));
    });

    it('fails stale PROCESSING payment when attempts exhausted', async () => {
      config.get = vi.fn((key: string, def?: any) => {
        const map: Record<string, any> = { FAILURE_FAIL_TOKEN:'FAIL', FAILURE_FLAKY_TOKEN:'FLAKY', FAILURE_RANDOM_BASE:0, FAILURE_RANDOM_CAP:0, FAILURE_RANDOM_AMOUNT_DIVISOR:100000, PAYMENT_MAX_ATTEMPTS:1, PAYMENT_RETRY_BACKOFF_MS:'5000,30000,120000', PAYMENT_RETRY_JITTER_RATIO:0, PROCESSING_TIMEOUT_MS:120000, PAYMENT_REAPER_INTERVAL_MS:30000 };
        return map[key] ?? def;
      });
      const staleDate = new Date(Date.now() - 200_000);
      tx.paymentRequest.findMany.mockResolvedValueOnce([{ id: 'pr-1', userId: 'u1', attempts: 1, processingStartedAt: staleDate }]);
      tx.paymentRequest.findUnique.mockResolvedValueOnce({ status: PaymentRequestStatus.PROCESSING, processingStartedAt: staleDate, attempts: 1 });
      const count = await service.reapStaleProcessing();
      expect(count).toBe(1);
      expect(tx.paymentRequest.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: PaymentRequestStatus.FAILED, failureType: PaymentFailureType.TECHNICAL }) }));
      expect(tx.paymentEvent.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ type: PaymentEventType.FAILED, toStatus: PaymentRequestStatus.FAILED }) }));
    });

    it('skips non-stale or non-processing rows', async () => {
      tx.paymentRequest.findMany.mockResolvedValueOnce([{ id: 'pr-1', userId: 'u1', attempts: 1, processingStartedAt: new Date() }]);
      tx.paymentRequest.findUnique.mockResolvedValueOnce({ status: PaymentRequestStatus.SUCCEEDED, processingStartedAt: new Date(), attempts: 1 });
      const count = await service.reapStaleProcessing();
      expect(count).toBe(0);
      expect(tx.paymentRequest.update).not.toHaveBeenCalled();
    });
  });

});
