import { PaymentRequestStatus } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PaymentsWorkerService } from './payments.worker.js';

type Tx = {
  paymentRequest: {
    findUnique: ReturnType<typeof vi.fn>;
    updateMany: ReturnType<typeof vi.fn>;
  };
  paymentEvent: { create: ReturnType<typeof vi.fn> };
};

describe('PaymentsWorkerService', () => {
  let service: PaymentsWorkerService;
  let tx: Tx;
  let prisma: any;
  let rabbitmq: any;

  beforeEach(() => {
    tx = {
      paymentRequest: {
        findUnique: vi.fn(),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      paymentEvent: { create: vi.fn().mockResolvedValue({}) },
    };
    prisma = { $transaction: vi.fn(async (cb: any) => cb(tx)) };
    rabbitmq = { consume: vi.fn().mockResolvedValue({ cancel: vi.fn() }) };
    service = new PaymentsWorkerService(prisma, rabbitmq);
  });

  const msg = (body: unknown) =>
    ({ content: Buffer.from(JSON.stringify(body)) }) as any;

  it('claims PENDING payment and records PROCESSING_STARTED event', async () => {
    tx.paymentRequest.findUnique.mockResolvedValue({
      id: 'pr-1',
      userId: 'u1',
      status: PaymentRequestStatus.PENDING,
      attempts: 0,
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
        where: {
          id: 'pr-1',
          status: {
            in: [PaymentRequestStatus.PENDING, PaymentRequestStatus.QUEUED],
          },
        },
        data: expect.objectContaining({
          status: PaymentRequestStatus.PROCESSING,
          attempts: { increment: 1 },
        }),
      }),
    );
    expect(tx.paymentEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          paymentRequestId: 'pr-1',
          type: 'PROCESSING_STARTED',
          fromStatus: PaymentRequestStatus.PENDING,
          toStatus: PaymentRequestStatus.PROCESSING,
          attempt: 1,
        }),
      }),
    );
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

  it('ignores malformed messages without payment id', async () => {
    await service.handleMessage(msg({ foo: 'bar' }));
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});
